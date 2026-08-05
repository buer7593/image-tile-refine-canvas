import type { SplitManifest, SplitSpec } from "../shared/contracts.js";
import type { AiProviderId, PublicAiSettings, SaveProviderSettings } from "../shared/ai-settings.js";
import type { GraphDocument } from "./state/graph-store.js";

export type SourceRecord = { sourceId: string; fileName: string; width: number; height: number; previewUrl: string };
export type TaskRecord = { taskId: string; status: string };
export type ImportValidation = {
  matches: Array<string | { tileId: string; fileName?: string; entryName?: string }>;
  missing: string[];
  duplicates: string[];
  unexpected: string[];
  requiresManualMapping: boolean;
};
export type StitchArtifact = { artifactId: string; url: string; width: number; height: number };
export type RefineBatchRequest = {
  canvasId?: string;
  idempotencyKey?: string;
  taskId: string;
  provider: AiProviderId;
  model: string;
  prompt: string;
  wholeImageReference: boolean;
  confirmed: true;
};
export type JobEvent = {
  id?: string;
  batchId?: string;
  taskId?: string;
  status: string;
  progress?: number;
  tileId?: string;
  error?: string;
};

export class ApiError extends Error {
  readonly status: number;
  readonly details: unknown;
  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

export interface ApiClient {
  health(): Promise<{ ok: boolean; ai?: { configured: boolean; provider?: AiProviderId; model?: string } }>;
  loadAiSettings(): Promise<PublicAiSettings>;
  saveAiProvider(provider: AiProviderId, input: SaveProviderSettings): Promise<PublicAiSettings>;
  clearAiProvider(provider: AiProviderId): Promise<PublicAiSettings>;
  setActiveAiProvider(provider: AiProviderId | null): Promise<PublicAiSettings>;
  uploadSource(file: File): Promise<SourceRecord>;
  splitSource(sourceId: string, spec: SplitSpec): Promise<{ task: TaskRecord; manifest: SplitManifest }>;
  tileUrl(taskId: string, tileId: string): string;
  packageUrl(taskId: string): string;
  importPackage(taskId: string, file: File, mapping?: Record<string, string>): Promise<{ validation: ImportValidation }>;
  stitch(taskId: string, mode: "hard" | "feather", format: "png" | "jpeg" | "webp" | "tiff"): Promise<StitchArtifact>;
  createRefineBatch(request: RefineBatchRequest): Promise<{ batchId: string; status: string }>;
  retryRefineBatch(batchId: string, tileIds?: string[]): Promise<{ batchId: string; status: string }>;
  cancelRefineBatch(batchId: string): Promise<{ batchId: string; status: string }>;
  loadCanvas(canvasId: string): Promise<GraphDocument | null>;
  saveCanvas(canvasId: string, document: GraphDocument): Promise<{ saved: boolean }>;
  subscribeJobs(onEvent: (event: JobEvent) => void, onError?: (message: string) => void): () => void;
}

function errorMessage(payload: unknown, fallback: string) {
  if (payload && typeof payload === "object") {
    if ("message" in payload && typeof payload.message === "string") return payload.message;
    if ("error" in payload && typeof payload.error === "string") return payload.error;
  }
  return fallback;
}

export function createApiClient(baseUrl = "", fetcher: typeof fetch = fetch): ApiClient {
  const endpoint = (path: string) => `${baseUrl.replace(/\/$/, "")}${path}`;
  const requestJson = async <T>(path: string, init?: RequestInit): Promise<T> => {
    let response: Response;
    try {
      response = await fetcher(endpoint(path), init);
    } catch (error) {
      throw new ApiError(`无法连接本地服务：${error instanceof Error ? error.message : "网络错误"}`, 0, error);
    }
    const text = await response.text();
    let payload: unknown = null;
    if (text) {
      try { payload = JSON.parse(text); } catch { payload = text; }
    }
    if (!response.ok) throw new ApiError(errorMessage(payload, `请求失败 (${response.status})`), response.status, payload);
    return payload as T;
  };
  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });

  return {
    health: () => requestJson("/api/health"),
    loadAiSettings: () => requestJson("/api/settings/ai"),
    saveAiProvider: (provider, body) => requestJson(`/api/settings/ai/providers/${provider}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    }),
    clearAiProvider: (provider) => requestJson(`/api/settings/ai/providers/${provider}`, { method: "DELETE" }),
    setActiveAiProvider: (provider) => requestJson("/api/settings/ai/active", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider })
    }),
    async uploadSource(file) {
      const body = new FormData();
      body.append("file", file);
      const result = await requestJson<{ source: SourceRecord }>("/api/sources", { method: "POST", body });
      return result.source;
    },
    splitSource: (sourceId, spec) => requestJson("/api/splits", json({ sourceId, spec })),
    tileUrl: (taskId, tileId) => endpoint(`/api/tasks/${encodeURIComponent(taskId)}/tiles/${encodeURIComponent(tileId)}`),
    packageUrl: (taskId) => endpoint(`/api/tasks/${encodeURIComponent(taskId)}/package`),
    async importPackage(taskId, file, mapping) {
      const body = new FormData();
      body.append("package", file);
      if (mapping) body.append("mapping", JSON.stringify(mapping));
      return requestJson(`/api/tasks/${encodeURIComponent(taskId)}/import`, { method: "POST", body });
    },
    async stitch(taskId, mode, format) {
      const result = await requestJson<{ artifact: StitchArtifact }>(`/api/tasks/${encodeURIComponent(taskId)}/stitch`, json({ mode, format }));
      return result.artifact;
    },
    async createRefineBatch(body) {
      const result = await requestJson<{ batch: { batchId: string; created: boolean } }>("/api/refine-batches", json({
        canvasId: body.canvasId ?? "default",
        taskId: body.taskId,
        provider: body.provider,
        idempotencyKey: body.idempotencyKey ?? `${body.taskId}:${body.model}:${body.prompt}`,
        model: body.model,
        prompt: body.prompt,
        fullReference: body.wholeImageReference,
        confirmed: body.confirmed
      }));
      return { batchId: result.batch.batchId, status: result.batch.created ? "queued" : "existing" };
    },
    async retryRefineBatch(batchId, tileIds) {
      const result = await requestJson<{ batch: { batchId: string; retried: number } }>(`/api/refine-batches/${encodeURIComponent(batchId)}/retry`, json({ tileIds }));
      return { batchId: result.batch.batchId, status: result.batch.retried > 0 ? "queued" : "unchanged" };
    },
    async cancelRefineBatch(batchId) {
      const result = await requestJson<{ batch: { batchId: string; cancelled: number } }>(`/api/refine-batches/${encodeURIComponent(batchId)}/cancel`, { method: "POST" });
      return { batchId: result.batch.batchId, status: result.batch.cancelled > 0 ? "cancelled" : "unchanged" };
    },
    async loadCanvas(canvasId) {
      try {
        const result = await requestJson<{ canvas: { document: GraphDocument } }>(`/api/canvases/${encodeURIComponent(canvasId)}`);
        return result.canvas.document;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    async saveCanvas(canvasId, document) {
      await requestJson(`/api/canvases/${encodeURIComponent(canvasId)}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(document)
      });
      return { saved: true };
    },
    subscribeJobs(onEvent, onError) {
      let stopped = false;
      let eventSource: EventSource | null = null;
      let timer: number | null = null;
      const poll = async () => {
        if (stopped) return;
        try {
          const payload = await requestJson<JobEvent | JobEvent[]>("/api/jobs/events", { headers: { accept: "application/json" } });
          (Array.isArray(payload) ? payload : [payload]).forEach(onEvent);
        } catch (error) {
          onError?.(error instanceof Error ? error.message : "任务状态刷新失败");
        } finally {
          if (!stopped) timer = window.setTimeout(poll, 2000);
        }
      };
      if (typeof EventSource !== "undefined") {
        eventSource = new EventSource(endpoint("/api/jobs/events"));
        eventSource.onmessage = (event) => {
          try { onEvent(JSON.parse(event.data) as JobEvent); }
          catch { onError?.("收到无法解析的任务进度"); }
        };
        eventSource.onerror = () => {
          eventSource?.close();
          eventSource = null;
          void poll();
        };
      } else {
        void poll();
      }
      return () => {
        stopped = true;
        eventSource?.close();
        if (timer !== null) window.clearTimeout(timer);
      };
    }
  };
}

export function presentApiError(error: unknown) {
  return error instanceof Error ? error.message : "操作失败，请重试";
}
