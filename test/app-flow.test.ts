// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { SplitSpec } from "../src/shared/contracts.js";
import type { AiProviderId, PublicAiSettings, SaveProviderSettings } from "../src/shared/ai-settings.js";
import type {
  ApiClient,
  ImportValidation,
  RefineBatchRequest,
  SourceRecord,
  StitchArtifact
} from "../src/client/api.js";
import { mountImageRefineCanvas } from "../src/client/main.js";
import type { GraphDocument } from "../src/client/state/graph-store.js";

class MemoryApi implements ApiClient {
  readonly refinementRequests: RefineBatchRequest[] = [];
  readonly savedProviders: Array<{ provider: AiProviderId; input: SaveProviderSettings }> = [];
  readonly clearedProviders: AiProviderId[] = [];
  readonly activeProviders: Array<AiProviderId | null> = [];
  uploadCount = 0;
  importedFile: File | null = null;
  canvas: GraphDocument | null = null;
  validation: ImportValidation = {
    matches: ["r01c01"],
    missing: ["r01c02"],
    duplicates: [],
    unexpected: [],
    requiresManualMapping: true
  };
  aiSettings: PublicAiSettings = {
    activeProvider: "openai",
    providers: {
      openai: { configured: true, hasApiKey: true, baseUrl: "https://api.example.com", model: "平台模型 / Flux Detail" },
      gemini: { configured: false, hasApiKey: false, baseUrl: "", model: "" }
    }
  };

  async health() { return { ok: true }; }
  async loadAiSettings() { return this.aiSettings; }
  async saveAiProvider(provider: AiProviderId, input: SaveProviderSettings) {
    this.savedProviders.push({ provider, input });
    this.aiSettings = {
      ...this.aiSettings,
      providers: { ...this.aiSettings.providers, [provider]: { configured: true, hasApiKey: true, baseUrl: input.baseUrl, model: input.model } }
    };
    return this.aiSettings;
  }
  async clearAiProvider(provider: AiProviderId) {
    this.clearedProviders.push(provider);
    this.aiSettings = {
      activeProvider: this.aiSettings.activeProvider === provider ? null : this.aiSettings.activeProvider,
      providers: { ...this.aiSettings.providers, [provider]: { configured: false, hasApiKey: false, baseUrl: "", model: "" } }
    };
    return this.aiSettings;
  }
  async setActiveAiProvider(provider: AiProviderId | null) {
    this.activeProviders.push(provider);
    this.aiSettings = { ...this.aiSettings, activeProvider: provider };
    return this.aiSettings;
  }
  async uploadSource(file: File): Promise<SourceRecord> {
    this.uploadCount += 1;
    return { sourceId: "source-1", fileName: file.name, width: 1200, height: 800, previewUrl: "/preview/source-1" };
  }
  async splitSource(_sourceId: string, spec: SplitSpec) {
    return {
      task: { taskId: "task-1", status: "ready" },
      manifest: {
        schemaVersion: 1 as const,
        taskId: "task-1",
        source: { fileName: "scene.png", sha256: "0".repeat(64), width: 1200, height: 800, colorSpace: "srgb" },
        split: spec,
        tiles: [
          { tileId: "r01c01", row: 1, column: 1, core: { x: 0, y: 0, width: 600, height: 800 }, expanded: { x: 0, y: 0, width: 600, height: 800 }, fileName: "r01c01.png" },
          { tileId: "r01c02", row: 1, column: 2, core: { x: 600, y: 0, width: 600, height: 800 }, expanded: { x: 600, y: 0, width: 600, height: 800 }, fileName: "r01c02.png" }
        ],
        expectedScale: "auto" as const,
        createdAt: new Date(0).toISOString(),
        toolVersion: "test"
      }
    };
  }
  tileUrl(taskId: string, tileId: string) { return `/api/tasks/${taskId}/tiles/${tileId}`; }
  packageUrl(taskId: string) { return `/api/tasks/${taskId}/package`; }
  async importPackage(_taskId: string, file: File, mapping?: Record<string, string>) {
    this.importedFile = file;
    if (mapping?.["renamed.png"] === "r01c02") {
      this.validation = { matches: ["r01c01", "r01c02"], missing: [], duplicates: [], unexpected: [], requiresManualMapping: false };
    }
    return { validation: this.validation };
  }
  async stitch(): Promise<StitchArtifact> {
    return { artifactId: "artifact-1", url: "/api/artifacts/artifact-1", width: 1200, height: 800 };
  }
  async createRefineBatch(request: RefineBatchRequest) {
    this.refinementRequests.push(request);
    return { batchId: "batch-1", status: "queued" };
  }
  async retryRefineBatch() { return { batchId: "batch-1", status: "queued" }; }
  async cancelRefineBatch(_id: string) { return { batchId: "batch-1", status: "cancelled" }; }
  async loadCanvas() { return this.canvas; }
  async saveCanvas() { return { saved: true }; }
  subscribeJobs() { return () => undefined; }
}

describe("complete frontend state flow", () => {
  it("opens the AI settings panel and saves provider settings without creating a refine batch", async () => {
    const api = new MemoryApi();
    api.aiSettings = {
      activeProvider: "openai",
      providers: {
        openai: { configured: true, hasApiKey: true, baseUrl: "https://openai.example.com", model: "image-1" },
        gemini: { configured: false, hasApiKey: false, baseUrl: "https://generativelanguage.googleapis.com", model: "gemini-2.5-flash-image" }
      }
    };
    const host = document.createElement("div");
    const app = mountImageRefineCanvas(host, { api });

    host.querySelector<HTMLButtonElement>('[data-action="ai-settings"]')?.click();
    await Promise.resolve(); await Promise.resolve();
    expect(host.textContent).toContain("OpenAI 兼容");
    expect(host.textContent).toContain("Gemini");
    expect(host.textContent).not.toContain("stored-secret");
    const key = host.querySelector<HTMLInputElement>('[name="gemini-api-key"]');
    expect(key?.type).toBe("password");
    expect(key?.value).toBe("");
    const baseUrl = host.querySelector<HTMLInputElement>('[name="gemini-base-url"]');
    const model = host.querySelector<HTMLInputElement>('[name="gemini-model"]');
    if (!key || !baseUrl || !model) throw new Error("Gemini form is missing");
    key.value = "stored-secret";
    baseUrl.value = "https://gemini-proxy.example.com";
    model.value = "gemini-image";
    host.querySelector<HTMLButtonElement>('[data-save-provider="gemini"]')?.click();
    await Promise.resolve(); await Promise.resolve();

    expect(api.savedProviders).toEqual([{ provider: "gemini", input: { baseUrl: "https://gemini-proxy.example.com", model: "gemini-image", apiKey: "stored-secret" } }]);
    expect(api.refinementRequests).toHaveLength(0);
    expect(host.textContent).toContain("已安全保存");
    expect(key.value).toBe("");

    host.querySelector<HTMLButtonElement>('[data-activate-provider="gemini"]')?.click();
    await Promise.resolve(); await Promise.resolve();
    host.querySelector<HTMLButtonElement>('[data-action="disable-ai"]')?.click();
    await Promise.resolve(); await Promise.resolve();
    expect(api.activeProviders).toEqual(["gemini", null]);

    const close = host.querySelector<HTMLButtonElement>('[data-action="close-ai-settings"]');
    const currentKey = host.querySelector<HTMLInputElement>('[name="gemini-api-key"]');
    if (!currentKey) throw new Error("Gemini key input is missing");
    currentKey.value = "clear-on-close";
    close?.click();
    expect(currentKey.value).toBe("");
    expect(host.querySelector("[data-ai-settings-panel]")).toBeNull();
    app.unmount();
  });

  it("requires a second click before clearing an AI provider", async () => {
    const api = new MemoryApi();
    api.aiSettings.providers.openai = { configured: true, hasApiKey: true, baseUrl: "https://api.example.com", model: "image" };
    const host = document.createElement("div");
    const app = mountImageRefineCanvas(host, { api });
    host.querySelector<HTMLButtonElement>('[data-action="ai-settings"]')?.click();
    await Promise.resolve(); await Promise.resolve();
    const clear = host.querySelector<HTMLButtonElement>('[data-clear-provider="openai"]');
    clear?.click();
    expect(api.clearedProviders).toHaveLength(0);
    expect(clear?.textContent).toContain("再次点击确认清除");
    clear?.click();
    await Promise.resolve(); await Promise.resolve();
    expect(api.clearedProviders).toEqual(["openai"]);
    app.unmount();
  });

  it("keeps source previews inside the node without re-importing an internal image drag", async () => {
    const api = new MemoryApi();
    const host = document.createElement("div");
    const app = mountImageRefineCanvas(host, { api });
    await app.addSource(new File(["image"], "scene.png", { type: "image/png" }));

    const image = host.querySelector<HTMLImageElement>('[data-node-type="source-image"] .source-preview img');
    expect(image).not.toBeNull();
    expect(image?.draggable).toBe(false);

    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", {
      value: { files: [new File(["preview"], "preview.png", { type: "image/png" })] }
    });
    image?.dispatchEvent(drop);
    await Promise.resolve();

    expect(api.uploadCount).toBe(1);
    expect(app.store.getState().nodes.filter((node) => node.type === "source-image")).toHaveLength(1);
    app.unmount();
  });

  it("opens a usable split inspector with the full source preview", async () => {
    const api = new MemoryApi();
    const host = document.createElement("div");
    const app = mountImageRefineCanvas(host, { api });
    await app.addSource(new File(["image"], "scene.png", { type: "image/png" }));

    host.querySelector<HTMLButtonElement>('[data-action="edit-split"]')?.click();

    const inspector = host.querySelector<HTMLElement>("[data-inspector]");
    expect(inspector?.classList.contains("open")).toBe(true);
    expect(inspector?.textContent).toContain("分割设置");
    expect(inspector?.textContent).toContain("左右 2 块");
    expect(inspector?.querySelector<HTMLImageElement>(".split-preview img")?.src).toContain("/preview/source-1");
    app.unmount();
  });

  it("keeps node controls mounted between a real pointer down and click", async () => {
    const api = new MemoryApi();
    const host = document.createElement("div");
    const app = mountImageRefineCanvas(host, { api });
    await app.addSource(new File(["image"], "scene.png", { type: "image/png" }));

    const button = host.querySelector<HTMLButtonElement>('[data-action="edit-split"]');
    expect(button).not.toBeNull();
    button?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));

    expect(host.contains(button)).toBe(true);
    button?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
    button?.click();
    expect(host.querySelector("[data-inspector]")?.textContent).toContain("分割设置");
    app.unmount();
  });

  it("shows real tile previews and exposes the package export on the tile set", async () => {
    const api = new MemoryApi();
    const host = document.createElement("div");
    const app = mountImageRefineCanvas(host, { api });
    const source = await app.addSource(new File(["image"], "scene.png", { type: "image/png" }));

    await app.splitSource(source.id, {
      mode: "grid", rows: 1, columns: 2, verticalLines: [0.5], horizontalLines: [], overlap: { unit: "pixels", value: 0 }
    });

    const previews = [...host.querySelectorAll<HTMLImageElement>('[data-node-type="tile-set"] .tile-grid img')];
    expect(previews).toHaveLength(2);
    expect(previews.map((image) => image.getAttribute("src"))).toEqual([
      "/api/tasks/task-1/tiles/r01c01",
      "/api/tasks/task-1/tiles/r01c02"
    ]);
    expect(previews.every((image) => image.draggable === false)).toBe(true);
    const exportLink = host.querySelector<HTMLAnchorElement>('[data-node-type="tile-set"] [data-export-tiles]');
    expect(exportLink?.textContent).toContain("导出分块 ZIP");
    expect(exportLink?.getAttribute("href")).toBe("/api/tasks/task-1/package");
    app.unmount();
  });

  it("hydrates preview and export links when loading a tile set saved by an older version", async () => {
    const api = new MemoryApi();
    const split = await api.splitSource("source-1", {
      mode: "grid", rows: 1, columns: 2, verticalLines: [0.5], horizontalLines: [], overlap: { unit: "pixels", value: 0 }
    });
    api.canvas = {
      schemaVersion: 1,
      nodes: [{
        id: "legacy-tiles", type: "tile-set", x: 100, y: 100,
        data: { taskId: "task-1", manifest: split.manifest, tileCount: 2, completeCount: 2, overlapLabel: "0px 重叠" }
      }],
      edges: [],
      viewport: { x: 0, y: 0, scale: 1 }
    };
    const host = document.createElement("div");
    const app = mountImageRefineCanvas(host, { api });
    await Promise.resolve();
    await Promise.resolve();

    expect(host.querySelectorAll('[data-node-type="tile-set"] .tile-grid img')).toHaveLength(2);
    expect(host.querySelector<HTMLAnchorElement>('[data-export-tiles]')?.getAttribute("href")).toBe("/api/tasks/task-1/package");
    app.unmount();
  });

  it("toggles one external roundtrip node instead of stacking duplicates", async () => {
    const api = new MemoryApi();
    const host = document.createElement("div");
    const app = mountImageRefineCanvas(host, { api });
    const source = await app.addSource(new File(["image"], "scene.png"));
    await app.splitSource(source.id, {
      mode: "grid", rows: 1, columns: 2, verticalLines: [0.5], horizontalLines: [], overlap: { unit: "pixels", value: 0 }
    });

    host.querySelector<HTMLButtonElement>('[data-action="add-external"]')?.click();
    expect(app.store.getState().nodes.filter((node) => node.type === "external-roundtrip")).toHaveLength(1);
    expect(host.querySelector('[data-action="add-external"]')?.textContent).toBe("取消外部处理");

    host.querySelector<HTMLButtonElement>('[data-action="add-external"]')?.click();
    expect(app.store.getState().nodes.filter((node) => node.type === "external-roundtrip")).toHaveLength(0);
    expect(host.querySelector('[data-action="add-external"]')?.textContent).toBe("外部处理");
    app.unmount();
  });

  it("forwards cancellation when the AI node is removed before the batch id arrives", async () => {
    const api = new MemoryApi();
    const host = document.createElement("div");
    const app = mountImageRefineCanvas(host, { api });
    const source = await app.addSource(new File(["image"], "image.png"));
    const tiles = await app.splitSource(source.id, {
      mode: "grid", rows: 1, columns: 2, verticalLines: [0.5], horizontalLines: [], overlap: { unit: "pixels", value: 0 }
    });
    const ai = app.addAiRefine(tiles.id, { model: "mock", prompt: "detail", wholeImageReference: true });
    const sent: string[] = [];
    api.cancelRefineBatch = async (id: string) => {
      sent.push(id);
      return { batchId: id, status: "cancelled" };
    };
    const pending = app.confirmAiRefine(ai.id);
    host.querySelector<HTMLButtonElement>('[data-action="add-ai"]')!.click();
    await pending;
    expect(sent).toEqual(["batch-1"]);
    expect(app.store.getState().nodes.some(node => node.id === ai.id)).toBe(false);
    app.unmount();
  });

  it("toggles one AI node instead of stacking duplicates", async () => {
    const api = new MemoryApi();
    const host = document.createElement("div");
    const app = mountImageRefineCanvas(host, { api });
    const source = await app.addSource(new File(["image"], "scene.png"));
    await app.splitSource(source.id, {
      mode: "grid", rows: 1, columns: 2, verticalLines: [0.5], horizontalLines: [], overlap: { unit: "pixels", value: 0 }
    });

    host.querySelector<HTMLButtonElement>('[data-action="add-ai"]')?.click();
    expect(app.store.getState().nodes.filter((node) => node.type === "ai-refine")).toHaveLength(1);
    expect(host.querySelector('[data-action="add-ai"]')?.textContent).toBe("取消平台 AI");

    host.querySelector<HTMLButtonElement>('[data-action="add-ai"]')?.click();
    expect(app.store.getState().nodes.filter((node) => node.type === "ai-refine")).toHaveLength(0);
    expect(host.querySelector('[data-action="add-ai"]')?.textContent).toBe("平台 AI");
    app.unmount();
  });

  it("snapshots the configured Gemini provider and model onto a new AI node", async () => {
    const api = new MemoryApi();
    api.aiSettings = {
      activeProvider: "gemini",
      providers: {
        openai: { configured: false, hasApiKey: false, baseUrl: "", model: "" },
        gemini: { configured: true, hasApiKey: true, baseUrl: "https://generativelanguage.googleapis.com", model: "gemini-2.5-flash-image" }
      }
    };
    const host = document.createElement("div");
    const app = mountImageRefineCanvas(host, { api });
    await Promise.resolve(); await Promise.resolve();
    const source = await app.addSource(new File(["image"], "scene.png"));
    await app.splitSource(source.id, {
      mode: "grid", rows: 1, columns: 2, verticalLines: [0.5], horizontalLines: [], overlap: { unit: "pixels", value: 0 }
    });
    host.querySelector<HTMLButtonElement>('[data-action="add-ai"]')?.click();

    const node = host.querySelector<HTMLElement>('[data-node-type="ai-refine"]');
    expect(node?.textContent).toContain("Gemini");
    expect(node?.textContent).toContain("gemini-2.5-flash-image");
    expect(node?.querySelector<HTMLButtonElement>('[data-action="confirm"]')?.disabled).toBe(false);
    node?.querySelector<HTMLButtonElement>('[data-action="confirm"]')?.click();
    await Promise.resolve(); await Promise.resolve();
    expect(api.refinementRequests[0]).toMatchObject({ provider: "gemini", model: "gemini-2.5-flash-image" });
    app.unmount();
  });

  it("keeps an unconfigured AI node explanatory and blocks batch creation", async () => {
    const api = new MemoryApi();
    api.aiSettings = {
      activeProvider: null,
      providers: {
        openai: { configured: false, hasApiKey: false, baseUrl: "", model: "" },
        gemini: { configured: false, hasApiKey: false, baseUrl: "", model: "" }
      }
    };
    const host = document.createElement("div");
    const app = mountImageRefineCanvas(host, { api });
    await Promise.resolve(); await Promise.resolve();
    const source = await app.addSource(new File(["image"], "scene.png"));
    await app.splitSource(source.id, {
      mode: "grid", rows: 1, columns: 2, verticalLines: [0.5], horizontalLines: [], overlap: { unit: "pixels", value: 0 }
    });
    host.querySelector<HTMLButtonElement>('[data-action="add-ai"]')?.click();

    const node = host.querySelector<HTMLElement>('[data-node-type="ai-refine"]');
    expect(node?.textContent).toContain("请先配置 AI 接口");
    const confirm = node?.querySelector<HTMLButtonElement>('[data-action="confirm"]');
    expect(confirm?.disabled).toBe(true);
    confirm?.click();
    await Promise.resolve();
    expect(api.refinementRequests).toHaveLength(0);
    app.unmount();
  });

  it("uploads, splits, keeps tiles collected, imports with manual mapping and unlocks stitch", async () => {
    const api = new MemoryApi();
    const host = document.createElement("div");
    const app = mountImageRefineCanvas(host, { api, canvasId: "test" });

    const source = await app.addSource(new File(["image"], "scene.png", { type: "image/png" }));
    const tileSet = await app.splitSource(source.id, {
      mode: "grid", rows: 1, columns: 2, verticalLines: [0.5], horizontalLines: [], overlap: { unit: "pixels", value: 16 }
    });

    expect(app.store.getState().nodes.map((node) => node.type)).toEqual(["source-image", "tile-set"]);
    expect(tileSet.data.tileCount).toBe(2);

    const external = app.addExternalRoundtrip(tileSet.id);
    await app.importRoundtrip(external.id, new File(["zip"], "results.zip", { type: "application/zip" }));
    expect(app.canStitch(external.id)).toBe(false);
    expect(host.textContent).toContain("缺失 1");

    await app.importRoundtrip(external.id, new File(["zip"], "results.zip"), { "renamed.png": "r01c02" });
    expect(app.canStitch(external.id)).toBe(true);
    const output = await app.stitch(external.id, "feather", "png");
    expect(output.data.url).toBe("/api/artifacts/artifact-1");
    app.unmount();
  });

  it("shows platform AI settings without exposing an API-key field", async () => {
    const api = new MemoryApi();
    const host = document.createElement("div");
    const app = mountImageRefineCanvas(host, { api });
    const source = await app.addSource(new File(["image"], "scene.png"));
    const tiles = await app.splitSource(source.id, {
      mode: "grid", rows: 1, columns: 2, verticalLines: [0.5], horizontalLines: [], overlap: { unit: "percent", value: 10 }
    });
    const ai = app.addAiRefine(tiles.id, { model: "平台模型 / Flux Detail", prompt: "保持整体风格", wholeImageReference: true });
    await app.confirmAiRefine(ai.id);

    expect(host.textContent).toContain("预计调用 2 次");
    expect(host.textContent).toContain("平台模型 / Flux Detail");
    expect(host.querySelector('[name*="key" i]')).toBeNull();
    expect(api.refinementRequests[0]).toEqual({
      canvasId: "default",
      idempotencyKey: ai.id,
      taskId: "task-1",
      provider: "openai",
      model: "平台模型 / Flux Detail",
      prompt: "保持整体风格",
      wholeImageReference: true,
      confirmed: true
    });
    expect(JSON.stringify(api.refinementRequests[0])).not.toMatch(/api.?key/i);
    app.unmount();
  });

  it("packs a dropped result folder into the single package upload field", async () => {
    const api = new MemoryApi();
    const host = document.createElement("div");
    const app = mountImageRefineCanvas(host, { api });
    const source = await app.addSource(new File(["image"], "scene.png"));
    const tiles = await app.splitSource(source.id, {
      mode: "grid", rows: 1, columns: 2, verticalLines: [0.5], horizontalLines: [], overlap: { unit: "pixels", value: 0 }
    });
    const external = app.addExternalRoundtrip(tiles.id);

    await app.importRoundtripFiles(external.id, [new File(["a"], "r01c01.png"), new File(["b"], "r01c02.png")]);

    expect(api.importedFile).toMatchObject({ name: "results-folder.zip", type: "application/zip" });
    expect(api.importedFile?.size).toBeGreaterThan(10);
    app.unmount();
  });
});
