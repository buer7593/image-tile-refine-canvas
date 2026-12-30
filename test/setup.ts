import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll } from "vitest";

// Each isolated test file owns just this directory, including SQLite and image fixtures.
// Vitest runs the returned cleanup after the suite's own teardown closes its servers.
beforeAll(async () => {
  const directory = await mkdtemp(join(tmpdir(), "tile-suite-"));
  const previous = new Map<string, string | undefined>();
  for (const name of ["TEMP", "TMP", "TMPDIR", "IMAGE_REFINE_DATA_ROOT", "IMAGE_TILE_DATA_ROOT", "IMAGE_REFINE_CLIENT_ROOT"]) {
    previous.set(name, process.env[name]);
    process.env[name] = name.startsWith("IMAGE_") ? join(directory, name) : directory;
  }
  return async () => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  };
});
