// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { SplitEditorModel, mountSplitEditor } from "../src/client/panels/split-editor.js";

describe("split editor", () => {
  it("supports grid presets, custom dimensions and both two-block orientations", () => {
    const model = new SplitEditorModel({ width: 1200, height: 800 });

    model.applyPreset("4");
    expect(model.spec).toMatchObject({ mode: "grid", rows: 2, columns: 2 });
    expect(model.spec.verticalLines).toEqual([0.5]);
    expect(model.spec.horizontalLines).toEqual([0.5]);

    model.applyPreset("2-horizontal");
    expect(model.spec.verticalLines).toEqual([]);
    expect(model.spec.horizontalLines).toEqual([0.5]);

    model.setGrid(3, 5);
    expect(model.spec).toMatchObject({ rows: 3, columns: 5 });
    expect(model.rectangles()).toHaveLength(15);
  });

  it("adds, snaps, drags, deletes and undoes full-span normalized lines", () => {
    const model = new SplitEditorModel({ width: 1000, height: 600, snap: 0.01 });
    model.setManual();
    const vertical = model.addLine("vertical", 0.247);
    const horizontal = model.addLine("horizontal", 0.498);
    model.moveLine(vertical, 0.751);

    expect(model.spec.verticalLines).toEqual([0.75]);
    expect(model.spec.horizontalLines).toEqual([0.5]);
    expect(model.deleteLine(horizontal)).toBe(true);
    expect(model.spec.horizontalLines).toEqual([]);
    expect(model.undo()).toBe(true);
    expect(model.spec.horizontalLines).toEqual([0.5]);
  });

  it("switches overlap units and reports live pixel rectangles", () => {
    const model = new SplitEditorModel({ width: 101, height: 51 });
    model.applyPreset("2-vertical");
    model.setOverlap("pixels", 8);

    expect(model.spec.overlap).toEqual({ unit: "pixels", value: 8 });
    expect(model.rectangles()).toEqual([
      { x: 0, y: 0, width: 51, height: 51 },
      { x: 51, y: 0, width: 50, height: 51 }
    ]);

    model.setOverlap("percent", 12);
    expect(model.spec.overlap).toEqual({ unit: "percent", value: 12 });
  });

  it("emits SplitSpec changes through the mounted editor UI", () => {
    const host = document.createElement("div");
    const emitted: number[] = [];
    const editor = mountSplitEditor(host, {
      width: 900,
      height: 600,
      onChange: (spec) => emitted.push(spec.verticalLines.length + spec.horizontalLines.length)
    });

    host.querySelector<HTMLButtonElement>('[data-preset="9"]')?.click();
    expect(editor.model.spec).toMatchObject({ rows: 3, columns: 3 });
    expect(emitted.at(-1)).toBe(4);
    expect(host.textContent).toContain("300 × 200 px");
    editor.unmount();
  });

  it("renders the source image below the editable split lines", () => {
    const host = document.createElement("div");
    const editor = mountSplitEditor(host, {
      width: 1200,
      height: 800,
      previewUrl: "/preview/source-1"
    });

    const preview = host.querySelector<HTMLElement>(".split-preview");
    const image = preview?.querySelector<HTMLImageElement>("img");
    expect(image?.getAttribute("src")).toBe("/preview/source-1");
    expect(image?.draggable).toBe(false);
    expect(preview?.style.aspectRatio).toBe("1200 / 800");
    editor.unmount();
  });

  it("positions the lines on the same pixel boundaries used for a 3-by-3 split", () => {
    const model = new SplitEditorModel({ width: 11, height: 10 });
    model.applyPreset("9");
    expect(model.spec.verticalLines).toEqual([4 / 11, 8 / 11]);
    expect(model.spec.horizontalLines).toEqual([4 / 10, 7 / 10]);
    const grid = model.rectangles();
    expect(grid.map(({ width }) => width)).toEqual([4, 4, 3, 4, 4, 3, 4, 4, 3]);
    expect(grid.filter(({ x }) => x === 0).map(({ height }) => height)).toEqual([4, 3, 3]);
    model.setManual();
    expect(model.rectangles()).toEqual(grid);
    model.moveLine(model.getLines()[0]!.id, 0.2);
    expect(model.rectangles()[0]?.width).toBe(2);
    expect(model.undo()).toBe(true);
    expect(model.rectangles()).toEqual(grid);
    expect(model.redo()).toBe(true);
    expect(model.rectangles()[0]?.width).toBe(2);
  });

  it("places the rendered divider at the first actual pixel edge", () => {
    const host = document.createElement("div");
    const editor = mountSplitEditor(host, { width: 1000, height: 24 });
    try {
      editor.model.setGrid(1, 3);
      const line = host.querySelector<HTMLButtonElement>(".split-line.vertical")!;
      expect(parseFloat(line.style.left)).toBeCloseTo(33.4, 8);
      expect(line.title).toContain("33.4%");
      const second = host.querySelectorAll<HTMLButtonElement>(".split-line.vertical")[1]!;
      expect(parseFloat(second.style.left)).toBeCloseTo(66.7, 8);
    } finally {
      editor.unmount();
    }
  });

  it("keeps overlap limits, visible values and undo in sync across percent and pixels", () => {
    const host = document.createElement("div");
    const editor = mountSplitEditor(host, { width: 1000, height: 24 });
    const field = host.querySelector<HTMLInputElement>("[data-overlap-value]")!;
    const units = host.querySelector<HTMLSelectElement>("[data-overlap-unit]")!;
    const change = (element: HTMLElement) => element.dispatchEvent(new Event("change"));
    try {
      expect(field.max).toBe("49");
      field.value = "50";
      change(field);
      expect(field.value).toBe("49");
      expect(host.querySelector<HTMLElement>("[data-overlap-hint]")?.hidden).toBe(false);
      expect(host.querySelector("[data-overlap-hint]")?.textContent).toContain("49%");
      units.value = "pixels";
      change(units);
      field.value = "80";
      change(field);
      expect(editor.model.spec.overlap).toEqual({ unit: "pixels", value: 80 });
      units.value = "percent";
      change(units);
      expect(field.value).toBe("49");
      editor.model.undo();
      expect([units.value, field.value, field.max]).toEqual(["pixels", "80", "1000"]);
      editor.model.redo();
      expect([units.value, field.value, field.max]).toEqual(["percent", "49", "49"]);
    } finally {
      editor.unmount();
    }
  });

  it("does not produce empty grid cells on images smaller than the preset", () => {
    const model = new SplitEditorModel({ width: 2, height: 1 });
    model.applyPreset("9");
    expect(model.spec).toMatchObject({ columns: 2, rows: 1 });
    expect(model.rectangles()).toEqual([
      { x: 0, y: 0, width: 1, height: 1 },
      { x: 1, y: 0, width: 1, height: 1 }
    ]);
  });
});
