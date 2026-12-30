import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it, onTestFinished } from "vitest";
import { AppDatabase } from "../src/server/database.js";
import { JobRunner } from "../src/server/jobs/job-runner.js";

describe("SQLite persistence", () => {
  it("saves canvases and supports soft delete restoration", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tile-db-"));
    const db = new AppDatabase(join(directory, "app.sqlite"));
    onTestFinished(() => db.close());
    db.saveCanvas("canvas-a", { schemaVersion: 1, nodes: [] });
    expect(db.getCanvas("canvas-a")?.document).toMatchObject({ schemaVersion: 1 });
    db.softDeleteCanvas("canvas-a");
    expect(db.getCanvas("canvas-a")).toBeUndefined();
    db.restoreCanvas("canvas-a");
    expect(db.getCanvas("canvas-a")).toBeTruthy();
  });

  it("creates batches idempotently and recovers running work as needs_review", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tile-db-"));
    const db = new AppDatabase(join(directory, "app.sqlite"));
    onTestFinished(() => db.close());
    const first = db.createRefineBatch({ canvasId: "canvas-a", taskId: "task-a", idempotencyKey: "once", provider: "gemini", prompt: "detail", model: "mock", tileIds: ["a", "b"] });
    const second = db.createRefineBatch({ canvasId: "canvas-a", taskId: "task-a", idempotencyKey: "once", provider: "gemini", prompt: "detail", model: "mock", tileIds: ["a", "b"] });
    expect(second.batchId).toBe(first.batchId);
    expect(db.getRefineBatch(first.batchId)).toMatchObject({ provider: "gemini", model: "mock" });
    db.updateRefineItem(first.batchId, "a", "running");
    expect(db.recoverInterruptedJobs()).toBe(1);
    expect(db.listRefineItems(first.batchId).find((item) => item.tileId === "a")?.status).toBe("needs_review");
  });

  it("runs no more than two queued items concurrently and never retries failures automatically", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tile-db-"));
    const db = new AppDatabase(join(directory, "app.sqlite"));
    onTestFinished(() => db.close());
    const batch = db.createRefineBatch({ canvasId: "c", taskId: "t", idempotencyKey: "runner", provider: "openai", prompt: "p", model: "m", tileIds: ["a", "b", "c"] });
    let active = 0;
    let maximum = 0;
    const runner = new JobRunner(db, async (item) => {
      active += 1; maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      if (item.tileId === "c") throw new Error("expected");
    });
    await runner.runBatch(batch.batchId);
    expect(maximum).toBe(2);
    expect(db.listRefineItems(batch.batchId).map((item) => item.status).sort()).toEqual(["completed", "completed", "failed"]);
  });

  it("does not dispatch a cancelled tile, even across connections and stale snapshots", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tile-cancel-"));
    const path = join(directory, "app.sqlite");
    const db = new AppDatabase(path);
    onTestFinished(() => db.close());
    const second = new AppDatabase(path);
    onTestFinished(() => second.close());
    const input = { canvasId: "c", taskId: "t", provider: "gemini" as const, prompt: "detail", model: "mock" };
    const { batchId } = db.createRefineBatch({ ...input, idempotencyKey: "main", tileIds: Array.from({ length: 50 }, (_, i) => String(i)) });
    const other = db.createRefineBatch({ ...input, idempotencyKey: "other", tileIds: ["0"] });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const calls: string[] = [];
    const runner = new JobRunner(db, async item => { calls.push(item.tileId); await gate; });
    const cancel = new JobRunner(second, async () => { throw Error("unexpected send"); });
    const pending = runner.runBatch(batchId);
    try {
      expect(calls).toEqual(["0", "1"]);
      expect(cancel.cancelPending(batchId)).toBe(48);
      expect(cancel.cancelPending(batchId)).toBe(0);
    } finally {
      release();
      await pending;
    }
    await runner.runBatch(batchId);
    expect(calls).toEqual(["0", "1"]);
    expect(db.listRefineItems(batchId).filter(x => x.status === "cancelled")).toHaveLength(48);
    expect(db.getRefineBatch(batchId)?.status).toBe("cancelled");
    expect(runner.retry(batchId)).toBe(0);
    expect(db.getRefineBatch(other.batchId)?.status).toBe("queued");
    expect(cancel.cancelPending(other.batchId)).toBe(1);
    await runner.runBatch(other.batchId);
    expect(db.getRefineBatch(other.batchId)?.status).toBe("cancelled");
    expect(calls).toHaveLength(2);
  });

  it("a second runner cannot claim the same queued tiles from an earlier snapshot", async () => {
    const db = new AppDatabase(":memory:");
    const { batchId } = db.createRefineBatch({ canvasId: "c", taskId: "t", provider: "gemini", prompt: "detail",
      model: "mock", idempotencyKey: "twin", tileIds: ["1","2","3","4"] });
    const sent: string[] = [];
    const runner = new JobRunner(db, async item => { sent.push(item.tileId); await Promise.resolve(); }, 1);
    try {
      await Promise.all([runner.runBatch(batchId),runner.runBatch(batchId)]);
      expect(sent.sort()).toEqual(["1","2","3","4"]);
      expect(db.getRefineBatch(batchId)?.status).toBe("completed");
    } finally { db.close(); }
  });

  it("rejects preparation that loses its claim before fetch", async () => {
    const db = new AppDatabase(":memory:");
    const { batchId } = db.createRefineBatch({ canvasId:"c", taskId:"t", provider:"openai", prompt:"detail",
      model:"mock", idempotencyKey:"prepare", tileIds:["1","2","3"] });
    let sent = 0;
    const runner = new JobRunner(db, async (_item, _signal, claim) => {
      await Promise.resolve();
      claim();
      sent++;
    }, 2, "request");
    try {
      const pending = runner.runBatch(batchId);
      expect(runner.cancelPending(batchId)).toBe(3);
      await pending;
      expect(sent).toBe(0);
      expect(db.getRefineBatch(batchId)?.status).toBe("cancelled");
      expect(db.listRefineItems(batchId).every(row => row.status === "cancelled")).toBe(true);
    } finally { db.close(); }
  });

  it("does not start retries alongside an active batch or revive cancelled tiles", async () => {
    const db = new AppDatabase(":memory:");
    const { batchId } = db.createRefineBatch({ canvasId:"c", taskId:"t", provider:"openai", prompt:"detail",
      model:"mock", idempotencyKey:"retry", tileIds:["1","2","3"] });
    let calls = 0;
    const runner = new JobRunner(db, async () => {
      calls++;
      if (calls === 1) throw Error("fixture");
      if (calls === 2) {
        expect(runner.retry(batchId)).toBe(0);
        expect(runner.cancelPending(batchId)).toBe(1);
        throw Error("late failure");
      }
    }, 1);
    try {
      await runner.runBatch(batchId);
      expect(calls).toBe(2);
      expect(db.getRefineBatch(batchId)?.status).toBe("cancelled");
      expect(runner.retry(batchId,["2","3"])).toBe(1);
      await runner.runBatch(batchId);
      expect(calls).toBe(3);
      expect(db.listRefineItems(batchId).map(item=>item.status)).toEqual(["failed","completed","cancelled"]);
    } finally { db.close(); }
  });

  it("migrates legacy refine batches to the OpenAI provider", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tile-db-legacy-"));
    const path = join(directory, "app.sqlite");
    const legacy = new Database(path);
    try {
      legacy.exec("CREATE TABLE refine_batches (batch_id TEXT PRIMARY KEY, canvas_id TEXT NOT NULL, task_id TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, prompt TEXT NOT NULL, model TEXT NOT NULL, full_reference INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)");
      legacy.prepare("INSERT INTO refine_batches VALUES(?,?,?,?,?,?,?,?,?,?)").run("legacy-batch", "c", "t", "legacy-key", "p", "legacy-model", 1, "failed", "now", "now");
    } finally { legacy.close(); }

    const db = new AppDatabase(path);
    onTestFinished(() => db.close());
    expect(db.getRefineBatch("legacy-batch")).toMatchObject({ provider: "openai", model: "legacy-model" });
    const columns = db.database.prepare("PRAGMA table_info(refine_batches)").all() as Array<{ name: string; dflt_value: string | null }>;
    expect(columns.find((column) => column.name === "provider")?.dflt_value).toContain("openai");
  });
});
