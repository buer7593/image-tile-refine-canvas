import type { GraphEdge, GraphNode } from "../state/graph-store.js";

const SVG_NS = "http://www.w3.org/2000/svg";

export function edgePath(from: { x: number; y: number }, to: { x: number; y: number }) {
  const bend = Math.max(80, Math.abs(to.x - from.x) * 0.45);
  return `M ${from.x} ${from.y} C ${from.x + bend} ${from.y}, ${to.x - bend} ${to.y}, ${to.x} ${to.y}`;
}

export class EdgeLayer {
  readonly element: SVGSVGElement;
  constructor() {
    this.element = document.createElementNS(SVG_NS, "svg");
    this.element.classList.add("edge-layer");
    this.element.setAttribute("aria-hidden", "true");
  }

  render(nodes: readonly GraphNode[], edges: readonly GraphEdge[]) {
    const nodeMap = new Map(nodes.map((node) => [node.id, node]));
    this.element.replaceChildren();
    for (const edge of edges) {
      const from = nodeMap.get(edge.from.nodeId);
      const to = nodeMap.get(edge.to.nodeId);
      if (!from || !to) continue;
      const shadow = document.createElementNS(SVG_NS, "path");
      const path = edgePath({ x: from.x + 316, y: from.y + 74 }, { x: to.x, y: to.y + 74 });
      shadow.setAttribute("d", path);
      shadow.classList.add("edge-shadow");
      const line = document.createElementNS(SVG_NS, "path");
      line.setAttribute("d", path);
      line.classList.add("edge-path");
      this.element.append(shadow, line);
    }
  }
}
