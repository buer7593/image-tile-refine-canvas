import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import type { RefineInput, RefineOutput, RefineProvider } from "./provider.js";
import { ProviderError } from "./provider.js";

export type GeminiProviderConfig = { baseUrl: string; apiKey: string };

type InlineData = { mimeType: string; data: string };

function mimeType(path: string): string {
  const extension = extname(path).toLowerCase();
  if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg";
  if (extension === ".webp") return "image/webp";
  if (extension === ".tif" || extension === ".tiff") return "image/tiff";
  return "image/png";
}

function generateContentEndpoint(baseUrl: string, model: string): URL {
  const url = new URL(baseUrl);
  const path = url.pathname.replace(/\/$/, "");
  const prefix = path.endsWith("/v1beta") ? path : `${path}/v1beta`;
  url.pathname = `${prefix}/models/${encodeURIComponent(model)}:generateContent`;
  url.search = "";
  url.hash = "";
  return url;
}

function safeRequestId(response: Response): string | undefined {
  return response.headers.get("x-request-id") ?? response.headers.get("x-goog-request-id") ?? undefined;
}

function findInlineImage(payload: unknown): InlineData | null {
  if (typeof payload !== "object" || payload === null) return null;
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates)) return null;
  for (const candidate of candidates) {
    if (typeof candidate !== "object" || candidate === null) continue;
    const content = (candidate as { content?: unknown }).content;
    if (typeof content !== "object" || content === null) continue;
    const parts = (content as { parts?: unknown }).parts;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      if (typeof part !== "object" || part === null) continue;
      const inlineData = (part as { inlineData?: unknown }).inlineData;
      if (typeof inlineData !== "object" || inlineData === null) continue;
      const data = (inlineData as { data?: unknown }).data;
      const providedMime = (inlineData as { mimeType?: unknown }).mimeType;
      if (typeof data === "string" && data.length > 0 && typeof providedMime === "string" && providedMime.startsWith("image/")) {
        return { data, mimeType: providedMime };
      }
    }
  }
  return null;
}

export class GeminiProvider implements RefineProvider {
  constructor(private readonly config: GeminiProviderConfig) {
    if (!config.apiKey || !config.baseUrl) throw new Error("AI_CONFIG_MISSING");
  }

  async refine(input: RefineInput): Promise<RefineOutput> {
    const tileBytes = await readFile(input.tilePath);
    const parts: Array<{ text: string } | { inlineData: InlineData }> = [
      { text: input.prompt },
      { inlineData: { mimeType: mimeType(input.tilePath), data: tileBytes.toString("base64") } }
    ];
    if (input.fullReferencePath) {
      const referenceBytes = await readFile(input.fullReferencePath);
      parts.push({ inlineData: { mimeType: mimeType(input.fullReferencePath), data: referenceBytes.toString("base64") } });
    }

    let response: Response;
    input.beforeRequest?.();
    try {
      response = await fetch(generateContentEndpoint(this.config.baseUrl, input.model), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": this.config.apiKey
        },
        body: JSON.stringify({ contents: [{ role: "user", parts }] }),
        signal: input.signal
      });
    } catch {
      if (input.signal.aborted) throw new ProviderError("AI_REQUEST_ABORTED", "The image request was cancelled");
      throw new ProviderError("AI_NETWORK_ERROR", "The image service could not be reached");
    }

    const requestId = safeRequestId(response);
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw new ProviderError("AI_AUTH_FAILED", "The image service rejected the API Key", response.status, requestId);
      if (response.status === 429) throw new ProviderError("AI_RATE_LIMITED", "The image service rate limit was reached", response.status, requestId);
      throw new ProviderError("AI_UPSTREAM_ERROR", `The image service returned HTTP ${response.status}`, response.status, requestId);
    }

    let payload: unknown;
    try { payload = await response.json(); }
    catch { throw new ProviderError("AI_RESPONSE_INVALID", "The image service returned invalid JSON", response.status, requestId); }
    const image = findInlineImage(payload);
    if (!image) throw new ProviderError("AI_RESPONSE_INVALID", "The image service response did not contain an image", response.status, requestId);
    const bytes = Buffer.from(image.data, "base64");
    if (bytes.length === 0) throw new ProviderError("AI_RESPONSE_INVALID", "The image service returned an empty image", response.status, requestId);
    const output: RefineOutput = { bytes, mimeType: image.mimeType };
    if (requestId) output.requestId = requestId;
    return output;
  }
}
