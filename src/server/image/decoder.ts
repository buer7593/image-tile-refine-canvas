import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { getCompositeImageData, initializeCanvas, readPsd } from "ag-psd";
import sharp from "sharp";
import type { SplitManifest, TileRecord } from "../../shared/contracts.js";
import { safeChild } from "../workspace.js";

export type DecodedSource = {
  sourcePath: string;
  fileName: string;
  format: "png" | "jpeg" | "webp" | "bmp" | "tiff" | "psd";
  width: number;
  height: number;
  colorSpace: string;
  sha256: string;
  flattenedPath: string;
  previewPath: string;
};

const sharpFormats = new Set(["png", "jpeg", "jpg", "webp", "bmp", "tiff"]);
let psdRawAdapterInitialized = false;

function initializePsdRawAdapter(): void {
  if (psdRawAdapterInitialized) return;
  initializeCanvas(
    () => { throw new Error("Canvas rendering is disabled on the server"); },
    (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4), colorSpace: "srgb" }) as never
  );
  psdRawAdapterInitialized = true;
}

export async function decodeSource(sourcePath: string, outputDirectory: string, options: { maxPixels?: number; previewSize?: number } = {}): Promise<DecodedSource> {
  const bytes = await readFile(sourcePath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const extension = extname(sourcePath).slice(1).toLowerCase();
  const outputStem = `source-${sha256.slice(0, 16)}`;
  await mkdir(outputDirectory, { recursive: true });
  const flattenedPath = safeChild(outputDirectory, `${outputStem}.png`);
  const previewPath = safeChild(outputDirectory, `${outputStem}-preview.png`);
  let pipeline: ReturnType<typeof sharp>;
  let format: DecodedSource["format"];

  if (extension === "psd") {
    let composite;
    try {
      initializePsdRawAdapter();
      const psd = readPsd(bytes, { useRawData: true, skipLayerImageData: true, skipThumbnail: true });
      composite = getCompositeImageData(psd);
    } catch {
      throw new Error("PSD_COMPOSITE_MISSING: PSD has no readable merged composite");
    }
    if (!composite?.data || composite.width <= 0 || composite.height <= 0) {
      throw new Error("PSD_COMPOSITE_MISSING: PSD has no readable merged composite");
    }
    pipeline = sharp(Buffer.from(composite.data.buffer, composite.data.byteOffset, composite.data.byteLength), {
      raw: { width: composite.width, height: composite.height, channels: 4 }
    });
    format = "psd";
  } else {
    const metadata = await sharp(bytes, { failOn: "error", limitInputPixels: options.maxPixels ?? 200_000_000 }).metadata();
    const detected = metadata.format?.toLowerCase();
    if (!detected || !sharpFormats.has(detected)) throw new Error(`IMAGE_FORMAT_UNSUPPORTED: ${detected ?? extension}`);
    format = detected === "jpg" ? "jpeg" : detected as DecodedSource["format"];
    pipeline = sharp(bytes, { failOn: "error", limitInputPixels: options.maxPixels ?? 200_000_000 }).rotate();
  }

  const info = await pipeline.clone().toColorspace("srgb").png().toFile(flattenedPath);
  const pixels = info.width * info.height;
  if (pixels > (options.maxPixels ?? 200_000_000)) throw new Error("IMAGE_PIXEL_LIMIT_EXCEEDED");
  await sharp(flattenedPath).resize({ width: options.previewSize ?? 1600, height: options.previewSize ?? 1600, fit: "inside", withoutEnlargement: true }).png().toFile(previewPath);
  const metadata = await sharp(flattenedPath).metadata();
  return {
    sourcePath,
    fileName: basename(sourcePath),
    format,
    width: info.width,
    height: info.height,
    colorSpace: metadata.space ?? "srgb",
    sha256,
    flattenedPath,
    previewPath
  };
}

export async function writeTiles(decoded: DecodedSource, manifestOrTiles: SplitManifest | TileRecord[], taskDirectory: string): Promise<string[]> {
  const tiles = Array.isArray(manifestOrTiles) ? manifestOrTiles : manifestOrTiles.tiles;
  const tilesDirectory = safeChild(taskDirectory, "tiles");
  await mkdir(tilesDirectory, { recursive: true });
  return Promise.all(tiles.map(async (tile) => {
    const output = safeChild(tilesDirectory, tile.fileName);
    await sharp(decoded.flattenedPath).extract({ left: tile.expanded.x, top: tile.expanded.y, width: tile.expanded.width, height: tile.expanded.height }).png().toFile(output);
    return output;
  }));
}
