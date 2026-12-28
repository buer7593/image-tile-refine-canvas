import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import Busboy from "busboy";
import type { SplitManifest, SplitSpec } from "../../shared/contracts.js";
import { isAiProviderId, type AiProviderId } from "../../shared/ai-settings.js";
import { normalizeSplitSpec } from "../../shared/validation.js";
import { createProvider } from "../ai/provider-factory.js";
import type { ServerConfig } from "../config.js";
import { AppDatabase } from "../database.js";
import { writeContactSheet } from "../image/contact-sheet.js";
import { decodeSource, writeTiles, type DecodedSource } from "../image/decoder.js";
import { buildTileGeometry } from "../image/split-engine.js";
import { stitchTiles, type StitchFormat } from "../image/stitch-engine.js";
import { JobRunner } from "../jobs/job-runner.js";
import { importRefinedPackage } from "../packages/import-validator.js";
import { exportTaskPackage } from "../packages/package-service.js";
import { safeChild, taskDir } from "../workspace.js";
import { AiSettingsStore } from "../settings/ai-settings-store.js";

const TOOL_VERSION = "0.1.6";

class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) { super(message); }
}

type MultipartFile = { fieldName: string; fileName: string; mimeType: string; bytes: Buffer };
type MultipartResult = { fields: Record<string, string>; files: MultipartFile[] };

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  const bytes = Buffer.from(JSON.stringify(value));
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": bytes.length, "cache-control": "no-store" });
  response.end(bytes);
}

async function readBody(request: IncomingMessage, maximum: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > maximum) throw new ApiError(413, "UPLOAD_TOO_LARGE", "Request body exceeds the configured limit");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

async function readJson(request: IncomingMessage, maximum = 2 * 1024 * 1024): Promise<Record<string, unknown>> {
  const body = await readBody(request, maximum);
  try {
    const value = JSON.parse(body.toString("utf8")) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("not object");
    return value as Record<string, unknown>;
  } catch {
    throw new ApiError(400, "JSON_INVALID", "Request body must be a JSON object");
  }
}

async function readMultipart(request: IncomingMessage, maximum: number): Promise<MultipartResult> {
  const contentType = request.headers["content-type"];
  if (!contentType?.startsWith("multipart/form-data")) throw new ApiError(415, "MULTIPART_REQUIRED", "Request must use multipart/form-data");
  return new Promise((resolvePromise, rejectPromise) => {
    const fields: Record<string, string> = {};
    const files: MultipartFile[] = [];
    let failed = false;
    let busboy: ReturnType<typeof Busboy>;
    try { busboy = Busboy({ headers: request.headers, limits: { fileSize: maximum, files: 8, fields: 16 } }); }
    catch { rejectPromise(new ApiError(400, "MULTIPART_INVALID", "Multipart request is invalid")); return; }
    busboy.on("field", (name, value) => { fields[name] = value; });
    busboy.on("file", (fieldName, stream, info) => {
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("limit", () => { failed = true; rejectPromise(new ApiError(413, "UPLOAD_TOO_LARGE", "Uploaded file exceeds the configured limit")); });
      stream.on("end", () => {
        if (!failed) files.push({ fieldName, fileName: basename(info.filename || "upload.bin"), mimeType: info.mimeType, bytes: Buffer.concat(chunks) });
      });
    });
    busboy.on("error", () => rejectPromise(new ApiError(400, "MULTIPART_INVALID", "Multipart request is invalid")));
    busboy.on("finish", () => { if (!failed) resolvePromise({ fields, files }); });
    request.pipe(busboy);
  });
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ApiError(400, "FIELD_REQUIRED", `${label} is required`);
  return value;
}

function safeId(value: string, label: string): string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new ApiError(400, "ID_INVALID", `${label} is invalid`);
  return value;
}

function extensionFor(format: StitchFormat): string { return format === "jpeg" ? "jpg" : format === "tiff" ? "tif" : format; }
function mimeFor(format: StitchFormat): string { return format === "jpeg" ? "image/jpeg" : format === "tiff" ? "image/tiff" : `image/${format}`; }

const staticMimeTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml; charset=utf-8",
  ".webp": "image/webp"
};

async function tryServeClient(path: string, request: IncomingMessage, response: ServerResponse, clientRoot: string): Promise<boolean> {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (path.startsWith("/api/")) return false;
  const root = resolve(clientRoot);
  const relativePath = path === "/" ? "index.html" : path.replace(/^\/+/, "");
  let location = resolve(root, relativePath);
  if (location !== root && !location.startsWith(`${root}${sep}`)) throw new ApiError(403, "CLIENT_PATH_UNSAFE", "Client path is outside the build directory");
  try {
    const metadata = await stat(location);
    if (!metadata.isFile()) return false;
  } catch {
    if (extname(relativePath)) return false;
    location = resolve(root, "index.html");
    try { await stat(location); } catch { return false; }
  }
  const metadata = await stat(location);
  response.writeHead(200, {
    "content-type": staticMimeTypes[extname(location).toLowerCase()] ?? "application/octet-stream",
    "content-length": metadata.size,
    "cache-control": extname(location) === ".html" ? "no-cache" : "public, max-age=31536000, immutable",
    "x-content-type-options": "nosniff"
  });
  if (request.method === "HEAD") response.end(); else createReadStream(location).pipe(response);
  return true;
}

export function createRequestHandler(
  config: ServerConfig,
  database: AppDatabase,
  settings: AiSettingsStore
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  async function buildRunner(batchId: string): Promise<JobRunner> {
    const batch = database.getRefineBatch(batchId);
    if (!batch) throw new ApiError(404, "BATCH_NOT_FOUND", "Refine batch was not found");
    const task = database.getSplitTask(batch.taskId);
    if (!task) throw new ApiError(404, "TASK_NOT_FOUND", "Split task was not found");
    const provider = await createProvider(batch.provider, settings);
    return new JobRunner(database, async (item, signal, beforeRequest) => {
      const tile = task.manifest.tiles.find((candidate) => candidate.tileId === item.tileId);
      if (!tile) throw new Error("TILE_NOT_FOUND");
      const output = await provider.refine({
        tilePath: safeChild(task.taskDirectory, `tiles/${tile.fileName}`),
        ...(batch.fullReference ? { fullReferencePath: safeChild(task.taskDirectory, "00_整图参考.png") } : {}),
        prompt: batch.prompt,
        model: batch.model,
        beforeRequest,
        signal
      });
      const refinedDirectory = safeChild(task.taskDirectory, "refined");
      await mkdir(refinedDirectory, { recursive: true });
      await writeFile(safeChild(refinedDirectory, `${tile.tileId}.img`), output.bytes);
    }, 2, "request");
  }

  return async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      const path = decodeURIComponent(url.pathname);
      if (request.method === "GET" && path === "/api/health") {
        const active = await settings.resolveActiveProvider();
        const ai = active
          ? { configured: true, provider: active.provider, model: active.settings.model }
          : { configured: false };
        sendJson(response, 200, { ok: true, service: "image-tile-refine-canvas", version: TOOL_VERSION, ai }); return;
      }

      if (request.method === "GET" && path === "/api/settings/ai") {
        sendJson(response, 200, await settings.publicState()); return;
      }

      const providerSettingsMatch = path.match(/^\/api\/settings\/ai\/providers\/([^/]+)$/);
      if (providerSettingsMatch && (request.method === "PUT" || request.method === "DELETE")) {
        const provider = providerSettingsMatch[1];
        if (!isAiProviderId(provider)) throw new ApiError(404, "AI_PROVIDER_NOT_FOUND", "AI provider was not found");
        if (request.method === "DELETE") {
          sendJson(response, 200, await settings.clearProvider(provider)); return;
        }
        const body = await readJson(request);
        const apiKey = body.apiKey;
        if (apiKey !== undefined && typeof apiKey !== "string") throw new ApiError(400, "AI_API_KEY_INVALID", "API Key must be a string");
        sendJson(response, 200, await settings.saveProvider(provider, {
          baseUrl: requiredString(body.baseUrl, "baseUrl"),
          model: requiredString(body.model, "model"),
          ...(typeof apiKey === "string" ? { apiKey } : {})
        }));
        return;
      }

      if (request.method === "PUT" && path === "/api/settings/ai/active") {
        const body = await readJson(request);
        const provider = body.provider;
        if (provider !== null && !isAiProviderId(provider)) throw new ApiError(404, "AI_PROVIDER_NOT_FOUND", "AI provider was not found");
        sendJson(response, 200, await settings.setActiveProvider(provider)); return;
      }

      if (request.method === "POST" && path === "/api/sources") {
        const multipart = await readMultipart(request, config.maxUploadBytes);
        const file = multipart.files.find((item) => item.fieldName === "file");
        if (!file) throw new ApiError(400, "SOURCE_FILE_REQUIRED", "Multipart field file is required");
        const sourceId = randomUUID();
        const directory = safeChild(config.dataRoot, `sources/${sourceId}`);
        await mkdir(directory, { recursive: true });
        const extension = extname(file.fileName).toLowerCase().replace(/[^.a-z0-9]/g, "") || ".bin";
        const sourcePath = safeChild(directory, `original${extension}`);
        await writeFile(sourcePath, file.bytes, { flag: "wx" });
        const decoded = await decodeSource(sourcePath, directory, { maxPixels: config.maxPixels });
        database.createSource({ sourceId, fileName: file.fileName, sourcePath, flattenedPath: decoded.flattenedPath, previewPath: decoded.previewPath, width: decoded.width, height: decoded.height, format: decoded.format, colorSpace: decoded.colorSpace, sha256: decoded.sha256 });
        const previewArtifact = database.addArtifact({ kind: "source-preview", filePath: decoded.previewPath, mimeType: "image/png", width: decoded.width, height: decoded.height });
        sendJson(response, 201, { source: { sourceId, fileName: file.fileName, width: decoded.width, height: decoded.height, previewUrl: `/api/artifacts/${previewArtifact}` } }); return;
      }

      if (request.method === "POST" && path === "/api/splits") {
        const body = await readJson(request);
        const sourceId = safeId(requiredString(body.sourceId, "sourceId"), "sourceId");
        const source = database.getSource(sourceId);
        if (!source) throw new ApiError(404, "SOURCE_NOT_FOUND", "Source image was not found");
        let spec: SplitSpec;
        try { spec = normalizeSplitSpec(body.spec as SplitSpec); }
        catch (error) { throw new ApiError(400, "SPLIT_SPEC_INVALID", error instanceof Error ? error.message : "Split specification is invalid"); }
        const taskId = randomUUID();
        const directory = taskDir(taskId, config.dataRoot);
        await mkdir(directory, { recursive: true });
        const tiles = buildTileGeometry(source.width as number, source.height as number, spec);
        const manifest: SplitManifest = {
          schemaVersion: 1, taskId,
          source: { fileName: source.fileName as string, sha256: source.sha256 as string, width: source.width as number, height: source.height as number, colorSpace: source.colorSpace as string },
          split: spec, tiles, expectedScale: "auto", createdAt: new Date().toISOString(), toolVersion: TOOL_VERSION
        };
        const referencePath = safeChild(directory, "00_整图参考.png");
        await copyFile(source.flattenedPath as string, referencePath);
        const decoded: DecodedSource = { sourcePath: source.sourcePath as string, fileName: source.fileName as string, format: source.format as DecodedSource["format"], width: source.width as number, height: source.height as number, colorSpace: source.colorSpace as string, sha256: source.sha256 as string, flattenedPath: source.flattenedPath as string, previewPath: source.previewPath as string };
        const tilePaths = await writeTiles(decoded, manifest, directory);
        await writeContactSheet(tilePaths, tiles, safeChild(directory, "01_分块联系表.png"));
        await writeFile(safeChild(directory, "split-manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
        database.createSplitTask({ taskId, sourceId, manifest, taskDirectory: directory });
        sendJson(response, 201, { task: { taskId, status: "ready" }, manifest }); return;
      }

      const tileMatch = path.match(/^\/api\/tasks\/([A-Za-z0-9_-]+)\/tiles\/([A-Za-z0-9_-]+)$/);
      if (request.method === "GET" && tileMatch) {
        const task = database.getSplitTask(tileMatch[1]!);
        if (!task) throw new ApiError(404, "TASK_NOT_FOUND", "Split task was not found");
        const tile = task.manifest.tiles.find((candidate) => candidate.tileId === tileMatch[2]);
        if (!tile) throw new ApiError(404, "TILE_NOT_FOUND", "Tile was not found");
        const location = safeChild(task.taskDirectory, `tiles/${tile.fileName}`);
        let metadata;
        try { metadata = await stat(location); }
        catch { throw new ApiError(404, "TILE_FILE_NOT_FOUND", "Tile image file was not found"); }
        response.writeHead(200, { "content-type": "image/png", "content-length": metadata.size, "content-disposition": `inline; filename="${basename(tile.fileName).replace(/["\r\n]/g, "")}"`, "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" });
        createReadStream(location).pipe(response); return;
      }

      const packageMatch = path.match(/^\/api\/tasks\/([A-Za-z0-9_-]+)\/package$/);
      if (request.method === "GET" && packageMatch) {
        const task = database.getSplitTask(packageMatch[1]!);
        if (!task) throw new ApiError(404, "TASK_NOT_FOUND", "Split task was not found");
        const archive = await exportTaskPackage(task.taskDirectory, task.manifest);
        response.writeHead(200, { "content-type": "application/zip", "content-disposition": `attachment; filename="task-${task.taskId}.zip"`, "content-length": archive.byteLength, "x-content-type-options": "nosniff" });
        response.end(Buffer.from(archive)); return;
      }

      const importMatch = path.match(/^\/api\/tasks\/([A-Za-z0-9_-]+)\/import$/);
      if (request.method === "POST" && importMatch) {
        const task = database.getSplitTask(importMatch[1]!);
        if (!task) throw new ApiError(404, "TASK_NOT_FOUND", "Split task was not found");
        const multipart = await readMultipart(request, config.maxUploadBytes);
        const archive = multipart.files.find((item) => item.fieldName === "package");
        if (!archive) throw new ApiError(400, "PACKAGE_REQUIRED", "Multipart field package is required");
        let mapping: Record<string, string> = {};
        if (multipart.fields.mapping) {
          try { mapping = JSON.parse(multipart.fields.mapping) as Record<string, string>; }
          catch { throw new ApiError(400, "MAPPING_INVALID", "mapping must be valid JSON"); }
        }
        const validation = await importRefinedPackage(archive.bytes, task.manifest, mapping);
        const counts = new Map<string, number>();
        for (const match of validation.matches) counts.set(match.tileId, (counts.get(match.tileId) ?? 0) + 1);
        const refinedDirectory = safeChild(task.taskDirectory, "refined");
        await mkdir(refinedDirectory, { recursive: true });
        for (const match of validation.matches) if (counts.get(match.tileId) === 1) await writeFile(safeChild(refinedDirectory, `${match.tileId}.img`), match.bytes);
        sendJson(response, 200, { validation: { matches: validation.matches.map(({ bytes: _bytes, ...match }) => match), missing: validation.missing, duplicates: validation.duplicates, unexpected: validation.unexpected, requiresManualMapping: validation.requiresManualMapping } }); return;
      }

      const stitchMatch = path.match(/^\/api\/tasks\/([A-Za-z0-9_-]+)\/stitch$/);
      if (request.method === "POST" && stitchMatch) {
        const task = database.getSplitTask(stitchMatch[1]!);
        if (!task) throw new ApiError(404, "TASK_NOT_FOUND", "Split task was not found");
        const body = await readJson(request);
        const mode = body.mode;
        const format = body.format;
        if (mode !== "hard" && mode !== "feather") throw new ApiError(400, "STITCH_MODE_INVALID", "mode must be hard or feather");
        if (format !== "png" && format !== "jpeg" && format !== "webp" && format !== "tiff") throw new ApiError(400, "OUTPUT_FORMAT_INVALID", "format must be png, jpeg, webp or tiff");
        const refined = task.manifest.tiles.map((tile) => ({ tileId: tile.tileId, path: safeChild(task.taskDirectory, `refined/${tile.tileId}.img`) }));
        for (const tile of refined) { try { await stat(tile.path); } catch { throw new ApiError(409, "TILE_MISSING", `Refined tile is missing: ${tile.tileId}`); } }
        const artifactsDirectory = safeChild(task.taskDirectory, "artifacts");
        await mkdir(artifactsDirectory, { recursive: true });
        const artifactId = randomUUID();
        const outputPath = safeChild(artifactsDirectory, `${artifactId}.${extensionFor(format)}`);
        const result = await stitchTiles(task.manifest, refined, { mode, format, outputPath });
        database.addArtifact({ artifactId, taskId: task.taskId, kind: "stitched", filePath: outputPath, mimeType: mimeFor(format), width: result.width, height: result.height });
        sendJson(response, 201, { artifact: { artifactId, url: `/api/artifacts/${artifactId}`, width: result.width, height: result.height } }); return;
      }

      if (request.method === "POST" && path === "/api/refine-batches") {
        const body = await readJson(request);
        let provider: AiProviderId;
        if (isAiProviderId(body.provider)) provider = body.provider;
        else if (body.provider !== undefined) throw new ApiError(404, "AI_PROVIDER_NOT_FOUND", "AI provider was not found");
        else {
          const active = await settings.resolveActiveProvider();
          if (!active) throw new ApiError(503, "AI_PROVIDER_NOT_CONFIGURED", "AI image provider is not configured");
          provider = active.provider;
        }
        if (!await settings.resolveProvider(provider)) throw new ApiError(503, "AI_PROVIDER_NOT_CONFIGURED", "AI image provider is not configured");
        const taskId = safeId(requiredString(body.taskId, "taskId"), "taskId");
        const task = database.getSplitTask(taskId);
        if (!task) throw new ApiError(404, "TASK_NOT_FOUND", "Split task was not found");
        const created = database.createRefineBatch({
          canvasId: requiredString(body.canvasId, "canvasId"),
          taskId,
          idempotencyKey: requiredString(body.idempotencyKey, "idempotencyKey"),
          provider,
          prompt: requiredString(body.prompt, "prompt"),
          model: requiredString(body.model, "model"),
          fullReference: body.fullReference !== false,
          tileIds: task.manifest.tiles.map((tile) => tile.tileId)
        });
        if (created.created) void buildRunner(created.batchId).then((runner) => runner.runBatch(created.batchId)).catch(() => undefined);
        sendJson(response, created.created ? 201 : 200, { batch: { batchId: created.batchId, created: created.created } }); return;
      }

      const retryMatch = path.match(/^\/api\/refine-batches\/([A-Za-z0-9_-]+)\/retry$/);
      if (request.method === "POST" && retryMatch) {
        const body = await readJson(request);
        const runner = await buildRunner(retryMatch[1]!);
        const tileIds = Array.isArray(body.tileIds) ? body.tileIds.filter((value): value is string => typeof value === "string") : undefined;
        const retried = runner.retry(retryMatch[1]!, tileIds);
        if (retried > 0) void runner.runBatch(retryMatch[1]!).catch(() => undefined);
        sendJson(response, 200, { batch: { batchId: retryMatch[1], retried } }); return;
      }

      const cancelMatch = path.match(/^\/api\/refine-batches\/([A-Za-z0-9_-]+)\/cancel$/);
      if (request.method === "POST" && cancelMatch) {
        const runner = new JobRunner(database, async () => undefined);
        if (!database.getRefineBatch(cancelMatch[1]!)) throw new ApiError(404, "BATCH_NOT_FOUND", "Refine batch was not found");
        sendJson(response, 200, { batch: { batchId: cancelMatch[1], cancelled: runner.cancelPending(cancelMatch[1]!) } }); return;
      }

      if (request.method === "GET" && path === "/api/jobs/events") {
        const events = database.listJobEvents().map((item) => ({
          id: item.itemId,
          batchId: item.batchId,
          taskId: item.taskId,
          tileId: item.tileId,
          status: item.status,
          ...(item.error ? { error: item.error } : {})
        }));
        if (String(request.headers.accept ?? "").includes("application/json")) {
          sendJson(response, 200, events); return;
        }
        response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "close" });
        response.end((events.length ? events : [{ status: "idle" }]).map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")); return;
      }

      const canvasMatch = path.match(/^\/api\/canvases\/([A-Za-z0-9_-]+)$/);
      if (canvasMatch && request.method === "GET") {
        const canvas = database.getCanvas(canvasMatch[1]!);
        if (!canvas) throw new ApiError(404, "CANVAS_NOT_FOUND", "Canvas was not found");
        sendJson(response, 200, { canvas }); return;
      }
      if (canvasMatch && request.method === "PUT") {
        const document = await readJson(request, 10 * 1024 * 1024);
        database.saveCanvas(canvasMatch[1]!, document);
        sendJson(response, 200, { canvas: { canvasId: canvasMatch[1], document } }); return;
      }

      const artifactMatch = path.match(/^\/api\/artifacts\/([A-Za-z0-9_-]+)$/);
      if (artifactMatch && request.method === "GET") {
        const artifact = database.getArtifact(artifactMatch[1]!);
        if (!artifact) throw new ApiError(404, "ARTIFACT_NOT_FOUND", "Artifact was not found");
        const root = resolve(config.dataRoot);
        const location = resolve(artifact.filePath);
        const relation = relative(root, location);
        if (!relation || relation.startsWith("..") || /^[A-Za-z]:/.test(relation)) throw new ApiError(403, "ARTIFACT_PATH_UNSAFE", "Artifact path is outside the workspace");
        const metadata = await stat(location);
        response.writeHead(200, { "content-type": artifact.mimeType, "content-length": metadata.size, "content-disposition": `inline; filename="${basename(location).replace(/["\r\n]/g, "")}"`, "x-content-type-options": "nosniff" });
        createReadStream(location).pipe(response); return;
      }

      if (await tryServeClient(path, request, response, config.clientRoot)) return;
      throw new ApiError(404, "ROUTE_NOT_FOUND", "API route was not found");
    } catch (error) {
      if (response.headersSent) { response.destroy(); return; }
      if (error instanceof ApiError) {
        const payload: { code: string; message: string; details?: unknown } = { code: error.code, message: error.message };
        if (error.details !== undefined) payload.details = error.details;
        sendJson(response, error.status, payload);
      } else {
        const match = error instanceof Error ? error.message.match(/^([A-Z][A-Z0-9_]+):\s*(.*)$/) : null;
        if (match) {
          const status = match[1] === "AI_PROVIDER_NOT_CONFIGURED" ? 409
            : ["AI_BASE_URL_INVALID", "AI_MODEL_REQUIRED", "AI_API_KEY_REQUIRED"].includes(match[1]!) ? 400
              : 500;
          sendJson(response, status, {
            code: match[1],
            message: status < 500 ? match[2] : "The server could not complete the request"
          });
          return;
        }
        sendJson(response, 500, { code: "INTERNAL_ERROR", message: "The server could not complete the request" });
      }
    }
  };
}
