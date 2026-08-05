import type { AiProviderId } from "../../shared/ai-settings.js";
import type { AiSettingsStore } from "../settings/ai-settings-store.js";
import { GeminiProvider } from "./gemini-provider.js";
import { OpenAICompatibleProvider } from "./openai-compatible-provider.js";
import type { RefineProvider } from "./provider.js";
import { ProviderError } from "./provider.js";

export async function createProvider(provider: AiProviderId, settings: AiSettingsStore): Promise<RefineProvider> {
  const resolved = await settings.resolveProvider(provider);
  if (!resolved) throw new ProviderError("AI_PROVIDER_NOT_CONFIGURED", "AI image provider is not configured");
  return provider === "gemini"
    ? new GeminiProvider(resolved)
    : new OpenAICompatibleProvider(resolved);
}
