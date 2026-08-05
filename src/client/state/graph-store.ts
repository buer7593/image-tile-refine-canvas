export const GRAPH_SCHEMA_VERSION = 1 as const;

export type NodeType =
  | "source-image"
  | "tile-set"
  | "ai-refine"
  | "external-roundtrip"
  | "stitch-output";

export type Viewport = { x: number; y: number; scale: number };

export type GraphNode<TData extends Record<string, unknown> = Record<string, unknown>> = {
  id: string;
  type: NodeType;
  x: number;
  y: number;
  data: TData;
};

export type GraphEdge = {
  id: string;
  from: { nodeId: string; port: string };
  to: { nodeId: string; port: string };
};

export type GraphDocument = {
  schemaVersion: typeof GRAPH_SCHEMA_VERSION;
  nodes: GraphNode[];
  edges: GraphEdge[];
  viewport: Viewport;
};

export type GraphState = GraphDocument & { selectedNodeIds: string[] };

type Subscriber = (state: Readonly<GraphState>) => void;

const connectionRules = new Set([
  "source-image:image>tile-set:source",
  "tile-set:tiles>ai-refine:tiles",
  "tile-set:tiles>external-roundtrip:tiles",
  "ai-refine:refined>stitch-output:tiles",
  "external-roundtrip:refined>stitch-output:tiles"
]);

const clone = <T>(value: T): T => structuredClone(value);

function defaultState(): GraphState {
  return {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    nodes: [],
    edges: [],
    viewport: { x: 0, y: 0, scale: 1 },
    selectedNodeIds: []
  };
}

export function serializeGraphDocument(state: GraphState | GraphDocument): string {
  return JSON.stringify({
    schemaVersion: GRAPH_SCHEMA_VERSION,
    nodes: state.nodes,
    edges: state.edges,
    viewport: state.viewport
  });
}

export function restoreGraphDocument(serialized: string): GraphDocument {
  let input: unknown;
  try {
    input = JSON.parse(serialized);
  } catch {
    throw new Error("画布文档不是有效 JSON");
  }
  if (!input || typeof input !== "object" || !("schemaVersion" in input) || input.schemaVersion !== GRAPH_SCHEMA_VERSION) {
    throw new Error("不支持的画布文档版本");
  }
  const candidate = input as Partial<GraphDocument>;
  if (!Array.isArray(candidate.nodes) || !Array.isArray(candidate.edges) || !candidate.viewport) {
    throw new Error("画布文档结构不完整");
  }
  return clone({
    schemaVersion: GRAPH_SCHEMA_VERSION,
    nodes: candidate.nodes,
    edges: candidate.edges,
    viewport: candidate.viewport
  });
}

export type GraphStore = ReturnType<typeof createGraphStore>;

export function createGraphStore(document?: GraphDocument) {
  let state: GraphState = document
    ? { ...clone(document), selectedNodeIds: [] }
    : defaultState();
  let undoStack: GraphState[] = [];
  let redoStack: GraphState[] = [];
  const subscribers = new Set<Subscriber>();

  const notify = () => subscribers.forEach((subscriber) => subscriber(state));
  const commit = (next: GraphState, historical = true) => {
    if (historical) {
      undoStack.push(clone(state));
      redoStack = [];
    }
    state = clone(next);
    notify();
  };
  const findNode = (id: string) => state.nodes.find((node) => node.id === id);

  return {
    getState: (): Readonly<GraphState> => state,
    subscribe(subscriber: Subscriber) {
      subscribers.add(subscriber);
      subscriber(state);
      return () => subscribers.delete(subscriber);
    },
    addNode(node: GraphNode) {
      if (findNode(node.id)) throw new Error(`节点 ${node.id} 已存在`);
      commit({ ...state, nodes: [...state.nodes, clone(node)] });
      return node;
    },
    updateNode(id: string, updates: Partial<Pick<GraphNode, "x" | "y" | "data">>) {
      if (!findNode(id)) return false;
      const nodes = state.nodes.map((node) => node.id === id
        ? { ...node, ...updates, data: updates.data ? clone(updates.data) : node.data }
        : node);
      commit({ ...state, nodes });
      return true;
    },
    moveNodes(ids: string[], deltaX: number, deltaY: number) {
      const selected = new Set(ids);
      if (!state.nodes.some((node) => selected.has(node.id))) return;
      commit({
        ...state,
        nodes: state.nodes.map((node) => selected.has(node.id)
          ? { ...node, x: node.x + deltaX, y: node.y + deltaY }
          : node)
      });
    },
    connect(fromNodeId: string, fromPort: string, toNodeId: string, toPort: string) {
      if (fromNodeId === toNodeId) return false;
      const from = findNode(fromNodeId);
      const to = findNode(toNodeId);
      if (!from || !to) return false;
      const signature = `${from.type}:${fromPort}>${to.type}:${toPort}`;
      if (!connectionRules.has(signature)) return false;
      const duplicate = state.edges.some((edge) =>
        edge.from.nodeId === fromNodeId && edge.from.port === fromPort &&
        edge.to.nodeId === toNodeId && edge.to.port === toPort);
      const occupiedInput = state.edges.some((edge) => edge.to.nodeId === toNodeId && edge.to.port === toPort);
      if (duplicate || occupiedInput) return false;
      const edge: GraphEdge = {
        id: `${fromNodeId}:${fromPort}->${toNodeId}:${toPort}`,
        from: { nodeId: fromNodeId, port: fromPort },
        to: { nodeId: toNodeId, port: toPort }
      };
      commit({ ...state, edges: [...state.edges, edge] });
      return true;
    },
    removeNodes(ids: string[]) {
      const removed = new Set(ids);
      if (!state.nodes.some((node) => removed.has(node.id))) return;
      commit({
        ...state,
        nodes: state.nodes.filter((node) => !removed.has(node.id)),
        edges: state.edges.filter((edge) => !removed.has(edge.from.nodeId) && !removed.has(edge.to.nodeId)),
        selectedNodeIds: state.selectedNodeIds.filter((id) => !removed.has(id))
      });
    },
    select(ids: string[]) {
      const available = new Set(state.nodes.map((node) => node.id));
      commit({ ...state, selectedNodeIds: [...new Set(ids)].filter((id) => available.has(id)) }, false);
    },
    setViewport(viewport: Viewport, historical = true) {
      const scale = Math.min(4, Math.max(0.1, viewport.scale));
      commit({ ...state, viewport: { ...viewport, scale } }, historical);
    },
    undo() {
      const previous = undoStack.pop();
      if (!previous) return false;
      redoStack.push(clone(state));
      state = previous;
      notify();
      return true;
    },
    redo() {
      const next = redoStack.pop();
      if (!next) return false;
      undoStack.push(clone(state));
      state = next;
      notify();
      return true;
    },
    replaceDocument(next: GraphDocument) {
      commit({ ...clone(next), selectedNodeIds: [] }, false);
      undoStack = [];
      redoStack = [];
    }
  };
}
