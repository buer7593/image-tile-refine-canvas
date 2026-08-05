import { once } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { createHttpServer } from "../src/server/http/server.js";

const running: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => Promise.all(running.splice(0).map((item) => item.close())));

describe("HTTP API", () => {
  it("runs source upload, split, package, import, stitch, artifact and canvas flow", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "tile-http-"));
    const clientRoot = await mkdtemp(join(tmpdir(), "tile-client-"));
    await writeFile(join(clientRoot, "index.html"), "<!doctype html><title>图片分块 AI 细化自由画布</title>", "utf8");
    const app = createHttpServer({ dataRoot, clientRoot, host: "127.0.0.1", port: 0 });
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    running.push(app);
    const address = app.server.address(); if (!address || typeof address === "string") throw new Error("server failed");
    const base = `http://127.0.0.1:${address.port}`;
    expect(await (await fetch(`${base}/api/health`)).json()).toMatchObject({ ok: true, version: "0.1.4" });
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
    app.server.listen(0, "127.0.0.1"); await once(app.server, "listening"); running.push(app);
    const address = app.server.address(); if (!address || typeof address === "string") throw new Error("server failed");
    const base = `http://127.0.0.1:${address.port}`;
    const response = await fetch(`${base}/api/refine-batches`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ canvasId: "c", taskId: "t", prompt: "p", idempotencyKey: "k" }) });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "AI_PROVIDER_NOT_CONFIGURED", message: "AI image provider is not configured" });
    const missing = await fetch(`${base}/api/artifacts/%2e%2e%2f%2e%2e%2fsecret`);
    expect(missing.status).toBe(404);
  });
});
