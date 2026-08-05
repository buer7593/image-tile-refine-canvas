import type { GraphNode } from "../state/graph-store.js";
import type { NodeAction } from "./node-registry.js";

const count = (value: unknown) => Array.isArray(value) ? value.length : 0;

export function renderExternalRoundtripNode(node: GraphNode, action: NodeAction) {
  const root = document.createElement("article");
  const missing = count(node.data.missing);
  const duplicates = count(node.data.duplicates);
  const unexpected = count(node.data.unexpected);
  const taskId = String(node.data.taskId ?? "");
  const ready = Boolean(node.data.ready);
  const missingIds = Array.isArray(node.data.missing) ? node.data.missing.map(String) : [];
  root.innerHTML = `
    <a class="button-link" href="${String(node.data.packageUrl ?? "#")}" download>导出任务包 ZIP</a>
    <div class="roundtrip-drop">拖入结果文件夹 / ZIP<div class="roundtrip-pickers"><label class="button-link">选择 ZIP<input type="file" data-import-zip accept=".zip"></label><label class="button-link">选择文件夹<input type="file" data-import-folder webkitdirectory multiple></label></div></div>
    <p class="validation-summary ${ready ? "success" : "warning"}">匹配 ${count(node.data.matches)} · 缺失 ${missing} · 重复 ${duplicates} · 意外 ${unexpected}</p>
    ${missing ? `<div class="mapping-table"><strong>手动映射</strong>${missingIds.map((id) => `<label>${id}<input data-map="${id}" placeholder="结果文件名"></label>`).join("")}<button data-action="apply-mapping">应用映射并复验</button></div>` : ""}
    <button data-action="stitch" ${ready ? "" : "disabled"}>进入拼接</button>
    <small>任务 ${taskId || "未连接"}</small>`;
  root.querySelector<HTMLInputElement>("[data-import-zip]")?.addEventListener("change", (event) => {
    const files = (event.target as HTMLInputElement).files;
    if (files?.[0]) action("import-roundtrip", node.id, { file: files[0] });
  });
  root.querySelector<HTMLInputElement>("[data-import-folder]")?.addEventListener("change", (event) => {
    const files = (event.target as HTMLInputElement).files;
    if (files?.length) action("import-roundtrip", node.id, { files: [...files] });
  });
  root.querySelector('[data-action="apply-mapping"]')?.addEventListener("click", () => {
    const mapping: Record<string, string> = {};
    root.querySelectorAll<HTMLInputElement>("[data-map]").forEach((input) => {
      const tileId = input.dataset.map;
      if (tileId && input.value.trim()) mapping[input.value.trim()] = tileId;
    });
    action("apply-mapping", node.id, mapping);
  });
  root.querySelector('[data-action="stitch"]')?.addEventListener("click", () => action("open-stitch", node.id));
  root.addEventListener("dragover", (event) => event.preventDefault());
  root.addEventListener("drop", (event) => {
    event.preventDefault();
    const files = event.dataTransfer?.files;
    if (files?.length === 1 && files[0]?.name.toLowerCase().endsWith(".zip")) action("import-roundtrip", node.id, { file: files[0] });
    else if (files?.length) action("import-roundtrip", node.id, { files: [...files] });
  });
  return root;
}
