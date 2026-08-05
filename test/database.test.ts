import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    const first = db.createRefineBatch({ canvasId: "canvas-a", taskId: "task-a", idempotencyKey: "once", prompt: "detail", model: "mock", tileIds: ["a", "b"] });
    const second = db.createRefineBatch({ canvasId: "canvas-a", taskId: "task-a", idempotencyKey: "once", prompt: "detail", model: "mock", tileIds: ["a", "b"] });
    expect(second.batchId).toBe(first.batchId);
    db.updateRefineItem(first.batchId, "a", "running");
    expect(db.recoverInterruptedJobs()).toBe(1);
    expect(db.listRefineItems(first.batchId).find((item) => item.tileId === "a")?.status).toBe("needs_review");
    db.close();
  });

  it("runs no more than two queued items concurrently and never retries failures automatically", async () => {
    const directory = await mkdtemp(join(tmpdir(), "tile-db-"));
    const db = new AppDatabase(join(directory, "app.sqlite"));
    const batch = db.createRefineBatch({ canvasId: "c", taskId: "t", idempotencyKey: "runner", prompt: "p", model: "m", tileIds: ["a", "b", "c"] });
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
});
