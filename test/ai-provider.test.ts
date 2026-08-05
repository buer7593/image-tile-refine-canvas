import { createServer } from "node:http";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { OpenAICompatibleProvider } from "../src/server/ai/openai-compatible-provider.js";

const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => servers.splice(0).forEach((server) => server.close()));

describe("OpenAI compatible image provider", () => {
  it("sends tile and optional reference as multipart while keeping the key in Authorization only", async () => {
    let authorization = "";
    let requestBody = "";
    let requests = 0;
    const server = createServer((request, response) => {
      requests += 1;
      authorization = String(request.headers.authorization ?? "");
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(chunk as Buffer));
      request.on("end", () => {
        requestBody = Buffer.concat(chunks).toString("latin1");
        response.setHeader("content-type", "application/json");
        response.setHeader("x-request-id", "request-1");
        response.end(JSON.stringify({ data: [{ b64_json: Buffer.from("image-result").toString("base64") }] }));
      });
    });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("mock server failed");
    const directory = await mkdtemp(join(tmpdir(), "tile-provider-"));
    const tile = join(directory, "tile.png");
    const reference = join(directory, "reference.png");
    await writeFile(tile, "tile-bytes");
    await writeFile(reference, "reference-bytes");
    const provider = new OpenAICompatibleProvider({ baseUrl: `http://127.0.0.1:${address.port}`, apiKey: "top-secret" });
    const result = await provider.refine({ tilePath: tile, fullReferencePath: reference, prompt: "add detail", model: "mock-model", signal: new AbortController().signal });
    expect(Buffer.from(result.bytes).toString()).toBe("image-result");
    expect(result.requestId).toBe("request-1");
    expect(authorization).toBe("Bearer top-secret");
    expect(requestBody).toContain("mock-model");
    expect(requestBody).toContain("add detail");
    expect(requestBody).toContain("tile-bytes");
    expect(requestBody).toContain("reference-bytes");
    expect(requestBody).not.toContain("top-secret");
    expect(requests).toBe(1);
  });

  it("does not retry or expose an upstream body or API key in errors", async () => {
    let requests = 0;
    const server = createServer((_request, response) => { requests += 1; response.statusCode = 500; response.end("upstream top-secret private body"); });
    servers.push(server); server.listen(0, "127.0.0.1"); await once(server, "listening");
    const address = server.address(); if (!address || typeof address === "string") throw new Error("mock server failed");
    const directory = await mkdtemp(join(tmpdir(), "tile-provider-"));
    const tile = join(directory, "tile.png"); await writeFile(tile, "tile");
    const provider = new OpenAICompatibleProvider({ baseUrl: `http://127.0.0.1:${address.port}`, apiKey: "top-secret" });
    const error = await provider.refine({ tilePath: tile, prompt: "p", model: "m", signal: new AbortController().signal }).catch((value: unknown) => value);
    expect(String(error)).toContain("AI_UPSTREAM_ERROR");
    expect(String(error)).not.toContain("top-secret");
    expect(String(error)).not.toContain("private body");
    expect(requests).toBe(1);
  });
});
