import type { GraphNode, NodeType } from "../state/graph-store.js";
import { renderSourceImageNode } from "./source-image-node.js";
import { renderTileSetNode } from "./tile-set-node.js";
import { renderAiRefineNode } from "./ai-refine-node.js";
import { renderExternalRoundtripNode } from "./external-roundtrip-node.js";
import { renderStitchOutputNode } from "./stitch-output-node.js";

export type NodeAction = (action: string, nodeId: string, payload?: unknown) => void;
export type NodeRenderer = (node: GraphNode, action: NodeAction) => HTMLElement;

export type NodeDefinition = {
  type: NodeType;
  title: string;
  color: string;
  inputs: string[];
  outputs: string[];
  render: NodeRenderer;
};

const definitions: Record<NodeType, NodeDefinition> = {
  "source-image": { type: "source-image", title: "源图片", color: "mint", inputs: [], outputs: ["image"], render: renderSourceImageNode },
  "tile-set": { type: "tile-set", title: "分块集合", color: "blue", inputs: ["source"], outputs: ["tiles"], render: renderTileSetNode },
  "ai-refine": { type: "ai-refine", title: "平台 AI 细化", color: "coral", inputs: ["tiles"], outputs: ["refined"], render: renderAiRefineNode },
  "external-roundtrip": { type: "external-roundtrip", title: "外部往返", color: "violet", inputs: ["tiles"], outputs: ["refined"], render: renderExternalRoundtripNode },
  "stitch-output": { type: "stitch-output", title: "拼接输出", color: "green", inputs: ["tiles"], outputs: [], render: renderStitchOutputNode }
};

export function getNodeDefinition(type: NodeType) { return definitions[type]; }
export function listNodeDefinitions() { return Object.values(definitions); }

export function renderRegisteredNode(node: GraphNode, action: NodeAction) {
  const definition = getNodeDefinition(node.type);
  const element = definition.render(node, action);
  element.classList.add("graph-node", `node-${definition.color}`);
  element.dataset.nodeId = node.id;
  element.dataset.nodeType = node.type;
  element.style.transform = `translate(${node.x}px, ${node.y}px)`;
  element.insertAdjacentHTML("afterbegin", `<header class="node-header"><span class="node-accent"></span><strong>${definition.title}</strong><small>${node.id}</small></header>`);
  for (const port of definition.inputs) element.insertAdjacentHTML("afterbegin", `<span class="node-port input" data-port="${port}" title="输入 ${port}"></span>`);
  for (const port of definition.outputs) element.insertAdjacentHTML("beforeend", `<span class="node-port output" data-port="${port}" title="输出 ${port}"></span>`);
  return element;
}
