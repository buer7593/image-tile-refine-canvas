import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { SplitManifest } from "../src/shared/contracts.js";
import { stitchTiles, validateUniformScale } from "../src/server/image/stitch-engine.js";

function manifest(overlap = 0): SplitManifest {
  return {
    schemaVersion: 1, taskId: "stitch", source: { fileName: "source.png", sha256: "0".repeat(64), width: 4, height: 2, colorSpace: "srgb" },
    split: { mode: "grid", rows: 1, columns: 2, verticalLines: [], horizontalLines: [], overlap: { unit: "pixels", value: overlap } },
    tiles: overlap === 0 ? [
      { tileId: "left", row: 1, column: 1, core: { x: 0, y: 0, width: 2, height: 2 }, expanded: { x: 0, y: 0, width: 2, height: 2 }, fileName: "left.png" },
      { tileId: "right", row: 1, column: 2, core: { x: 2, y: 0, width: 2, height: 2 }, expanded: { x: 2, y: 0, width: 2, height: 2 }, fileName: "right.png" }
    ] : [
      { tileId: "left", row: 1, column: 1, core: { x: 0, y: 0, width: 2, height: 2 }, expanded: { x: 0, y: 0, width: 3, height: 2 }, fileName: "left.png" },
      { tileId: "right", row: 1, column: 2, core: { x: 2, y: 0, width: 2, height: 2 }, expanded: { x: 1, y: 0, width: 3, height: 2 }, fileName: "right.png" }
    ], expectedScale: "auto", createdAt: new Date(0).toISOString(), toolVersion: "0.1.0"
  };
}

describe("stitch engine", () => {
  it("hard-crops tile cores and supports a uniform 2x scale", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tile-stitch-"));
    const left = join(directory, "left.png");
    const right = join(directory, "right.png");
    await sharp({ create: { width: 4, height: 4, channels: 4, background: "#ff0000" } }).png().toFile(left);
    await sharp({ create: { width: 4, height: 4, channels: 4, background: "#0000ff" } }).png().toFile(right);
    const result = await stitchTiles(manifest(), [{ tileId: "left", path: left }, { tileId: "right", path: right }], { mode: "hard", format: "png", outputPath: join(directory, "result.png") });
    expect(result).toMatchObject({ width: 8, height: 4, scale: 2 });
    const { data } = await sharp(result.outputPath).raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
    expect([...data.subarray(7 * 4, 8 * 4)]).toEqual([0, 0, 255, 255]);
  });

  it("rejects non-uniform scales", async () => {
    await expect(validateUniformScale(manifest(), [
      { tileId: "left", width: 4, height: 4 }, { tileId: "right", width: 3, height: 4 }
    ])).rejects.toThrow(/SCALE_MISMATCH/);
  });

  it("produces a deterministic blended overlap preview", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tile-feather-"));
    const left = join(directory, "left.png");
    const right = join(directory, "right.png");
    await sharp({ create: { width: 3, height: 2, channels: 4, background: "#ff0000" } }).png().toFile(left);
    await sharp({ create: { width: 3, height: 2, channels: 4, background: "#0000ff" } }).png().toFile(right);
    const result = await stitchTiles(manifest(1), [{ tileId: "left", path: left }, { tileId: "right", path: right }], { mode: "feather", format: "webp", outputPath: join(directory, "result.webp") });
    expect(result.hardPreviewPath).toBeTruthy();
    expect(result.featherPreviewPath).toBeTruthy();
    // Decode from bytes so the Windows fixture can be removed when this suite ends.
    const encoded = await readFile(result.outputPath);
    expect((await sharp(encoded).metadata()).format).toBe("webp");
  });
});
