import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApiClient, type ApiClient } from "../src/client/api.js";
import { InspectorPanel } from "../src/client/panels/inspector.js";
import { createGraphStore } from "../src/client/state/graph-store.js";
import { createHttpServer, type HttpApplication } from "../src/server/http/server.js";
import type { SplitSpec } from "../src/shared/contracts.js";

describe("split inspector → local HTTP → PNG", () => {
  const dom = new Window({ url: "http://127.0.0.1/" });
  let app: HttpApplication | undefined;
  let dataRoot: string | undefined;
  let api: ApiClient;

  beforeAll(async () => {
    vi.stubGlobal("document", dom.document);
    vi.stubGlobal("window", dom);
    dataRoot = await mkdtemp(join(tmpdir(), "tile-split-boundaries-"));
    app = createHttpServer({ dataRoot, host: "127.0.0.1", port: 0, aiBaseUrl: "", aiModel: "", aiApiKey: "" });
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const address = app.server.address();
    if (!address || typeof address === "string") throw new Error("Expected a loopback port");
    const endpoint = `http://127.0.0.1:${address.port}`;
    api = createApiClient(endpoint, async (input, init) => {
      const response = await fetch(input, init);
      if (response.ok && response.url === endpoint + "/api/splits") expect(response.status).toBe(201);
      return response;
    });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    try {
      await Promise.all([app?.close(), dom.happyDOM.close()]);
    } finally {
      if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
    }
  });

  async function upload(width: number, height: number) {
    const png = await sharp({ create: { width, height, channels: 3, background: "#2a589e" } }).png().toBuffer();
    const source = await api.uploadSource(new File([new Uint8Array(png)], "source.png", { type: "image/png" }));
    expect(source).toMatchObject({ width, height });
    return source;
  }

  async function split(width: number, height: number, rows: number, columns: number, overlap: number) {
    const source = await upload(width, height);
    const host = document.createElement("aside");
    const inspector = new InspectorPanel(host, createGraphStore());
    const change = (selector: string, value: number) => {
      const input = host.querySelector<HTMLInputElement>(selector)!;
      input.value = String(value);
      input.dispatchEvent(new dom.Event("change", { bubbles: true }) as unknown as Event);
      return input;
    };
    try {
      let submitted: SplitSpec | undefined;
      inspector.showSplit({ id: source.sourceId, type: "source-image", x: 0, y: 0, data: { ...source } },
        spec => { submitted = spec; });
      change('[data-grid="rows"]', rows);
      change('[data-grid="columns"]', columns);
      const field = change("[data-overlap-value]", overlap);
      const preview = host.querySelector(".split-sizes")!.textContent;
      host.querySelector<HTMLButtonElement>("button.primary")!.click();
      if (!submitted) throw new Error("Inspector did not submit a split");
      expect(submitted.overlap).toEqual({ unit: "percent", value: Number(field.value) });

      const { task, manifest } = await api.splitSource(source.sourceId, submitted);
      expect(manifest.split.overlap).toEqual(submitted.overlap);
      expect(manifest.tiles).toHaveLength(rows * columns);
      for (const tile of manifest.tiles) {
        const response = await fetch(api.tileUrl(task.taskId, tile.tileId));
        expect(response.status).toBe(200);
        const metadata = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
        expect(metadata).toMatchObject({ format: "png", width: tile.expanded.width, height: tile.expanded.height });
      }
      return { preview, manifest, displayedOverlap: field.value };
    } finally {
      inspector.unmount();
    }
  }

  const cases = [
    { width: 12, height: 24, widths: [4, 4, 4], heights: [24] },
    { width: 24, height: 12, widths: [24], heights: [4, 4, 4] },
    { width: 1000, height: 24, widths: [334, 333, 333], heights: [24] },
    { width: 10, height: 24, widths: [4, 3, 3], heights: [24] },
    { width: 11, height: 5, widths: [4, 4, 3], heights: [5] },
    { width: 24, height: 11, widths: [24], heights: [4, 4, 3] },
    { width: 24, height: 10, widths: [24], heights: [4, 3, 3] }
  ];
  it.each(cases)("matches labels, core and PNG for $width × $height", async ({ width, height, widths, heights }) => {
    const { preview, manifest } = await split(width, height, heights.length, widths.length, 0);
    const sizes = heights.flatMap(h => widths.map(w => [w, h]));
    expect(manifest.tiles.map(({ core }) => [core.width, core.height])).toEqual(sizes);
    for (const tile of manifest.tiles) expect(tile.expanded).toEqual(tile.core);
    expect(preview).toBe(sizes.map(([w, h]) => `${w} × ${h} px`).join(" · "));
  });

  it.each([49, 50])("submits 49 percent when the inspector receives %i percent", async value => {
    const { displayedOverlap, manifest } = await split(300, 24, 1, 3, value);
    expect(displayedOverlap).toBe("49");
    expect(manifest.split.overlap).toEqual({ unit: "percent", value: 49 });
    expect(manifest.tiles.map(({ expanded }) => [expanded.width, expanded.height])).toEqual([[149, 24], [198, 24], [149, 24]]);
  });

  it("still rejects 50% submitted directly to the API", async () => {
    const source = await upload(120, 24);
    await expect(api.splitSource(source.sourceId, {
      mode: "grid", rows: 1, columns: 3, verticalLines: [], horizontalLines: [],
      overlap: { unit: "percent", value: 50 }
    })).rejects.toMatchObject({ status: 400, details: { code: "SPLIT_SPEC_INVALID" } });
  });
});
