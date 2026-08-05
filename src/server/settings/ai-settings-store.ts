import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type {
  AiProviderId,
  PublicAiSettings,
  ResolvedProviderSettings,
  SaveProviderSettings
} from "../../shared/ai-settings.js";
import type { SecretProtector } from "../security/secret-protector.js";

type StoredProviderSettings = {
  baseUrl: string;
  model: string;
  encryptedApiKey: string;
};

type StoredAiSettings = {
  schemaVersion: 1;
  activeProvider: AiProviderId | null;
  providers: Partial<Record<AiProviderId, StoredProviderSettings>>;
};

function emptySettings(): StoredAiSettings {
  return { schemaVersion: 1, activeProvider: null, providers: {} };
}

function validateBaseUrl(value: string): string {
  const input = value.trim();
  let url: URL;
  try { url = new URL(input); }
  catch { throw new Error("AI_BASE_URL_INVALID: Base URL must be an absolute HTTP URL"); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("AI_BASE_URL_INVALID: Base URL must use HTTP or HTTPS");
  url.hash = "";
  return url.toString().replace(/\/$/, "");
}

function validateModel(value: string): string {
  const model = value.trim();
  if (!model) throw new Error("AI_MODEL_REQUIRED: Model is required");
  return model;
}

function publicProvider(settings: StoredProviderSettings | undefined) {
  return settings
    ? { configured: true, hasApiKey: true, baseUrl: settings.baseUrl, model: settings.model }
    : { configured: false, hasApiKey: false, baseUrl: "", model: "" };
}

export class AiSettingsStore {
  private loaded = false;
  private persisted = false;
  private settings: StoredAiSettings = emptySettings();

  constructor(
    private readonly path: string,
    private readonly protector: SecretProtector,
    private readonly environmentFallback?: ResolvedProviderSettings
  ) {}

  private async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const parsed = JSON.parse(await readFile(this.path, "utf8")) as StoredAiSettings;
      if (parsed.schemaVersion !== 1 || !parsed.providers || typeof parsed.providers !== "object") throw new Error("invalid schema");
      this.settings = parsed;
      this.persisted = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("AI_SETTINGS_INVALID: AI settings file is invalid");
      this.settings = emptySettings();
      this.persisted = false;
    }
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(this.settings, null, 2)}\n`, "utf8");
    await rename(temporary, this.path);
    this.persisted = true;
  }

  async publicState(): Promise<PublicAiSettings> {
    await this.load();
    if (!this.persisted && this.environmentFallback) {
      return {
        activeProvider: "openai",
        providers: {
          openai: {
            configured: true,
            hasApiKey: true,
            baseUrl: this.environmentFallback.baseUrl,
            model: this.environmentFallback.model
          },
          gemini: publicProvider(undefined)
        }
      };
    }
    return {
      activeProvider: this.settings.activeProvider,
      providers: {
        openai: publicProvider(this.settings.providers.openai),
        gemini: publicProvider(this.settings.providers.gemini)
      }
    };
  }

  async saveProvider(provider: AiProviderId, input: SaveProviderSettings): Promise<PublicAiSettings> {
    await this.load();
    const previous = this.settings.providers[provider];
    const apiKey = input.apiKey;
    if (!previous && (!apiKey || !apiKey.trim())) throw new Error("AI_API_KEY_REQUIRED: API Key is required for first save");
    const encryptedApiKey = apiKey && apiKey.trim() ? await this.protector.protect(apiKey) : previous!.encryptedApiKey;
    this.settings.providers[provider] = {
      baseUrl: validateBaseUrl(input.baseUrl),
      model: validateModel(input.model),
      encryptedApiKey
    };
    await this.persist();
    return this.publicState();
  }

  async setActiveProvider(provider: AiProviderId | null): Promise<PublicAiSettings> {
    await this.load();
    if (provider && !this.settings.providers[provider]) {
      if (provider === "openai" && !this.persisted && this.environmentFallback) return this.publicState();
      throw new Error("AI_PROVIDER_NOT_CONFIGURED: Provider is not configured");
    }
    this.settings.activeProvider = provider;
    await this.persist();
    return this.publicState();
  }

  async clearProvider(provider: AiProviderId): Promise<PublicAiSettings> {
    await this.load();
    delete this.settings.providers[provider];
    if (this.settings.activeProvider === provider) this.settings.activeProvider = null;
    await this.persist();
    return this.publicState();
  }

  async resolveProvider(provider: AiProviderId): Promise<ResolvedProviderSettings | null> {
    await this.load();
    const settings = this.settings.providers[provider];
    if (!settings) return provider === "openai" && !this.persisted && this.environmentFallback
      ? this.environmentFallback
      : null;
    let apiKey: string;
    try { apiKey = await this.protector.unprotect(settings.encryptedApiKey); }
    catch { throw new Error("AI_SECRET_DECRYPT_FAILED: Saved API Key could not be decrypted"); }
    return { baseUrl: settings.baseUrl, model: settings.model, apiKey };
  }

  async resolveActiveProvider(): Promise<{ provider: AiProviderId; settings: ResolvedProviderSettings } | null> {
    await this.load();
    if (this.settings.activeProvider) {
      const settings = await this.resolveProvider(this.settings.activeProvider);
      return settings ? { provider: this.settings.activeProvider, settings } : null;
    }
    if (!this.persisted && this.environmentFallback) return { provider: "openai", settings: this.environmentFallback };
    return null;
  }
}
