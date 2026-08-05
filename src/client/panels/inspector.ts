import type { SplitSpec } from "../../shared/contracts.js";
import type { GraphNode, GraphStore } from "../state/graph-store.js";
import { mountSplitEditor, type MountedSplitEditor } from "./split-editor.js";

export class InspectorPanel {
  private splitEditor: MountedSplitEditor | null = null;
  constructor(private readonly host: HTMLElement, private readonly store: GraphStore) {
    this.showWelcome();
  }

  private clear() {
    this.splitEditor?.unmount();
    this.splitEditor = null;
    this.host.classList.remove("open");
    this.host.replaceChildren();
  }

  showWelcome() {
    this.clear();
    this.host.innerHTML = `<div class="panel-heading"><span>属性</span><small>INSPECTOR</small></div><div class="empty-panel"><strong>选择一个节点</strong><p>在画布中选择节点以查看参数，或拖入图片开始。</p></div>`;
  }

  showNode(node: GraphNode) {
    this.clear();
    const panel = document.createElement("div");
    panel.innerHTML = `<div class="panel-heading"><span>节点属性</span><small>${node.type}</small></div><dl class="property-list"><dt>节点 ID</dt><dd>${node.id}</dd><dt>位置</dt><dd>${Math.round(node.x)}, ${Math.round(node.y)}</dd><dt>状态</dt><dd>${String(node.data.status ?? "就绪")}</dd></dl>`;
    this.host.append(panel);
  }

  showSplit(node: GraphNode, onApply: (spec: SplitSpec) => void | Promise<void>) {
    this.clear();
    const width = Number(node.data.width ?? 1);
    const height = Number(node.data.height ?? 1);
    const previewUrl = typeof node.data.previewUrl === "string" ? node.data.previewUrl : undefined;
    const heading = document.createElement("div");
    heading.className = "panel-heading";
    heading.innerHTML = `<span>分割设置</span><small>${width} × ${height}</small><button type="button" class="inspector-close" aria-label="关闭分割设置">×</button>`;
    const editorHost = document.createElement("div");
    const apply = document.createElement("button");
    apply.type = "button";
    apply.className = "primary wide";
    apply.textContent = "创建分块任务";
    this.host.classList.add("open");
    this.host.append(heading, editorHost, apply);
    this.splitEditor = mountSplitEditor(editorHost, previewUrl ? { width, height, previewUrl } : { width, height });
    heading.querySelector(".inspector-close")?.addEventListener("click", () => this.showNode(node));
    apply.addEventListener("click", () => { if (this.splitEditor) void onApply(this.splitEditor.model.spec); });
  }

  followSelection() {
    return this.store.subscribe((state) => {
      if (this.splitEditor) return;
      const selected = state.nodes.find((node) => node.id === state.selectedNodeIds[0]);
      if (selected) this.showNode(selected);
      else this.showWelcome();
    });
  }

  unmount() { this.clear(); }
}
