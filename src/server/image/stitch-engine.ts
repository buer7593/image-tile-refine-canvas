import { extname } from "node:path";
import sharp from "sharp";
import type { SplitManifest, TileRecord } from "../../shared/contracts.js";
import { validateManifest } from "../../shared/validation.js";

export type RefinedTileFile = { tileId: string; path: string };
export type TileDimensions = { tileId: string; width: number; height: number };
export type StitchFormat = "png" | "jpeg" | "webp" | "tiff";
export type StitchResult = {
  scale: number;
  width: number;
  height: number;
  outputPath: string;
  hardPreviewPath: string;
  featherPreviewPath: string;
  comparisonPreviewPath: string;
};

const SCALE_TOLERANCE = 0.001;

export async function validateUniformScale(manifest: SplitManifest, dimensions: TileDimensions[]): Promise<number> {
  validateManifest(manifest);
  const byId = new Map(dimensions.map((item) => [item.tileId, item]));
  let common: number | undefined;
  for (const tile of manifest.tiles) {
    const actual = byId.get(tile.tileId);
    if (!actual) throw new Error(`TILE_MISSING: ${tile.tileId}`);
    const scaleX = actual.width / tile.expanded.width;
    const scaleY = actual.height / tile.expanded.height;
    if (!Number.isFinite(scaleX) || scaleX <= 0 || Math.abs(scaleX - scaleY) > SCALE_TOLERANCE) {
      throw new Error(`SCALE_MISMATCH: ${tile.tileId}`);
    }
    if (common === undefined) common = scaleX;
    else if (Math.abs(common - scaleX) > SCALE_TOLERANCE) throw new Error(`SCALE_MISMATCH: ${tile.tileId}`);
  }
  if (dimensions.length !== manifest.tiles.length) throw new Error("TILE_UNEXPECTED: dimensions contain unknown tiles");
  return common!;
}

async function encodeRaw(buffer: Buffer, width: number, height: number, format: StitchFormat, outputPath: string): Promise<void> {
  let pipeline = sharp(buffer, { raw: { width, height, channels: 4 } });
  if (format === "png") pipeline = pipeline.png();
  else if (format === "jpeg") pipeline = pipeline.flatten({ background: "white" }).jpeg({ quality: 95 });
  else if (format === "webp") pipeline = pipeline.webp({ quality: 95 });
  else pipeline = pipeline.tiff({ compression: "lzw" });
  await pipeline.toFile(outputPath);
}

function previewPath(outputPath: string, suffix: string): string {
  const extension = extname(outputPath);
  return `${outputPath.slice(0, -extension.length)}-${suffix}.png`;
}

function scaled(value: number, scale: number): number {
  return Math.round(value * scale);
}

async function buildHard(manifest: SplitManifest, files: Map<string, string>, scale: number, width: number, height: number): Promise<Buffer> {
  const composites: Parameters<ReturnType<typeof sharp>["composite"]>[0] = [];
  for (const tile of manifest.tiles) {
    const path = files.get(tile.tileId)!;
    const core = {
      left: scaled(tile.core.x - tile.expanded.x, scale),
      top: scaled(tile.core.y - tile.expanded.y, scale),
      width: scaled(tile.core.width, scale),
      height: scaled(tile.core.height, scale)
    };
    const bytes = await sharp(path).ensureAlpha().extract(core).png().toBuffer();
    composites.push({ input: bytes, left: scaled(tile.core.x, scale), top: scaled(tile.core.y, scale) });
  }
  return sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(composites).raw().toBuffer();
}

function edgeWeight(tile: TileRecord, localX: number, localY: number, scale: number): number {
  const coreLeft = scaled(tile.core.x - tile.expanded.x, scale);
  const coreTop = scaled(tile.core.y - tile.expanded.y, scale);
  const coreRight = coreLeft + scaled(tile.core.width, scale);
  const coreBottom = coreTop + scaled(tile.core.height, scale);
  const expandedWidth = scaled(tile.expanded.width, scale);
  const expandedHeight = scaled(tile.expanded.height, scale);
  let xWeight = 1;
  let yWeight = 1;
  if (localX < coreLeft && coreLeft > 0) xWeight = (localX + 0.5) / coreLeft;
  else if (localX >= coreRight && expandedWidth > coreRight) xWeight = (expandedWidth - localX - 0.5) / (expandedWidth - coreRight);
  if (localY < coreTop && coreTop > 0) yWeight = (localY + 0.5) / coreTop;
  else if (localY >= coreBottom && expandedHeight > coreBottom) yWeight = (expandedHeight - localY - 0.5) / (expandedHeight - coreBottom);
  return Math.max(0.000001, Math.min(1, xWeight * yWeight));
}

async function buildFeather(manifest: SplitManifest, files: Map<string, string>, scale: number, width: number, height: number): Promise<Buffer> {
  const pixelCount = width * height;
  const red = new Float32Array(pixelCount);
  const green = new Float32Array(pixelCount);
  const blue = new Float32Array(pixelCount);
  const alphaWeight = new Float32Array(pixelCount);
  const weight = new Float32Array(pixelCount);
  for (const tile of manifest.tiles) {
    const expectedWidth = scaled(tile.expanded.width, scale);
    const expectedHeight = scaled(tile.expanded.height, scale);
    const { data, info } = await sharp(files.get(tile.tileId)!).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    if (info.width !== expectedWidth || info.height !== expectedHeight) throw new Error(`SCALE_MISMATCH: ${tile.tileId}`);
    const originX = scaled(tile.expanded.x, scale);
    const originY = scaled(tile.expanded.y, scale);
    for (let y = 0; y < info.height; y += 1) {
      for (let x = 0; x < info.width; x += 1) {
        const source = (y * info.width + x) * 4;
        const destination = (originY + y) * width + originX + x;
        const feather = edgeWeight(tile, x, y, scale);
        const alpha = data[source + 3]! / 255;
        const weightedAlpha = feather * alpha;
        weight[destination]! += feather;
        alphaWeight[destination]! += weightedAlpha;
        red[destination]! += data[source]! * weightedAlpha;
        green[destination]! += data[source + 1]! * weightedAlpha;
        blue[destination]! += data[source + 2]! * weightedAlpha;
      }
    }
  }
  const output = Buffer.allocUnsafe(pixelCount * 4);
  for (let index = 0; index < pixelCount; index += 1) {
    const destination = index * 4;
    const premultiplied = alphaWeight[index]!;
    output[destination] = premultiplied > 0 ? Math.round(red[index]! / premultiplied) : 0;
    output[destination + 1] = premultiplied > 0 ? Math.round(green[index]! / premultiplied) : 0;
    output[destination + 2] = premultiplied > 0 ? Math.round(blue[index]! / premultiplied) : 0;
    output[destination + 3] = weight[index]! > 0 ? Math.round(255 * premultiplied / weight[index]!) : 0;
  }
  return output;
}

export async function stitchTiles(manifest: SplitManifest, refinedTiles: RefinedTileFile[], options: { mode: "hard" | "feather"; format: StitchFormat; outputPath: string }): Promise<StitchResult> {
  const files = new Map(refinedTiles.map((tile) => [tile.tileId, tile.path]));
  if (files.size !== refinedTiles.length) throw new Error("TILE_DUPLICATE");
  const dimensions: TileDimensions[] = await Promise.all(refinedTiles.map(async (tile) => {
    const metadata = await sharp(tile.path).metadata();
    if (!metadata.width || !metadata.height) throw new Error(`TILE_DECODE_FAILED: ${tile.tileId}`);
    return { tileId: tile.tileId, width: metadata.width, height: metadata.height };
  }));
  const scale = await validateUniformScale(manifest, dimensions);
  const width = scaled(manifest.source.width, scale);
  const height = scaled(manifest.source.height, scale);
  const hard = await buildHard(manifest, files, scale, width, height);
  const feather = await buildFeather(manifest, files, scale, width, height);
  const hardPreviewPath = previewPath(options.outputPath, "hard");
  const featherPreviewPath = previewPath(options.outputPath, "feather");
  const comparisonPreviewPath = previewPath(options.outputPath, "compare");
  await encodeRaw(hard, width, height, "png", hardPreviewPath);
  await encodeRaw(feather, width, height, "png", featherPreviewPath);
  await sharp({ create: { width: width * 2, height, channels: 4, background: "transparent" } }).composite([
    { input: await sharp(hard, { raw: { width, height, channels: 4 } }).png().toBuffer(), left: 0, top: 0 },
    { input: await sharp(feather, { raw: { width, height, channels: 4 } }).png().toBuffer(), left: width, top: 0 }
  ]).png().toFile(comparisonPreviewPath);
  await encodeRaw(options.mode === "hard" ? hard : feather, width, height, options.format, options.outputPath);
  return { scale, width, height, outputPath: options.outputPath, hardPreviewPath, featherPreviewPath, comparisonPreviewPath };
}
