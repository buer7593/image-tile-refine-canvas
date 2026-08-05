import type { GraphNode } from "../state/graph-store.js";
import type { NodeAction } from "./node-registry.js";

export function renderAiRefineNode(node: GraphNode, action: NodeAction) {
  const root = document.createElement("article");
  const model = String(node.data.model ?? "由管理员配置的平台模型");
  const prompt = String(node.data.prompt ?? "");
  const expectedCalls = Number(node.data.expectedCalls ?? 0);
  const status = String(node.data.status ?? "等待确认");
  const failure = typeof node.data.failure === "string" ? `<p class="error-text">${node.data.failure}</p>` : "";
  root.innerHTML = `
    <p class="eyebrow">管理员平台配置</p>
    <p class="node-primary">${model}</p>
    <label>提示词<textarea data-field="prompt">${prompt}</textarea></label>
    <label class="check-row"><input data-field="whole-reference" type="checkbox" ${node.data.wholeImageReference ? "checked" : ""}> 整图参考</label>
    <p class="call-count">预计调用 ${expectedCalls} 次</p>
    <p class="status-chip">${status}</p>${failure}
    <div class="node-actions"><button data-action="confirm">明确确认并开始</button><button data-action="retry">重试失败块</button><button data-action="cancel">取消未开始</button></div>`;
  root.querySelector('[data-action="confirm"]')?.addEventListener("click", () => action("confirm-ai", node.id, {
    prompt: root.querySelector<HTMLTextAreaElement>('[data-field="prompt"]')?.value ?? "",
    wholeImageReference: root.querySelector<HTMLInputElement>('[data-field="whole-reference"]')?.checked ?? false
  }));
  root.querySelector('[data-action="retry"]')?.addEventListener("click", () => action("retry-ai", node.id));
  root.querySelector('[data-action="cancel"]')?.addEventListener("click", () => action("cancel-ai", node.id));
  return root;
}
