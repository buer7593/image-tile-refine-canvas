import type { GraphNode } from "../state/graph-store.js";
import type { NodeAction } from "./node-registry.js";

export function renderStitchOutputNode(node: GraphNode, action: NodeAction) {
  const root = document.createElement("article");
  const url = typeof node.data.url === "string" ? node.data.url : "";
  const error = typeof node.data.error === "string" ? `<p class="error-text">${node.data.error}</p>` : "";
  root.innerHTML = `
    <div class="compare-preview">${url ? `<img src="${url}" alt="拼接结果">` : "等待拼接结果"}<input type="range" min="0" max="100" value="50" aria-label="硬边羽化对比"></div>
    <div class="stitch-options"><label><input type="radio" name="mode-${node.id}" value="hard">硬拼</label><label><input type="radio" name="mode-${node.id}" value="feather" checked>羽化</label><select data-format><option value="png">PNG</option><option value="jpeg">JPEG</option><option value="webp">WebP</option><option value="tiff">TIFF</option></select></div>
    <p class="node-meta">${Number(node.data.width ?? 0)} × ${Number(node.data.height ?? 0)} px</p>${error}
    <div class="node-actions"><button data-action="run">生成拼接</button>${url ? `<a class="button-link" href="${url}" download>下载结果</a>` : ""}</div>`;
  root.querySelector('[data-action="run"]')?.addEventListener("click", () => {
    const mode = root.querySelector<HTMLInputElement>(`input[name="mode-${node.id}"]:checked`)?.value ?? "feather";
    const format = root.querySelector<HTMLSelectElement>("[data-format]")?.value ?? "png";
    action("run-stitch", node.id, { mode, format });
  });
  return root;
}
