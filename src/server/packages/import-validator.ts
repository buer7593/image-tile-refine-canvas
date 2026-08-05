import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { unzipSync } from "fflate";
import type { SplitManifest } from "../../shared/contracts.js";
import { validateManifest } from "../../shared/validation.js";
import { assertSafeZipPath } from "./package-service.js";

export type ImportedMatch = { tileId: string; fileName: string; entryName: string; bytes: Uint8Array };
export type ImportValidation = {
  matches: ImportedMatch[];
  missing: string[];
  duplicates: string[];
  unexpected: string[];
  requiresManualMapping: boolean;
};

export async function importRefinedPackage(input: Uint8Array | Buffer | string, manifest: SplitManifest, manualMapping: Record<string, string> = {}): Promise<ImportValidation> {
  validateManifest(manifest);
  const bytes = typeof input === "string" ? await readFile(input) : input;
  const entries = unzipSync(bytes);
  for (const name of Object.keys(entries)) assertSafeZipPath(name);
  const ignored = new Set(["00_整图参考.png", "01_分块联系表.png", "split-manifest.json"]);
  const expectedByName = new Map(manifest.tiles.map((tile) => [tile.fileName, tile]));
  const expectedById = new Map(manifest.tiles.map((tile) => [tile.tileId, tile]));
  const matches: ImportedMatch[] = [];
  const assigned = new Map<string, number>();
  const unexpected: string[] = [];

  for (const [entryName, entryBytes] of Object.entries(entries)) {
    if (entryName.endsWith("/") || ignored.has(entryName)) continue;
    const fileName = basename(entryName.replaceAll("\\", "/"));
    const mappedId = manualMapping[entryName] ?? manualMapping[fileName];
    const tile = mappedId ? expectedById.get(mappedId) : expectedByName.get(fileName);
    if (!tile) {
      unexpected.push(entryName);
      continue;
    }
    assigned.set(tile.tileId, (assigned.get(tile.tileId) ?? 0) + 1);
    matches.push({ tileId: tile.tileId, fileName, entryName, bytes: entryBytes });
  }
  const duplicates = [...assigned.entries()].filter(([, count]) => count > 1).map(([tileId]) => tileId).sort();
  const missing = manifest.tiles.filter((tile) => !assigned.has(tile.tileId)).map((tile) => tile.tileId);
  unexpected.sort();
  return { matches, missing, duplicates, unexpected, requiresManualMapping: missing.length > 0 || duplicates.length > 0 || unexpected.length > 0 };
}
