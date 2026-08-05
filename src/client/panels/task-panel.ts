import type { JobEvent } from "../api.js";

export class TaskPanel {
  private readonly events = new Map<string, JobEvent>();
  private error = "";
  constructor(private readonly host: HTMLElement, private readonly actions: {
    retry?: (event: JobEvent) => void;
    cancel?: (event: JobEvent) => void;
  } = {}) {
    this.render();
  }

  update(event: JobEvent) {
    const key = event.id ?? `${event.batchId ?? event.taskId ?? "job"}:${event.tileId ?? "all"}`;
    this.events.set(key, event);
    this.error = "";
    this.render();
  }

  setError(message: string) { this.error = message; this.render(); }

  private render() {
    const items = [...this.events.values()];
    this.host.innerHTML = `<div class="task-panel-head"><strong>任务队列</strong><span>${items.length} 项</span></div><div class="task-items">${items.length ? items.map((event, index) => `
      <article data-task-index="${index}"><span class="task-dot ${event.status}"></span><div><strong>${event.tileId ?? event.batchId ?? event.taskId ?? "后台任务"}</strong><small>${event.error ?? event.status}</small></div><progress max="100" value="${Math.round((event.progress ?? 0) * (event.progress !== undefined && event.progress <= 1 ? 100 : 1))}"></progress>${event.error ? `<button data-retry="${index}">重试</button>` : ""}${["queued", "pending"].includes(event.status) ? `<button data-cancel="${index}">取消</button>` : ""}</article>`).join("") : `<p class="empty-task">暂无运行任务</p>`}</div>${this.error ? `<p class="task-error">${this.error}</p>` : ""}`;
    this.host.querySelectorAll<HTMLButtonElement>("[data-retry]").forEach((button) => button.addEventListener("click", () => {
      const event = items[Number(button.dataset.retry)];
      if (event) this.actions.retry?.(event);
    }));
    this.host.querySelectorAll<HTMLButtonElement>("[data-cancel]").forEach((button) => button.addEventListener("click", () => {
      const event = items[Number(button.dataset.cancel)];
      if (event) this.actions.cancel?.(event);
    }));
  }
}
