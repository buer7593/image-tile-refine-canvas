import type { AppDatabase, RefineItemRecord } from "../database.js";

export type RefineItemWorker = (item: RefineItemRecord, signal: AbortSignal, beforeRequest: () => void) => Promise<void>;

class ClaimLost extends Error {}

export class JobRunner {
  constructor(private readonly repository: AppDatabase, private readonly worker: RefineItemWorker,
    readonly concurrency = 2, private readonly claimAt: "worker" | "request" = "worker") {
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("JOB_CONCURRENCY_INVALID");
  }

  async runBatch(batchId: string): Promise<void> {
    if (!this.repository.startQueuedBatch(batchId)) return;
    const queue = this.repository.listRefineItems(batchId).filter(item => item.status === "queued");
    let cursor = 0;
    const runWorker = async (): Promise<void> => {
      while (cursor < queue.length) {
        const item = queue[cursor++]!;
        let claimed = false;
        const claim = () => {
          if (claimed) throw new Error("DUPLICATE_TILE_REQUEST");
          if (!this.repository.claimQueuedItem(item)) throw new ClaimLost();
          claimed = true;
        };
        try {
          // HTTP providers claim after their asynchronous file reads, just before fetch.
          if (this.claimAt === "worker") claim();
          await this.worker(item, new AbortController().signal, claim);
          if (!claimed) throw new Error("TILE_WAS_NOT_CLAIMED");
          this.repository.updateRefineItem(batchId, item.tileId, "completed");
        } catch (error) {
          if (error instanceof ClaimLost) return;
          // A preparation failure racing with cancellation must not revive the tile.
          if (!claimed && !this.repository.claimQueuedItem(item)) return;
          const message = error instanceof Error ? error.message.slice(0, 500) : "Provider failed";
          this.repository.updateRefineItem(batchId, item.tileId, "failed", message);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, queue.length) }, runWorker));
    this.repository.finishRefineBatch(batchId);
  }

  retry(batchId: string, tileIds?: string[]): number {
    return this.repository.retryItems(batchId, tileIds);
  }

  cancelPending(batchId: string): number {
    return this.repository.cancelQueuedItems(batchId);
  }
}
