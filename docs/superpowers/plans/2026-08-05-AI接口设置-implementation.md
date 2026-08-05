# AI 接口设置 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为本地自由画布增加 Windows DPAPI 加密持久化的 OpenAI 兼容与 Gemini 接口设置，并保证 AI 可停用、批次提供商不漂移、密钥不回显。

**Architecture:** 新建服务端 `AiSettingsStore` 作为配置事实源，通过可替换的 `SecretProtector` 隔离 DPAPI；HTTP 路由只暴露脱敏 DTO。Provider 工厂按批次固定的 `provider + model` 创建 OpenAI 或 Gemini 实例，前端设置面板只负责保存、清除和切换默认提供商。

**Tech Stack:** TypeScript 7、Node.js 24、Windows PowerShell 5.1 DPAPI、better-sqlite3、原生 HTTP、原生 DOM、Vitest、Happy DOM。

---

## 文件结构

**新增：**

- `src/shared/ai-settings.ts`：前后端共享的提供商 ID、脱敏 DTO 和保存请求类型。
- `src/server/security/secret-protector.ts`：加密接口。
- `src/server/security/windows-dpapi-secret-protector.ts`：Windows DPAPI `CurrentUser` 实现。
- `src/server/settings/ai-settings-store.ts`：配置校验、加密持久化、环境变量回退和运行时快照。
- `src/server/ai/gemini-provider.ts`：Gemini `generateContent` 图片协议。
- `src/server/ai/provider-factory.ts`：按提供商创建 Provider。
- `src/client/panels/ai-settings-panel.ts`：设置面板 DOM、表单状态和事件。
- `test/ai-settings-store.test.ts`：配置持久化与脱敏测试。
- `test/windows-dpapi.test.ts`：Windows DPAPI 往返和错误测试。
- `test/gemini-provider.test.ts`：Gemini 请求、代理与响应测试。

**修改：**

- `src/server/config.ts`：保留旧环境变量并提供回退输入。
- `src/server/http/server.ts`：创建并注入 `AiSettingsStore`。
- `src/server/http/routes.ts`：配置 API、Provider 工厂和批次路由。
- `src/server/database.ts`：`refine_batches.provider` 迁移与读写。
- `src/client/api.ts`：设置 API 客户端合同。
- `src/client/main.ts`：顶部入口、设置面板挂载、默认提供商传入 AI 节点。
- `src/client/nodes/ai-refine-node.ts`：显示提供商和模型。
- `src/client/styles.css`：设置面板样式与窄窗口布局。
- `test/http-api.test.ts`、`test/database.test.ts`、`test/app-flow.test.ts`、`test/provider-contract.test.ts`：端到端合同与回归。
- `package.json`、`package-lock.json`、`README.md`、`图片分块AI细化自由画布_详细交接说明_20260805.md`：`v0.1.5` 和交付说明。

---

### Task 1: 共享合同与加密配置存储

**Files:**
- Create: `src/shared/ai-settings.ts`
- Create: `src/server/security/secret-protector.ts`
- Create: `src/server/settings/ai-settings-store.ts`
- Test: `test/ai-settings-store.test.ts`

- [ ] **Step 1: 写配置存储失败测试**

测试使用内存 `SecretProtector`，覆盖首次保存、更新时保留旧密钥、重建 Store 后恢复、查询不含明文/密文、清除默认提供商、未配置提供商不能启用。

```ts
class MemoryProtector implements SecretProtector {
  protect(value: string) { return Promise.resolve(`cipher:${Buffer.from(value).toString("base64")}`); }
  unprotect(value: string) { return Promise.resolve(Buffer.from(value.replace(/^cipher:/, ""), "base64").toString("utf8")); }
}

it("persists provider settings without exposing the secret", async () => {
  const store = new AiSettingsStore(path, new MemoryProtector());
  await store.saveProvider("openai", { baseUrl: "https://api.example.com", model: "image-1", apiKey: "secret" });
  await store.setActiveProvider("openai");
  expect(await store.publicState()).toMatchObject({
    activeProvider: "openai",
    providers: { openai: { configured: true, hasApiKey: true, baseUrl: "https://api.example.com", model: "image-1" } }
  });
  expect(JSON.stringify(await store.publicState())).not.toContain("secret");
  expect(await readFile(path, "utf8")).not.toContain("secret");
});
```

- [ ] **Step 2: 运行测试并确认 RED**

Run: `npm test -- --run test/ai-settings-store.test.ts`

Expected: FAIL，提示共享类型和 `AiSettingsStore` 尚不存在。

- [ ] **Step 3: 实现共享类型与 Store**

```ts
export type AiProviderId = "openai" | "gemini";
export type PublicProviderSettings = {
  configured: boolean;
  hasApiKey: boolean;
  baseUrl: string;
  model: string;
};
export type PublicAiSettings = {
  activeProvider: AiProviderId | null;
  providers: Record<AiProviderId, PublicProviderSettings>;
};
export type SaveProviderSettings = { baseUrl: string; model: string; apiKey?: string };
```

Store 磁盘 schema 固定为：

```ts
type StoredAiSettings = {
  schemaVersion: 1;
  activeProvider: AiProviderId | null;
  providers: Partial<Record<AiProviderId, { baseUrl: string; model: string; encryptedApiKey: string }>>;
};
```

`saveProvider()` 必须校验 `http:`/`https:` URL、非空模型、首次保存必填密钥；写入使用同目录临时文件后 `rename()` 原子替换。`resolveProvider()` 是唯一返回明文密钥的内部方法。

- [ ] **Step 4: 运行配置存储测试并确认 GREEN**

Run: `npm test -- --run test/ai-settings-store.test.ts`

Expected: PASS，且测试文件没有真实外网请求。

- [ ] **Step 5: 提交**

```powershell
git add -- src/shared/ai-settings.ts src/server/security/secret-protector.ts src/server/settings/ai-settings-store.ts test/ai-settings-store.test.ts
git commit -m "feat: add encrypted AI settings store"
```

### Task 2: Windows DPAPI CurrentUser 实现

**Files:**
- Create: `src/server/security/windows-dpapi-secret-protector.ts`
- Test: `test/windows-dpapi.test.ts`

- [ ] **Step 1: 写 DPAPI 往返失败测试**

```ts
it.runIf(process.platform === "win32")("round trips a secret for the current Windows user", async () => {
  const protector = new WindowsDpapiSecretProtector();
  const cipher = await protector.protect("local-secret");
  expect(cipher).not.toContain("local-secret");
  expect(await protector.unprotect(cipher)).toBe("local-secret");
});
```

另写无效密文测试，期望稳定错误码 `AI_SECRET_DECRYPT_FAILED`，错误文本不含输入密文。

- [ ] **Step 2: 运行测试并确认 RED**

Run: `npm test -- --run test/windows-dpapi.test.ts`

Expected: FAIL，提示 `WindowsDpapiSecretProtector` 不存在。

- [ ] **Step 3: 实现 DPAPI 适配器**

使用 `spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script])`，通过子进程 stdin 传递 UTF-8 明文或 Base64 密文。PowerShell 核心逻辑：

```powershell
$inputText = [Console]::In.ReadToEnd()
$bytes = [Text.Encoding]::UTF8.GetBytes($inputText)
$protected = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($protected))
```

解密使用 `ProtectedData.Unprotect`。禁止把 secret 拼入命令行、异常或日志；子进程非零退出映射为稳定错误。

- [ ] **Step 4: 运行 DPAPI 测试并确认 GREEN**

Run: `npm test -- --run test/windows-dpapi.test.ts`

Expected: Windows 上 2 tests PASS；非 Windows 环境往返测试显式 skip。

- [ ] **Step 5: 提交**

```powershell
git add -- src/server/security/windows-dpapi-secret-protector.ts test/windows-dpapi.test.ts
git commit -m "feat: protect AI keys with Windows DPAPI"
```

### Task 3: 本地 AI 设置 HTTP API

**Files:**
- Modify: `src/server/http/server.ts`
- Modify: `src/server/http/routes.ts`
- Modify: `src/server/config.ts`
- Modify: `test/http-api.test.ts`

- [ ] **Step 1: 写设置 API 失败测试**

在临时 `dataRoot` 启动服务并注入内存 Protector，验证：

```ts
const saved = await fetch(`${base}/api/settings/ai/providers/openai`, {
  method: "PUT",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ baseUrl: "https://api.example.com", model: "image-1", apiKey: "secret" })
});
expect(saved.status).toBe(200);
expect(JSON.stringify(await saved.json())).not.toContain("secret");

const active = await fetch(`${base}/api/settings/ai/active`, {
  method: "PUT",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ provider: "openai" })
});
expect(active.status).toBe(200);
```

补充 GET 脱敏、DELETE 清除、无配置启用返回 409、无效 provider 返回 404、保存过程中不访问外网的断言。

- [ ] **Step 2: 运行 HTTP 测试并确认 RED**

Run: `npm test -- --run test/http-api.test.ts`

Expected: FAIL，设置路由返回 404。

- [ ] **Step 3: 注入 Store 并实现四个路由**

`createHttpServer()` 保持现有配置覆盖参数，并新增独立依赖参数，避免把测试依赖混入 `ServerConfig`：

```ts
export function createHttpServer(
  overrides: Partial<ServerConfig> = {},
  dependencies: { secretProtector?: SecretProtector } = {}
): HttpApplication {
const settings = new AiSettingsStore(
  join(config.dataRoot, "ai-settings.json"),
  dependencies.secretProtector ?? new WindowsDpapiSecretProtector(),
  { baseUrl: config.aiBaseUrl, model: config.aiModel, apiKey: config.aiApiKey }
);
// ...创建 handler 和 server
}
```

路由：

- `GET /api/settings/ai`
- `PUT /api/settings/ai/providers/:provider`
- `DELETE /api/settings/ai/providers/:provider`
- `PUT /api/settings/ai/active`

`/api/health` 的 `ai` 字段从 Store 动态读取，不再只看启动环境变量。

- [ ] **Step 4: 运行 HTTP 测试并确认 GREEN**

Run: `npm test -- --run test/http-api.test.ts`

Expected: PASS，响应和错误中不存在 API Key 或 DPAPI 密文。

- [ ] **Step 5: 提交**

```powershell
git add -- src/server/http/server.ts src/server/http/routes.ts src/server/config.ts test/http-api.test.ts
git commit -m "feat: expose local AI settings API"
```

### Task 4: Gemini 图片 Provider

**Files:**
- Create: `src/server/ai/gemini-provider.ts`
- Modify: `test/provider-contract.test.ts`
- Create: `test/gemini-provider.test.ts`

- [ ] **Step 1: 写 Gemini 协议失败测试**

本机模拟服务捕获请求，断言：

```ts
expect(request.url).toBe("/v1beta/models/gemini-2.5-flash-image:generateContent");
expect(request.headers["x-goog-api-key"]).toBe("gemini-secret");
expect(JSON.stringify(body)).toContain("inlineData");
expect(JSON.stringify(body)).not.toContain("gemini-secret");
```

覆盖单分块、附带整图参考、自定义 Base URL、`inlineData` 图片响应、401/429、无图片响应和中止信号。

- [ ] **Step 2: 运行 Gemini 测试并确认 RED**

Run: `npm test -- --run test/gemini-provider.test.ts`

Expected: FAIL，提示 `GeminiProvider` 不存在。

- [ ] **Step 3: 实现 GeminiProvider**

```ts
export type GeminiProviderConfig = { baseUrl: string; apiKey: string };

const contents = [{ role: "user", parts: [
  { text: input.prompt },
  { inlineData: { mimeType: tileMime, data: tileBytes.toString("base64") } },
  ...(reference ? [{ inlineData: { mimeType: referenceMime, data: referenceBytes.toString("base64") } }] : [])
]}];
```

请求头使用 `x-goog-api-key`；响应从 `candidates[].content.parts[]` 中查找首个合法 `inlineData.data`。错误映射为现有 `ProviderError`，不得包含完整上游响应。

- [ ] **Step 4: 运行 Gemini 与现有 Provider 测试并确认 GREEN**

Run: `npm test -- --run test/gemini-provider.test.ts test/provider-contract.test.ts`

Expected: PASS，且 OpenAI 合同无回归。

- [ ] **Step 5: 提交**

```powershell
git add -- src/server/ai/gemini-provider.ts test/gemini-provider.test.ts test/provider-contract.test.ts
git commit -m "feat: add Gemini image provider"
```

### Task 5: 固定批次提供商并接入 Provider 工厂

**Files:**
- Create: `src/server/ai/provider-factory.ts`
- Modify: `src/server/database.ts`
- Modify: `src/server/http/routes.ts`
- Modify: `test/database.test.ts`
- Modify: `test/http-api.test.ts`

- [ ] **Step 1: 写数据库迁移与批次稳定性失败测试**

```ts
const created = db.createRefineBatch({
  canvasId: "canvas", taskId: "task", idempotencyKey: "key",
  provider: "gemini", model: "gemini-image", prompt: "detail", tileIds: ["r01c01"]
});
expect(db.getRefineBatch(created.batchId)).toMatchObject({ provider: "gemini", model: "gemini-image" });
```

先创建旧 schema 数据库再打开 `AppDatabase`，断言自动增加 `provider TEXT NOT NULL DEFAULT 'openai'`。HTTP 测试断言切换默认提供商后，旧批次重试仍请求原提供商。

- [ ] **Step 2: 运行数据库与 HTTP 测试并确认 RED**

Run: `npm test -- --run test/database.test.ts test/http-api.test.ts`

Expected: FAIL，批次没有 `provider` 字段。

- [ ] **Step 3: 实现迁移和 ProviderFactory**

迁移必须先查询 `PRAGMA table_info(refine_batches)`，缺列时执行：

```sql
ALTER TABLE refine_batches ADD COLUMN provider TEXT NOT NULL DEFAULT 'openai';
```

Provider 工厂接口：

```ts
export async function createProvider(
  provider: AiProviderId,
  settings: AiSettingsStore
): Promise<RefineProvider> {
  const resolved = await settings.resolveProvider(provider);
  if (!resolved) throw new ProviderError("AI_PROVIDER_NOT_CONFIGURED", "AI image provider is not configured");
  return provider === "gemini"
    ? new GeminiProvider(resolved)
    : new OpenAICompatibleProvider(resolved);
}
```

创建批次请求增加非敏感字段 `provider` 与 `model`。服务端验证 provider 已配置、model 非空后写入数据库；这两个值来自 AI 节点创建时的快照，因此用户之后切换默认提供商不会改变旧节点或旧批次。`buildRunner()` 按批次 `provider` 创建实例；运行中的 Runner 不重建 Provider。

- [ ] **Step 4: 运行数据库与 HTTP 测试并确认 GREEN**

Run: `npm test -- --run test/database.test.ts test/http-api.test.ts`

Expected: PASS，旧批次迁移为 `openai`，新批次固定提供商。

- [ ] **Step 5: 提交**

```powershell
git add -- src/server/ai/provider-factory.ts src/server/database.ts src/server/http/routes.ts test/database.test.ts test/http-api.test.ts
git commit -m "feat: pin AI providers to refine batches"
```

### Task 6: 前端 API 与 AI 设置面板

**Files:**
- Modify: `src/client/api.ts`
- Create: `src/client/panels/ai-settings-panel.ts`
- Modify: `src/client/main.ts`
- Modify: `src/client/styles.css`
- Modify: `test/app-flow.test.ts`

- [ ] **Step 1: 写界面失败测试**

扩展 `MemoryApi` 保存设置调用记录，断言顶部入口、两个卡片、保存、切换、停用、清除二次确认和密钥不回显：

```ts
host.querySelector<HTMLButtonElement>('[data-action="ai-settings"]')?.click();
expect(host.textContent).toContain("OpenAI 兼容");
expect(host.textContent).toContain("Gemini");
expect(host.querySelector<HTMLInputElement>('[name="openai-api-key"]')?.type).toBe("password");
expect(host.textContent).not.toContain("stored-secret");
```

保存 Gemini 后断言 API 请求只发生一次，界面显示“已安全保存”；保存设置不创建 refine batch。

- [ ] **Step 2: 运行前端测试并确认 RED**

Run: `npm test -- --run test/app-flow.test.ts`

Expected: FAIL，顶部没有 AI 设置入口。

- [ ] **Step 3: 扩展 ApiClient 并实现设置面板**

ApiClient 新增：

```ts
loadAiSettings(): Promise<PublicAiSettings>;
saveAiProvider(provider: AiProviderId, input: SaveProviderSettings): Promise<PublicAiSettings>;
clearAiProvider(provider: AiProviderId): Promise<PublicAiSettings>;
setActiveAiProvider(provider: AiProviderId | null): Promise<PublicAiSettings>;
```

设置面板只保存状态 DTO，不保存 API Key。关闭面板时清空所有密码输入框。清除按钮先切换为“再次点击确认清除”，第二次点击才调用 DELETE。

- [ ] **Step 4: 运行前端测试并确认 GREEN**

Run: `npm test -- --run test/app-flow.test.ts`

Expected: PASS，密钥字段存在但任何渲染文本和状态对象都不含密钥。

- [ ] **Step 5: 提交**

```powershell
git add -- src/client/api.ts src/client/panels/ai-settings-panel.ts src/client/main.ts src/client/styles.css test/app-flow.test.ts
git commit -m "feat: add AI provider settings panel"
```

### Task 7: AI 节点显示提供商与配置门禁

**Files:**
- Modify: `src/client/main.ts`
- Modify: `src/client/nodes/ai-refine-node.ts`
- Modify: `src/client/api.ts`
- Modify: `test/app-flow.test.ts`

- [ ] **Step 1: 写 AI 节点失败测试**

```ts
expect(host.querySelector('[data-node-type="ai-refine"]')?.textContent).toContain("Gemini");
expect(host.querySelector('[data-node-type="ai-refine"]')?.textContent).toContain("gemini-2.5-flash-image");
expect(host.querySelector('[data-action="confirm"]')?.hasAttribute("disabled")).toBe(false);
```

未配置 AI 时点击“平台 AI”仍可创建说明节点，但确认按钮禁用并提示“请先配置 AI 接口”；不得发送 `createRefineBatch()`。

- [ ] **Step 2: 运行前端测试并确认 RED**

Run: `npm test -- --run test/app-flow.test.ts`

Expected: FAIL，AI 节点没有 provider 数据和配置门禁。

- [ ] **Step 3: 实现节点 provider 快照与门禁**

`AiNodeData` 增加：

```ts
provider: AiProviderId | null;
providerLabel: string;
configured: boolean;
```

新建节点时从最新 `PublicAiSettings` 取得默认提供商和模型。渲染器显示提供商；未配置时禁用确认按钮。`RefineBatchRequest` 和 POST body 增加 `provider` 与 `model`，但绝不传 API Key；服务端验证 provider 已配置，并以自己的 Store 读取密钥。

- [ ] **Step 4: 运行前端测试并确认 GREEN**

Run: `npm test -- --run test/app-flow.test.ts`

Expected: PASS，预计调用次数与明确确认门禁保持不变。

- [ ] **Step 5: 提交**

```powershell
git add -- src/client/main.ts src/client/nodes/ai-refine-node.ts src/client/api.ts test/app-flow.test.ts
git commit -m "feat: show configured provider on AI nodes"
```

### Task 8: 版本、文档、发布包与最终验收

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `src/server/http/routes.ts`
- Modify: `test/http-api.test.ts`
- Modify: `README.md`
- Modify: `图片分块AI细化自由画布_详细交接说明_20260805.md`
- Generated: `release/图片分块AI细化自由画布_部署包_20260805.zip`
- Generated: `release/image-tile-refine-canvas-windows-x64-v0.1.5.zip`

- [ ] **Step 1: 更新版本与用户文档**

把 npm、health 和测试版本统一改为 `0.1.5`。README 写明：设置入口、两个协议、Gemini 自定义 Base URL、DPAPI 本机绑定、换电脑重新填密钥、不提供测试连接、AI 可停用。

交接文档保留项目总则并把本任务加入最近五条日志，记录真实验证证据和未调用真实 AI。

- [ ] **Step 2: 运行完整测试和构建一次**

Run:

```powershell
npm test
npm run build
```

Expected: 全部测试 0 failed；TypeScript server/client 与 Vite build 均 exit 0。

- [ ] **Step 3: 本机安全验收**

使用测试密钥保存 OpenAI 和 Gemini 设置，重启本地服务后验证：

- GET 设置接口只返回 `hasApiKey=true`。
- 配置 JSON 不含测试密钥。
- 当前 Windows 用户可以解密并构造 Provider。
- 清除配置后密文消失。
- 不调用真实外网 API。

- [ ] **Step 4: 浏览器人工验收**

在 `http://localhost:56178/` 验证：

- 顶部“AI 接口设置”可打开。
- 两个提供商卡片可保存、切换、停用和二次确认清除。
- 刷新页面后状态恢复且密钥不回显。
- AI 节点显示提供商和模型。
- 未点击“明确确认并开始”时没有 refine batch。
- 本地分块预览、ZIP 导出保持可用。

- [ ] **Step 5: 构建便携包并校验**

Run:

```powershell
.\构建发布包.ps1 -SkipTests -SkipBuild
Copy-Item -LiteralPath '.\release\图片分块AI细化自由画布_部署包_20260805.zip' -Destination '.\release\image-tile-refine-canvas-windows-x64-v0.1.5.zip' -Force
Get-FileHash '.\release\image-tile-refine-canvas-windows-x64-v0.1.5.zip' -Algorithm SHA256
```

Expected: ZIP 存在、包含 runtime 与构建产物，SHA-256 写入交接文档。

- [ ] **Step 6: 提交、推送与发布**

Task 1-7 已分别提交。最终提交只精确暂存版本和文档文件，不使用 `git add .`：

```powershell
git add -- package.json package-lock.json src/server/http/routes.ts test/http-api.test.ts README.md '图片分块AI细化自由画布_详细交接说明_20260805.md'
git commit -m "feat: add encrypted OpenAI and Gemini settings"
git push origin main
git tag -a v0.1.5 -m 'v0.1.5 AI 接口设置'
git push origin v0.1.5
gh release create v0.1.5 '.\release\image-tile-refine-canvas-windows-x64-v0.1.5.zip' --title 'v0.1.5 AI 接口设置' --notes '新增 Windows DPAPI 加密的 OpenAI 兼容与 Gemini 接口设置；支持 Gemini 自定义 Base URL、默认提供商切换和批次提供商固定。未调用真实付费 AI。'
```

随后在根仓库只提交 `图片分块AI细化自由画布` gitlink 指针；保留其他用户脏改动。更新本地项目注册表条目，运行治理 `generate` 与 `check --changed`，如仍被任务开始前的其他项目脏改动阻断，记录原始错误而不越权修改其他项目。

---

## 完成标准

- OpenAI 兼容和 Gemini 配置均可通过 UI 加密保存并重启恢复。
- API Key 不出现在 GET 响应、画布、ZIP、日志、Git 或明文配置文件。
- Gemini 官方地址与自定义 Base URL 均通过本机模拟测试。
- 批次固定 provider/model，切换默认值不会改变旧批次。
- AI 停用时本地分割、导出、回导和拼接不受影响。
- 不执行真实外网模型测试或付费调用。
- `v0.1.5` 便携包、交接文档、私有 Release 和根仓库指针一致。
