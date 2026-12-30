import { describe, expect, it } from "vitest";
import { buildTileGeometry } from "../src/server/image/split-engine.js";

describe("buildTileGeometry", () => {
  it("distributes grid remainder pixels from left to right and top to bottom", () => {
    const tiles = buildTileGeometry(5, 5, {
      mode: "grid", rows: 2, columns: 2, verticalLines: [], horizontalLines: [],
      overlap: { unit: "pixels", value: 0 }
    });
    expect(tiles.map((tile) => tile.core)).toEqual([
      { x: 0, y: 0, width: 3, height: 3 }, { x: 3, y: 0, width: 2, height: 3 },
      { x: 0, y: 3, width: 3, height: 2 }, { x: 3, y: 3, width: 2, height: 2 }
    ]);
  });

  it("rounds normalized manual lines deterministically and clamps pixel overlap", () => {
    const tiles = buildTileGeometry(5, 4, {
      mode: "manual", verticalLines: [0.5], horizontalLines: [],
      overlap: { unit: "pixels", value: 99 }
    });
    expect(tiles.map((tile) => tile.core)).toEqual([
      { x: 0, y: 0, width: 3, height: 4 }, { x: 3, y: 0, width: 2, height: 4 }
    ]);
    expect(tiles.map((tile) => tile.expanded)).toEqual([
      { x: 0, y: 0, width: 5, height: 4 }, { x: 0, y: 0, width: 5, height: 4 }
    ]);
  });

  it("calculates percentage overlap from each tile core", () => {
    const tiles = buildTileGeometry(100, 20, {
      mode: "grid", rows: 1, columns: 2, verticalLines: [], horizontalLines: [],
      overlap: { unit: "percent", value: 10 }
    });
    expect(tiles[0]?.expanded).toEqual({ x: 0, y: 0, width: 55, height: 20 });
    expect(tiles[1]?.expanded).toEqual({ x: 45, y: 0, width: 55, height: 20 });
  });

  it("distributes both spare pixels and preserves the right and bottom edges", () => {
    const tiles = buildTileGeometry(11, 8, {
      mode: "grid", rows: 3, columns: 3, verticalLines: [], horizontalLines: [],
      overlap: { unit: "pixels", value: 0 }
    });
    expect(tiles).toHaveLength(9);
    expect(tiles.slice(0, 3).map(({ core }) => [core.x, core.width])).toEqual([[0, 4], [4, 4], [8, 3]]);
    expect(tiles.filter(({ column }) => column === 1).map(({ core }) => [core.y, core.height]))
      .toEqual([[0, 3], [3, 3], [6, 2]]);
    expect(tiles.reduce((sum, { core }) => sum + core.width * core.height, 0)).toBe(11 * 8);
  });
});
