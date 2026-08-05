import { join } from "node:path";

export type ServerConfig = {
  dataRoot: string;
  clientRoot: string;
  host: string;
  port: number;
  maxUploadBytes: number;
  maxPixels: number;
  aiBaseUrl?: string;
  aiModel?: string;
  aiApiKey?: string;
};

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): ServerConfig {
  const localAppData = environment.LOCALAPPDATA ?? join(process.cwd(), ".local-data");
  const parsePositive = (value: string | undefined, fallback: number): number => {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
  };
  const config: ServerConfig = {
    dataRoot: environment.IMAGE_REFINE_DATA_ROOT ?? environment.IMAGE_TILE_DATA_ROOT ?? join(localAppData, "ImageTileRefineCanvas"),
    clientRoot: environment.IMAGE_REFINE_CLIENT_ROOT ?? join(process.cwd(), "dist", "client"),
    host: environment.IMAGE_REFINE_HOST ?? environment.IMAGE_TILE_HOST ?? "127.0.0.1",
    port: parsePositive(environment.PORT ?? environment.IMAGE_TILE_PORT, 4173),
    maxUploadBytes: parsePositive(environment.IMAGE_TILE_MAX_UPLOAD_BYTES, 256 * 1024 * 1024),
    maxPixels: parsePositive(environment.IMAGE_TILE_MAX_PIXELS, 200_000_000)
  };
  if (environment.IMAGE_AI_BASE_URL) config.aiBaseUrl = environment.IMAGE_AI_BASE_URL;
  if (environment.IMAGE_AI_MODEL) config.aiModel = environment.IMAGE_AI_MODEL;
  if (environment.IMAGE_AI_API_KEY) config.aiApiKey = environment.IMAGE_AI_API_KEY;
  return config;
}
