import type { AiProviderId, PublicAiSettings, SaveProviderSettings } from "../../shared/ai-settings.js";

type AiSettingsPanelOptions = {
  state: PublicAiSettings;
  save(provider: AiProviderId, input: SaveProviderSettings): Promise<PublicAiSettings>;
  clear(provider: AiProviderId): Promise<PublicAiSettings>;
  setActive(provider: AiProviderId | null): Promise<PublicAiSettings>;
  onError(error: unknown): void;
  onClose(): void;
};

const labels: Record<AiProviderId, string> = { openai: "OpenAI 兼容", gemini: "Gemini" };

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}

export type MountedAiSettingsPanel = { unmount(): void };

export function mountAiSettingsPanel(host: HTMLElement, options: AiSettingsPanelOptions): MountedAiSettingsPanel {
  const root = document.createElement("div");
  root.dataset.aiSettingsPanel = "";
  root.className = "ai-settings-overlay";
  let state = options.state;
  const messages: Partial<Record<AiProviderId, string>> = {};
  const pendingClear = new Set<AiProviderId>();

  const clearPasswords = () => root.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach((input) => { input.value = ""; });
  const close = () => {
    clearPasswords();
    root.remove();
    options.onClose();
  };

  const render = () => {
    root.innerHTML = `
      <section class="ai-settings-dialog" role="dialog" aria-modal="true" aria-label="AI 接口设置">
        <header><div><strong>AI 接口设置</strong><small>密钥由 Windows 当前用户加密保存，不会回显</small></div><button data-action="close-ai-settings" aria-label="关闭">×</button></header>
        <div class="ai-provider-list">
          ${(["openai", "gemini"] as const).map((provider) => {
            const providerState = state.providers[provider];
            const active = state.activeProvider === provider;
            return `<article class="ai-provider-card" data-provider-card="${provider}">
              <div class="ai-provider-heading"><div><strong>${labels[provider]}</strong><small>${provider === "gemini" ? "官方 generateContent 协议，可填写自定义 Base URL" : "兼容 /v1/images/edits 图片编辑协议"}</small></div><span class="status-chip ${active ? "active" : ""}">${active ? "当前默认" : providerState.configured ? "已配置" : "未配置"}</span></div>
              <label>Base URL<input name="${provider}-base-url" type="url" value="${escapeHtml(providerState.baseUrl)}" autocomplete="off"></label>
              <label>模型<input name="${provider}-model" value="${escapeHtml(providerState.model)}" autocomplete="off"></label>
              <label>API Key<input name="${provider}-api-key" type="password" value="" placeholder="${providerState.hasApiKey ? "已安全保存；留空表示保留" : "首次保存必须填写"}" autocomplete="new-password"></label>
              <p class="ai-provider-message" data-provider-message="${provider}">${escapeHtml(messages[provider] ?? "")}</p>
              <div class="ai-provider-actions">
                <button class="primary" data-save-provider="${provider}">保存配置</button>
                <button data-activate-provider="${provider}" ${providerState.configured && !active ? "" : "disabled"}>设为默认</button>
                <button class="danger" data-clear-provider="${provider}" ${providerState.configured ? "" : "disabled"}>清除配置</button>
              </div>
            </article>`;
          }).join("")}
        </div>
        <footer><button data-action="disable-ai" ${state.activeProvider ? "" : "disabled"}>停用 AI</button><span>停用不会删除已保存配置，本地分割与拼接仍可使用。</span></footer>
      </section>`;

    root.querySelector<HTMLButtonElement>('[data-action="close-ai-settings"]')?.addEventListener("click", close);
    root.querySelector<HTMLButtonElement>('[data-action="disable-ai"]')?.addEventListener("click", () => {
      void options.setActive(null).then((next) => { state = next; render(); }).catch(options.onError);
    });
    for (const provider of ["openai", "gemini"] as const) {
      root.querySelector<HTMLButtonElement>(`[data-save-provider="${provider}"]`)?.addEventListener("click", () => {
        const baseUrl = root.querySelector<HTMLInputElement>(`[name="${provider}-base-url"]`)?.value ?? "";
        const model = root.querySelector<HTMLInputElement>(`[name="${provider}-model"]`)?.value ?? "";
        const keyInput = root.querySelector<HTMLInputElement>(`[name="${provider}-api-key"]`);
        const input: SaveProviderSettings = { baseUrl, model };
        if (keyInput?.value) input.apiKey = keyInput.value;
        void options.save(provider, input).then((next) => {
          if (keyInput) keyInput.value = "";
          state = next;
          messages[provider] = "已安全保存";
          pendingClear.delete(provider);
          render();
        }).catch(options.onError);
      });
      root.querySelector<HTMLButtonElement>(`[data-activate-provider="${provider}"]`)?.addEventListener("click", () => {
        void options.setActive(provider).then((next) => { state = next; render(); }).catch(options.onError);
      });
      const clearButton = root.querySelector<HTMLButtonElement>(`[data-clear-provider="${provider}"]`);
      clearButton?.addEventListener("click", () => {
        if (!pendingClear.has(provider)) {
          pendingClear.add(provider);
          clearButton.textContent = "再次点击确认清除";
          return;
        }
        void options.clear(provider).then((next) => {
          state = next;
          pendingClear.delete(provider);
          messages[provider] = "配置已清除";
          render();
        }).catch(options.onError);
      });
    }
  };

  render();
  host.append(root);
  return { unmount: close };
}
