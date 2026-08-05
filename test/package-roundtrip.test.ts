import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { SplitManifest } from "../src/shared/contracts.js";
import { exportTaskPackage } from "../src/server/packages/package-service.js";
import { importRefinedPackage } from "../src/server/packages/import-validator.js";

const manifest: SplitManifest = {
  schemaVersion: 1, taskId: "task-a",
  source: { fileName: "source.png", sha256: "0".repeat(64), width: 4, height: 2, colorSpace: "srgb" },
  split: { mode: "grid", rows: 1, columns: 2, verticalLines: [], horizontalLines: [], overlap: { unit: "pixels", value: 0 } },
  tiles: [
    { tileId: "r01_c01", row: 1, column: 1, core: { x: 0, y: 0, width: 2, height: 2 }, expanded: { x: 0, y: 0, width: 2, height: 2 }, fileName: "tile_r01_c01.png" },
    { tileId: "r01_c02", row: 1, column: 2, core: { x: 2, y: 0, width: 2, height: 2 }, expanded: { x: 2, y: 0, width: 2, height: 2 }, fileName: "tile_r01_c02.png" }
  ], expectedScale: "auto", createdAt: new Date(0).toISOString(), toolVersion: "0.1.0"
};

describe("task package round trip", () => {
  it("exports fixed entries and imports exact tile names", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tile-package-"));
    await mkdir(join(directory, "tiles"));
    await writeFile(join(directory, "00_整图参考.png"), "reference");
    await writeFile(join(directory, "01_分块联系表.png"), "contact");
    await Promise.all(manifest.tiles.map((tile) => writeFile(join(directory, "tiles", tile.fileName), tile.tileId)));
    const archive = await exportTaskPackage(directory, manifest);
    expect(Object.keys(unzipSync(archive)).sort()).toEqual(["00_整图参考.png", "01_分块联系表.png", "split-manifest.json", "tiles/tile_r01_c01.png", "tiles/tile_r01_c02.png"].sort());
    const result = await importRefinedPackage(archive, manifest, {});
    expect(result.matches.map((item) => item.tileId)).toEqual(manifest.tiles.map((item) => item.tileId));
    expect(result.missing).toEqual([]);
  });

  it("requires explicit mapping for renamed files and reports duplicates and unexpected entries", async () => {
    const archive = zipSync({ "renamed.png": new Uint8Array([1]), "extra.png": new Uint8Array([2]) });
    const unmapped = await importRefinedPackage(archive, manifest, {});
    expect(unmapped).toMatchObject({ missing: ["r01_c01", "r01_c02"], unexpected: ["extra.png", "renamed.png"], requiresManualMapping: true });
    const mapped = await importRefinedPackage(archive, manifest, { "renamed.png": "r01_c01", "extra.png": "r01_c01" });
    expect(mapped.duplicates).toEqual(["r01_c01"]);
  });

  it("rejects zip-slip entry names", async () => {
    const archive = zipSync({ "../escape.png": new Uint8Array([1]) });
    await expect(importRefinedPackage(archive, manifest, {})).rejects.toThrow(/ZIP_PATH_UNSAFE/);
  });
});
