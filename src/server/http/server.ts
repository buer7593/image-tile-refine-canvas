import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig, type ServerConfig } from "../config.js";
import { AppDatabase } from "../database.js";
import type { SecretProtector } from "../security/secret-protector.js";
import { WindowsDpapiSecretProtector } from "../security/windows-dpapi-secret-protector.js";
import { AiSettingsStore } from "../settings/ai-settings-store.js";
import { createRequestHandler } from "./routes.js";

export type HttpApplication = { server: Server; database: AppDatabase; config: ServerConfig; close(): Promise<void> };

export function createHttpServer(
  overrides: Partial<ServerConfig> = {},
  dependencies: { secretProtector?: SecretProtector } = {}
): HttpApplication {
  const config = { ...loadConfig(), ...overrides };
  const database = new AppDatabase(join(config.dataRoot, "app.sqlite"));
  database.recoverInterruptedJobs();
  const environmentFallback = config.aiBaseUrl && config.aiModel && config.aiApiKey
    ? { baseUrl: config.aiBaseUrl, model: config.aiModel, apiKey: config.aiApiKey }
    : undefined;
  const settings = new AiSettingsStore(
    join(config.dataRoot, "ai-settings.json"),
    dependencies.secretProtector ?? new WindowsDpapiSecretProtector(),
    environmentFallback
  );
  const handler = createRequestHandler(config, database, settings);
  const server = createServer((request, response) => { void handler(request, response); });
  return {
    server,
    database,
    config,
    close: () => new Promise((resolve, reject) => server.close((error) => {
      database.close();
      if (error) reject(error); else resolve();
    }))
  };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const app = createHttpServer();
  app.server.listen(app.config.port, app.config.host, () => {
    process.stdout.write(`Image Tile Refine Canvas listening on http://${app.config.host}:${app.config.port}\n`);
  });
}
