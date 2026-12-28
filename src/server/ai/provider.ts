export type RefineInput = {
  tilePath: string;
  fullReferencePath?: string;
  prompt: string;
  model: string;
  signal: AbortSignal;
  beforeRequest?: () => void;
};

export type RefineOutput = { bytes: Uint8Array; mimeType: string; requestId?: string };

export interface RefineProvider {
  refine(input: RefineInput): Promise<RefineOutput>;
}

export class ProviderError extends Error {
  constructor(readonly code: string, message: string, readonly status?: number, readonly requestId?: string) {
    super(`${code}: ${message}`);
    this.name = "ProviderError";
  }
}
