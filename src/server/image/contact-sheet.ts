import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import sharp from "sharp";
import type { TileRecord } from "../../shared/contracts.js";

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&apos;" })[character]!);
}

export async function writeContactSheet(tilePaths: string[], tiles: TileRecord[], outputPath: string): Promise<string> {
  if (tilePaths.length !== tiles.length || tiles.length === 0) throw new Error("CONTACT_SHEET_TILES_INVALID");
  const columns = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(tiles.length))));
  const rows = Math.ceil(tiles.length / columns);
  const cellWidth = 240;
  const cellHeight = 200;
  const composites: Parameters<ReturnType<typeof sharp>["composite"]>[0] = [];
  for (let index = 0; index < tilePaths.length; index += 1) {
    const left = (index % columns) * cellWidth + 8;
    const top = Math.floor(index / columns) * cellHeight + 30;
    const thumbnail = await sharp(tilePaths[index]!).resize({ width: cellWidth - 16, height: cellHeight - 38, fit: "contain", background: "#20232a" }).png().toBuffer();
    composites.push({ input: thumbnail, left, top });
    const label = Buffer.from(`<svg width="${cellWidth}" height="28"><text x="8" y="20" font-family="sans-serif" font-size="16" fill="white">${escapeXml(tiles[index]!.tileId)}</text></svg>`);
    composites.push({ input: label, left: (index % columns) * cellWidth, top: Math.floor(index / columns) * cellHeight });
  }
  await mkdir(dirname(outputPath), { recursive: true });
  await sharp({ create: { width: columns * cellWidth, height: rows * cellHeight, channels: 4, background: "#111318" } }).composite(composites).png().toFile(outputPath);
  return outputPath;
}
