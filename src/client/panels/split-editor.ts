import type { Rect, SplitSpec } from "../../shared/contracts.js";

export type SplitPreset = "2-vertical" | "2-horizontal" | "4" | "9";
export type LineOrientation = "vertical" | "horizontal";

type EditableLine = { id: string; orientation: LineOrientation; position: number };
type Snapshot = { mode: SplitSpec["mode"]; rows?: number | undefined; columns?: number | undefined; lines: EditableLine[]; overlap: SplitSpec["overlap"] };

const clampLine = (value: number) => Math.max(0.01, Math.min(0.99, value));
const evenlySpaced = (count: number) => Array.from({ length: Math.max(0, count - 1) }, (_, index) => (index + 1) / count);

export class SplitEditorModel {
  readonly width: number;
  readonly height: number;
  private readonly snap: number;
  private state: Snapshot = { mode: "grid", rows: 1, columns: 1, lines: [], overlap: { unit: "percent", value: 10 } };
  private history: Snapshot[] = [];
  private future: Snapshot[] = [];
  private sequence = 0;
  private listeners = new Set<(spec: SplitSpec) => void>();

  constructor(options: { width: number; height: number; snap?: number }) {
    this.width = Math.max(1, Math.round(options.width));
    this.height = Math.max(1, Math.round(options.height));
    this.snap = options.snap ?? 0.005;
  }

  get spec(): SplitSpec {
    const verticalLines = this.state.lines.filter((line) => line.orientation === "vertical").map((line) => line.position).sort((a, b) => a - b);
    const horizontalLines = this.state.lines.filter((line) => line.orientation === "horizontal").map((line) => line.position).sort((a, b) => a - b);
    const common = { mode: this.state.mode, verticalLines, horizontalLines, overlap: { ...this.state.overlap } };
    return this.state.mode === "grid"
      ? { ...common, rows: this.state.rows ?? horizontalLines.length + 1, columns: this.state.columns ?? verticalLines.length + 1 }
      : common;
  }

  private save() {
    this.history.push(structuredClone(this.state));
    this.future = [];
  }

  private emit() {
    const spec = this.spec;
    this.listeners.forEach((listener) => listener(spec));
  }

  private quantize(value: number) {
    return clampLine(Math.round(value / this.snap) * this.snap);
  }

  private buildGridLines(rows: number, columns: number) {
    return [
      ...evenlySpaced(columns).map((position) => ({ id: `line-${++this.sequence}`, orientation: "vertical" as const, position })),
      ...evenlySpaced(rows).map((position) => ({ id: `line-${++this.sequence}`, orientation: "horizontal" as const, position }))
    ];
  }

  subscribe(listener: (spec: SplitSpec) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  applyPreset(preset: SplitPreset) {
    if (preset === "2-horizontal") this.setGrid(2, 1);
    else if (preset === "2-vertical") this.setGrid(1, 2);
    else if (preset === "4") this.setGrid(2, 2);
    else this.setGrid(3, 3);
  }

  setGrid(rows: number, columns: number) {
    const safeRows = Math.min(20, Math.max(1, Math.round(rows)));
    const safeColumns = Math.min(20, Math.max(1, Math.round(columns)));
    this.save();
    this.state = { ...this.state, mode: "grid", rows: safeRows, columns: safeColumns, lines: this.buildGridLines(safeRows, safeColumns) };
    this.emit();
  }

  setManual() {
    if (this.state.mode === "manual") return;
    this.save();
    const { rows: _rows, columns: _columns, ...rest } = this.state;
    this.state = { ...rest, mode: "manual" };
    this.emit();
  }

  addLine(orientation: LineOrientation, position: number) {
    this.save();
    const line = { id: `line-${++this.sequence}`, orientation, position: this.quantize(position) };
    this.state = { ...this.state, mode: "manual", rows: undefined, columns: undefined, lines: [...this.state.lines, line] };
    this.emit();
    return line.id;
  }

  moveLine(id: string, position: number) {
    if (!this.state.lines.some((line) => line.id === id)) return false;
    this.save();
    this.state = { ...this.state, mode: "manual", rows: undefined, columns: undefined, lines: this.state.lines.map((line) => line.id === id ? { ...line, position: this.quantize(position) } : line) };
    this.emit();
    return true;
  }

  deleteLine(id: string) {
    if (!this.state.lines.some((line) => line.id === id)) return false;
    this.save();
    this.state = { ...this.state, mode: "manual", rows: undefined, columns: undefined, lines: this.state.lines.filter((line) => line.id !== id) };
    this.emit();
    return true;
  }

  setOverlap(unit: SplitSpec["overlap"]["unit"], value: number) {
    this.save();
    const maximum = unit === "percent" ? 50 : Math.max(this.width, this.height);
    this.state = { ...this.state, overlap: { unit, value: Math.min(maximum, Math.max(0, value)) } };
    this.emit();
  }

  rectangles(): Rect[] {
    const xs = [0, ...this.spec.verticalLines.map((value) => Math.round(value * this.width)), this.width];
    const ys = [0, ...this.spec.horizontalLines.map((value) => Math.round(value * this.height)), this.height];
    const rectangles: Rect[] = [];
    for (let row = 0; row < ys.length - 1; row += 1) {
      for (let column = 0; column < xs.length - 1; column += 1) {
        const left = xs[column];
        const right = xs[column + 1];
        const top = ys[row];
        const bottom = ys[row + 1];
        if (left === undefined || right === undefined || top === undefined || bottom === undefined) continue;
        rectangles.push({ x: left, y: top, width: right - left, height: bottom - top });
      }
    }
    return rectangles;
  }

  getLines() { return this.state.lines.map((line) => ({ ...line })); }

  undo() {
    const previous = this.history.pop();
    if (!previous) return false;
    this.future.push(structuredClone(this.state));
    this.state = previous;
    this.emit();
    return true;
  }

  redo() {
    const next = this.future.pop();
    if (!next) return false;
    this.history.push(structuredClone(this.state));
    this.state = next;
    this.emit();
    return true;
  }
}

export type MountedSplitEditor = { model: SplitEditorModel; unmount(): void };

export function mountSplitEditor(host: HTMLElement, options: {
  width: number;
  height: number;
  previewUrl?: string;
  onChange?: (spec: SplitSpec) => void;
}): MountedSplitEditor {
  const model = new SplitEditorModel(options);
  const root = document.createElement("section");
  root.className = "split-editor";
  root.innerHTML = `
    <div class="split-presets" aria-label="分割预设">
      <button type="button" data-preset="2-vertical">左右 2 块</button>
      <button type="button" data-preset="2-horizontal">上下 2 块</button>
      <button type="button" data-preset="4">4 块</button>
      <button type="button" data-preset="9">9 块</button>
    </div>
    <div class="split-custom">
      <label>行 <input data-grid="rows" type="number" min="1" max="20" value="1"></label>
      <label>列 <input data-grid="columns" type="number" min="1" max="20" value="1"></label>
      <button type="button" data-action="manual">手动分割</button>
      <button type="button" data-add="vertical">+ 竖线</button>
      <button type="button" data-add="horizontal">+ 横线</button>
    </div>
    <div class="split-preview" tabindex="0" aria-label="分割线编辑区"></div>
    <div class="overlap-row">
      <label>重叠 <input data-overlap-value type="number" min="0" value="10"></label>
      <select data-overlap-unit aria-label="重叠单位"><option value="percent">%</option><option value="pixels">px</option></select>
    </div>
    <div class="split-sizes" aria-live="polite"></div>`;
  host.replaceChildren(root);
  const preview = root.querySelector<HTMLElement>(".split-preview");
  const sizes = root.querySelector<HTMLElement>(".split-sizes");
  if (preview) preview.style.aspectRatio = `${Math.max(1, options.width)} / ${Math.max(1, options.height)}`;
  let selectedLine: string | null = null;

  const render = () => {
    if (!preview || !sizes) return;
    preview.replaceChildren();
    if (options.previewUrl) {
      const image = document.createElement("img");
      image.src = options.previewUrl;
      image.alt = "源图片分割预览";
      image.draggable = false;
      preview.append(image);
    }
    for (const line of model.getLines()) {
      const element = document.createElement("button");
      element.type = "button";
      element.className = `split-line ${line.orientation}`;
      element.dataset.lineId = line.id;
      element.style[line.orientation === "vertical" ? "left" : "top"] = `${line.position * 100}%`;
      element.title = `${line.orientation === "vertical" ? "竖线" : "横线"} ${Math.round(line.position * 1000) / 10}%`;
      element.addEventListener("click", () => { selectedLine = line.id; });
      preview.append(element);
    }
    sizes.textContent = model.rectangles().map((rect) => `${rect.width} × ${rect.height} px`).join(" · ");
  };
  const unsubscribe = model.subscribe((spec) => { render(); options.onChange?.(spec); });

  root.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach((button) => button.addEventListener("click", () => {
    model.applyPreset(button.dataset.preset as SplitPreset);
    const spec = model.spec;
    const rowInput = root.querySelector<HTMLInputElement>('[data-grid="rows"]');
    const columnInput = root.querySelector<HTMLInputElement>('[data-grid="columns"]');
    if (rowInput) rowInput.value = String(spec.rows ?? 1);
    if (columnInput) columnInput.value = String(spec.columns ?? 1);
  }));
  const updateGrid = () => {
    const rows = Number(root.querySelector<HTMLInputElement>('[data-grid="rows"]')?.value ?? 1);
    const columns = Number(root.querySelector<HTMLInputElement>('[data-grid="columns"]')?.value ?? 1);
    model.setGrid(rows, columns);
  };
  root.querySelectorAll<HTMLInputElement>("[data-grid]").forEach((input) => input.addEventListener("change", updateGrid));
  root.querySelector<HTMLButtonElement>('[data-action="manual"]')?.addEventListener("click", () => model.setManual());
  root.querySelectorAll<HTMLButtonElement>("[data-add]").forEach((button) => button.addEventListener("click", () => {
    selectedLine = model.addLine(button.dataset.add as LineOrientation, 0.5);
  }));
  const setOverlap = () => {
    const unit = root.querySelector<HTMLSelectElement>("[data-overlap-unit]")?.value as SplitSpec["overlap"]["unit"];
    const value = Number(root.querySelector<HTMLInputElement>("[data-overlap-value]")?.value ?? 0);
    model.setOverlap(unit, value);
  };
  root.querySelector("[data-overlap-unit]")?.addEventListener("change", setOverlap);
  root.querySelector("[data-overlap-value]")?.addEventListener("change", setOverlap);
  preview?.addEventListener("pointerdown", (event) => {
    const lineElement = (event.target as Element).closest<HTMLElement>("[data-line-id]");
    if (!lineElement) return;
    selectedLine = lineElement.dataset.lineId ?? null;
    const line = model.getLines().find((item) => item.id === selectedLine);
    if (!line) return;
    const move = (moveEvent: PointerEvent) => {
      const bounds = preview.getBoundingClientRect();
      const position = line.orientation === "vertical"
        ? (moveEvent.clientX - bounds.left) / Math.max(1, bounds.width)
        : (moveEvent.clientY - bounds.top) / Math.max(1, bounds.height);
      model.moveLine(line.id, position);
    };
    const finish = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
  });
  preview?.addEventListener("keydown", (event) => {
    if (event.key === "Delete" && selectedLine) model.deleteLine(selectedLine);
    if (event.ctrlKey && event.key.toLowerCase() === "z") model.undo();
    if (event.ctrlKey && event.key.toLowerCase() === "y") model.redo();
  });
  render();
  return { model, unmount() { unsubscribe(); root.remove(); } };
}
