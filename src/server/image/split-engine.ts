import type { Rect, SplitSpec, TileRecord } from "../../shared/contracts.js";
import { normalizeSplitSpec } from "../../shared/validation.js";

function gridBoundaries(length: number, count: number): number[] {
  const quotient = Math.floor(length / count);
  const remainder = length % count;
  const boundaries = [0];
  for (let index = 0; index < count; index += 1) {
    boundaries.push(boundaries[index]! + quotient + (index < remainder ? 1 : 0));
  }
  return boundaries;
}

function manualBoundaries(length: number, lines: number[]): number[] {
  const inner = [...new Set(lines.map((line) => Math.round(line * length)))]
    .filter((value) => value > 0 && value < length)
    .sort((left, right) => left - right);
  if (inner.length !== lines.length) {
    throw new Error("SPLIT_ZERO_CORE: manual lines collapse at this image size");
  }
  return [0, ...inner, length];
}

function overlapPixels(spec: SplitSpec, coreSize: number): number {
  return spec.overlap.unit === "pixels"
    ? Math.round(spec.overlap.value)
    : Math.round(coreSize * spec.overlap.value / 100);
}

function expandedRect(core: Rect, row: number, column: number, rowCount: number, columnCount: number, width: number, height: number, spec: SplitSpec): Rect {
  const xOverlap = overlapPixels(spec, core.width);
  const yOverlap = overlapPixels(spec, core.height);
  const left = column > 0 ? Math.min(xOverlap, core.x) : 0;
  const right = column + 1 < columnCount ? Math.min(xOverlap, width - (core.x + core.width)) : 0;
  const top = row > 0 ? Math.min(yOverlap, core.y) : 0;
  const bottom = row + 1 < rowCount ? Math.min(yOverlap, height - (core.y + core.height)) : 0;
  return { x: core.x - left, y: core.y - top, width: core.width + left + right, height: core.height + top + bottom };
}

export function buildTileGeometry(width: number, height: number, input: SplitSpec): TileRecord[] {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error("IMAGE_DIMENSIONS_INVALID: width and height must be positive integers");
  }
  const spec = normalizeSplitSpec(input);
  const xs = spec.mode === "grid" ? gridBoundaries(width, spec.columns!) : manualBoundaries(width, spec.verticalLines);
  const ys = spec.mode === "grid" ? gridBoundaries(height, spec.rows!) : manualBoundaries(height, spec.horizontalLines);
  const columnCount = xs.length - 1;
  const rowCount = ys.length - 1;
  const tiles: TileRecord[] = [];
  for (let row = 0; row < rowCount; row += 1) {
    for (let column = 0; column < columnCount; column += 1) {
      const core: Rect = { x: xs[column]!, y: ys[row]!, width: xs[column + 1]! - xs[column]!, height: ys[row + 1]! - ys[row]! };
      if (core.width <= 0 || core.height <= 0) throw new Error(`SPLIT_ZERO_CORE: row ${row + 1}, column ${column + 1}`);
      const suffix = `r${String(row + 1).padStart(2, "0")}_c${String(column + 1).padStart(2, "0")}`;
      tiles.push({
        tileId: suffix,
        row: row + 1,
        column: column + 1,
        core,
        expanded: expandedRect(core, row, column, rowCount, columnCount, width, height, spec),
        fileName: `tile_${suffix}.png`
      });
    }
  }
  return tiles;
}
