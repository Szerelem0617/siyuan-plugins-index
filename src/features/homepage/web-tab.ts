/**
 * web-tab.ts
 *
 * 极简思源内置网页页签（仅 Electron 桌面本地端可用，复用思源自带 Chromium <webview>）：
 * - 顶部轻量控制条：后退、前进、刷新、当前标题/域名、一键外部浏览器打开；
 * - 持久化登录态（partition="persist:indexos-web"）；
 * - 简单支持页面内 target="_blank" 链接在新的思源页签打开，原生放行 download 触发 Electron 下载；
 * - 非桌面本地端自动回退外部浏览器，不做 <iframe> 兜底。
 */

import { getFrontend, openTab, type App, type Plugin } from "siyuan";
import { extractDisplayHost, normalizeExternalUrl } from "./root-data-source";

export const INDEXOS_WEB_TAB_TYPE = "_indexos_web_tab";
const OPEN_TAB_MSG_PREFIX = "__INDEXOS_WEB_OPEN_TAB__:";
const DOWNLOAD_MSG_PREFIX = "__INDEXOS_WEB_DOWNLOAD__:";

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

function triggerUrlDownload(url: string, filename?: string): void {
    const a = document.createElement("a");
    a.href = url;
    if (filename) a.download = filename;
    a.rel = "noopener noreferrer";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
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

            this.element.classList.add("indexos-web-tab");
            this.element.innerHTML = `
                <div class="indexos-web-tab__bar">
                    <div class="indexos-web-tab__nav">
                        <button type="button" class="indexos-web-tab__btn" data-act="back" title="后退">←</button>
                        <button type="button" class="indexos-web-tab__btn" data-act="forward" title="前进">→</button>
                        <button type="button" class="indexos-web-tab__btn" data-act="reload" title="刷新">↻</button>
                    </div>
                    <span class="indexos-web-tab__url" title="${currentUrl.replace(/"/g, "&quot;")}">${extractDisplayHost(currentUrl)}</span>
                    <button type="button" class="indexos-web-tab__ext" data-act="external" title="在系统默认浏览器中打开">↗ 外部打开</button>
                </div>
                <webview
                    class="indexos-web-tab__view"
                    src="${currentUrl.replace(/"/g, "&quot;")}"
                    partition="persist:indexos-web"
                    allowpopups
                ></webview>
            `;

            const webview = this.element.querySelector("webview") as any;
            const urlSpan = this.element.querySelector<HTMLElement>(".indexos-web-tab__url");
            const bar = this.element.querySelector<HTMLElement>(".indexos-web-tab__bar");

            const syncUrl = (nextUrl: string) => {
                if (!nextUrl) return;
                currentUrl = nextUrl;
                this.data = { ...this.data, url: nextUrl };
                if (urlSpan) {
                    urlSpan.textContent = extractDisplayHost(nextUrl) || nextUrl;
                    urlSpan.title = nextUrl;
                }
            };

            bar?.addEventListener("click", (ev) => {
                const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>("button[data-act]");
                if (!btn) return;
                const act = btn.dataset.act;
                if (act === "back" && webview?.canGoBack?.()) webview.goBack();
                else if (act === "forward" && webview?.canGoForward?.()) webview.goForward();
                else if (act === "reload") webview?.reload?.();
                else if (act === "external") window.open(currentUrl, "_blank", "noopener,noreferrer");
            });

            if (!webview) return;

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
                const targetUrl = String(ev?.url || "").trim();
                if (/^https?:\/\//i.test(targetUrl)) {
                    ev.preventDefault?.();
                    openInSiYuanWebTab(plugin.app, targetUrl);
                }
            });

            // 注入轻量点击拦截：将 target="_blank" 外链开到新思源页签，并转发显式 download 链接
            webview.addEventListener("dom-ready", () => {
                const hookScript = `(() => {
                    if (window.__indexosWebHooked) return;
                    window.__indexosWebHooked = true;
                    document.addEventListener("click", (ev) => {
                        const a = ev.target && ev.target.closest ? ev.target.closest("a[href]") : null;
                        if (!a) return;
                        const href = a.href || "";
                        if (!/^https?:\\/\\//i.test(href)) return;
                        if (a.hasAttribute("download")) {
                            ev.preventDefault();
                            console.debug(${JSON.stringify(DOWNLOAD_MSG_PREFIX)} + JSON.stringify({ url: href, name: a.getAttribute("download") || "" }));
                            return;
                        }
                        if (a.target === "_blank" || ev.metaKey || ev.ctrlKey) {
                            ev.preventDefault();
                            console.debug(${JSON.stringify(OPEN_TAB_MSG_PREFIX)} + href);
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
                if (msg.startsWith(OPEN_TAB_MSG_PREFIX)) {
                    const href = msg.slice(OPEN_TAB_MSG_PREFIX.length).trim();
                    if (/^https?:\/\//i.test(href)) {
                        openInSiYuanWebTab(plugin.app, href);
                    }
                } else if (msg.startsWith(DOWNLOAD_MSG_PREFIX)) {
                    try {
                        const payload = JSON.parse(msg.slice(DOWNLOAD_MSG_PREFIX.length)) as { url?: string; name?: string };
                        if (payload?.url) {
                            if (typeof webview.downloadURL === "function") {
                                webview.downloadURL(payload.url);
                            } else {
                                triggerUrlDownload(payload.url, payload.name);
                            }
                        }
                    } catch {
                        // ignore malformed message
                    }
                }
            });
        }
    });
}

export function unregisterHomepageWebTab(): void {
    registeredPluginName = "";
}
