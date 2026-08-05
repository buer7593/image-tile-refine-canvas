import { EdgeLayer } from "./edge-layer.js";
import { renderRegisteredNode, type NodeAction } from "../nodes/node-registry.js";
import type { GraphStore } from "../state/graph-store.js";

export type CanvasController = { unmount(): void; render(): void };

export function mountCanvasController(host: HTMLElement, options: {
  store: GraphStore;
  onSave?: () => void | Promise<void>;
  onNodeAction?: NodeAction;
}): CanvasController {
  const surface = document.createElement("div");
  surface.className = "canvas-surface";
  surface.tabIndex = 0;
  const world = document.createElement("div");
  world.className = "canvas-world";
  const edgeLayer = new EdgeLayer();
  const nodeLayer = document.createElement("div");
  nodeLayer.className = "node-layer";
  world.append(edgeLayer.element, nodeLayer);
  const selectionBox = document.createElement("div");
  selectionBox.className = "selection-box";
  selectionBox.hidden = true;
  surface.append(world, selectionBox);
  host.replaceChildren(surface);

  let spacePressed = false;
  const cleanup: Array<() => void> = [];
  const listen = <T extends EventTarget>(target: T, name: string, handler: EventListenerOrEventListenerObject, options?: AddEventListenerOptions) => {
    target.addEventListener(name, handler, options);
    cleanup.push(() => target.removeEventListener(name, handler, options));
  };

  const render = () => {
    const state = options.store.getState();
    world.style.transform = `translate(${state.viewport.x}px, ${state.viewport.y}px) scale(${state.viewport.scale})`;
    nodeLayer.replaceChildren();
    for (const node of state.nodes) {
      const element = renderRegisteredNode(node, options.onNodeAction ?? (() => undefined));
      if (state.selectedNodeIds.includes(node.id)) element.classList.add("selected");
      nodeLayer.append(element);
    }
    edgeLayer.render(state.nodes, state.edges);
  };
  const unsubscribe = options.store.subscribe(render);

  listen(surface, "wheel", ((event: WheelEvent) => {
    event.preventDefault();
    const state = options.store.getState();
    const bounds = surface.getBoundingClientRect();
    const pointerX = event.clientX - bounds.left;
    const pointerY = event.clientY - bounds.top;
    const worldX = (pointerX - state.viewport.x) / state.viewport.scale;
    const worldY = (pointerY - state.viewport.y) / state.viewport.scale;
    const nextScale = Math.min(4, Math.max(0.1, state.viewport.scale * Math.exp(-event.deltaY * 0.0015)));
    options.store.setViewport({ x: pointerX - worldX * nextScale, y: pointerY - worldY * nextScale, scale: nextScale }, false);
  }) as EventListener, { passive: false });

  listen(surface, "pointerdown", ((event: PointerEvent) => {
    surface.focus();
    const target = event.target instanceof Element ? event.target : null;
    const nodeElement = target?.closest<HTMLElement>("[data-node-id]");
    const isPan = event.button === 1 || spacePressed;
    const startX = event.clientX;
    const startY = event.clientY;
    const initialViewport = { ...options.store.getState().viewport };
    if (isPan) {
      event.preventDefault();
      const move = (moveEvent: PointerEvent) => options.store.setViewport({
        ...initialViewport,
        x: initialViewport.x + moveEvent.clientX - startX,
        y: initialViewport.y + moveEvent.clientY - startY
      }, false);
      const finish = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", finish); };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish);
      return;
    }
    if (nodeElement?.dataset.nodeId) {
      if (target?.closest("button, input, select, textarea, a, label, [contenteditable='true']")) return;
      const nodeId = nodeElement.dataset.nodeId;
      const before = options.store.getState();
      const selected = before.selectedNodeIds.includes(nodeId)
        ? before.selectedNodeIds
        : event.ctrlKey || event.shiftKey ? [...before.selectedNodeIds, nodeId] : [nodeId];
      options.store.select(selected);
      const dragHandle = target?.closest<HTMLElement>(".node-header");
      if (!dragHandle || dragHandle.closest("[data-node-id]") !== nodeElement) return;
      event.preventDefault();
      let lastX = startX;
      let lastY = startY;
      const move = (moveEvent: PointerEvent) => {
        const scale = options.store.getState().viewport.scale;
        options.store.moveNodes(selected, (moveEvent.clientX - lastX) / scale, (moveEvent.clientY - lastY) / scale);
        lastX = moveEvent.clientX;
        lastY = moveEvent.clientY;
      };
      const finish = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", finish); };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish);
      return;
    }
    if (event.button !== 0) return;
    if (!event.ctrlKey && !event.shiftKey) options.store.select([]);
    selectionBox.hidden = false;
    const move = (moveEvent: PointerEvent) => {
      const left = Math.min(startX, moveEvent.clientX);
      const top = Math.min(startY, moveEvent.clientY);
      const right = Math.max(startX, moveEvent.clientX);
      const bottom = Math.max(startY, moveEvent.clientY);
      Object.assign(selectionBox.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
      const viewport = options.store.getState().viewport;
      const selected = options.store.getState().nodes.filter((node) => {
        const nodeLeft = node.x * viewport.scale + viewport.x;
        const nodeTop = node.y * viewport.scale + viewport.y;
        return nodeLeft < right && nodeLeft + 316 * viewport.scale > left && nodeTop < bottom && nodeTop + 180 * viewport.scale > top;
      }).map((node) => node.id);
      options.store.select(selected);
    };
    const finish = () => {
      selectionBox.hidden = true;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
  }) as EventListener);

  listen(window, "keydown", ((event: KeyboardEvent) => {
    const editing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement;
    if (event.code === "Space" && !editing) { spacePressed = true; event.preventDefault(); }
    if (editing) return;
    if (event.key === "Delete") options.store.removeNodes(options.store.getState().selectedNodeIds);
    if (event.ctrlKey && event.key.toLowerCase() === "z") { event.preventDefault(); options.store.undo(); }
    if (event.ctrlKey && event.key.toLowerCase() === "y") { event.preventDefault(); options.store.redo(); }
    if (event.ctrlKey && event.key.toLowerCase() === "s") { event.preventDefault(); void options.onSave?.(); }
  }) as EventListener);
  listen(window, "keyup", ((event: KeyboardEvent) => { if (event.code === "Space") spacePressed = false; }) as EventListener);

  return {
    render,
    unmount() {
      unsubscribe();
      cleanup.forEach((remove) => remove());
      surface.remove();
    }
  };
}
