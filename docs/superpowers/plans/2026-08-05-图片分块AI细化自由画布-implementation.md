# 图片分块 AI 细化自由画布 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付一个可在 Windows 本机独立运行的自由画布 Web 工具，完成大图切割、分块任务包导出、外部或平台 AI 细化、结果回导校验和统一倍率拼接。

**Architecture:** 前端使用 TypeScript、HTML 节点和 SVG 连线实现独立 ES Module 画布；后端使用 Node 22 原生 HTTP 服务、Sharp、ag-psd、better-sqlite3 和 fflate。画布只加载缩略图，原图、分块、任务和拼接均在服务端工作区处理；平台 AI 通过服务端 OpenAI 兼容适配器调用。

**Tech Stack:** Node.js 22+、TypeScript、Vite、Vitest、happy-dom、Sharp、ag-psd、better-sqlite3、Busboy、fflate、原生 Fetch/FormData。

**Execution boundary:** 本计划授权本地实现、测试、构建和本地部署包生成；不修改 `G:\Wrok\量子系统beta`，不调用真实付费模型，不创建远端仓库，不暂存、不提交、不推送。根目录现有脏文件属于其他任务，除治理生成文件外不得改动。

---

## File map

```text
图片分块AI细化自由画布/
  package.json
  package-lock.json
  tsconfig.base.json
  tsconfig.server.json
  tsconfig.client.json
  vite.config.ts
  .gitignore
  README.md
  run.ps1
  构建发布包.ps1
  src/
    shared/
      contracts.ts
      validation.ts
    server/
      config.ts
      database.ts
      workspace.ts
      image/
        decoder.ts
        split-engine.ts
        contact-sheet.ts
        stitch-engine.ts
      packages/
        package-service.ts
        import-validator.ts
      ai/
        provider.ts
        openai-compatible-provider.ts
      jobs/
        job-runner.ts
      http/
        routes.ts
        server.ts
    client/
      index.html
      main.ts
      styles.css
      api.ts
      state/
        graph-store.ts
      canvas/
        canvas-controller.ts
        edge-layer.ts
      nodes/
        node-registry.ts
        source-image-node.ts
        tile-set-node.ts
        ai-refine-node.ts
        external-roundtrip-node.ts
        stitch-output-node.ts
      panels/
        inspector.ts
        split-editor.ts
        task-panel.ts
  test/
    contracts.test.ts
    split-engine.test.ts
    decoder.test.ts
    package-roundtrip.test.ts
    stitch-engine.test.ts
    database.test.ts
    ai-provider.test.ts
    http-api.test.ts
    graph-store.test.ts
    split-editor.test.ts
    app-flow.test.ts
  scripts/
    smoke-test.mjs
  release/
  docs/
    superpowers/
      specs/
      plans/
  图片分块AI细化自由画布_详细交接说明_20260805.md
```

## Task 1: Scaffold, contracts, and deterministic validation

**Files:**
- Create: `package.json`
- Create: `tsconfig.base.json`
- Create: `tsconfig.server.json`
- Create: `tsconfig.client.json`
- Create: `vite.config.ts`
- Create: `.gitignore`
- Create: `src/shared/contracts.ts`
- Create: `src/shared/validation.ts`
- Test: `test/contracts.test.ts`

- [ ] **Step 1: Create the package scaffold and install exact dependencies**

Create `package.json` with `name: "image-tile-refine-canvas"`, `version: "0.1.0"`, `private: true`, `type: "module"`, Node `>=22`, and an initial `test: "vitest run"` script.

Run:

```powershell
npm install sharp@0.35.3 ag-psd@31.0.2 better-sqlite3@13.0.3 busboy@1.6.0 fflate@0.8.3
npm install --save-dev typescript vite vitest happy-dom tsx @types/node @types/busboy @types/better-sqlite3
```

Expected: `package-lock.json` exists and `npm audit --omit=dev` reports no unresolved critical issue. Do not install global packages.

- [ ] **Step 2: Write failing contract tests**

```ts
import { describe, expect, it } from "vitest";
import { normalizeSplitSpec, validateManifest } from "../src/shared/validation.js";

describe("split contracts", () => {
  it("sorts and deduplicates normalized manual lines", () => {
    expect(normalizeSplitSpec({
      mode: "manual",
      verticalLines: [0.75, 0.25, 0.25],
      horizontalLines: [0.5],
      overlap: { unit: "percent", value: 12 }
    })).toMatchObject({ verticalLines: [0.25, 0.75], horizontalLines: [0.5] });
  });

  it("rejects manifests with duplicate tile ids", () => {
    expect(() => validateManifest({
      schemaVersion: 1,
      taskId: "task-a",
      source: { fileName: "a.png", sha256: "0".repeat(64), width: 4, height: 4, colorSpace: "srgb" },
      split: { mode: "grid", rows: 1, columns: 2, verticalLines: [0.5], horizontalLines: [], overlap: { unit: "pixels", value: 0 } },
      tiles: [
        { tileId: "r01c01", row: 1, column: 1, core: { x: 0, y: 0, width: 2, height: 4 }, expanded: { x: 0, y: 0, width: 2, height: 4 }, fileName: "a.png" },
        { tileId: "r01c01", row: 1, column: 2, core: { x: 2, y: 0, width: 2, height: 4 }, expanded: { x: 2, y: 0, width: 2, height: 4 }, fileName: "b.png" }
      ],
      expectedScale: "auto",
      createdAt: "2026-08-05T00:00:00.000Z",
      toolVersion: "0.1.0"
    })).toThrow(/duplicate tileId/i);
  });
});
```

- [ ] **Step 3: Run the targeted test and confirm the expected missing-module failure**

Run: `npx vitest run test/contracts.test.ts`
Expected: FAIL because `src/shared/validation.ts` does not exist.

- [ ] **Step 4: Define versioned shared contracts and validation**

```ts
export type Rect = { x: number; y: number; width: number; height: number };
export type Overlap = { unit: "percent" | "pixels"; value: number };
export type SplitSpec = {
  mode: "grid" | "manual";
  rows?: number;
  columns?: number;
  verticalLines: number[];
  horizontalLines: number[];
  overlap: Overlap;
};
export type TileRecord = {
  tileId: string;
  row: number;
  column: number;
  core: Rect;
  expanded: Rect;
  fileName: string;
};
export type SplitManifest = {
  schemaVersion: 1;
  taskId: string;
  source: { fileName: string; sha256: string; width: number; height: number; colorSpace: string };
  split: SplitSpec;
  tiles: TileRecord[];
  expectedScale: number | "auto";
  createdAt: string;
  toolVersion: string;
};
```

`normalizeSplitSpec` must reject non-finite lines, lines outside `0 < value < 1`, negative overlap, grid sizes outside 1–32, and percentage overlap above 49. It returns sorted unique line arrays. `validateManifest` must validate schema version, SHA-256 shape, positive rectangles, unique tile IDs and unique row-column pairs.

- [ ] **Step 5: Run contract tests**

Run: `npx vitest run test/contracts.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 6: Check only the new project diff**

Run: `git status --short -- "图片分块AI细化自由画布"`
Expected: only the new project path; do not stage or commit.

## Task 2: Integer split engine and overlap geometry

**Files:**
- Create: `src/server/image/split-engine.ts`
- Test: `test/split-engine.test.ts`

- [ ] **Step 1: Write failing geometry tests**

```ts
import { describe, expect, it } from "vitest";
import { buildTileGeometry } from "../src/server/image/split-engine.js";

describe("buildTileGeometry", () => {
  it("distributes odd remainder from left to right", () => {
    const tiles = buildTileGeometry(5, 3, {
      mode: "grid", rows: 1, columns: 2,
      verticalLines: [], horizontalLines: [],
      overlap: { unit: "pixels", value: 0 }
    });
    expect(tiles.map(tile => tile.core.width)).toEqual([3, 2]);
    expect(tiles.map(tile => tile.core.x)).toEqual([0, 3]);
  });

  it("clamps expanded bounds to the source image", () => {
    const tiles = buildTileGeometry(100, 80, {
      mode: "grid", rows: 1, columns: 2,
      verticalLines: [], horizontalLines: [],
      overlap: { unit: "pixels", value: 10 }
    });
    expect(tiles[0].expanded).toEqual({ x: 0, y: 0, width: 60, height: 80 });
    expect(tiles[1].expanded).toEqual({ x: 40, y: 0, width: 60, height: 80 });
  });
});
```

- [ ] **Step 2: Verify the test fails**

Run: `npx vitest run test/split-engine.test.ts`
Expected: FAIL with missing `buildTileGeometry`.

- [ ] **Step 3: Implement deterministic integer boundaries**

`buildTileGeometry(width, height, spec)` converts grid or normalized manual lines into integer boundaries. Grid division uses quotient and remainder; manual boundaries use `Math.round(normalized * dimension)`, remove duplicates after rounding, and reject zero-width or zero-height cores. Expanded rectangles apply overlap on internal edges and clamp to source bounds.

- [ ] **Step 4: Run split tests**

Run: `npx vitest run test/split-engine.test.ts`
Expected: PASS.

## Task 3: Workspace, format decoder, PSD composite, and tile output

**Files:**
- Create: `src/server/config.ts`
- Create: `src/server/workspace.ts`
- Create: `src/server/image/decoder.ts`
- Create: `src/server/image/contact-sheet.ts`
- Test: `test/decoder.test.ts`

- [ ] **Step 1: Write decoder tests**

Generate PNG, JPEG, WebP, BMP and TIFF samples inside the test temp directory. Generate a PSD sample with ag-psd raw composite data. Assert:

```ts
const decoded = await decodeSource(psdPath);
expect(decoded.format).toBe("psd");
expect(decoded.width).toBe(4);
expect(decoded.height).toBe(3);
expect(await sharp(decoded.flattenedPath).metadata()).toMatchObject({ width: 4, height: 3 });
```

Also assert a PSD without composite data throws `PSD_COMPOSITE_MISSING`.

- [ ] **Step 2: Verify decoder tests fail**

Run: `npx vitest run test/decoder.test.ts`
Expected: FAIL with missing decoder.

- [ ] **Step 3: Implement safe workspace paths**

`workspace.ts` exposes `projectDataRoot`, `taskDir(taskId)`, `safeChild(root, relativePath)`, and rejects path traversal. Runtime data defaults to `%LOCALAPPDATA%\ImageTileRefineCanvas` and never lands in the Git project.

- [ ] **Step 4: Implement decoding**

Use Sharp for PNG, JPEG, WebP, BMP and TIFF. For PSD, call `readPsd(buffer, { useRawData: true, skipLayerImageData: true, skipThumbnail: true })`, retrieve `getCompositeImageData(psd)`, and pass its RGBA buffer into Sharp. Apply EXIF orientation, normalize to sRGB, preserve Alpha, compute SHA-256, and write a flattened PNG plus a bounded preview.

- [ ] **Step 5: Implement tile and contact-sheet output**

`writeTiles(decoded, manifest, taskDirectory)` uses Sharp extract against expanded rectangles and writes deterministic PNG names. `writeContactSheet` creates a labelled grid preview from the tiles.

- [ ] **Step 6: Run decoder tests**

Run: `npx vitest run test/decoder.test.ts`
Expected: all supported format cases pass and missing-composite PSD fails closed.

## Task 4: Task package export, import matching, and manual mapping

**Files:**
- Create: `src/server/packages/package-service.ts`
- Create: `src/server/packages/import-validator.ts`
- Test: `test/package-roundtrip.test.ts`

- [ ] **Step 1: Write round-trip tests**

```ts
const zip = await exportTaskPackage(taskDirectory, manifest);
const imported = await importRefinedPackage(zip, manifest, {});
expect(imported.matches.map(item => item.tileId)).toEqual(manifest.tiles.map(item => item.tileId));
expect(imported.missing).toEqual([]);
```

Add cases for renamed files requiring explicit `{ "renamed-a.png": "r01c01" }`, duplicate mapping, missing tiles and unexpected files.

- [ ] **Step 2: Verify the package test fails**

Run: `npx vitest run test/package-roundtrip.test.ts`
Expected: FAIL with missing package functions.

- [ ] **Step 3: Implement ZIP export**

Build a ZIP containing `00_整图参考.png`, `01_分块联系表.png`, `split-manifest.json` and `tiles/*.png`. Normalize ZIP paths to forward slashes and reject entries containing `..`, absolute roots or drive letters.

- [ ] **Step 4: Implement import matching**

Match exact manifest filenames first, then accept explicit manual mappings. Return structured `matches`, `missing`, `duplicates`, `unexpected` and `requiresManualMapping`; never use directory enumeration order as a fallback.

- [ ] **Step 5: Run package tests**

Run: `npx vitest run test/package-roundtrip.test.ts`
Expected: PASS.

## Task 5: Uniform-scale validation and deterministic stitching

**Files:**
- Create: `src/server/image/stitch-engine.ts`
- Test: `test/stitch-engine.test.ts`

- [ ] **Step 1: Write failing stitch tests**

Use synthetic tiles with colored coordinate markers. Assert exact dimensions and corner pixels after 1× and 2× stitching. Add a mismatch case:

```ts
await expect(validateUniformScale(manifest, [
  { tileId: "r01c01", width: 200, height: 200 },
  { tileId: "r01c02", width: 150, height: 200 }
])).rejects.toThrow(/SCALE_MISMATCH/);
```

- [ ] **Step 2: Verify stitch tests fail**

Run: `npx vitest run test/stitch-engine.test.ts`
Expected: FAIL with missing stitch engine.

- [ ] **Step 3: Implement scale validation**

Calculate width and height ratios against each tile's expanded source rectangle. Require equal X/Y scale per tile and one common scale across tiles within a fixed `0.001` tolerance.

- [ ] **Step 4: Implement hard crop and feather mode**

Hard mode extracts the scaled core from each expanded refined tile and composites it at the scaled core destination. Feather mode uses the available overlap on incoming left/top edges to create an Alpha ramp before compositing row-major. Generate both hard and feather previews so the UI can compare them.

- [ ] **Step 5: Run stitch tests**

Run: `npx vitest run test/stitch-engine.test.ts`
Expected: PASS for dimensions, coordinates, Alpha and mismatch rejection.

## Task 6: SQLite persistence and recoverable job state

**Files:**
- Create: `src/server/database.ts`
- Create: `src/server/jobs/job-runner.ts`
- Test: `test/database.test.ts`

- [ ] **Step 1: Write persistence tests**

Assert schema creation, canvas save/load, idempotent batch creation, child-task transitions, restart recovery from `running` to `needs_review`, and soft-delete restoration.

- [ ] **Step 2: Verify persistence tests fail**

Run: `npx vitest run test/database.test.ts`
Expected: FAIL with missing database module.

- [ ] **Step 3: Implement schema and repository**

Create tables `canvases`, `sources`, `split_tasks`, `refine_batches`, `refine_items`, `artifacts` and `schema_migrations`. Use transactions for batch creation and state changes. Store file references, never image Base64.

- [ ] **Step 4: Implement job runner**

Concurrency defaults to 2. State transitions are `queued -> running -> completed|failed|cancelled`. On restart, unresolved `running` items become `needs_review` and are not automatically resubmitted.

- [ ] **Step 5: Run persistence tests**

Run: `npx vitest run test/database.test.ts`
Expected: PASS.

## Task 7: OpenAI-compatible provider with server-only secrets

**Files:**
- Create: `src/server/ai/provider.ts`
- Create: `src/server/ai/openai-compatible-provider.ts`
- Test: `test/ai-provider.test.ts`

- [ ] **Step 1: Write provider tests with a local mock server**

Assert multipart fields include model, prompt, current tile and optional full reference. Assert the API key is present only in the Authorization header and absent from returned errors and serialized jobs. Add timeout and non-JSON error cases.

- [ ] **Step 2: Verify provider tests fail**

Run: `npx vitest run test/ai-provider.test.ts`
Expected: FAIL with missing provider.

- [ ] **Step 3: Implement provider contract**

```ts
export interface RefineProvider {
  refine(input: {
    tilePath: string;
    fullReferencePath?: string;
    prompt: string;
    model: string;
    signal: AbortSignal;
  }): Promise<{ bytes: Uint8Array; mimeType: string; requestId?: string }>;
}
```

Read `IMAGE_AI_BASE_URL`, `IMAGE_AI_MODEL` and `IMAGE_AI_API_KEY` only in server config. POST to the configured `/v1/images/edits` path, redact credentials and response bodies from errors, and never retry automatically.

- [ ] **Step 4: Run provider tests**

Run: `npx vitest run test/ai-provider.test.ts`
Expected: PASS without external network or paid calls.

## Task 8: HTTP API and local service

**Files:**
- Create: `src/server/http/routes.ts`
- Create: `src/server/http/server.ts`
- Test: `test/http-api.test.ts`

- [ ] **Step 1: Write HTTP integration tests**

Cover health, source upload, split creation, package download, refined import, stitch, canvas save/load, refine batch creation with missing provider config, and safe artifact download.

- [ ] **Step 2: Verify HTTP tests fail**

Run: `npx vitest run test/http-api.test.ts`
Expected: FAIL with missing server.

- [ ] **Step 3: Implement routes**

Use native Node HTTP plus Busboy:

```text
GET    /api/health
POST   /api/sources
POST   /api/splits
GET    /api/tasks/:taskId/package
POST   /api/tasks/:taskId/import
POST   /api/tasks/:taskId/stitch
POST   /api/refine-batches
POST   /api/refine-batches/:batchId/retry
POST   /api/refine-batches/:batchId/cancel
GET    /api/jobs/events
GET    /api/canvases/:canvasId
PUT    /api/canvases/:canvasId
GET    /api/artifacts/:artifactId
```

Return stable JSON errors with `code`, `message` and optional safe `details`. Set upload and decoded-pixel limits. Serve built client files with path traversal protection.

- [ ] **Step 4: Run HTTP tests**

Run: `npx vitest run test/http-api.test.ts`
Expected: PASS.

## Task 9: Free canvas shell, graph store, and node registry

**Files:**
- Create: `src/client/index.html`
- Create: `src/client/main.ts`
- Create: `src/client/styles.css`
- Create: `src/client/api.ts`
- Create: `src/client/state/graph-store.ts`
- Create: `src/client/canvas/canvas-controller.ts`
- Create: `src/client/canvas/edge-layer.ts`
- Create: `src/client/nodes/node-registry.ts`
- Test: `test/graph-store.test.ts`

- [ ] **Step 1: Write graph-store tests**

Assert node creation, connection validation, undo/redo, serialization, schema version, viewport restore and removal of edges when a node is deleted.

- [ ] **Step 2: Verify graph tests fail**

Run: `npx vitest run test/graph-store.test.ts --environment happy-dom`
Expected: FAIL with missing graph store.

- [ ] **Step 3: Implement the store and renderer**

Use immutable snapshots for the first-version undo stack. Render nodes as absolutely positioned HTML elements inside one transformed world. Render edges in a sibling SVG using shared world coordinates. Expose `mountImageRefineCanvas(element, options)` and `unmount()`.

- [ ] **Step 4: Implement desktop-first controls**

Wheel zooms around the pointer; Space or middle mouse pans; pointer drag moves selected nodes; Delete removes selection; Ctrl+Z/Ctrl+Y undo and redo; Ctrl+S saves. Clamp scale to `0.1–4`.

- [ ] **Step 5: Run graph tests**

Run: `npx vitest run test/graph-store.test.ts --environment happy-dom`
Expected: PASS.

## Task 10: Source, split, round-trip, AI, and stitch UI nodes

**Files:**
- Create: `src/client/nodes/source-image-node.ts`
- Create: `src/client/nodes/tile-set-node.ts`
- Create: `src/client/nodes/ai-refine-node.ts`
- Create: `src/client/nodes/external-roundtrip-node.ts`
- Create: `src/client/nodes/stitch-output-node.ts`
- Create: `src/client/panels/inspector.ts`
- Create: `src/client/panels/split-editor.ts`
- Create: `src/client/panels/task-panel.ts`
- Test: `test/split-editor.test.ts`
- Test: `test/app-flow.test.ts`

- [ ] **Step 1: Write split-editor interaction tests**

Simulate preset selection, row/column changes, vertical and horizontal line drag, overlap unit change, Delete, undo and normalized batch coordinates. Assert the emitted `SplitSpec`.

- [ ] **Step 2: Verify split-editor tests fail**

Run: `npx vitest run test/split-editor.test.ts --environment happy-dom`
Expected: FAIL with missing editor.

- [ ] **Step 3: Implement source and split collection nodes**

Support file picker and drag/drop. The source node displays a bounded preview and opens the split editor. The tile-set node shows a compact thumbnail grid, task ID, overlap and completeness; it does not create one graph node per tile.

- [ ] **Step 4: Implement external round-trip UI**

Provide “导出任务包”, folder/ZIP import, automatic validation results, and a manual mapping table for renamed files. Disable stitch until all required tile IDs are uniquely mapped.

- [ ] **Step 5: Implement AI and task UI**

Show configured platform model, prompt, whole-image-reference toggle, expected calls and explicit confirmation. Display child items, failure reason, retry-selected and cancel-not-started actions. Never display or accept API keys in the client.

- [ ] **Step 6: Implement stitch preview UI**

Show scale validation, missing or mismatch errors, hard/feather compare slider, output format and download action.

- [ ] **Step 7: Run client interaction tests**

Run: `npx vitest run test/split-editor.test.ts test/app-flow.test.ts --environment happy-dom`
Expected: PASS.

## Task 11: Build, smoke test, and local release package

**Files:**
- Create: `scripts/smoke-test.mjs`
- Create: `run.ps1`
- Create: `构建发布包.ps1`
- Modify: `package.json`
- Create/refresh: `release/图片分块AI细化自由画布_部署包_20260805.zip`

- [ ] **Step 1: Configure scripts**

```json
{
  "scripts": {
    "dev": "tsx src/server/http/server.ts",
    "typecheck": "tsc -p tsconfig.server.json --noEmit && tsc -p tsconfig.client.json --noEmit",
    "build:client": "vite build",
    "build:server": "tsc -p tsconfig.server.json",
    "build": "npm run typecheck && npm run build:client && npm run build:server",
    "test": "vitest run",
    "smoke": "node scripts/smoke-test.mjs"
  }
}
```

- [ ] **Step 2: Implement smoke test**

Start the built server on an available localhost port with an isolated temp data directory, request `/api/health`, upload a synthetic image, create a 2×2 split, download the task package, re-import unchanged tiles, stitch, verify final dimensions, then stop the server. It must not read AI credentials or use external network.

- [ ] **Step 3: Run one complete verification**

Run:

```powershell
npm test
npm run build
npm run smoke
```

Expected: all tests pass, both TypeScript configs pass, Vite and server builds succeed, smoke workflow exits 0.

- [ ] **Step 4: Build the deployment ZIP**

`构建发布包.ps1` copies `dist`, production `node_modules`, `package.json`, `package-lock.json`, `run.ps1` and README into a fresh staging directory under the project, excludes `.env`, databases, logs, tests, source maps and user data, writes SHA-256 inventory, and creates `release/图片分块AI细化自由画布_部署包_20260805.zip`.

- [ ] **Step 5: Test the packaged copy once**

Extract to a new explicit directory under `G:\Wrok\提效工具目录\.tools_runtime\图片分块AI细化自由画布验收`, start via `run.ps1`, run `scripts/smoke-test.mjs --base-url <url>`, then stop. Do not delete other runtime folders.

## Task 12: README, handoff, registry, generated indexes, and governance

**Files:**
- Create: `README.md`
- Create: `图片分块AI细化自由画布_详细交接说明_20260805.md`
- Modify: `G:\Wrok\提效工具目录\项目注册表.json`
- Generated by governance: `G:\Wrok\提效工具目录\README.md`
- Generated by governance: `G:\Wrok\提效工具目录\index.html`
- Generated by governance: `G:\Wrok\提效工具目录\工具项目清单.md`
- Generated by governance: `G:\Wrok\提效工具目录\远端状态清单.md`

- [ ] **Step 1: Write README**

Document purpose, supported formats, automatic/manual split, overlap, external round-trip, optional platform AI, install, run, admin environment variables, data location, limits, build, tests and the future main-site boundary.

- [ ] **Step 2: Write the dated handoff**

Include project rules, deliverables, install/use, current functions, key files, protected content, validation evidence, known limits, future main-site integration, and the most recent five update-log entries. This is the only formal handoff file.

- [ ] **Step 3: Add the registry entry by project ID**

Use ID `image_tile_refine_canvas`, category `通用工具与资料`, type `Web 自由画布 / 图片分块 AI 细化工具`, lifecycle `活跃`, delivery stage `可安装`, acceptance `局部通过`, version `v0.1.0`, current handoff path, release ZIP, verification environment and evidence.

Because remote creation and Git publishing are outside authorization, record `management: "root"` for this local delivery and `next_action` must explicitly require migration to a private submodule before Git publication. Do not edit `.gitmodules` or create a remote.

- [ ] **Step 4: Assert registry ID mapping**

Run a Python assertion through `load_registry()`:

```python
projects = {item["id"]: item for item in load_registry()["projects"]}
item = projects["image_tile_refine_canvas"]
assert item["path"] == "图片分块AI细化自由画布"
assert item["version"] == "v0.1.0"
assert item["handoff"].endswith("图片分块AI细化自由画布_详细交接说明_20260805.md")
```

- [ ] **Step 5: Generate root indexes and run changed-scope governance**

Run:

```powershell
python "提效工具目录同步器\项目治理.py" generate
python "提效工具目录同步器\项目治理.py" check --changed
```

Expected: generated root entry surfaces include the new project and `CheckResult=PASS Errors=0`. Existing unrelated dirty files remain untouched.

- [ ] **Step 6: Verify UTF-8 and change scope**

Strictly decode every new Markdown, JSON, TypeScript, CSS, HTML and PowerShell file with its required encoding. Ordinary text/code must be UTF-8 without BOM; `.ps1` files intended for Windows PowerShell 5.1 must be UTF-8 with BOM. Scan for replacement characters and common mojibake.

Run:

```powershell
git status --short
git diff -- "项目注册表.json" "README.md" "index.html" "工具项目清单.md" "远端状态清单.md"
```

Expected: project files plus the exact registry/generated-index changes. Do not stage, commit or push.

## Final acceptance

- [ ] The packaged tool launches locally from the deployment ZIP.
- [ ] A synthetic large image completes import → 2×2 split → task package → unchanged re-import → stitch.
- [ ] Manual vertical/horizontal lines and both overlap units produce deterministic manifests.
- [ ] Uniform 2× refined tiles produce the expected 2× final dimensions.
- [ ] Missing, duplicate and scale-mismatched tiles block stitching with exact tile IDs.
- [ ] Platform AI uses only mock HTTP in verification and exposes no key to the browser.
- [ ] Canvas save, refresh and recovery work.
- [ ] README and the single dated handoff match the actual build.
- [ ] Governance `generate` and `check --changed` pass.
- [ ] No files under `G:\Wrok\量子系统beta` are modified.
- [ ] No Git staging, commit, push, remote creation or production deployment occurs.
