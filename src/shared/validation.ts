import type { Rect, SplitManifest, SplitSpec, TileRecord } from "./contracts.js";
import { MAX_OVERLAP_PERCENT } from "./split-geometry.js";

function fail(message: string): never {
  throw new Error(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fail(`${label} must be a finite number`);
  }
  return value;
}

function positiveInteger(value: unknown, label: string): number {
  const number = finiteNumber(value, label);
  if (!Number.isInteger(number) || number <= 0) {
    return fail(`${label} must be a positive integer`);
  }
  return number;
}

function normalizeLines(value: unknown, label: string): number[] {
  if (!Array.isArray(value)) {
    return fail(`${label} must be an array`);
  }
  const normalized = value.map((item, index) => {
    const line = finiteNumber(item, `${label}[${index}]`);
    if (line <= 0 || line >= 1) {
      return fail(`${label} values must be between 0 and 1`);
    }
    return line;
  });
  return [...new Set(normalized)].sort((left, right) => left - right);
}

export function normalizeSplitSpec(input: SplitSpec): SplitSpec {
  if (!isRecord(input) || (input.mode !== "grid" && input.mode !== "manual")) {
    return fail("split mode must be grid or manual");
  }
  if (!isRecord(input.overlap) || (input.overlap.unit !== "percent" && input.overlap.unit !== "pixels")) {
    return fail("overlap unit must be percent or pixels");
  }
  const overlapValue = finiteNumber(input.overlap.value, "overlap value");
  if (overlapValue < 0 || (input.overlap.unit === "percent" && overlapValue > MAX_OVERLAP_PERCENT)) {
    return fail("overlap value is outside the supported range");
  }

  const result: SplitSpec = {
    mode: input.mode,
    verticalLines: normalizeLines(input.verticalLines, "verticalLines"),
    horizontalLines: normalizeLines(input.horizontalLines, "horizontalLines"),
    overlap: { unit: input.overlap.unit, value: overlapValue }
  };

  if (input.mode === "grid") {
    const rows = positiveInteger(input.rows, "rows");
    const columns = positiveInteger(input.columns, "columns");
    if (rows > 32 || columns > 32) {
      return fail("grid rows and columns must not exceed 32");
    }
    result.rows = rows;
    result.columns = columns;
  }

  return result;
}

function validateRect(value: unknown, label: string): asserts value is Rect {
  if (!isRecord(value)) {
    return fail(`${label} must be an object`);
  }
  positiveInteger(value.width, `${label}.width`);
  positiveInteger(value.height, `${label}.height`);
  const x = finiteNumber(value.x, `${label}.x`);
  const y = finiteNumber(value.y, `${label}.y`);
  if (!Number.isInteger(x) || x < 0 || !Number.isInteger(y) || y < 0) {
    return fail(`${label} origin must use non-negative integers`);
  }
}

function validateTile(value: unknown, index: number): asserts value is TileRecord {
  if (!isRecord(value)) {
    return fail(`tiles[${index}] must be an object`);
  }
  if (typeof value.tileId !== "string" || !value.tileId) {
    return fail(`tiles[${index}].tileId is required`);
  }
  if (typeof value.fileName !== "string" || !value.fileName) {
    return fail(`tiles[${index}].fileName is required`);
  }
  positiveInteger(value.row, `tiles[${index}].row`);
  positiveInteger(value.column, `tiles[${index}].column`);
  validateRect(value.core, `tiles[${index}].core`);
  validateRect(value.expanded, `tiles[${index}].expanded`);
}

export function validateManifest(input: unknown): asserts input is SplitManifest {
  if (!isRecord(input) || input.schemaVersion !== 1) {
    return fail("manifest schemaVersion must be 1");
  }
  if (typeof input.taskId !== "string" || !input.taskId) {
    return fail("manifest taskId is required");
  }
  if (!isRecord(input.source)) {
    return fail("manifest source is required");
  }
  if (typeof input.source.fileName !== "string" || !input.source.fileName) {
    return fail("source fileName is required");
  }
  if (typeof input.source.sha256 !== "string" || !/^[a-f\d]{64}$/i.test(input.source.sha256)) {
    return fail("source sha256 must contain 64 hexadecimal characters");
  }
  positiveInteger(input.source.width, "source width");
  positiveInteger(input.source.height, "source height");
  if (typeof input.source.colorSpace !== "string" || !input.source.colorSpace) {
    return fail("source colorSpace is required");
  }
  normalizeSplitSpec(input.split as SplitSpec);
  if (!Array.isArray(input.tiles) || input.tiles.length === 0) {
    return fail("manifest tiles must not be empty");
  }

  const tileIds = new Set<string>();
  const positions = new Set<string>();
  input.tiles.forEach((tile, index) => {
    validateTile(tile, index);
    if (tileIds.has(tile.tileId)) {
      return fail(`duplicate tileId: ${tile.tileId}`);
    }
    const position = `${tile.row}:${tile.column}`;
    if (positions.has(position)) {
      return fail(`duplicate tile position: ${position}`);
    }
    tileIds.add(tile.tileId);
    positions.add(position);
  });

  if (input.expectedScale !== "auto") {
    const scale = finiteNumber(input.expectedScale, "expectedScale");
    if (scale <= 0) {
      return fail("expectedScale must be positive");
    }
  }
  if (typeof input.createdAt !== "string" || Number.isNaN(Date.parse(input.createdAt))) {
    return fail("createdAt must be an ISO date");
  }
  if (typeof input.toolVersion !== "string" || !input.toolVersion) {
    return fail("toolVersion is required");
  }
}
