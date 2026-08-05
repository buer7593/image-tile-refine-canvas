import type { GraphNode } from "../state/graph-store.js";
import type { NodeAction } from "./node-registry.js";

type TilePreview = { tileId: string; fileName: string; url: string };

function isTilePreview(value: unknown): value is TilePreview {
  return Boolean(value && typeof value === "object" && "tileId" in value && typeof value.tileId === "string" && "fileName" in value && typeof value.fileName === "string" && "url" in value && typeof value.url === "string");
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}

export function renderTileSetNode(node: GraphNode, action: NodeAction) {
  const root = document.createElement("article");
  const count = Number(node.data.tileCount ?? 0);
  const complete = Number(node.data.completeCount ?? count);
  const taskId = String(node.data.taskId ?? "-");
  const overlap = String(node.data.overlapLabel ?? "无重叠");
  const aiActive = Boolean(node.data.aiActive);
  const externalActive = Boolean(node.data.externalActive);
  const previews = Array.isArray(node.data.tilePreviews) ? node.data.tilePreviews.filter(isTilePreview) : [];
  const thumbs = previews.map((preview, index) => `<figure class="tile-thumb" title="${escapeHtml(preview.fileName)}"><img src="${escapeHtml(preview.url)}" alt="分块 ${index + 1}" draggable="false" loading="lazy"><figcaption>${escapeHtml(preview.tileId)}</figcaption></figure>`).join("");
  const packageUrl = typeof node.data.packageUrl === "string" ? node.data.packageUrl : "";
  root.innerHTML = `
    <div class="tile-grid" style="--tile-columns:${Math.max(1, Math.ceil(Math.sqrt(Math.max(previews.length, 1))))}">${thumbs}</div>
    <p class="node-primary">${count} 个分块收纳在此集合</p>
    <p class="node-meta">任务 ${taskId} · ${overlap}</p>
    <div class="completion"><span style="width:${count ? (complete / count) * 100 : 0}%"></span></div>
    <div class="node-actions">${packageUrl ? `<a class="button-link tile-export" data-export-tiles href="${escapeHtml(packageUrl)}" download draggable="false">导出分块 ZIP</a>` : ""}<button data-action="add-ai">${aiActive ? "取消平台 AI" : "平台 AI"}</button><button data-action="add-external">${externalActive ? "取消外部处理" : "外部处理"}</button></div>`;
  root.querySelector('[data-action="add-ai"]')?.addEventListener("click", () => action("add-ai", node.id));
  root.querySelector('[data-action="add-external"]')?.addEventListener("click", () => action("add-external", node.id));
  root.querySelectorAll<HTMLImageElement>(".tile-thumb img").forEach((image) => { image.draggable = false; });
  return root;
}
