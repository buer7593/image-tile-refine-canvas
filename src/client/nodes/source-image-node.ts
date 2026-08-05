import type { GraphNode } from "../state/graph-store.js";
import type { NodeAction } from "./node-registry.js";

export function renderSourceImageNode(node: GraphNode, action: NodeAction) {
  const root = document.createElement("article");
  const fileName = String(node.data.fileName ?? "等待导入图片");
  const previewUrl = typeof node.data.previewUrl === "string" ? node.data.previewUrl : "";
  const width = Number(node.data.width ?? 0);
  const height = Number(node.data.height ?? 0);
  root.innerHTML = `
    <div class="node-preview source-preview">${previewUrl ? `<img src="${previewUrl}" alt="${fileName}" draggable="false">` : "拖入 PNG / JPG / PSD"}</div>
    <p class="node-primary">${fileName}</p>
    <p class="node-meta">${width && height ? `${width} × ${height} px` : "支持拖放或文件选择"}</p>
    <button type="button" data-action="edit-split">设置分割</button>`;
  const preview = root.querySelector<HTMLElement>(".source-preview");
  if (preview && width > 0 && height > 0) preview.style.aspectRatio = `${width} / ${height}`;
  const image = root.querySelector<HTMLImageElement>(".source-preview img");
  if (image) image.draggable = false;
  root.querySelector("button")?.addEventListener("click", () => action("edit-split", node.id));
  return root;
}
