import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { AppDatabase } from "../src/server/database.js";
import { JobRunner } from "../src/server/jobs/job-runner.js";

describe("SQLite persistence", () => {
  it("saves canvases and supports soft delete restoration", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tile-db-"));
    const db = new AppDatabase(join(directory, "app.sqlite"));
    db.saveCanvas("canvas-a", { schemaVersion: 1, nodes: [] });
    expect(db.getCanvas("canvas-a")?.document).toMatchObject({ schemaVersion: 1 });
    db.softDeleteCanvas("canvas-a");
    expect(db.getCanvas("canvas-a")).toBeUndefined();
    db.restoreCanvas("canvas-a");
    expect(db.getCanvas("canvas-a")).toBeTruthy();
    db.close();
  });

  it("creates batches idempotently and recovers running work as needs_review", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tile-db-"));
    const db = new AppDatabase(join(directory, "app.sqlite"));
    const first = db.createRefineBatch({ canvasId: "canvas-a", taskId: "task-a", idempotencyKey: "once", provider: "gemini", prompt: "detail", model: "mock", tileIds: ["a", "b"] });
    const second = db.createRefineBatch({ canvasId: "canvas-a", taskId: "task-a", idempotencyKey: "once", provider: "gemini", prompt: "detail", model: "mock", tileIds: ["a", "b"] });
    expect(second.batchId).toBe(first.batchId);
    expect(db.getRefineBatch(first.batchId)).toMatchObject({ provider: "gemini", model: "mock" });
    db.updateRefineItem(first.batchId, "a", "running");
    expect(db.recoverInterruptedJobs()).toBe(1);
    expect(db.listRefineItems(first.batchId).find((item) => item.tileId === "a")?.status).toBe("needs_review");
    db.close();
  });

  it("runs no more than two queued items concurrently and never retries failures automatically", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tile-db-"));
    const db = new AppDatabase(join(directory, "app.sqlite"));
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
    db.close();
  });

  it("migrates legacy refine batches to the OpenAI provider", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tile-db-legacy-"));
    const path = join(directory, "app.sqlite");
    const legacy = new Database(path);
    legacy.exec("CREATE TABLE refine_batches (batch_id TEXT PRIMARY KEY, canvas_id TEXT NOT NULL, task_id TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, prompt TEXT NOT NULL, model TEXT NOT NULL, full_reference INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)");
    legacy.prepare("INSERT INTO refine_batches VALUES(?,?,?,?,?,?,?,?,?,?)").run("legacy-batch", "c", "t", "legacy-key", "p", "legacy-model", 1, "failed", "now", "now");
    legacy.close();

    const db = new AppDatabase(path);
    expect(db.getRefineBatch("legacy-batch")).toMatchObject({ provider: "openai", model: "legacy-model" });
    const columns = db.database.prepare("PRAGMA table_info(refine_batches)").all() as Array<{ name: string; dflt_value: string | null }>;
    expect(columns.find((column) => column.name === "provider")?.dflt_value).toContain("openai");
    db.close();
  });
});
