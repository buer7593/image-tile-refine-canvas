import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig, type ServerConfig } from "../config.js";
import { AppDatabase } from "../database.js";
import { createRequestHandler } from "./routes.js";

export type HttpApplication = { server: Server; database: AppDatabase; config: ServerConfig; close(): Promise<void> };

export function createHttpServer(overrides: Partial<ServerConfig> = {}): HttpApplication {
  const config = { ...loadConfig(), ...overrides };
  const database = new AppDatabase(join(config.dataRoot, "app.sqlite"));
  database.recoverInterruptedJobs();
  const handler = createRequestHandler(config, database);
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
