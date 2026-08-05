import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { SecretProtector } from "../src/server/security/secret-protector.js";
import { AiSettingsStore } from "../src/server/settings/ai-settings-store.js";

class MemoryProtector implements SecretProtector {
  async protect(value: string) { return `cipher:${Buffer.from(value, "utf8").toString("base64")}`; }
  async unprotect(value: string) { return Buffer.from(value.replace(/^cipher:/, ""), "base64").toString("utf8"); }
}

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "tile-ai-settings-"));
  const path = join(directory, "ai-settings.json");
  return { path, store: new AiSettingsStore(path, new MemoryProtector()) };
}

describe("AI settings store", () => {
  it("persists provider settings without exposing the secret", async () => {
    const { path, store } = await setup();
    await store.saveProvider("openai", { baseUrl: "https://api.example.com", model: "image-1", apiKey: "secret-value" });
    await store.setActiveProvider("openai");

    const state = await store.publicState();
    expect(state).toMatchObject({
      activeProvider: "openai",
      providers: {
        openai: { configured: true, hasApiKey: true, baseUrl: "https://api.example.com", model: "image-1" },
        gemini: { configured: false, hasApiKey: false }
      }
    });
    expect(JSON.stringify(state)).not.toContain("secret-value");
    const disk = await readFile(path, "utf8");
    expect(disk).not.toContain("secret-value");
    expect(disk).toContain("encryptedApiKey");
  });

  it("keeps the encrypted key when settings are updated without a new key", async () => {
    const { path, store } = await setup();
    await store.saveProvider("gemini", { baseUrl: "https://generativelanguage.googleapis.com", model: "gemini-image", apiKey: "gemini-secret" });
    await store.saveProvider("gemini", { baseUrl: "https://proxy.example.com", model: "gemini-image-v2" });

    const restored = new AiSettingsStore(path, new MemoryProtector());
    expect(await restored.resolveProvider("gemini")).toEqual({
      baseUrl: "https://proxy.example.com",
      model: "gemini-image-v2",
      apiKey: "gemini-secret"
    });
  });

  it("refuses incomplete activation and clears an active provider", async () => {
    const { store } = await setup();
    await expect(store.setActiveProvider("openai")).rejects.toThrow(/AI_PROVIDER_NOT_CONFIGURED/);
    await store.saveProvider("openai", { baseUrl: "https://api.example.com", model: "image-1", apiKey: "secret" });
    await store.setActiveProvider("openai");
    await store.clearProvider("openai");
    expect(await store.publicState()).toMatchObject({ activeProvider: null, providers: { openai: { configured: false, hasApiKey: false } } });
    expect(await store.resolveProvider("openai")).toBeNull();
  });

  it("validates URLs, models and first-save keys", async () => {
    const { store } = await setup();
    await expect(store.saveProvider("openai", { baseUrl: "file:///secret", model: "image", apiKey: "key" })).rejects.toThrow(/AI_BASE_URL_INVALID/);
    await expect(store.saveProvider("openai", { baseUrl: "https://api.example.com", model: " ", apiKey: "key" })).rejects.toThrow(/AI_MODEL_REQUIRED/);
    await expect(store.saveProvider("openai", { baseUrl: "https://api.example.com", model: "image" })).rejects.toThrow(/AI_API_KEY_REQUIRED/);
  });

  it("uses a complete legacy environment fallback only until the user persists a choice", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tile-ai-settings-env-"));
    const path = join(directory, "ai-settings.json");
    const fallback = { baseUrl: "https://legacy.example.com", model: "legacy-image", apiKey: "legacy-secret" };
    const store = new AiSettingsStore(path, new MemoryProtector(), fallback);

    expect(await store.publicState()).toMatchObject({
      activeProvider: "openai",
      providers: { openai: { configured: true, hasApiKey: true, baseUrl: fallback.baseUrl, model: fallback.model } }
    });
    expect(JSON.stringify(await store.publicState())).not.toContain(fallback.apiKey);
    expect(await store.resolveActiveProvider()).toEqual({ provider: "openai", settings: fallback });

    await store.setActiveProvider(null);
    expect(await store.publicState()).toMatchObject({ activeProvider: null });
    expect(await store.resolveActiveProvider()).toBeNull();

    const restored = new AiSettingsStore(path, new MemoryProtector(), fallback);
    expect(await restored.resolveActiveProvider()).toBeNull();
  });
});
