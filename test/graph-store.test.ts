import { describe, expect, it } from "vitest";
import {
  createGraphStore,
  restoreGraphDocument,
  serializeGraphDocument
} from "../src/client/state/graph-store.js";

describe("graph store", () => {
  it("creates nodes, accepts only compatible connections and removes incident edges", () => {
    const store = createGraphStore();
    store.addNode({ id: "source", type: "source-image", x: 40, y: 60, data: {} });
    store.addNode({ id: "tiles", type: "tile-set", x: 420, y: 60, data: {} });
    store.addNode({ id: "output", type: "stitch-output", x: 800, y: 60, data: {} });

    expect(store.connect("source", "image", "tiles", "source")).toBe(true);
    expect(store.connect("source", "image", "output", "tiles")).toBe(false);
    expect(store.connect("tiles", "tiles", "tiles", "source")).toBe(false);
    expect(store.getState().edges).toHaveLength(1);

    store.removeNodes(["source"]);
    expect(store.getState().nodes.map((node) => node.id)).toEqual(["tiles", "output"]);
    expect(store.getState().edges).toEqual([]);
  });

  it("undoes and redoes immutable mutations", () => {
    const store = createGraphStore();
    store.addNode({ id: "a", type: "source-image", x: 0, y: 0, data: {} });
    store.moveNodes(["a"], 80, 35);

    expect(store.getState().nodes[0]).toMatchObject({ x: 80, y: 35 });
    expect(store.undo()).toBe(true);
    expect(store.getState().nodes[0]).toMatchObject({ x: 0, y: 0 });
    expect(store.redo()).toBe(true);
    expect(store.getState().nodes[0]).toMatchObject({ x: 80, y: 35 });
  });

  it("serializes a versioned document and restores its viewport", () => {
    const store = createGraphStore();
    store.addNode({ id: "a", type: "source-image", x: 12, y: 24, data: { fileName: "城堡.png" } });
    store.setViewport({ x: 130, y: -45, scale: 1.75 });

    const serialized = serializeGraphDocument(store.getState());
    const restored = restoreGraphDocument(serialized);

    expect(restored.schemaVersion).toBe(1);
    expect(restored.viewport).toEqual({ x: 130, y: -45, scale: 1.75 });
    expect(restored.nodes[0]?.data).toEqual({ fileName: "城堡.png" });
    expect(() => restoreGraphDocument('{"schemaVersion":2}')).toThrow(/版本/);
  });
});
