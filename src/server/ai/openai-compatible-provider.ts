import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import type { RefineInput, RefineOutput, RefineProvider } from "./provider.js";
import { ProviderError } from "./provider.js";

export type OpenAICompatibleProviderConfig = { baseUrl: string; apiKey: string };

function mimeType(path: string): string {
  const extension = extname(path).toLowerCase();
  if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg";
  if (extension === ".webp") return "image/webp";
  if (extension === ".tif" || extension === ".tiff") return "image/tiff";
  return "image/png";
}

function editsEndpoint(baseUrl: string): URL {
  const url = new URL(baseUrl);
  const path = url.pathname.replace(/\/$/, "");
  url.pathname = path.endsWith("/v1") ? `${path}/images/edits` : `${path}/v1/images/edits`;
  url.search = "";
  url.hash = "";
  return url;
}

function safeRequestId(response: Response): string | undefined {
  return response.headers.get("x-request-id") ?? response.headers.get("request-id") ?? undefined;
}

export class OpenAICompatibleProvider implements RefineProvider {
  constructor(private readonly config: OpenAICompatibleProviderConfig) {
    if (!config.apiKey || !config.baseUrl) throw new Error("AI_CONFIG_MISSING");
  }

  async refine(input: RefineInput): Promise<RefineOutput> {
    const form = new FormData();
    form.set("model", input.model);
    form.set("prompt", input.prompt);
    const tileBytes = await readFile(input.tilePath);
    form.append("image", new Blob([tileBytes], { type: mimeType(input.tilePath) }), basename(input.tilePath));
    if (input.fullReferencePath) {
      const referenceBytes = await readFile(input.fullReferencePath);
      form.append("image", new Blob([referenceBytes], { type: mimeType(input.fullReferencePath) }), basename(input.fullReferencePath));
    }
    let response: Response;
    input.beforeRequest?.();
    try {
      response = await fetch(editsEndpoint(this.config.baseUrl), {
        method: "POST",
        headers: { authorization: `Bearer ${this.config.apiKey}` },
        body: form,
        signal: input.signal
      });
    } catch (error) {
      if (input.signal.aborted) throw new ProviderError("AI_REQUEST_ABORTED", "The image request was cancelled");
      throw new ProviderError("AI_NETWORK_ERROR", "The image service could not be reached");
    }
    const requestId = safeRequestId(response);
    if (!response.ok) throw new ProviderError("AI_UPSTREAM_ERROR", `The image service returned HTTP ${response.status}`, response.status, requestId);
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new ProviderError("AI_RESPONSE_INVALID", "The image service returned invalid JSON", response.status, requestId);
    }
    const first = typeof payload === "object" && payload !== null && Array.isArray((payload as { data?: unknown }).data)
      ? (payload as { data: Array<{ b64_json?: unknown; url?: unknown }> }).data[0]
      : undefined;
    let bytes: Uint8Array;
    if (typeof first?.b64_json === "string") {
      bytes = Buffer.from(first.b64_json, "base64");
    } else if (typeof first?.url === "string") {
      let download: Response;
      try { download = await fetch(first.url, { signal: input.signal }); }
      catch { throw new ProviderError("AI_RESULT_DOWNLOAD_FAILED", "The generated image could not be downloaded", undefined, requestId); }
      if (!download.ok) throw new ProviderError("AI_RESULT_DOWNLOAD_FAILED", `The generated image returned HTTP ${download.status}`, download.status, requestId);
      bytes = new Uint8Array(await download.arrayBuffer());
    } else {
      throw new ProviderError("AI_RESPONSE_INVALID", "The image service response did not contain an image", response.status, requestId);
    }
    const output: RefineOutput = { bytes, mimeType: "image/png" };
    if (requestId) output.requestId = requestId;
    return output;
  }
}
