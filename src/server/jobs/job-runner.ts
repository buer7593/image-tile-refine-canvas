import type { AppDatabase, RefineItemRecord } from "../database.js";

export type RefineItemWorker = (item: RefineItemRecord, signal: AbortSignal) => Promise<void>;

export class JobRunner {
  constructor(private readonly repository: AppDatabase, private readonly worker: RefineItemWorker, readonly concurrency = 2) {
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("JOB_CONCURRENCY_INVALID");
  }

  async runBatch(batchId: string): Promise<void> {
    const queue = this.repository.listRefineItems(batchId).filter((item) => item.status === "queued");
    this.repository.updateBatchStatus(batchId, "running");
    let cursor = 0;
    const runWorker = async (): Promise<void> => {
      while (cursor < queue.length) {
        const item = queue[cursor++]!;
        this.repository.updateRefineItem(batchId, item.tileId, "running");
        try {
          await this.worker(item, new AbortController().signal);
          this.repository.updateRefineItem(batchId, item.tileId, "completed");
        } catch (error) {
          const message = error instanceof Error ? error.message.slice(0, 500) : "Provider failed";
          this.repository.updateRefineItem(batchId, item.tileId, "failed", message);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, queue.length) }, runWorker));
    const states = this.repository.listRefineItems(batchId).map((item) => item.status);
    this.repository.updateBatchStatus(batchId, states.some((status) => status === "failed" || status === "needs_review") ? "needs_review" : states.every((status) => status === "cancelled") ? "cancelled" : "completed");
  }

  retry(batchId: string, tileIds?: string[]): number {
    const selected = tileIds ? new Set(tileIds) : undefined;
    let count = 0;
    for (const item of this.repository.listRefineItems(batchId)) {
      if ((item.status === "failed" || item.status === "needs_review") && (!selected || selected.has(item.tileId))) {
        this.repository.updateRefineItem(batchId, item.tileId, "queued");
        count += 1;
      }
    }
    if (count > 0) this.repository.updateBatchStatus(batchId, "queued");
    return count;
  }

  cancelPending(batchId: string): number {
    let count = 0;
    for (const item of this.repository.listRefineItems(batchId)) {
      if (item.status === "queued") {
        this.repository.updateRefineItem(batchId, item.tileId, "cancelled");
        count += 1;
      }
    }
    if (count > 0) this.repository.updateBatchStatus(batchId, "cancelled");
    return count;
  }
}
