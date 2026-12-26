/**
 * web-tab.ts
 *
 * 高可用思源内置对照阅读器（仅 Electron 桌面本地端可用，复用思源自带 Chromium <webview>）：
 * - 持久化登录态（partition="persist:indexos-web"）+ 净化 Chromium UA，登录一次持久有效；
 * - 可编辑地址栏（支持直接输入网址或关键词搜索）+ 加载进度条 + 前进/后退/停止刷新；
 * - 页内查找（⌘F / Ctrl+F，基于 Electron webview.findInPage）；
 * - 一键剪藏选中文字（或当前网页链接）到今日日记；
 * - 一键右侧分屏打开今日日记进行对照笔记（Shift+点击可分屏复制当前网页）；
 * - 非桌面本地端自动回退外部浏览器，不做 <iframe> 兜底。
 */

import { getFrontend, openTab, showMessage, type App, type Plugin } from "siyuan";
import { appendToTodayDailyNote, extractDisplayHost, normalizeExternalUrl } from "./home-actions";
import { ensureTodayDailyNoteId } from "./home-habits";
import { getLiveHeroSearchConfig } from "./home-ui";
import { looksLikeExternalUrl } from "./omni-options";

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

/** 移除 Electron/SiYuan 特征标识，降低部分站点对内置浏览器登录态的风控拦截 */
function buildCleanChromeUserAgent(): string {
    return (navigator.userAgent || "")
        .replace(/\s*Electron\/[^\s]+/gi, "")
        .replace(/\s*SiYuan\/[^\s]+/gi, "")
        .trim();
}

function resolveAddressInput(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (looksLikeExternalUrl(trimmed)) {
        return normalizeExternalUrl(trimmed);
    }
    const engine = getLiveHeroSearchConfig().searchEngine;
    const encoded = encodeURIComponent(trimmed);
    if (engine === "baidu") return `https://www.baidu.com/s?wd=${encoded}`;
    return `https://www.google.com/search?q=${encoded}`;
}

function escapeMarkdownLinkText(text: string): string {
    return text.replace(/[\[\]]/g, "\\$&").replace(/\r?\n/g, " ").trim();
}

export function registerHomepageWebTab(plugin: Plugin): void {
    registeredPluginName = plugin.name;
    if (!supportsInAppWebview()) return;

    const cleanUA = buildCleanChromeUserAgent();

    plugin.addTab({
        type: INDEXOS_WEB_TAB_TYPE,
        init() {
            const tabData = (this.data || {}) as { url?: string; title?: string };
            let currentUrl = normalizeExternalUrl(tabData.url || "");
            let currentTitle = (tabData.title || "").trim();
            if (!currentUrl) {
                this.element.innerHTML = `<div class="indexos-web-tab__empty">无效的网页地址</div>`;
                return;
            }

            const token = generateInstanceToken();
            const openTabPrefix = `__INDEXOS_WEB_OPEN_TAB_${token}__:`;
            const openFindSignal = `__INDEXOS_WEB_FIND_${token}__`;
            let lastOpenTabAt = 0;
            let isLoading = false;
            let findOpen = false;
            let lastFindText = "";

            this.element.classList.add("indexos-web-tab");
            this.element.innerHTML = `
                <div class="indexos-web-tab__bar">
                    <div class="indexos-web-tab__nav">
                        <button type="button" class="indexos-web-tab__btn" data-act="back" title="后退" disabled>←</button>
                        <button type="button" class="indexos-web-tab__btn" data-act="forward" title="前进" disabled>→</button>
                        <button type="button" class="indexos-web-tab__btn" data-act="reload" title="刷新">↻</button>
                    </div>
                    <input type="text" class="indexos-web-tab__url-input" spellcheck="false" autocomplete="off" placeholder="输入网址或搜索关键词..." />
                    <div class="indexos-web-tab__actions">
                        <button type="button" class="indexos-web-tab__btn" data-act="find" title="页内查找 (⌘F / Ctrl+F)">🔍</button>
                        <button type="button" class="indexos-web-tab__chip" data-act="clip" title="剪藏选中文字（无选中则剪藏当前链接）到今日日记">✂ 剪藏</button>
                        <button type="button" class="indexos-web-tab__chip" data-act="split" title="右侧分屏打开今日日记对照笔记（Shift+点击分屏复制当前网页）">◫ 分屏</button>
                        <button type="button" class="indexos-web-tab__btn" data-act="external" title="在系统默认浏览器中打开">↗</button>
                    </div>
                    <div class="indexos-web-tab__progress"></div>
                </div>
                <div class="indexos-web-tab__stage">
                    <div class="indexos-web-tab__find fn__none">
                        <input type="text" class="indexos-web-tab__find-input" placeholder="页内查找..." spellcheck="false" />
                        <span class="indexos-web-tab__find-count"></span>
                        <button type="button" class="indexos-web-tab__btn" data-act="find-prev" title="上一个 (Shift+Enter)">↑</button>
                        <button type="button" class="indexos-web-tab__btn" data-act="find-next" title="下一个 (Enter)">↓</button>
                        <button type="button" class="indexos-web-tab__btn" data-act="find-close" title="关闭 (Esc)">×</button>
                    </div>
                    <webview
                        class="indexos-web-tab__view"
                        partition="persist:indexos-web"
                        allowpopups
                    ></webview>
                </div>
            `;

            const webview = this.element.querySelector("webview") as any;
            const bar = this.element.querySelector<HTMLElement>(".indexos-web-tab__bar");
            const urlInput = this.element.querySelector<HTMLInputElement>(".indexos-web-tab__url-input");
            const backBtn = this.element.querySelector<HTMLButtonElement>('button[data-act="back"]');
            const fwdBtn = this.element.querySelector<HTMLButtonElement>('button[data-act="forward"]');
            const reloadBtn = this.element.querySelector<HTMLButtonElement>('button[data-act="reload"]');
            const progressEl = this.element.querySelector<HTMLElement>(".indexos-web-tab__progress");
            const findBar = this.element.querySelector<HTMLElement>(".indexos-web-tab__find");
            const findInput = this.element.querySelector<HTMLInputElement>(".indexos-web-tab__find-input");
            const findCount = this.element.querySelector<HTMLElement>(".indexos-web-tab__find-count");

            const syncNavButtons = () => {
                if (!webview) return;
                try {
                    if (backBtn) backBtn.disabled = !webview.canGoBack?.();
                    if (fwdBtn) fwdBtn.disabled = !webview.canGoForward?.();
                } catch {
                    // webview not attached yet
                }
            };

            const syncUrl = (nextRaw: string) => {
                const safeUrl = normalizeExternalUrl(nextRaw);
                if (!safeUrl) return;
                currentUrl = safeUrl;
                this.data = { ...this.data, url: safeUrl };
                if (urlInput && document.activeElement !== urlInput) {
                    urlInput.value = safeUrl;
                    urlInput.title = safeUrl;
                }
                syncNavButtons();
            };

            const setLoading = (next: boolean) => {
                isLoading = next;
                progressEl?.classList.toggle("is-loading", next);
                if (reloadBtn) {
                    reloadBtn.textContent = next ? "✕" : "↻";
                    reloadBtn.title = next ? "停止加载" : "刷新";
                }
            };

            const openFindBar = () => {
                findOpen = true;
                findBar?.classList.remove("fn__none");
                findInput?.focus();
                findInput?.select();
            };

            const closeFindBar = () => {
                findOpen = false;
                lastFindText = "";
                findBar?.classList.add("fn__none");
                if (findCount) findCount.textContent = "";
                try { webview?.stopFindInPage?.("clearSelection"); } catch { /* ignore */ }
            };

            const runFind = (forward: boolean, findNext = false) => {
                const q = findInput?.value || "";
                if (!q) {
                    lastFindText = "";
                    if (findCount) findCount.textContent = "";
                    try { webview?.stopFindInPage?.("clearSelection"); } catch { /* ignore */ }
                    return;
                }
                try {
                    webview?.findInPage?.(q, { forward, findNext: findNext && q === lastFindText });
                    lastFindText = q;
                } catch {
                    // ignore before dom-ready
                }
            };

            const clipToDailyNote = async () => {
                let selection = "";
                try {
                    const rawSel = await webview?.executeJavaScript?.(
                        "window.getSelection ? window.getSelection().toString().trim() : ''"
                    );
                    if (typeof rawSel === "string") selection = rawSel.trim();
                } catch {
                    // ignore restricted pages
                }

                const title = escapeMarkdownLinkText(currentTitle || extractDisplayHost(currentUrl) || currentUrl);
                const md = selection
                    ? `${selection.split(/\r?\n/).map(line => `> ${line}`).join("\n")}\n>\n> — [${title}](${currentUrl})`
                    : `- [${title}](${currentUrl})`;

                const res = await appendToTodayDailyNote(md);
                if (res.ok) {
                    showMessage(selection ? "已剪藏摘录到今日日记" : "已剪藏网页链接到今日日记", 2000);
                } else {
                    showMessage(res.error || "剪藏失败", 3000, "error");
                }
            };

            const openSplitView = async (duplicateWeb: boolean) => {
                if (duplicateWeb) {
                    openInSiYuanWebTab(plugin.app, currentUrl, currentTitle, { splitRight: true });
                    return;
                }
                const dailyDocId = await ensureTodayDailyNoteId();
                if (!dailyDocId) {
                    showMessage("无法定位或创建今日日记，请先打开至少一个笔记本", 3000, "error");
                    return;
                }
                void openTab({ app: plugin.app, doc: { id: dailyDocId }, position: "right" });
            };

            if (cleanUA) webview?.setAttribute("useragent", cleanUA);
            syncUrl(currentUrl);
            webview?.setAttribute("src", currentUrl);

            urlInput?.addEventListener("focus", () => urlInput.select());
            urlInput?.addEventListener("keydown", (ev) => {
                if (ev.key === "Enter") {
                    ev.preventDefault();
                    const target = resolveAddressInput(urlInput.value);
                    if (target) {
                        syncUrl(target);
                        urlInput.blur();
                        try {
                            webview?.loadURL?.(target);
                        } catch {
                            webview?.setAttribute("src", target);
                        }
                    }
                } else if (ev.key === "Escape") {
                    urlInput.value = currentUrl;
                    urlInput.blur();
                }
            });

            findInput?.addEventListener("input", () => runFind(true, false));
            findInput?.addEventListener("keydown", (ev) => {
                if (ev.key === "Enter") {
                    ev.preventDefault();
                    runFind(!ev.shiftKey, true);
                } else if (ev.key === "Escape") {
                    ev.preventDefault();
                    closeFindBar();
                }
            });

            findBar?.addEventListener("click", (ev) => {
                const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>("button[data-act]");
                if (!btn) return;
                if (btn.dataset.act === "find-prev") runFind(false, true);
                else if (btn.dataset.act === "find-next") runFind(true, true);
                else if (btn.dataset.act === "find-close") closeFindBar();
            });

            this.element.addEventListener("keydown", (ev) => {
                if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "f") {
                    ev.preventDefault();
                    openFindBar();
                } else if (ev.key === "Escape" && findOpen) {
                    closeFindBar();
                }
            });

            bar?.addEventListener("click", (ev) => {
                const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>("button[data-act]");
                if (!btn) return;
                const act = btn.dataset.act;
                if (act === "back" && webview?.canGoBack?.()) webview.goBack();
                else if (act === "forward" && webview?.canGoForward?.()) webview.goForward();
                else if (act === "reload") {
                    if (isLoading) webview?.stop?.();
                    else webview?.reload?.();
                } else if (act === "find") {
                    if (findOpen) closeFindBar();
                    else openFindBar();
                } else if (act === "clip") {
                    void clipToDailyNote();
                } else if (act === "split") {
                    void openSplitView(ev.shiftKey);
                } else if (act === "external") {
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

            webview.addEventListener("did-start-loading", () => setLoading(true));
            webview.addEventListener("did-stop-loading", () => {
                setLoading(false);
                syncNavButtons();
            });
            webview.addEventListener("did-fail-load", (ev: any) => {
                setLoading(false);
                // errorCode -3 为用户主动取消或重定向中断，忽略
                if (ev?.errorCode && ev.errorCode !== -3 && ev?.isMainFrame !== false) {
                    showMessage(`页面加载失败 (${ev.errorDescription || ev.errorCode})`, 2600, "error");
                }
            });
            webview.addEventListener("did-navigate", (ev: any) => {
                if (ev?.url) syncUrl(ev.url);
            });
            webview.addEventListener("did-navigate-in-page", (ev: any) => {
                if (ev?.url) syncUrl(ev.url);
            });
            webview.addEventListener("page-title-updated", (ev: any) => {
                const title = String(ev?.title || "").trim();
                if (title) {
                    currentTitle = title;
                    this.data = { ...this.data, title };
                    this.tab?.updateTitle(title);
                }
            });
            webview.addEventListener("found-in-page", (ev: any) => {
                if (!findCount || !ev?.result) return;
                const matches = Number(ev.result.matches) || 0;
                const active = Number(ev.result.activeMatchOrdinal) || 0;
                findCount.textContent = matches > 0 ? `${active}/${matches}` : "0/0";
            });

            webview.addEventListener("new-window", (ev: any) => {
                const safeHref = normalizeExternalUrl(ev?.url || "");
                if (safeHref) {
                    ev.preventDefault?.();
                    safeOpenChildTab(safeHref);
                }
            });

            webview.addEventListener("dom-ready", () => {
                syncNavButtons();
                const hookScript = `(() => {
                    if (window.__indexosWebHooked) return;
                    window.__indexosWebHooked = true;
                    const openPrefix = ${JSON.stringify(openTabPrefix)};
                    const findSig = ${JSON.stringify(openFindSignal)};
                    document.addEventListener("click", (ev) => {
                        const a = ev.target && ev.target.closest ? ev.target.closest("a[href]") : null;
                        if (!a || a.hasAttribute("download")) return;
                        const href = a.href || "";
                        if (!/^https?:\\/\\//i.test(href)) return;
                        if (a.target === "_blank" || ev.metaKey || ev.ctrlKey) {
                            ev.preventDefault();
                            console.debug(openPrefix + href);
                        }
                    }, true);
                    document.addEventListener("keydown", (ev) => {
                        if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "f") {
                            ev.preventDefault();
                            console.debug(findSig);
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
                } else if (msg === openFindSignal) {
                    openFindBar();
                }
            });
        }
    });
}

export function unregisterHomepageWebTab(): void {
    registeredPluginName = "";
}
