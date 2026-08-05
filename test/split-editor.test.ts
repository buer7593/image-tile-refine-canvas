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
});
