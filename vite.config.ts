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
    root: currentDirectory,
    setupFiles: [resolve(currentDirectory, "test/setup.ts")],
    // No workstation credentials or real upstream when tests start a local HTTP server.
    env: {
      IMAGE_AI_BASE_URL: "", IMAGE_AI_MODEL: "", IMAGE_AI_API_KEY: "",
      IMAGE_TILE_MAX_UPLOAD_BYTES: "", IMAGE_TILE_MAX_PIXELS: "",
      IMAGE_REFINE_HOST: "127.0.0.1", IMAGE_TILE_HOST: "127.0.0.1",
      IMAGE_TILE_PORT: "", PORT: ""
    }
  }
});
