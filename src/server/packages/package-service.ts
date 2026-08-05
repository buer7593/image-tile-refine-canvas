import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import type { SplitManifest } from "../../shared/contracts.js";
import { validateManifest } from "../../shared/validation.js";

export function assertSafeZipPath(name: string): void {
  const normalized = name.replaceAll("\\", "/");
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized) || normalized.split("/").some((segment) => segment === ".." || segment === "")) {
    throw new Error(`ZIP_PATH_UNSAFE: ${name}`);
  }
}

export async function exportTaskPackage(taskDirectory: string, manifest: SplitManifest, outputPath?: string): Promise<Uint8Array> {
  validateManifest(manifest);
  const entries: Record<string, Uint8Array> = {
    "00_整图参考.png": await readFile(join(taskDirectory, "00_整图参考.png")),
    "01_分块联系表.png": await readFile(join(taskDirectory, "01_分块联系表.png")),
    "split-manifest.json": strToU8(JSON.stringify(manifest, null, 2))
  };
  for (const tile of manifest.tiles) {
    const name = `tiles/${tile.fileName}`;
    assertSafeZipPath(name);
    entries[name] = await readFile(join(taskDirectory, "tiles", tile.fileName));
  }
  const archive = zipSync(entries, { level: 6 });
  if (outputPath) await writeFile(outputPath, archive);
  return archive;
}
