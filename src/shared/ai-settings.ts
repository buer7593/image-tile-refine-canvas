export type AiProviderId = "openai" | "gemini";

export type PublicProviderSettings = {
  configured: boolean;
  hasApiKey: boolean;
  baseUrl: string;
  model: string;
};

export type PublicAiSettings = {
  activeProvider: AiProviderId | null;
  providers: Record<AiProviderId, PublicProviderSettings>;
};

export type SaveProviderSettings = {
  baseUrl: string;
  model: string;
  apiKey?: string;
};

export type ResolvedProviderSettings = {
  baseUrl: string;
  model: string;
  apiKey: string;
};

export function isAiProviderId(value: unknown): value is AiProviderId {
  return value === "openai" || value === "gemini";
}
