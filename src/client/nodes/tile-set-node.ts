import type { GraphNode } from "../state/graph-store.js";
import type { NodeAction } from "./node-registry.js";

export function renderTileSetNode(node: GraphNode, action: NodeAction) {
  const root = document.createElement("article");
  const count = Number(node.data.tileCount ?? 0);
  const complete = Number(node.data.completeCount ?? count);
  const taskId = String(node.data.taskId ?? "-");
  const overlap = String(node.data.overlapLabel ?? "无重叠");
  const aiActive = Boolean(node.data.aiActive);
  const externalActive = Boolean(node.data.externalActive);
  const thumbs = Array.from({ length: Math.min(count, 9) }, (_, index) => `<span title="分块 ${index + 1}">${index + 1}</span>`).join("");
  root.innerHTML = `
    <div class="tile-grid" style="--tile-columns:${Math.max(1, Math.ceil(Math.sqrt(Math.min(count, 9))))}">${thumbs}</div>
    <p class="node-primary">${count} 个分块收纳在此集合</p>
    <p class="node-meta">任务 ${taskId} · ${overlap}</p>
    <div class="completion"><span style="width:${count ? (complete / count) * 100 : 0}%"></span></div>
    <div class="node-actions"><button data-action="add-ai">${aiActive ? "取消平台 AI" : "平台 AI"}</button><button data-action="add-external">${externalActive ? "取消外部处理" : "外部处理"}</button></div>`;
  root.querySelector('[data-action="add-ai"]')?.addEventListener("click", () => action("add-ai", node.id));
  root.querySelector('[data-action="add-external"]')?.addEventListener("click", () => action("add-external", node.id));
  return root;
}
