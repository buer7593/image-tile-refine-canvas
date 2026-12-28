import type { SplitManifest, SplitSpec } from "../shared/contracts.js";
import type { AiProviderId, PublicAiSettings } from "../shared/ai-settings.js";
import { zipSync } from "fflate";
import {
  createApiClient,
  presentApiError,
  type ApiClient,
  type ImportValidation,
  type JobEvent,
  type SourceRecord
} from "./api.js";
import { mountCanvasController } from "./canvas/canvas-controller.js";
import { InspectorPanel } from "./panels/inspector.js";
import { mountAiSettingsPanel, type MountedAiSettingsPanel } from "./panels/ai-settings-panel.js";
import { TaskPanel } from "./panels/task-panel.js";
import {
  createGraphStore,
  restoreGraphDocument,
  serializeGraphDocument,
  type GraphDocument,
  type GraphNode,
  type GraphStore
} from "./state/graph-store.js";
import "./styles.css";

type SourceNodeData = Record<string, unknown> & SourceRecord;
type TileSetNodeData = Record<string, unknown> & {
  taskId: string;
  manifest: SplitManifest;
  packageUrl: string;
  tilePreviews: Array<{ tileId: string; fileName: string; url: string }>;
  tileCount: number;
  completeCount: number;
  overlapLabel: string;
};
type ExternalNodeData = Record<string, unknown> & ImportValidation & { taskId: string; packageUrl: string; ready: boolean };
type AiNodeData = Record<string, unknown> & {
  taskId: string;
  provider: AiProviderId | null;
  providerLabel: string;
  configured: boolean;
  model: string;
  prompt: string;
  wholeImageReference: boolean;
  expectedCalls: number;
  status: string;
  batchId?: string;
};
type OutputNodeData = Record<string, unknown> & {
  taskId: string;
  sourceNodeId: string;
  url: string;
  artifactId: string;
  width: number;
  height: number;
};

export type MountedImageRefineCanvas = {
  store: GraphStore;
  addSource(file: File): Promise<GraphNode<SourceNodeData>>;
  splitSource(sourceNodeId: string, spec: SplitSpec): Promise<GraphNode<TileSetNodeData>>;
  addExternalRoundtrip(tileSetNodeId: string): GraphNode<ExternalNodeData>;
  importRoundtrip(nodeId: string, file: File, mapping?: Record<string, string>): Promise<ImportValidation>;
  importRoundtripFiles(nodeId: string, files: File[]): Promise<ImportValidation>;
  canStitch(nodeId: string): boolean;
  stitch(nodeId: string, mode: "hard" | "feather", format: "png" | "jpeg" | "webp" | "tiff"): Promise<GraphNode<OutputNodeData>>;
  addAiRefine(tileSetNodeId: string, settings: { model: string; prompt: string; wholeImageReference: boolean }): GraphNode<AiNodeData>;
  confirmAiRefine(nodeId: string): Promise<void>;
  save(): Promise<void>;
  unmount(): void;
};

export function mountImageRefineCanvas(host: HTMLElement, options: {
  api?: ApiClient;
  canvasId?: string;
} = {}): MountedImageRefineCanvas {
  const api = options.api ?? createApiClient();
  const canvasId = options.canvasId ?? "default";
  const store = createGraphStore();
  let sequence = 0;
  const id = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++sequence}`;
  const importFiles = new Map<string, File>();
  const tileLinks = (taskId: string, manifest: SplitManifest) => ({
    packageUrl: api.packageUrl(taskId),
    tilePreviews: manifest.tiles.map((tile) => ({ tileId: tile.tileId, fileName: tile.fileName, url: api.tileUrl(taskId, tile.tileId) }))
  });
  const hydrateTileLinks = (document: GraphDocument): GraphDocument => ({
    ...document,
    nodes: document.nodes.map((node) => {
      if (node.type !== "tile-set" || typeof node.data.taskId !== "string" || !node.data.manifest || typeof node.data.manifest !== "object" || !("tiles" in node.data.manifest) || !Array.isArray(node.data.manifest.tiles)) return node;
      const manifest = node.data.manifest as SplitManifest;
      return { ...node, data: { ...node.data, ...tileLinks(node.data.taskId, manifest) } };
    })
  });

  host.classList.add("image-refine-host");
  host.innerHTML = `
    <main class="image-refine-app">
      <header class="topbar">
        <div class="brand-mark"><span>IR</span></div><div class="brand-copy"><strong>图片分块 AI 细化</strong><small>INFINITE CANVAS · LOCAL WORKSPACE</small></div>
        <div class="top-status"><span class="status-light"></span><span data-health>正在连接本地服务</span></div>
        <div class="top-actions"><button data-action="ai-settings">AI 接口设置</button><button data-action="fit">适应画布</button><button data-action="save" class="primary">保存画布</button></div>
      </header>
      <aside class="toolbar" aria-label="画布工具">
        <label class="tool-button active" title="导入源图片"><span>＋</span><small>导入</small><input data-source-input type="file" accept="image/png,image/jpeg,image/webp,image/vnd.adobe.photoshop"></label>
        <button class="tool-button" data-tool="select"><span>↖</span><small>选择</small></button>
        <button class="tool-button" data-tool="pan"><span>✥</span><small>平移</small></button>
        <div class="toolbar-divider"></div>
        <button class="tool-button" data-action="undo"><span>↶</span><small>撤销</small></button>
        <button class="tool-button" data-action="redo"><span>↷</span><small>重做</small></button>
      </aside>
      <section class="canvas-pane" aria-label="无限画布"><div class="canvas-drop-hint">拖入图片开始 · 滚轮缩放 · 空格/中键平移</div><div data-canvas></div></section>
      <aside class="inspector" data-inspector></aside>
      <footer class="task-dock" data-tasks></footer>
    </main>`;
  const canvasHost = host.querySelector<HTMLElement>("[data-canvas]");
  const inspectorHost = host.querySelector<HTMLElement>("[data-inspector]");
  const taskHost = host.querySelector<HTMLElement>("[data-tasks]");
  if (!canvasHost || !inspectorHost || !taskHost) throw new Error("前端挂载容器不完整");

  const findNode = <TData extends Record<string, unknown>>(nodeId: string, type?: GraphNode["type"]): GraphNode<TData> => {
    const node = store.getState().nodes.find((item) => item.id === nodeId && (!type || item.type === type));
    if (!node) throw new Error(`找不到节点 ${nodeId}`);
    return node as GraphNode<TData>;
  };
  const taskPanel = new TaskPanel(taskHost, {
    retry: (event) => { if (event.batchId) void retryBatch(event.batchId, event.tileId ? [event.tileId] : undefined); },
    cancel: (event) => { if (event.batchId) void cancelBatch(event.batchId); }
  });
  const inspector = new InspectorPanel(inspectorHost, store);
  const stopInspector = inspector.followSelection();
  const showError = (error: unknown) => taskPanel.setError(presentApiError(error));
  let aiSettings: PublicAiSettings = {
    activeProvider: null,
    providers: {
      openai: { configured: false, hasApiKey: false, baseUrl: "", model: "" },
      gemini: { configured: false, hasApiKey: false, baseUrl: "", model: "" }
    }
  };
  const refreshAiSettings = async () => {
    aiSettings = await api.loadAiSettings();
    return aiSettings;
  };
  let aiSettingsPanel: MountedAiSettingsPanel | null = null;
  const openAiSettings = async () => {
    try {
      const state = await refreshAiSettings();
      aiSettingsPanel?.unmount();
      aiSettingsPanel = mountAiSettingsPanel(host, {
        state,
        save: async (provider, input) => (aiSettings = await api.saveAiProvider(provider, input)),
        clear: async (provider) => (aiSettings = await api.clearAiProvider(provider)),
        setActive: async (provider) => (aiSettings = await api.setActiveAiProvider(provider)),
        onError: showError,
        onClose: () => { aiSettingsPanel = null; }
      });
    } catch (error) { showError(error); }
  };
  const connectedChildren = (nodeId: string, type: GraphNode["type"]): GraphNode[] => {
    const state = store.getState();
    const childIds = new Set(state.edges.filter((edge) => edge.from.nodeId === nodeId).map((edge) => edge.to.nodeId));
    return state.nodes.filter((node) => childIds.has(node.id) && node.type === type);
  };
  const branchNodeIds = (rootIds: string[]): string[] => {
    const edges = store.getState().edges;
    const found = new Set(rootIds);
    const pending = [...rootIds];
    while (pending.length > 0) {
      const current = pending.shift();
      if (!current) continue;
      for (const edge of edges) {
        if (edge.from.nodeId !== current || found.has(edge.to.nodeId)) continue;
        found.add(edge.to.nodeId);
        pending.push(edge.to.nodeId);
      }
    }
    return [...found];
  };
  const setTileToggle = (tileSetNodeId: string, key: "aiActive" | "externalActive", active: boolean) => {
    const tiles = findNode<TileSetNodeData>(tileSetNodeId, "tile-set");
    store.updateNode(tileSetNodeId, { data: { ...tiles.data, [key]: active } });
  };

  const addSource = async (file: File) => {
    try {
      const source = await api.uploadSource(file);
      const node: GraphNode<SourceNodeData> = { id: id("source"), type: "source-image", x: 80 + sequence * 12, y: 100 + sequence * 12, data: { ...source } };
      store.addNode(node);
      store.select([node.id]);
      return node;
    } catch (error) { showError(error); throw error; }
  };

  const splitSource = async (sourceNodeId: string, spec: SplitSpec) => {
    const source = findNode<SourceNodeData>(sourceNodeId, "source-image");
    try {
      const result = await api.splitSource(source.data.sourceId, spec);
      const overlapLabel = `${spec.overlap.value}${spec.overlap.unit === "percent" ? "%" : "px"} 重叠`;
      const node: GraphNode<TileSetNodeData> = {
        id: id("tiles"), type: "tile-set", x: source.x + 390, y: source.y,
        data: {
          taskId: result.task.taskId,
          manifest: result.manifest,
          ...tileLinks(result.task.taskId, result.manifest),
          tileCount: result.manifest.tiles.length,
          completeCount: result.manifest.tiles.length,
          overlapLabel,
          status: result.task.status
        }
      };
      store.addNode(node);
      store.connect(source.id, "image", node.id, "source");
      store.select([node.id]);
      return node;
    } catch (error) { showError(error); throw error; }
  };

  const addExternalRoundtrip = (tileSetNodeId: string) => {
    const tiles = findNode<TileSetNodeData>(tileSetNodeId, "tile-set");
    const existing = connectedChildren(tileSetNodeId, "external-roundtrip")[0] as GraphNode<ExternalNodeData> | undefined;
    if (existing) {
      setTileToggle(tileSetNodeId, "externalActive", true);
      store.select([existing.id]);
      return existing;
    }
    const node: GraphNode<ExternalNodeData> = {
      id: id("external"), type: "external-roundtrip", x: tiles.x + 390, y: tiles.y + 80,
      data: { taskId: tiles.data.taskId, packageUrl: api.packageUrl(tiles.data.taskId), matches: [], missing: tiles.data.manifest.tiles.map((tile) => tile.tileId), duplicates: [], unexpected: [], requiresManualMapping: true, ready: false }
    };
    store.addNode(node);
    store.connect(tiles.id, "tiles", node.id, "tiles");
    setTileToggle(tileSetNodeId, "externalActive", true);
    store.select([node.id]);
    return node;
  };

  const importRoundtrip = async (nodeId: string, file: File, mapping?: Record<string, string>) => {
    const node = findNode<ExternalNodeData>(nodeId, "external-roundtrip");
    importFiles.set(nodeId, file);
    try {
      const result = await api.importPackage(node.data.taskId, file, mapping);
      const validation = result.validation;
      const ready = !validation.requiresManualMapping && validation.missing.length === 0 && validation.duplicates.length === 0;
      store.updateNode(nodeId, { data: { ...node.data, ...validation, ready } });
      return validation;
    } catch (error) { showError(error); throw error; }
  };

  const importRoundtripFiles = async (nodeId: string, files: File[]) => {
    if (files.length === 0) throw new Error("结果文件夹为空");
    const entries: Record<string, Uint8Array> = {};
    for (const file of files) entries[file.webkitRelativePath || file.name] = new Uint8Array(await file.arrayBuffer());
    const zipped = zipSync(entries);
    const bytes = new Uint8Array(zipped.byteLength);
    bytes.set(zipped);
    return importRoundtrip(nodeId, new File([bytes.buffer], "results-folder.zip", { type: "application/zip" }));
  };

  const canStitch = (nodeId: string) => Boolean(findNode<ExternalNodeData>(nodeId, "external-roundtrip").data.ready);

  const stitch = async (nodeId: string, mode: "hard" | "feather", format: "png" | "jpeg" | "webp" | "tiff") => {
    const source = findNode<ExternalNodeData>(nodeId, "external-roundtrip");
    if (!source.data.ready) throw new Error("结果尚未齐全，不能拼接");
    try {
      const artifact = await api.stitch(source.data.taskId, mode, format);
      const node: GraphNode<OutputNodeData> = {
        id: id("output"), type: "stitch-output", x: source.x + 390, y: source.y,
        data: { taskId: source.data.taskId, sourceNodeId: source.id, ...artifact, status: "已完成", mode, format }
      };
      store.addNode(node);
      store.connect(source.id, "refined", node.id, "tiles");
      store.select([node.id]);
      return node;
    } catch (error) { showError(error); throw error; }
  };

  const addAiRefine = (tileSetNodeId: string, settings: { model: string; prompt: string; wholeImageReference: boolean }) => {
    const tiles = findNode<TileSetNodeData>(tileSetNodeId, "tile-set");
    const existing = connectedChildren(tileSetNodeId, "ai-refine")[0] as GraphNode<AiNodeData> | undefined;
    if (existing) {
      setTileToggle(tileSetNodeId, "aiActive", true);
      store.select([existing.id]);
      return existing;
    }
    const provider = aiSettings.activeProvider;
    const providerSettings = provider ? aiSettings.providers[provider] : null;
    const configured = Boolean(provider && providerSettings?.configured);
    const providerLabel = provider === "gemini" ? "Gemini" : provider === "openai" ? "OpenAI 兼容" : "未配置";
    const node: GraphNode<AiNodeData> = {
      id: id("ai"), type: "ai-refine", x: tiles.x + 390, y: tiles.y - 120,
      data: {
        taskId: tiles.data.taskId,
        ...settings,
        provider,
        providerLabel,
        configured,
        model: configured && providerSettings ? providerSettings.model : settings.model,
        expectedCalls: tiles.data.tileCount,
        status: configured ? "等待明确确认" : "请先配置 AI 接口"
      }
    };
    store.addNode(node);
    store.connect(tiles.id, "tiles", node.id, "tiles");
    setTileToggle(tileSetNodeId, "aiActive", true);
    store.select([node.id]);
    return node;
  };

  const starting = new Map<string, { cancelled: boolean }>();
  function cancelAi(node: GraphNode<AiNodeData>) {
    const request = starting.get(node.id);
    if (request) request.cancelled = true;
    else if (node.data.batchId) void cancelBatch(node.data.batchId);
  }

  const confirmAiRefine = async (nodeId: string) => {
    const node = findNode<AiNodeData>(nodeId, "ai-refine");
    if (!node.data.configured || !node.data.provider) throw new Error("请先配置 AI 接口");
    if (starting.has(nodeId)) return;
    const request = { cancelled: false };
    starting.set(nodeId, request);
    try {
      const result = await api.createRefineBatch({
        canvasId,
        idempotencyKey: node.id,
        taskId: node.data.taskId,
        provider: node.data.provider,
        model: node.data.model,
        prompt: node.data.prompt,
        wholeImageReference: node.data.wholeImageReference,
        confirmed: true
      });
      if (!store.getState().nodes.some(item => item.id === nodeId)) {
        await cancelBatch(result.batchId);
        return;
      }
      store.updateNode(nodeId, { data: { ...node.data, batchId: result.batchId, status: result.status } });
      if (request.cancelled) {
        await cancelBatch(result.batchId);
        return;
      }
      taskPanel.update({ batchId: result.batchId, taskId: node.data.taskId, status: result.status, progress: 0 });
    } catch (error) { showError(error); throw error; }
    finally { starting.delete(nodeId); }
  };

  async function retryBatch(batchId: string, tileIds?: string[]) {
    try { taskPanel.update(await api.retryRefineBatch(batchId, tileIds)); }
    catch (error) { showError(error); }
  }
  async function cancelBatch(batchId: string) {
    try { taskPanel.update(await api.cancelRefineBatch(batchId)); }
    catch (error) { showError(error); }
  }

  const toggleExternalRoundtrip = (tileSetNodeId: string) => {
    const existing = connectedChildren(tileSetNodeId, "external-roundtrip") as GraphNode<ExternalNodeData>[];
    if (existing.length === 0) return addExternalRoundtrip(tileSetNodeId);
    existing.forEach((node) => importFiles.delete(node.id));
    store.removeNodes(branchNodeIds(existing.map((node) => node.id)));
    setTileToggle(tileSetNodeId, "externalActive", false);
    store.select([tileSetNodeId]);
    return null;
  };

  const toggleAiRefine = (tileSetNodeId: string) => {
    const existing = connectedChildren(tileSetNodeId, "ai-refine") as GraphNode<AiNodeData>[];
    if (existing.length === 0) {
      const active = aiSettings.activeProvider;
      const model = active ? aiSettings.providers[active].model : "未配置模型";
      return addAiRefine(tileSetNodeId, { model, prompt: "", wholeImageReference: true });
    }
    existing.forEach(cancelAi);
    store.removeNodes(branchNodeIds(existing.map((node) => node.id)));
    setTileToggle(tileSetNodeId, "aiActive", false);
    store.select([tileSetNodeId]);
    return null;
  };

  const save = async () => {
    const document = restoreGraphDocument(serializeGraphDocument(store.getState()));
    try {
      await api.saveCanvas(canvasId, document);
      const status = host.querySelector<HTMLElement>("[data-health]");
      if (status) status.textContent = "画布已保存";
    } catch (error) { showError(error); throw error; }
  };

  const handleNodeAction = (action: string, nodeId: string, payload?: unknown) => {
    try {
      if (action === "edit-split") {
        const source = findNode<SourceNodeData>(nodeId, "source-image");
        inspector.showSplit(source, async (spec) => { await splitSource(nodeId, spec); });
      } else if (action === "add-ai") toggleAiRefine(nodeId);
      else if (action === "add-external") toggleExternalRoundtrip(nodeId);
      else if (action === "import-roundtrip" && payload && typeof payload === "object" && "file" in payload && payload.file instanceof File) void importRoundtrip(nodeId, payload.file);
      else if (action === "import-roundtrip" && payload && typeof payload === "object" && "files" in payload && Array.isArray(payload.files)) {
        void importRoundtripFiles(nodeId, payload.files.filter((file): file is File => file instanceof File)).catch(showError);
      }
      else if (action === "apply-mapping" && payload && typeof payload === "object") {
        const file = importFiles.get(nodeId);
        if (!file) throw new Error("请先拖入结果文件夹或 ZIP");
        void importRoundtrip(nodeId, file, payload as Record<string, string>);
      } else if (action === "open-stitch") void stitch(nodeId, "feather", "png");
      else if (action === "confirm-ai") {
        const node = findNode<AiNodeData>(nodeId, "ai-refine");
        const edit = payload as { prompt?: string; wholeImageReference?: boolean } | undefined;
        store.updateNode(nodeId, { data: { ...node.data, prompt: edit?.prompt ?? node.data.prompt, wholeImageReference: edit?.wholeImageReference ?? node.data.wholeImageReference } });
        void confirmAiRefine(nodeId);
      } else if (action === "retry-ai") {
        const node = findNode<AiNodeData>(nodeId, "ai-refine");
        if (node.data.batchId) void retryBatch(node.data.batchId);
      } else if (action === "cancel-ai") {
        const node = findNode<AiNodeData>(nodeId, "ai-refine");
        cancelAi(node);
      } else if (action === "run-stitch" && payload && typeof payload === "object") {
        const node = findNode<OutputNodeData>(nodeId, "stitch-output");
        const choice = payload as { mode: "hard" | "feather"; format: "png" | "jpeg" | "webp" | "tiff" };
        void api.stitch(node.data.taskId, choice.mode, choice.format).then((artifact) => store.updateNode(node.id, { data: { ...node.data, ...artifact } })).catch(showError);
      }
    } catch (error) { showError(error); }
  };

  const controller = mountCanvasController(canvasHost, { store, onSave: save, onNodeAction: handleNodeAction });
  const stopJobs = api.subscribeJobs((event: JobEvent) => {
    taskPanel.update(event);
    if (event.batchId) {
      const aiNode = store.getState().nodes.find((node) => node.type === "ai-refine" && node.data.batchId === event.batchId);
      if (aiNode) store.updateNode(aiNode.id, { data: { ...aiNode.data, status: event.status, failure: event.error } });
    }
  }, (message) => taskPanel.setError(message));

  const input = host.querySelector<HTMLInputElement>("[data-source-input]");
  input?.addEventListener("change", () => { if (input.files?.[0]) void addSource(input.files[0]); });
  const canvasPane = host.querySelector<HTMLElement>(".canvas-pane");
  canvasPane?.addEventListener("dragover", (event) => { event.preventDefault(); canvasPane.classList.add("drag-over"); });
  canvasPane?.addEventListener("dragleave", () => canvasPane.classList.remove("drag-over"));
  canvasPane?.addEventListener("drop", (event) => {
    event.preventDefault();
    canvasPane.classList.remove("drag-over");
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("[data-node-id]")) return;
    const file = event.dataTransfer?.files[0];
    if (file) void addSource(file);
  });
  host.querySelector('[data-action="save"]')?.addEventListener("click", () => void save());
  host.querySelector('[data-action="ai-settings"]')?.addEventListener("click", () => void openAiSettings());
  host.querySelector('[data-action="undo"]')?.addEventListener("click", () => store.undo());
  host.querySelector('[data-action="redo"]')?.addEventListener("click", () => store.redo());
  host.querySelector('[data-action="fit"]')?.addEventListener("click", () => store.setViewport({ x: 60, y: 60, scale: 0.85 }, false));

  void api.health().then(() => {
    const status = host.querySelector<HTMLElement>("[data-health]");
    if (status) status.textContent = "本地服务已连接";
  }).catch((error) => {
    const status = host.querySelector<HTMLElement>("[data-health]");
    if (status) status.textContent = "本地服务未连接";
    showError(error);
  });
  void refreshAiSettings().catch(showError);
  void api.loadCanvas(canvasId).then((document) => { if (document) store.replaceDocument(hydrateTileLinks(document)); }).catch(showError);

  return {
    store,
    addSource,
    splitSource,
    addExternalRoundtrip,
    importRoundtrip,
    importRoundtripFiles,
    canStitch,
    stitch,
    addAiRefine,
    confirmAiRefine,
    save,
    unmount() {
      aiSettingsPanel?.unmount();
      stopJobs();
      stopInspector();
      inspector.unmount();
      controller.unmount();
      host.replaceChildren();
      host.classList.remove("image-refine-host");
    }
  };
}

const defaultHost = document.querySelector<HTMLElement>("#app[data-image-refine-auto]");
if (defaultHost) mountImageRefineCanvas(defaultHost);
