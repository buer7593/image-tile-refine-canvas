// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { SplitSpec } from "../src/shared/contracts.js";
import type {
  ApiClient,
  ImportValidation,
  RefineBatchRequest,
  SourceRecord,
  StitchArtifact
} from "../src/client/api.js";
import { mountImageRefineCanvas } from "../src/client/main.js";

class MemoryApi implements ApiClient {
  readonly refinementRequests: RefineBatchRequest[] = [];
  uploadCount = 0;
  importedFile: File | null = null;
  validation: ImportValidation = {
    matches: ["r01c01"],
    missing: ["r01c02"],
    duplicates: [],
    unexpected: [],
    requiresManualMapping: true
  };

  async health() { return { ok: true }; }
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
  async cancelRefineBatch() { return { batchId: "batch-1", status: "cancelled" }; }
  async loadCanvas() { return null; }
  async saveCanvas() { return { saved: true }; }
  subscribeJobs() { return () => undefined; }
}

describe("complete frontend state flow", () => {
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
