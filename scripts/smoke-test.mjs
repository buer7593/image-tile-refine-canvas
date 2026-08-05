import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import sharp from "sharp";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(scriptDirectory, "..");
const runtimeRoot = resolve(process.env.IMAGE_REFINE_SMOKE_ROOT || projectRoot, ".smoke-runtime");

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function freePort() {
  return await new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (!address || typeof address === "string") {
        reject(new Error("无法取得烟测端口。"));
        return;
      }
      probe.close(() => resolvePort(address.port));
    });
  });
}

async function waitForHealth(baseUrl) {
  let lastError;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
      lastError = new Error(`health returned ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 100));
  }
  throw lastError || new Error("服务健康检查超时。");
}

async function jsonRequest(url, init) {
  const response = await fetch(url, init);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`${response.status} ${payload.code || "HTTP_ERROR"}: ${payload.message || response.statusText}`);
  }
  return payload;
}

async function main() {
  await rm(runtimeRoot, { recursive: true, force: true });
  await mkdir(runtimeRoot, { recursive: true });
  const sourcePath = resolve(runtimeRoot, "synthetic.png");
  await sharp({
    create: {
      width: 17,
      height: 11,
      channels: 4,
      background: { r: 38, g: 128, b: 196, alpha: 1 }
    }
  }).png().toFile(sourcePath);

  let child;
  let baseUrl = argument("--base-url");
  if (!baseUrl) {
    const serverEntry = argument("--server-entry") || resolve(projectRoot, "dist/server/server/http/server.js");
    await readFile(serverEntry);
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, [serverEntry], {
      cwd: projectRoot,
      env: {
        ...process.env,
        PORT: String(port),
        IMAGE_REFINE_DATA_ROOT: resolve(runtimeRoot, "data"),
        IMAGE_AI_API_KEY: "",
        IMAGE_AI_BASE_URL: ""
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
  }

  try {
    await waitForHealth(baseUrl);
    const pageResponse = await fetch(baseUrl);
    const pageHtml = await pageResponse.text();
    if (!pageResponse.ok || !pageHtml.includes("图片分块 AI 细化自由画布")) {
      throw new Error(`前端首页不可用：${pageResponse.status}`);
    }
    const sourceBytes = await readFile(sourcePath);
    const uploadForm = new FormData();
    uploadForm.append("file", new Blob([sourceBytes], { type: "image/png" }), "synthetic.png");
    const uploaded = await jsonRequest(`${baseUrl}/api/sources`, {
      method: "POST",
      body: uploadForm
    });

    const split = await jsonRequest(`${baseUrl}/api/splits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sourceId: uploaded.source.sourceId,
        spec: {
          mode: "grid",
          rows: 2,
          columns: 2,
          verticalLines: [],
          horizontalLines: [],
          overlap: { unit: "pixels", value: 2 }
        }
      })
    });

    const packageResponse = await fetch(`${baseUrl}/api/tasks/${split.task.taskId}/package`);
    if (!packageResponse.ok) throw new Error(`任务包下载失败：${packageResponse.status}`);
    const packageBytes = new Uint8Array(await packageResponse.arrayBuffer());
    const packagePath = resolve(runtimeRoot, "roundtrip.zip");
    await writeFile(packagePath, packageBytes);

    const importForm = new FormData();
    importForm.append("package", new Blob([packageBytes], { type: "application/zip" }), "roundtrip.zip");
    const imported = await jsonRequest(`${baseUrl}/api/tasks/${split.task.taskId}/import`, {
      method: "POST",
      body: importForm
    });
    if (imported.validation.missing.length || imported.validation.duplicates.length) {
      throw new Error("原样回导出现缺失或重复分块。");
    }

    const stitched = await jsonRequest(`${baseUrl}/api/tasks/${split.task.taskId}/stitch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "hard", format: "png" })
    });
    const artifactResponse = await fetch(`${baseUrl}${stitched.artifact.url}`);
    if (!artifactResponse.ok) throw new Error(`拼接产物下载失败：${artifactResponse.status}`);
    const artifact = Buffer.from(await artifactResponse.arrayBuffer());
    const metadata = await sharp(artifact).metadata();
    if (metadata.width !== 17 || metadata.height !== 11) {
      throw new Error(`拼接尺寸错误：${metadata.width}x${metadata.height}`);
    }

    process.stdout.write(JSON.stringify({
      ok: true,
      sourceId: uploaded.source.sourceId,
      taskId: split.task.taskId,
      tiles: split.manifest.tiles.length,
      output: { width: metadata.width, height: metadata.height }
    }) + "\n");
  } finally {
    if (child && !child.killed) {
      child.kill();
    }
  }
}

main().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
