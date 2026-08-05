import { once } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GeminiProvider } from "../src/server/ai/gemini-provider.js";

const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => servers.splice(0).forEach((server) => server.close()));

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

async function fixtureFiles() {
  const directory = await mkdtemp(join(tmpdir(), "tile-gemini-"));
  const tile = join(directory, "tile.png");
  const reference = join(directory, "reference.webp");
  await writeFile(tile, "tile-bytes");
  await writeFile(reference, "reference-bytes");
  return { tile, reference };
}

describe("Gemini image provider", () => {
  it("sends tile and full reference to a custom generateContent endpoint without leaking the key", async () => {
    let requestPath = "";
    let apiKey = "";
    let requestBody: Record<string, unknown> = {};
    const server = createServer((request, response) => {
      void (async () => {
        requestPath = request.url ?? "";
        apiKey = String(request.headers["x-goog-api-key"] ?? "");
        requestBody = await readJson(request);
        response.setHeader("content-type", "application/json");
        response.setHeader("x-request-id", "gemini-request-1");
        response.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/webp", data: Buffer.from("gemini-image").toString("base64") } }] } }] }));
      })();
    });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address(); if (!address || typeof address === "string") throw new Error("mock server failed");
    const { tile, reference } = await fixtureFiles();
    const provider = new GeminiProvider({ baseUrl: `http://127.0.0.1:${address.port}/proxy`, apiKey: "gemini-secret" });

    const result = await provider.refine({
      tilePath: tile,
      fullReferencePath: reference,
      prompt: "add detail",
      model: "gemini-2.5-flash-image",
      signal: new AbortController().signal
    });

    expect(requestPath).toBe("/proxy/v1beta/models/gemini-2.5-flash-image:generateContent");
    expect(apiKey).toBe("gemini-secret");
    const serialized = JSON.stringify(requestBody);
    expect(serialized).toContain("add detail");
    expect(serialized).toContain(Buffer.from("tile-bytes").toString("base64"));
    expect(serialized).toContain(Buffer.from("reference-bytes").toString("base64"));
    expect(serialized.match(/inlineData/g)).toHaveLength(2);
    expect(serialized).not.toContain("gemini-secret");
    expect(Buffer.from(result.bytes).toString()).toBe("gemini-image");
    expect(result).toMatchObject({ mimeType: "image/webp", requestId: "gemini-request-1" });
  });

  it("sends one inline image when no full reference is provided", async () => {
    let requestBody: Record<string, unknown> = {};
    const server = createServer((request, response) => {
      void (async () => {
        requestBody = await readJson(request);
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: Buffer.from("single").toString("base64") } }] } }] }));
      })();
    });
    servers.push(server); server.listen(0, "127.0.0.1"); await once(server, "listening");
    const address = server.address(); if (!address || typeof address === "string") throw new Error("mock server failed");
    const { tile } = await fixtureFiles();
    const provider = new GeminiProvider({ baseUrl: `http://127.0.0.1:${address.port}/v1beta`, apiKey: "key" });
    await provider.refine({ tilePath: tile, prompt: "detail", model: "gemini-image", signal: new AbortController().signal });
    expect(JSON.stringify(requestBody).match(/inlineData/g)).toHaveLength(1);
  });

  it.each([
    [401, "AI_AUTH_FAILED"],
    [429, "AI_RATE_LIMITED"]
  ])("maps HTTP %i to %s without exposing the upstream body", async (status, code) => {
    const server = createServer((_request, response) => {
      response.statusCode = status;
      response.end("private upstream gemini-secret body");
    });
    servers.push(server); server.listen(0, "127.0.0.1"); await once(server, "listening");
    const address = server.address(); if (!address || typeof address === "string") throw new Error("mock server failed");
    const { tile } = await fixtureFiles();
    const provider = new GeminiProvider({ baseUrl: `http://127.0.0.1:${address.port}`, apiKey: "gemini-secret" });
    const error = await provider.refine({ tilePath: tile, prompt: "p", model: "m", signal: new AbortController().signal }).catch((value: unknown) => value);
    expect(String(error)).toContain(code);
    expect(String(error)).not.toContain("gemini-secret");
    expect(String(error)).not.toContain("private upstream");
  });

  it("rejects a successful response that contains no image", async () => {
    const server = createServer((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: "no image" }] } }] }));
    });
    servers.push(server); server.listen(0, "127.0.0.1"); await once(server, "listening");
    const address = server.address(); if (!address || typeof address === "string") throw new Error("mock server failed");
    const { tile } = await fixtureFiles();
    const provider = new GeminiProvider({ baseUrl: `http://127.0.0.1:${address.port}`, apiKey: "key" });
    await expect(provider.refine({ tilePath: tile, prompt: "p", model: "m", signal: new AbortController().signal })).rejects.toThrow(/AI_RESPONSE_INVALID/);
  });

  it("maps an aborted request to a stable cancellation error", async () => {
    const server = createServer((_request, _response) => undefined);
    servers.push(server); server.listen(0, "127.0.0.1"); await once(server, "listening");
    const address = server.address(); if (!address || typeof address === "string") throw new Error("mock server failed");
    const { tile } = await fixtureFiles();
    const provider = new GeminiProvider({ baseUrl: `http://127.0.0.1:${address.port}`, apiKey: "key" });
    const controller = new AbortController(); controller.abort();
    await expect(provider.refine({ tilePath: tile, prompt: "p", model: "m", signal: controller.signal })).rejects.toThrow(/AI_REQUEST_ABORTED/);
  });
});
