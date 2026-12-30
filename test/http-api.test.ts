import { once } from "node:events";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { createHttpServer } from "../src/server/http/server.js";
import type { SecretProtector } from "../src/server/security/secret-protector.js";

class MemoryProtector implements SecretProtector {
  async protect(value: string) { return `cipher:${Buffer.from(value, "utf8").toString("base64")}`; }
  async unprotect(value: string) { return Buffer.from(value.replace(/^cipher:/, ""), "base64").toString("utf8"); }
}

const running: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => Promise.all(running.splice(0).map((item) => item.close())));

async function waitFor(check: () => boolean, timeout = 2000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("timed out waiting for background job");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("HTTP API", () => {
  it("saves, activates and clears AI settings without exposing or testing the API key", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "tile-http-ai-"));
    const app = createHttpServer(
      { dataRoot, host: "127.0.0.1", port: 0 },
      { secretProtector: new MemoryProtector() }
    );
    running.push(app);
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const address = app.server.address(); if (!address || typeof address === "string") throw new Error("server failed");
    const base = `http://127.0.0.1:${address.port}`;
    const secret = "local-test-secret";

    expect(await (await fetch(`${base}/api/settings/ai`)).json()).toMatchObject({
      activeProvider: null,
      providers: { openai: { configured: false, hasApiKey: false }, gemini: { configured: false, hasApiKey: false } }
    });

    const saved = await fetch(`${base}/api/settings/ai/providers/openai`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseUrl: "http://127.0.0.1:1", model: "image-1", apiKey: secret })
    });
    expect(saved.status).toBe(200);
    const savedText = await saved.text();
    expect(savedText).not.toContain(secret);
    expect(savedText).not.toContain("cipher:");
    expect(JSON.parse(savedText)).toMatchObject({ providers: { openai: { configured: true, hasApiKey: true, model: "image-1" } } });
    expect(await readFile(join(dataRoot, "ai-settings.json"), "utf8")).not.toContain(secret);

    const activated = await fetch(`${base}/api/settings/ai/active`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "openai" })
    });
    expect(activated.status).toBe(200);
    expect(await activated.json()).toMatchObject({ activeProvider: "openai" });
    expect(await (await fetch(`${base}/api/health`)).json()).toMatchObject({
      ai: { configured: true, provider: "openai", model: "image-1" }
    });

    const cleared = await fetch(`${base}/api/settings/ai/providers/openai`, { method: "DELETE" });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({ activeProvider: null, providers: { openai: { configured: false, hasApiKey: false } } });
  });

  it("rejects activating an unconfigured or unknown AI provider with stable statuses", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "tile-http-ai-errors-"));
    const app = createHttpServer(
      { dataRoot, host: "127.0.0.1", port: 0 },
      { secretProtector: new MemoryProtector() }
    );
    running.push(app);
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const address = app.server.address(); if (!address || typeof address === "string") throw new Error("server failed");
    const base = `http://127.0.0.1:${address.port}`;

    const inactive = await fetch(`${base}/api/settings/ai/active`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "gemini" })
    });
    expect(inactive.status).toBe(409);
    expect(await inactive.json()).toMatchObject({ code: "AI_PROVIDER_NOT_CONFIGURED" });

    const unknown = await fetch(`${base}/api/settings/ai/providers/unknown`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseUrl: "https://api.example.com", model: "image", apiKey: "do-not-store" })
    });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ code: "AI_PROVIDER_NOT_FOUND" });
  });

  it.each(["gemini", "openai"] as const)("cancelling a live %s batch sends no further upstream requests", async (provider) => {
    const png = await sharp({ create: { width: 100, height: 50, channels: 4, background: "#cceeff" } }).png().toBuffer();
    const data = png.toString("base64");
    const reply = provider === "gemini"
      ? { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data } }] } }] }
      : { data: [{ b64_json: data }] };
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const upstream = createServer(async (req, res) => {
      req.resume();
      calls++;
      await gate;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(reply));
    });
    running.push({ close: () => new Promise(resolve => upstream.close(() => resolve())) });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("upstream not bound");
    const dataRoot = await mkdtemp(join(tmpdir(), "tile-http-cancel-"));
    const app = createHttpServer({ dataRoot, host: "127.0.0.1", port: 0 }, { secretProtector: new MemoryProtector() });
    running.push(app);
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const local = app.server.address();
    if (!local || typeof local === "string") throw new Error("server not bound");
    const base = `http://127.0.0.1:${local.port}`;
    const post = async (path: string, value: object, method = "POST") => {
      const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(value) });
      expect(response.ok).toBe(true);
      return response.json();
    };
    try {
      await post("/api/settings/ai/providers/" + provider, { baseUrl: "http://127.0.0.1:" + address.port, model: "mock", apiKey: "test-only" }, "PUT");
      await post("/api/settings/ai/active", { provider }, "PUT");
      const upload = new FormData();
      upload.set("file", new Blob([png], { type: "image/png" }), "source.png");
      const source = await (await fetch(base + "/api/sources", { method: "POST", body: upload })).json() as {source:{sourceId:string}};
      const split = await post("/api/splits", { sourceId: source.source.sourceId,
        spec: { mode: "grid", rows: 5, columns: 10, verticalLines: [], horizontalLines: [], overlap: {unit:"pixels",value:0} }
      }) as {task:{taskId:string}};
      const created = await post("/api/refine-batches", {canvasId:"c", taskId:split.task.taskId,
        idempotencyKey:"cancel", provider, model:"mock", prompt:"local test", fullReference:true}) as {batch:{batchId:string}};
      const id = created.batch.batchId;
      await waitFor(() => calls >= 2);
      expect(calls).toBe(2);
      const cancelPath = "/api/refine-batches/" + id + "/cancel";
      expect(await post(cancelPath, {})).toMatchObject({batch:{cancelled:48}});
      expect(await post(cancelPath, {})).toMatchObject({batch:{cancelled:0}});
      release();
      await waitFor(() => !app.database.listRefineItems(id).some(row => row.status === "running"));
      const items = app.database.listRefineItems(id);
      expect(items.filter(item => item.status === "completed")).toHaveLength(2);
      expect(items.filter(item => item.status === "cancelled")).toHaveLength(48);
      expect(app.database.getRefineBatch(id)?.status).toBe("cancelled");
      expect(calls).toBe(2);
    } finally { release(); }
  }, 15000);

  it("keeps a refine batch on its original provider after the default changes", async () => {
    let geminiRequests = 0;
    let openaiRequests = 0;
    const gemini = createServer((_request, response) => {
      geminiRequests += 1;
      response.statusCode = 500;
      response.end("expected simulated failure");
    });
    const openai = createServer((_request, response) => {
      openaiRequests += 1;
      response.statusCode = 500;
      response.end("unexpected provider drift");
    });
    running.push({ close: () => new Promise((resolve) => gemini.close(() => resolve())) });
    running.push({ close: () => new Promise((resolve) => openai.close(() => resolve())) });
    gemini.listen(0, "127.0.0.1"); openai.listen(0, "127.0.0.1");
    await Promise.all([once(gemini, "listening"), once(openai, "listening")]);
    const geminiAddress = gemini.address(); const openaiAddress = openai.address();
    if (!geminiAddress || typeof geminiAddress === "string" || !openaiAddress || typeof openaiAddress === "string") throw new Error("provider mock failed");

    const dataRoot = await mkdtemp(join(tmpdir(), "tile-http-provider-pin-"));
    const app = createHttpServer({ dataRoot, host: "127.0.0.1", port: 0 }, { secretProtector: new MemoryProtector() });
    running.push(app);
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const address = app.server.address(); if (!address || typeof address === "string") throw new Error("server failed");
    const base = `http://127.0.0.1:${address.port}`;

    for (const [provider, port, model] of [["gemini", geminiAddress.port, "gemini-image"], ["openai", openaiAddress.port, "openai-image"]] as const) {
      const response = await fetch(`${base}/api/settings/ai/providers/${provider}`, {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ baseUrl: `http://127.0.0.1:${port}`, model, apiKey: `${provider}-key` })
      });
      expect(response.status).toBe(200);
    }
    await fetch(`${base}/api/settings/ai/active`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: "gemini" }) });

    const png = await sharp({ create: { width: 4, height: 4, channels: 4, background: "#335577" } }).png().toBuffer();
    const upload = new FormData(); upload.set("file", new Blob([png], { type: "image/png" }), "provider.png");
    const source = await (await fetch(`${base}/api/sources`, { method: "POST", body: upload })).json() as { source: { sourceId: string } };
    const split = await (await fetch(`${base}/api/splits`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceId: source.source.sourceId, spec: { mode: "grid", rows: 1, columns: 1, verticalLines: [], horizontalLines: [], overlap: { unit: "pixels", value: 0 } } })
    })).json() as { task: { taskId: string } };
    const createdResponse = await fetch(`${base}/api/refine-batches`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ canvasId: "canvas", taskId: split.task.taskId, idempotencyKey: "provider-pin", provider: "gemini", model: "gemini-image", prompt: "detail", fullReference: true })
    });
    expect(createdResponse.status).toBe(201);
    const created = await createdResponse.json() as { batch: { batchId: string } };
    await waitFor(() => app.database.listRefineItems(created.batch.batchId)[0]?.status === "failed");
    expect(app.database.getRefineBatch(created.batch.batchId)).toMatchObject({ provider: "gemini", model: "gemini-image" });

    await fetch(`${base}/api/settings/ai/active`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: "openai" }) });
    const retried = await fetch(`${base}/api/refine-batches/${created.batch.batchId}/retry`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({})
    });
    expect(retried.status).toBe(200);
    await waitFor(() => geminiRequests === 2);
    expect(openaiRequests).toBe(0);
  });

  it("runs source upload, split, package, import, stitch, artifact and canvas flow", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "tile-http-"));
    const clientRoot = await mkdtemp(join(tmpdir(), "tile-client-"));
    await writeFile(join(clientRoot, "index.html"), "<!doctype html><title>图片分块 AI 细化自由画布</title>", "utf8");
    const app = createHttpServer({ dataRoot, clientRoot, host: "127.0.0.1", port: 0 });
    running.push(app);
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const address = app.server.address(); if (!address || typeof address === "string") throw new Error("server failed");
    const base = `http://127.0.0.1:${address.port}`;
    expect(await (await fetch(`${base}/api/health`)).json()).toMatchObject({ ok: true, version: "0.1.7" });
    expect(await (await fetch(base)).text()).toContain("图片分块 AI 细化自由画布");

    const png = await sharp({ create: { width: 5, height: 4, channels: 4, background: "#44aa66" } }).png().toBuffer();
    const upload = new FormData(); upload.set("file", new Blob([png], { type: "image/png" }), "source.png");
    const sourceResponse = await fetch(`${base}/api/sources`, { method: "POST", body: upload });
    expect(sourceResponse.status).toBe(201);
    const sourceBody = await sourceResponse.json() as { source: { sourceId: string; width: number; height: number; previewUrl: string } };
    expect(sourceBody.source).toMatchObject({ width: 5, height: 4 });
    expect((await fetch(`${base}${sourceBody.source.previewUrl}`)).status).toBe(200);

    const splitResponse = await fetch(`${base}/api/splits`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sourceId: sourceBody.source.sourceId, spec: { mode: "grid", rows: 1, columns: 2, verticalLines: [], horizontalLines: [], overlap: { unit: "pixels", value: 0 } } }) });
    expect(splitResponse.status).toBe(201);
    const splitBody = await splitResponse.json() as { task: { taskId: string }; manifest: { tiles: Array<{ tileId: string }> } };
    expect(splitBody.manifest.tiles).toHaveLength(2);

    const tileResponse = await fetch(`${base}/api/tasks/${splitBody.task.taskId}/tiles/${splitBody.manifest.tiles[0]!.tileId}`);
    expect(tileResponse.status).toBe(200);
    expect(tileResponse.headers.get("content-type")).toContain("image/png");
    expect((await tileResponse.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect((await fetch(`${base}/api/tasks/${splitBody.task.taskId}/tiles/not-a-tile`)).status).toBe(404);

    const packageResponse = await fetch(`${base}/api/tasks/${splitBody.task.taskId}/package`);
    expect(packageResponse.headers.get("content-type")).toContain("application/zip");
    const archive = await packageResponse.arrayBuffer();
    const imported = new FormData(); imported.set("package", new Blob([archive], { type: "application/zip" }), "task.zip");
    const importResponse = await fetch(`${base}/api/tasks/${splitBody.task.taskId}/import`, { method: "POST", body: imported });
    const importBody = await importResponse.json() as { validation: { missing: string[]; duplicates: string[]; unexpected: string[] } };
    expect(importBody.validation).toMatchObject({ missing: [], duplicates: [], unexpected: [] });

    const stitchResponse = await fetch(`${base}/api/tasks/${splitBody.task.taskId}/stitch`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "hard", format: "png" }) });
    const stitchBody = await stitchResponse.json() as { artifact: { artifactId: string; url: string; width: number; height: number } };
    expect(stitchBody.artifact).toMatchObject({ width: 5, height: 4 });
    expect((await fetch(`${base}${stitchBody.artifact.url}`)).headers.get("content-type")).toContain("image/png");

    const canvasPut = await fetch(`${base}/api/canvases/canvas-a`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ schemaVersion: 1, nodes: [] }) });
    expect(canvasPut.status).toBe(200);
    expect(await (await fetch(`${base}/api/canvases/canvas-a`)).json()).toMatchObject({ canvas: { canvasId: "canvas-a", document: { schemaVersion: 1 } } });
  });

  it("returns stable safe errors and refuses AI batches without server configuration", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "tile-http-"));
    const app = createHttpServer({ dataRoot, host: "127.0.0.1", port: 0 });
    running.push(app);
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const address = app.server.address(); if (!address || typeof address === "string") throw new Error("server failed");
    const base = `http://127.0.0.1:${address.port}`;
    const response = await fetch(`${base}/api/refine-batches`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ canvasId: "c", taskId: "t", prompt: "p", idempotencyKey: "k" }) });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "AI_PROVIDER_NOT_CONFIGURED", message: "AI image provider is not configured" });
    const missing = await fetch(`${base}/api/artifacts/%2e%2e%2f%2e%2e%2fsecret`);
    expect(missing.status).toBe(404);
  });
});
