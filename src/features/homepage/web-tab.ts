/**
 * web-tab.ts
 *
 * 极简思源内置网页页签（仅 Electron 桌面本地端可用，复用思源自带 Chromium <webview>）：
 * - 顶部轻量控制条：后退、前进、刷新、当前标题/域名、一键外部浏览器打开；
 * - 持久化登录态（partition="persist:indexos-web"）；
 * - 仅允许 http/https 协议，DOM 属性安全挂载（零 HTML 字符串插值），并用每实例随机令牌 + 节流转发 target="_blank"；
 * - 非桌面本地端自动回退外部浏览器，不做 <iframe> 兜底。
 */

import { getFrontend, openTab, type App, type Plugin } from "siyuan";
import { extractDisplayHost, normalizeExternalUrl } from "./home-actions";

export const INDEXOS_WEB_TAB_TYPE = "_indexos_web_tab";

let registeredPluginName = "";

export function supportsInAppWebview(): boolean {
    const fe = getFrontend();
    if (fe !== "desktop" && fe !== "desktop-window") return false;
    return typeof (window as any).require === "function";
}

export function openInSiYuanWebTab(
    app: App,
    rawUrl: string,
    title?: string,
    options?: { splitRight?: boolean }
): boolean {
    const url = normalizeExternalUrl(rawUrl);
    if (!url || !registeredPluginName || !supportsInAppWebview()) return false;

    const displayTitle = (title || "").trim() || extractDisplayHost(url) || "网页";
    void openTab({
        app,
        custom: {
            id: `${registeredPluginName}${INDEXOS_WEB_TAB_TYPE}`,
            icon: "iconLanguage",
            title: displayTitle,
            data: { url, title: displayTitle }
        },
        ...(options?.splitRight ? { position: "right" as const } : {})
    });
    return true;
}

function generateInstanceToken(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function registerHomepageWebTab(plugin: Plugin): void {
    registeredPluginName = plugin.name;
    if (!supportsInAppWebview()) return;

    plugin.addTab({
        type: INDEXOS_WEB_TAB_TYPE,
        init() {
            const tabData = (this.data || {}) as { url?: string; title?: string };
            let currentUrl = normalizeExternalUrl(tabData.url || "");
            if (!currentUrl) {
                this.element.innerHTML = `<div class="indexos-web-tab__empty">无效的网页地址</div>`;
                return;
            }

            const openTabPrefix = `__INDEXOS_WEB_OPEN_TAB_${generateInstanceToken()}__:`;
            let lastOpenTabAt = 0;

            this.element.classList.add("indexos-web-tab");
            this.element.innerHTML = `
                <div class="indexos-web-tab__bar">
                    <div class="indexos-web-tab__nav">
                        <button type="button" class="indexos-web-tab__btn" data-act="back" title="后退">←</button>
                        <button type="button" class="indexos-web-tab__btn" data-act="forward" title="前进">→</button>
                        <button type="button" class="indexos-web-tab__btn" data-act="reload" title="刷新">↻</button>
                    </div>
                    <span class="indexos-web-tab__url"></span>
                    <button type="button" class="indexos-web-tab__ext" data-act="external" title="在系统默认浏览器中打开">↗ 外部打开</button>
                </div>
                <webview
                    class="indexos-web-tab__view"
                    partition="persist:indexos-web"
                    allowpopups
                ></webview>
            `;

            const webview = this.element.querySelector("webview") as any;
            const urlSpan = this.element.querySelector<HTMLElement>(".indexos-web-tab__url");
            const bar = this.element.querySelector<HTMLElement>(".indexos-web-tab__bar");

            const syncUrl = (nextRaw: string) => {
                const safeUrl = normalizeExternalUrl(nextRaw);
                if (!safeUrl) return;
                currentUrl = safeUrl;
                this.data = { ...this.data, url: safeUrl };
                if (urlSpan) {
                    urlSpan.textContent = extractDisplayHost(safeUrl) || safeUrl;
                    urlSpan.title = safeUrl;
                }
            };

            syncUrl(currentUrl);
            webview?.setAttribute("src", currentUrl);

            bar?.addEventListener("click", (ev) => {
                const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>("button[data-act]");
                if (!btn) return;
                const act = btn.dataset.act;
                if (act === "back" && webview?.canGoBack?.()) webview.goBack();
                else if (act === "forward" && webview?.canGoForward?.()) webview.goForward();
                else if (act === "reload") webview?.reload?.();
                else if (act === "external") {
                    const safeUrl = normalizeExternalUrl(currentUrl);
                    if (safeUrl) window.open(safeUrl, "_blank", "noopener,noreferrer");
                }
            });

            if (!webview) return;

            const safeOpenChildTab = (rawHref: string) => {
                const now = Date.now();
                if (now - lastOpenTabAt < 450) return;
                const safeHref = normalizeExternalUrl(rawHref);
                if (!safeHref) return;
                lastOpenTabAt = now;
                openInSiYuanWebTab(plugin.app, safeHref);
            };

            webview.addEventListener("did-navigate", (ev: any) => {
                if (ev?.url) syncUrl(ev.url);
            });
            webview.addEventListener("did-navigate-in-page", (ev: any) => {
                if (ev?.url) syncUrl(ev.url);
            });
            webview.addEventListener("page-title-updated", (ev: any) => {
                const title = String(ev?.title || "").trim();
                if (title) {
                    this.data = { ...this.data, title };
                    this.tab?.updateTitle(title);
                }
            });

            // 兼容旧版 new-window 事件：将新窗口链接开到新的思源网页页签
            webview.addEventListener("new-window", (ev: any) => {
                const safeHref = normalizeExternalUrl(ev?.url || "");
                if (safeHref) {
                    ev.preventDefault?.();
                    safeOpenChildTab(safeHref);
                }
            });

            // 仅将显式 target="_blank" / Ctrl+Click / Cmd+Click 链接通过随机令牌转发到新思源页签（下载交由 Electron 原生处理）
            webview.addEventListener("dom-ready", () => {
                const hookScript = `(() => {
                    if (window.__indexosWebHooked) return;
                    window.__indexosWebHooked = true;
                    const prefix = ${JSON.stringify(openTabPrefix)};
                    document.addEventListener("click", (ev) => {
                        const a = ev.target && ev.target.closest ? ev.target.closest("a[href]") : null;
                        if (!a || a.hasAttribute("download")) return;
                        const href = a.href || "";
                        if (!/^https?:\\/\\//i.test(href)) return;
                        if (a.target === "_blank" || ev.metaKey || ev.ctrlKey) {
                            ev.preventDefault();
                            console.debug(prefix + href);
                        }
                    }, true);
                })();`;
                try {
                    void webview.executeJavaScript(hookScript);
                } catch {
                    // ignore restricted pages
                }
            });

            webview.addEventListener("console-message", (ev: any) => {
                const msg = String(ev?.message || "");
                if (msg.startsWith(openTabPrefix)) {
                    safeOpenChildTab(msg.slice(openTabPrefix.length));
                }
            });
        }
    });
}

export function unregisterHomepageWebTab(): void {
    registeredPluginName = "";
}
