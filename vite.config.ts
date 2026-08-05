import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { defineConfig } from "vitest/config";

const currentDirectory = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: resolve(currentDirectory, "src/client"),
  build: {
    outDir: resolve(currentDirectory, "dist/client"),
    emptyOutDir: true,
    sourcemap: false
  },
  test: {
    root: currentDirectory
  }
});
