import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import type { SplitManifest } from "../shared/contracts.js";
import type { AiProviderId } from "../shared/ai-settings.js";

export type RefineItemStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "needs_review";
export type RefineItemRecord = { itemId: string; batchId: string; tileId: string; status: RefineItemStatus; error?: string; artifactId?: string };
export type JobEventRecord = RefineItemRecord & { taskId: string };

export class AppDatabase {
  readonly database: Database.Database;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.database = new Database(path);
    this.database.pragma("journal_mode = WAL");
    this.migrate();
  }

  private migrate(): void {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS canvases (canvas_id TEXT PRIMARY KEY, document_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
      CREATE TABLE IF NOT EXISTS sources (source_id TEXT PRIMARY KEY, file_name TEXT NOT NULL, source_path TEXT NOT NULL, flattened_path TEXT NOT NULL, preview_path TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, format TEXT NOT NULL, color_space TEXT NOT NULL, sha256 TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS split_tasks (task_id TEXT PRIMARY KEY, source_id TEXT NOT NULL, manifest_json TEXT NOT NULL, task_directory TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS refine_batches (batch_id TEXT PRIMARY KEY, canvas_id TEXT NOT NULL, task_id TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, provider TEXT NOT NULL DEFAULT 'openai', prompt TEXT NOT NULL, model TEXT NOT NULL, full_reference INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS refine_items (item_id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, tile_id TEXT NOT NULL, status TEXT NOT NULL, error TEXT, artifact_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(batch_id, tile_id));
      CREATE TABLE IF NOT EXISTS artifacts (artifact_id TEXT PRIMARY KEY, task_id TEXT, kind TEXT NOT NULL, file_path TEXT NOT NULL, mime_type TEXT NOT NULL, width INTEGER, height INTEGER, created_at TEXT NOT NULL);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (1, datetime('now'));
    `);
    const batchColumns = this.database.prepare("PRAGMA table_info(refine_batches)").all() as Array<{ name: string }>;
    if (!batchColumns.some((column) => column.name === "provider")) {
      this.database.exec("ALTER TABLE refine_batches ADD COLUMN provider TEXT NOT NULL DEFAULT 'openai'");
    }
    this.database.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (2, datetime('now'))").run();
  }

  close(): void { this.database.close(); }

  saveCanvas(canvasId: string, document: unknown): void {
    const now = new Date().toISOString();
    this.database.prepare(`INSERT INTO canvases(canvas_id,document_json,created_at,updated_at,deleted_at) VALUES(?,?,?,?,NULL)
      ON CONFLICT(canvas_id) DO UPDATE SET document_json=excluded.document_json, updated_at=excluded.updated_at, deleted_at=NULL`)
      .run(canvasId, JSON.stringify(document), now, now);
  }

  getCanvas(canvasId: string, includeDeleted = false): { canvasId: string; document: unknown; deletedAt?: string } | undefined {
    const row = this.database.prepare(`SELECT canvas_id, document_json, deleted_at FROM canvases WHERE canvas_id=?${includeDeleted ? "" : " AND deleted_at IS NULL"}`).get(canvasId) as { canvas_id: string; document_json: string; deleted_at: string | null } | undefined;
    if (!row) return undefined;
    const result: { canvasId: string; document: unknown; deletedAt?: string } = { canvasId: row.canvas_id, document: JSON.parse(row.document_json) };
    if (row.deleted_at) result.deletedAt = row.deleted_at;
    return result;
  }

  softDeleteCanvas(canvasId: string): void { this.database.prepare("UPDATE canvases SET deleted_at=?, updated_at=? WHERE canvas_id=?").run(new Date().toISOString(), new Date().toISOString(), canvasId); }
  restoreCanvas(canvasId: string): void { this.database.prepare("UPDATE canvases SET deleted_at=NULL, updated_at=? WHERE canvas_id=?").run(new Date().toISOString(), canvasId); }

  createSource(input: { sourceId?: string; fileName: string; sourcePath: string; flattenedPath: string; previewPath: string; width: number; height: number; format: string; colorSpace: string; sha256: string }): string {
    const sourceId = input.sourceId ?? randomUUID();
    this.database.prepare("INSERT INTO sources(source_id,file_name,source_path,flattened_path,preview_path,width,height,format,color_space,sha256,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
      .run(sourceId, input.fileName, input.sourcePath, input.flattenedPath, input.previewPath, input.width, input.height, input.format, input.colorSpace, input.sha256, new Date().toISOString());
    return sourceId;
  }

  getSource(sourceId: string): Record<string, unknown> | undefined {
    return this.database.prepare("SELECT source_id AS sourceId,file_name AS fileName,source_path AS sourcePath,flattened_path AS flattenedPath,preview_path AS previewPath,width,height,format,color_space AS colorSpace,sha256 FROM sources WHERE source_id=?").get(sourceId) as Record<string, unknown> | undefined;
  }

  createSplitTask(input: { taskId?: string; sourceId: string; manifest: SplitManifest; taskDirectory: string; status?: string }): string {
    const taskId = input.taskId ?? randomUUID();
    const now = new Date().toISOString();
    this.database.prepare("INSERT INTO split_tasks(task_id,source_id,manifest_json,task_directory,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
      .run(taskId, input.sourceId, JSON.stringify(input.manifest), input.taskDirectory, input.status ?? "ready", now, now);
    return taskId;
  }

  getSplitTask(taskId: string): { taskId: string; sourceId: string; manifest: SplitManifest; taskDirectory: string; status: string } | undefined {
    const row = this.database.prepare("SELECT task_id,source_id,manifest_json,task_directory,status FROM split_tasks WHERE task_id=?").get(taskId) as { task_id: string; source_id: string; manifest_json: string; task_directory: string; status: string } | undefined;
    return row ? { taskId: row.task_id, sourceId: row.source_id, manifest: JSON.parse(row.manifest_json) as SplitManifest, taskDirectory: row.task_directory, status: row.status } : undefined;
  }

  createRefineBatch(input: { batchId?: string; canvasId: string; taskId: string; idempotencyKey: string; provider: AiProviderId; prompt: string; model: string; fullReference?: boolean; tileIds: string[] }): { batchId: string; created: boolean } {
    const existing = this.database.prepare("SELECT batch_id FROM refine_batches WHERE idempotency_key=?").get(input.idempotencyKey) as { batch_id: string } | undefined;
    if (existing) return { batchId: existing.batch_id, created: false };
    const batchId = input.batchId ?? randomUUID();
    const now = new Date().toISOString();
    this.database.transaction(() => {
      this.database.prepare("INSERT INTO refine_batches(batch_id,canvas_id,task_id,idempotency_key,provider,prompt,model,full_reference,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
        .run(batchId, input.canvasId, input.taskId, input.idempotencyKey, input.provider, input.prompt, input.model, input.fullReference === false ? 0 : 1, "queued", now, now);
      const insert = this.database.prepare("INSERT INTO refine_items(item_id,batch_id,tile_id,status,created_at,updated_at) VALUES(?,?,?,?,?,?)");
      for (const tileId of [...new Set(input.tileIds)]) insert.run(randomUUID(), batchId, tileId, "queued", now, now);
    })();
    return { batchId, created: true };
  }

  listRefineItems(batchId: string): RefineItemRecord[] {
    const rows = this.database.prepare("SELECT item_id,batch_id,tile_id,status,error,artifact_id FROM refine_items WHERE batch_id=? ORDER BY rowid").all(batchId) as Array<{ item_id: string; batch_id: string; tile_id: string; status: RefineItemStatus; error: string | null; artifact_id: string | null }>;
    return rows.map((row) => {
      const item: RefineItemRecord = { itemId: row.item_id, batchId: row.batch_id, tileId: row.tile_id, status: row.status };
      if (row.error) item.error = row.error;
      if (row.artifact_id) item.artifactId = row.artifact_id;
      return item;
    });
  }

  listJobEvents(): JobEventRecord[] {
    const rows = this.database.prepare(`SELECT i.item_id,i.batch_id,b.task_id,i.tile_id,i.status,i.error,i.artifact_id
      FROM refine_items i JOIN refine_batches b ON b.batch_id=i.batch_id ORDER BY i.updated_at DESC, i.rowid DESC`).all() as Array<{
        item_id: string; batch_id: string; task_id: string; tile_id: string; status: RefineItemStatus; error: string | null; artifact_id: string | null;
      }>;
    return rows.map((row) => {
      const item: JobEventRecord = { itemId: row.item_id, batchId: row.batch_id, taskId: row.task_id, tileId: row.tile_id, status: row.status };
      if (row.error) item.error = row.error;
      if (row.artifact_id) item.artifactId = row.artifact_id;
      return item;
    });
  }

  startQueuedBatch(batchId: string): boolean {
    return this.database.prepare("UPDATE refine_batches SET status='running',updated_at=? WHERE batch_id=? AND status='queued' AND EXISTS (SELECT 1 FROM refine_items WHERE batch_id=? AND status='queued')")
      .run(new Date().toISOString(), batchId, batchId).changes === 1;
  }

  // Only the caller that still owns a queued tile may send a model request.
  claimQueuedItem(item: RefineItemRecord): boolean {
    return this.database.prepare("UPDATE refine_items SET status='running',error=NULL,artifact_id=NULL,updated_at=? WHERE item_id=? AND batch_id=? AND status='queued' AND EXISTS (SELECT 1 FROM refine_batches WHERE batch_id=? AND status='running')")
      .run(new Date().toISOString(), item.itemId, item.batchId, item.batchId).changes === 1;
  }

  cancelQueuedItems(batchId: string): number {
    return this.database.transaction(() => {
      const changed = this.database.prepare("UPDATE refine_items SET status='cancelled',error=NULL,artifact_id=NULL,updated_at=? WHERE batch_id=? AND status='queued'")
        .run(new Date().toISOString(), batchId).changes;
      if (changed) this.updateBatchStatus(batchId, "cancelled");
      return changed;
    }).immediate();
  }

  retryItems(batchId: string, tileIds?: string[]): number {
    return this.database.transaction(() => {
      // A live batch owns its queue. Do not start a second worker pool.
      if (this.getRefineBatch(batchId)?.status === "running" ||
          this.database.prepare("SELECT 1 FROM refine_items WHERE batch_id=? AND status='running' LIMIT 1").get(batchId)) return 0;
      const selected = tileIds ? new Set(tileIds) : undefined;
      const update = this.database.prepare("UPDATE refine_items SET status='queued',error=NULL,artifact_id=NULL,updated_at=? WHERE item_id=? AND status IN ('failed','needs_review')");
      const at = new Date().toISOString();
      let count = 0;
      for (const item of this.listRefineItems(batchId)) {
        if ((!selected || selected.has(item.tileId)) && (item.status === "failed" || item.status === "needs_review")) {
          count += update.run(at, item.itemId).changes;
        }
      }
      if (count) this.updateBatchStatus(batchId, "queued");
      return count;
    }).immediate();
  }

  finishRefineBatch(batchId: string): void {
    this.database.transaction(() => {
      const states = new Set(this.listRefineItems(batchId).map(item => item.status));
      if (states.has("queued") || states.has("running")) return;
      const status = states.has("cancelled") ? "cancelled"
        : states.has("failed") || states.has("needs_review") ? "needs_review" : "completed";
      this.updateBatchStatus(batchId, status);
    }).immediate();
  }

  updateRefineItem(batchId: string, tileId: string, status: RefineItemStatus, error?: string, artifactId?: string): void {
    this.database.prepare("UPDATE refine_items SET status=?,error=?,artifact_id=?,updated_at=? WHERE batch_id=? AND tile_id=?")
      .run(status, error ?? null, artifactId ?? null, new Date().toISOString(), batchId, tileId);
  }

  updateBatchStatus(batchId: string, status: string): void { this.database.prepare("UPDATE refine_batches SET status=?,updated_at=? WHERE batch_id=?").run(status, new Date().toISOString(), batchId); }

  getRefineBatch(batchId: string): { batchId: string; canvasId: string; taskId: string; provider: AiProviderId; prompt: string; model: string; fullReference: boolean; status: string } | undefined {
    const row = this.database.prepare("SELECT batch_id,canvas_id,task_id,provider,prompt,model,full_reference,status FROM refine_batches WHERE batch_id=?").get(batchId) as { batch_id: string; canvas_id: string; task_id: string; provider: AiProviderId; prompt: string; model: string; full_reference: number; status: string } | undefined;
    return row ? { batchId: row.batch_id, canvasId: row.canvas_id, taskId: row.task_id, provider: row.provider, prompt: row.prompt, model: row.model, fullReference: row.full_reference === 1, status: row.status } : undefined;
  }

  recoverInterruptedJobs(): number {
    const result = this.database.prepare("UPDATE refine_items SET status='needs_review',updated_at=? WHERE status='running'").run(new Date().toISOString());
    this.database.prepare("UPDATE refine_batches SET status='needs_review',updated_at=? WHERE status='running'").run(new Date().toISOString());
    return result.changes;
  }

  addArtifact(input: { artifactId?: string; taskId?: string; kind: string; filePath: string; mimeType: string; width?: number; height?: number }): string {
    const artifactId = input.artifactId ?? randomUUID();
    this.database.prepare("INSERT INTO artifacts(artifact_id,task_id,kind,file_path,mime_type,width,height,created_at) VALUES(?,?,?,?,?,?,?,?)")
      .run(artifactId, input.taskId ?? null, input.kind, input.filePath, input.mimeType, input.width ?? null, input.height ?? null, new Date().toISOString());
    return artifactId;
  }

  getArtifact(artifactId: string): { artifactId: string; filePath: string; mimeType: string; width?: number; height?: number } | undefined {
    const row = this.database.prepare("SELECT artifact_id,file_path,mime_type,width,height FROM artifacts WHERE artifact_id=?").get(artifactId) as { artifact_id: string; file_path: string; mime_type: string; width: number | null; height: number | null } | undefined;
    if (!row) return undefined;
    const result: { artifactId: string; filePath: string; mimeType: string; width?: number; height?: number } = { artifactId: row.artifact_id, filePath: row.file_path, mimeType: row.mime_type };
    if (row.width !== null) result.width = row.width;
    if (row.height !== null) result.height = row.height;
    return result;
  }
}
