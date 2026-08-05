import { describe, expect, it } from "vitest";
import { normalizeSplitSpec, validateManifest } from "../src/shared/validation.js";

describe("split contracts", () => {
  it("sorts and deduplicates normalized manual lines", () => {
    expect(normalizeSplitSpec({
      mode: "manual",
      verticalLines: [0.75, 0.25, 0.25],
      horizontalLines: [0.5],
      overlap: { unit: "percent", value: 12 }
    })).toMatchObject({
      verticalLines: [0.25, 0.75],
      horizontalLines: [0.5]
    });
  });

  it("rejects manifests with duplicate tile ids", () => {
    expect(() => validateManifest({
      schemaVersion: 1,
      taskId: "task-a",
      source: {
        fileName: "a.png",
        sha256: "0".repeat(64),
        width: 4,
        height: 4,
        colorSpace: "srgb"
      },
      split: {
        mode: "grid",
        rows: 1,
        columns: 2,
        verticalLines: [0.5],
        horizontalLines: [],
        overlap: { unit: "pixels", value: 0 }
      },
      tiles: [
        {
          tileId: "r01c01",
          row: 1,
          column: 1,
          core: { x: 0, y: 0, width: 2, height: 4 },
          expanded: { x: 0, y: 0, width: 2, height: 4 },
          fileName: "a.png"
        },
        {
          tileId: "r01c01",
          row: 1,
          column: 2,
          core: { x: 2, y: 0, width: 2, height: 4 },
          expanded: { x: 2, y: 0, width: 2, height: 4 },
          fileName: "b.png"
        }
      ],
      expectedScale: "auto",
      createdAt: "2026-08-05T00:00:00.000Z",
      toolVersion: "0.1.0"
    })).toThrow(/duplicate tileId/i);
  });
});
