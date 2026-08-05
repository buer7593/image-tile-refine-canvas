import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writePsdBuffer } from "ag-psd";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { decodeSource, writeTiles } from "../src/server/image/decoder.js";
import { writeContactSheet } from "../src/server/image/contact-sheet.js";
import { buildTileGeometry } from "../src/server/image/split-engine.js";

describe("image decoding", () => {
  it.each(["png", "jpeg", "webp", "tiff"] as const)("flattens and previews %s", async (format) => {
    const directory = await mkdtemp(join(tmpdir(), "tile-decoder-"));
    const source = join(directory, `sample.${format}`);
    await sharp({ create: { width: 4, height: 3, channels: 4, background: "#336699" } }).toFormat(format).toFile(source);
    const decoded = await decodeSource(source, directory);
    expect(decoded).toMatchObject({ width: 4, height: 3, format });
    await expect(readFile(decoded.flattenedPath)).resolves.toBeInstanceOf(Buffer);
    expect(await sharp(decoded.previewPath).metadata()).toMatchObject({ width: 4, height: 3 });
  });

  it("reads the PSD raw composite and writes deterministic tiles and contact sheet", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tile-psd-"));
    const source = join(directory, "sample.psd");
    const pixels = new Uint8ClampedArray(4 * 3 * 4).fill(255);
    await writeFile(source, writePsdBuffer({ width: 4, height: 3, imageData: { width: 4, height: 3, data: pixels } }));
    const decoded = await decodeSource(source, directory);
    expect(decoded).toMatchObject({ width: 4, height: 3, format: "psd" });
    const tiles = buildTileGeometry(4, 3, { mode: "grid", rows: 1, columns: 2, verticalLines: [], horizontalLines: [], overlap: { unit: "pixels", value: 0 } });
    const tilePaths = await writeTiles(decoded, tiles, directory);
    const contact = await writeContactSheet(tilePaths, tiles, join(directory, "contact.png"));
    expect(tilePaths).toHaveLength(2);
    expect((await sharp(contact).metadata()).width).toBeGreaterThan(0);
  });
});
