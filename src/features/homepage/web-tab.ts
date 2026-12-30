/**
 * web-tab.ts
 *
 * 高可用思源内置对照阅读器（仅 Electron 桌面本地端可用，复用思源自带 Chromium <webview>）：
 * - 持久化登录态（partition="persist:index-web"）+ 净化 Chromium UA，登录一次持久有效；
 * - 可编辑地址栏（支持直接输入网址或关键词搜索）+ 加载进度条 + 前进/后退/停止刷新；
 * - 页内查找（⌘F / Ctrl+F，基于 Electron webview.findInPage）；
 * - 一键剪藏选中文字（或当前网页链接）到今日日记；
 * - 一键右侧分屏打开今日日记进行对照笔记（Shift+点击可分屏复制当前网页）；
 * - 非桌面本地端自动回退外部浏览器，不做 <iframe> 兜底。
 */

import { fetchSyncPost, openTab, showMessage, type App, type Plugin } from "siyuan";
import { extractDisplayHost, normalizeExternalUrl, openSiYuanAgentWithPrompt } from "./home-actions";
import { ensureTodayDailyNoteId } from "./home-habits";
import { addUrlShortcutToHomepage, getLiveHeroSearchConfig, ht, notifyLeaveHomepage } from "./home-ui";
import { looksLikeExternalUrl } from "./omni-options";
import { recordWebVisit } from "./web-history";
import {
    destroyWebSessionAcceleration,
    initWebSessionAcceleration,
    mountAcceleratedWebview,
    preconnectWebUrl,
    supportsInAppWebview
} from "./web-session";

export { supportsInAppWebview };
export const INDEX_WEB_TAB_TYPE = "_index_web_tab";

let registeredPluginName = "";

export function openInSiYuanWebTab(
    app: App,
    rawUrl: string,
    title?: string,
    options?: { splitRight?: boolean }
): boolean {
    const url = normalizeExternalUrl(rawUrl);
    if (!url || !registeredPluginName || !supportsInAppWebview()) return false;

    preconnectWebUrl(url);
    const displayTitle = (title || "").trim() || extractDisplayHost(url) || "网页";
    notifyLeaveHomepage({ splitRight: options?.splitRight });
    void openTab({
        app,
        custom: {
            id: `${registeredPluginName}${INDEX_WEB_TAB_TYPE}`,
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

function sanitizeDocTitleForHPath(raw: string): string {
    const clean = raw
        .replace(/[\r\n\t]+/g, " ")
        .replace(/[\\/:*?"<>|]+/g, "-")
        .replace(/\s+/g, " ")
        .trim();
    return (clean || "网页剪藏").slice(0, 64);
}

/**
 * 在网页内提取当前选区 HTML（或无选区时提取正文/整页 HTML），将相对链接/图片解析为绝对 URL。
 */
const EXTRACT_CLIP_HTML_SCRIPT = `(() => {
    const resolveUrls = (root) => {
        root.querySelectorAll("a[href]").forEach((el) => {
            try { el.setAttribute("href", new URL(el.getAttribute("href"), location.href).href); } catch {}
        });
        root.querySelectorAll("img[src]").forEach((el) => {
            try { el.setAttribute("src", new URL(el.getAttribute("src"), location.href).href); } catch {}
        });
        root.querySelectorAll("script, style, noscript, [data-index-clip-pop]").forEach((el) => el.remove());
    };
    const sel = window.getSelection && window.getSelection();
    if (sel && sel.rangeCount > 0 && sel.toString().trim()) {
        const box = document.createElement("div");
        for (let i = 0; i < sel.rangeCount; i++) {
            box.appendChild(sel.getRangeAt(i).cloneContents());
        }
        resolveUrls(box);
        return { clipType: "part", dom: box.innerHTML };
    }
    const mainEl = document.querySelector("article, main, [role='main']") || document.body;
    const clone = mainEl.cloneNode(true);
    resolveUrls(clone);
    return { clipType: "all", dom: clone.innerHTML };
})()`;

const EXTRACT_AGENT_TEXT_SCRIPT = `(() => {
    const sel = window.getSelection && window.getSelection();
    const selText = sel ? sel.toString().trim() : "";
    if (selText) return { mode: "selection", text: selText.slice(0, 3500) };
    const mainEl = document.querySelector("article, main, [role='main']") || document.body;
    const raw = (mainEl && mainEl.innerText ? mainEl.innerText : "").replace(/\\n{3,}/g, "\\n\\n").trim();
    return { mode: "page", text: raw.slice(0, 3500) };
})()`;

/**
 * 调用思源原生 `/api/extension/copy` 将 HTML 转为思源 Markdown，
 * 并在今日日记下方创建子文档。
 */
async function clipHtmlToDailyNoteChildDoc(
    dom: string,
    clipType: "part" | "all",
    url: string,
    pageTitle: string
): Promise<{ ok: boolean; docId?: string; docTitle?: string; error?: string }> {
    const dailyDocId = await ensureTodayDailyNoteId();
    if (!dailyDocId) {
        return { ok: false, error: "无法定位或创建今日日记，请先打开至少一个笔记本" };
    }

    const [pathRes, hpathRes] = await Promise.all([
        fetchSyncPost("/api/filetree/getPathByID", { id: dailyDocId }),
        fetchSyncPost("/api/filetree/getHPathByID", { id: dailyDocId })
    ]);
    const notebook = String(pathRes?.data?.notebook || "");
    const dailyHPath = String(hpathRes?.data || "");
    if (!notebook || !dailyHPath) {
        return { ok: false, error: "获取今日日记路径失败" };
    }

    const fd = new FormData();
    fd.append("dom", dom);
    fd.append("href", url);
    fd.append("clipType", clipType);
    fd.append("notebook", notebook);
    fd.append("assets", "true");

    let convertedMd = "";
    try {
        const copyResp = await fetch("/api/extension/copy", { method: "POST", body: fd });
        const copyJson = await copyResp.json();
        convertedMd = String(copyJson?.data?.md || "").trim();
    } catch {
        return { ok: false, error: "调用思源剪藏转换接口失败" };
    }
    if (!convertedMd) {
        return { ok: false, error: "未提取到可剪藏的内容" };
    }

    const rawTitle = pageTitle || extractDisplayHost(url) || "网页剪藏";
    const docTitle = sanitizeDocTitleForHPath(rawTitle);
    const mdLinkTitle = escapeMarkdownLinkText(rawTitle);
    const finalMd = `> 原文链接：[${mdLinkTitle}](${url})\n\n${convertedMd}`;

    const createRes = await fetchSyncPost("/api/filetree/createDocWithMd", {
        notebook,
        path: `${dailyHPath}/${docTitle}`,
        markdown: finalMd
    });
    if (createRes?.code !== 0 || !createRes?.data) {
        return { ok: false, error: createRes?.msg || "创建今日日记子文档失败" };
    }
    return { ok: true, docId: String(createRes.data), docTitle };
}

export function registerHomepageWebTab(plugin: Plugin): void {
    registeredPluginName = plugin.name;
    if (!supportsInAppWebview()) return;

    initWebSessionAcceleration();

    plugin.addTab({
        type: INDEX_WEB_TAB_TYPE,
        init() {
            const tabData = (this.data || {}) as { url?: string; title?: string };
            let currentUrl = normalizeExternalUrl(tabData.url || "");
            let currentTitle = (tabData.title || "").trim();
            if (!currentUrl) {
                this.element.innerHTML = `<div class="index-web-tab__empty">无效的网页地址</div>`;
                return;
            }

            const token = generateInstanceToken();
            const openTabPrefix = `__INDEX_WEB_OPEN_TAB_${token}__:`;
            const openFindSignal = `__INDEX_WEB_FIND_${token}__`;
            const clipTextPrefix = `__INDEX_WEB_CLIP_${token}__:`;
            const agentTextPrefix = `__INDEX_WEB_AGENT_${token}__:`;
            let lastOpenTabAt = 0;
            let isLoading = false;
            let findOpen = false;
            let lastFindText = "";
            let clipBannerTimer: ReturnType<typeof setTimeout> | null = null;
            let lastClippedDocId = "";

            this.element.classList.add("index-web-tab");
            this.element.innerHTML = `
                <div class="index-web-tab__bar">
                    <div class="index-web-tab__nav">
                        <button type="button" class="index-web-tab__btn" data-act="back" title="${ht("后退", "Back")}" disabled>←</button>
                        <button type="button" class="index-web-tab__btn" data-act="forward" title="${ht("前进", "Forward")}" disabled>→</button>
                        <button type="button" class="index-web-tab__btn" data-act="reload" title="${ht("刷新", "Reload")}">↻</button>
                    </div>
                    <input type="text" class="index-web-tab__url-input" spellcheck="false" autocomplete="off" placeholder="${ht("输入网址或搜索关键词...", "Enter URL or search...")}" />
                    <div class="index-web-tab__actions">
                        <button type="button" class="index-web-tab__btn" data-act="bookmark" title="${ht("收藏当前网址到主页快捷方式", "Add URL to Homepage Shortcuts")}">☆</button>
                        <button type="button" class="index-web-tab__btn" data-act="find" title="${ht("页内查找 (⌘F / Ctrl+F)", "Find in page (⌘F / Ctrl+F)")}">🔍</button>
                        <button type="button" class="index-web-tab__chip" data-act="agent" title="${ht("将选中内容（无选中则当前正文）发送给右侧思源 Agent 总结或拆解", "Send selection or article to SiYuan Agent")}">✦ ${ht("问 Agent", "Ask Agent")}</button>
                        <button type="button" class="index-web-tab__chip" data-act="clip" title="${ht("剪藏选中内容（无选中则整页剪藏）为今日日记子文档", "Clip selection or page as today's daily note sub-doc")}">✂ ${ht("剪藏", "Clip")}</button>
                        <button type="button" class="index-web-tab__chip" data-act="split" title="${ht("右侧分屏打开今日日记对照笔记（Shift+点击分屏复制当前网页）", "Split right with today's daily note (Shift+click duplicates web tab)")}">◫ ${ht("分屏", "Split")}</button>
                        <button type="button" class="index-web-tab__btn" data-act="external" title="${ht("在系统默认浏览器中打开", "Open in default browser")}">↗</button>
                    </div>
                    <div class="index-web-tab__progress"></div>
                </div>
                <div class="index-web-tab__stage">
                    <div class="index-web-tab__find fn__none">
                        <input type="text" class="index-web-tab__find-input" placeholder="${ht("页内查找...", "Find in page...")}" spellcheck="false" />
                        <span class="index-web-tab__find-count"></span>
                        <button type="button" class="index-web-tab__btn" data-act="find-prev" title="${ht("上一个 (Shift+Enter)", "Previous (Shift+Enter)")}">↑</button>
                        <button type="button" class="index-web-tab__btn" data-act="find-next" title="${ht("下一个 (Enter)", "Next (Enter)")}">↓</button>
                        <button type="button" class="index-web-tab__btn" data-act="find-close" title="${ht("关闭 (Esc)", "Close (Esc)")}">×</button>
                    </div>
                    <div class="index-web-tab__clip-toast fn__none">
                        <span class="index-web-tab__clip-msg"></span>
                        <button type="button" class="index-web-tab__clip-open" data-act="clip-open">${ht("打开文档", "Open")}</button>
                        <button type="button" class="index-web-tab__btn" data-act="clip-dismiss" title="${ht("关闭", "Close")}">×</button>
                    </div>
                    <div class="index-web-tab__boot">
                        <span class="index-web-tab__boot-dot" aria-hidden="true"></span>
                        <span class="index-web-tab__boot-text">${ht("正在连接", "Connecting")} ${extractDisplayHost(currentUrl) || currentUrl}…</span>
                    </div>
                </div>
            `;

            const stageEl = this.element.querySelector<HTMLElement>(".index-web-tab__stage");
            const bootEl = this.element.querySelector<HTMLElement>(".index-web-tab__boot");
            const mounted = stageEl ? mountAcceleratedWebview(stageEl, currentUrl, "index-web-tab__view") : null;
            const webview = mounted?.webview ?? null;
            let finishProgressTimer: ReturnType<typeof setTimeout> | null = null;
            const bar = this.element.querySelector<HTMLElement>(".index-web-tab__bar");
            const urlInput = this.element.querySelector<HTMLInputElement>(".index-web-tab__url-input");
            const backBtn = this.element.querySelector<HTMLButtonElement>('button[data-act="back"]');
            const fwdBtn = this.element.querySelector<HTMLButtonElement>('button[data-act="forward"]');
            const reloadBtn = this.element.querySelector<HTMLButtonElement>('button[data-act="reload"]');
            const progressEl = this.element.querySelector<HTMLElement>(".index-web-tab__progress");
            const findBar = this.element.querySelector<HTMLElement>(".index-web-tab__find");
            const findInput = this.element.querySelector<HTMLInputElement>(".index-web-tab__find-input");
            const findCount = this.element.querySelector<HTMLElement>(".index-web-tab__find-count");
            const clipToast = this.element.querySelector<HTMLElement>(".index-web-tab__clip-toast");
            const clipToastMsg = this.element.querySelector<HTMLElement>(".index-web-tab__clip-msg");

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

            const dismissBootOverlay = () => {
                if (!bootEl || bootEl.classList.contains("is-hidden")) return;
                bootEl.classList.add("is-hidden");
            };

            const setLoading = (next: boolean, softFinish = false) => {
                if (finishProgressTimer) {
                    clearTimeout(finishProgressTimer);
                    finishProgressTimer = null;
                }
                isLoading = next;
                if (next) {
                    progressEl?.classList.remove("is-finishing");
                    progressEl?.classList.add("is-loading");
                } else if (softFinish && progressEl?.classList.contains("is-loading")) {
                    progressEl.classList.remove("is-loading");
                    progressEl.classList.add("is-finishing");
                    finishProgressTimer = setTimeout(() => {
                        finishProgressTimer = null;
                        progressEl?.classList.remove("is-finishing");
                    }, 240);
                } else {
                    progressEl?.classList.remove("is-loading", "is-finishing");
                }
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

            const hideClipToast = () => {
                if (clipBannerTimer) { clearTimeout(clipBannerTimer); clipBannerTimer = null; }
                clipToast?.classList.add("fn__none");
                lastClippedDocId = "";
            };

            const showClipToast = (docId: string, docTitle: string, clipType: "part" | "all") => {
                if (!clipToast || !clipToastMsg) return;
                if (clipBannerTimer) clearTimeout(clipBannerTimer);
                lastClippedDocId = docId;
                clipToastMsg.textContent = clipType === "part"
                    ? ht(`已剪藏选区「${docTitle}」`, `Clipped selection "${docTitle}"`)
                    : ht(`已整页剪藏「${docTitle}」`, `Clipped page "${docTitle}"`);
                clipToast.classList.remove("fn__none");
                clipBannerTimer = setTimeout(() => hideClipToast(), 6500);
            };

            const sendTextToAgent = async (excerpt: string, isSelection: boolean) => {
                const title = currentTitle || extractDisplayHost(currentUrl) || currentUrl;
                const prompt = isSelection
                    ? ht(
                        `请帮我解读/提炼以下摘录要点（来源：《${title}》 ${currentUrl}）：\n\n${excerpt}`,
                        `Please summarize and explain this excerpt (from "${title}" ${currentUrl}):\n\n${excerpt}`
                    )
                    : ht(
                        `请帮我总结这篇网页的核心观点与要点（《${title}》 ${currentUrl}）：\n\n${excerpt}`,
                        `Please summarize the key takeaways from this web page ("${title}" ${currentUrl}):\n\n${excerpt}`
                    );
                const opened = await openSiYuanAgentWithPrompt(prompt);
                if (!opened) {
                    showMessage(ht("未找到思源 Agent 面板，请确认当前版本已启用 Agent", "SiYuan Agent panel not found"), 2800, "error");
                }
            };

            const askAgentFromToolbar = async () => {
                try {
                    const res = await webview?.executeJavaScript?.(EXTRACT_AGENT_TEXT_SCRIPT);
                    const text = typeof res?.text === "string" ? res.text.trim() : "";
                    if (!text) {
                        showMessage(ht("未提取到可发送的文本内容", "No readable text found"), 2400, "error");
                        return;
                    }
                    await sendTextToAgent(text, res?.mode === "selection");
                } catch {
                    showMessage(ht("当前页面无法提取文本内容", "Unable to extract text from this page"), 2400, "error");
                }
            };

            const bookmarkToHomepage = () => {
                const label = currentTitle || extractDisplayHost(currentUrl) || currentUrl;
                const status = addUrlShortcutToHomepage(currentUrl, label);
                if (status === "added") {
                    showMessage(ht(`已收藏「${label}」到主页快捷方式`, `Added "${label}" to Homepage Shortcuts`), 2200);
                } else if (status === "exists") {
                    showMessage(ht("该网址已在主页快捷方式中", "URL is already in Homepage Shortcuts"), 2000, "info");
                } else {
                    showMessage(ht("请先打开一次主页，再收藏到快捷方式", "Open Homepage once before bookmarking"), 2600, "info");
                }
            };

            const runClipToChildDoc = async (dom: string, clipType: "part" | "all") => {
                const res = await clipHtmlToDailyNoteChildDoc(dom, clipType, currentUrl, currentTitle);
                if (res.ok && res.docId) {
                    showClipToast(res.docId, res.docTitle || ht("网页剪藏", "Web Clip"), clipType);
                } else {
                    showMessage(res.error || ht("剪藏失败", "Clip failed"), 3000, "error");
                }
            };

            const clipToDailyNote = async () => {
                let extracted: { clipType: "part" | "all"; dom: string } | null = null;
                try {
                    const res = await webview?.executeJavaScript?.(EXTRACT_CLIP_HTML_SCRIPT);
                    if (res && typeof res.dom === "string" && res.dom.trim()) {
                        extracted = {
                            clipType: res.clipType === "part" ? "part" : "all",
                            dom: res.dom
                        };
                    }
                } catch {
                    // ignore restricted pages
                }
                if (!extracted) {
                    showMessage("当前页面无法提取剪藏内容", 2600, "error");
                    return;
                }
                await runClipToChildDoc(extracted.dom, extracted.clipType);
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

            syncUrl(currentUrl);
            setLoading(true);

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

            clipToast?.addEventListener("click", (ev) => {
                const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>("button[data-act]");
                if (!btn) return;
                if (btn.dataset.act === "clip-open" && lastClippedDocId) {
                    const targetId = lastClippedDocId;
                    hideClipToast();
                    void openTab({ app: plugin.app, doc: { id: targetId }, position: "right" });
                } else if (btn.dataset.act === "clip-dismiss") {
                    hideClipToast();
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
                } else if (act === "bookmark") {
                    bookmarkToHomepage();
                } else if (act === "find") {
                    if (findOpen) closeFindBar();
                    else openFindBar();
                } else if (act === "agent") {
                    void askAgentFromToolbar();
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
                dismissBootOverlay();
                setLoading(false, true);
                syncNavButtons();
            });
            webview.addEventListener("did-fail-load", (ev: any) => {
                dismissBootOverlay();
                setLoading(false);
                // errorCode -3 为用户主动取消或重定向中断，忽略
                if (ev?.errorCode && ev.errorCode !== -3 && ev?.isMainFrame !== false) {
                    console.warn("[Index:WebTab] did-fail-load", ev?.errorCode, ev?.errorDescription, ev?.validatedURL);
                    showMessage(`页面加载失败 (${ev.errorDescription || ev.errorCode})`, 2600, "error");
                }
            });
            webview.addEventListener("did-navigate", (ev: any) => {
                if (ev?.url && ev.url !== "about:blank") {
                    syncUrl(ev.url);
                    recordWebVisit(ev.url, currentTitle, true);
                }
            });
            webview.addEventListener("did-navigate-in-page", (ev: any) => {
                if (ev?.url && ev.url !== "about:blank") {
                    syncUrl(ev.url);
                    recordWebVisit(ev.url, currentTitle, false);
                }
            });
            webview.addEventListener("page-title-updated", (ev: any) => {
                const title = String(ev?.title || "").trim();
                if (title) {
                    currentTitle = title;
                    this.data = { ...this.data, title };
                    this.tab?.updateTitle(title);
                    recordWebVisit(currentUrl, title, false);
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
                // 正文 DOM 已就绪即收尾加载条并撤掉首帧遮罩，不再被角落第三方慢资源绑架体感
                const activeUrl = (() => {
                    try { return String(webview.getURL?.() || ""); } catch { return ""; }
                })();
                if (activeUrl && activeUrl !== "about:blank") {
                    dismissBootOverlay();
                    setLoading(false, true);
                }
                syncNavButtons();
                const hookScript = `(() => {
                    if (window.__indexWebHooked) return;
                    window.__indexWebHooked = true;
                    const openPrefix = ${JSON.stringify(openTabPrefix)};
                    const findSig = ${JSON.stringify(openFindSignal)};
                    const clipPrefix = ${JSON.stringify(clipTextPrefix)};
                    const agentPrefix = ${JSON.stringify(agentTextPrefix)};

                    const pop = document.createElement("div");
                    pop.setAttribute("data-index-clip-pop", "true");
                    Object.assign(pop.style, {
                        position: "fixed",
                        zIndex: "2147483647",
                        display: "none",
                        alignItems: "center",
                        gap: "2px",
                        height: "30px",
                        padding: "0 4px",
                        borderRadius: "999px",
                        border: "1px solid rgba(74, 144, 217, 0.45)",
                        background: "rgba(255, 255, 255, 0.96)",
                        color: "#1e293b",
                        fontSize: "12px",
                        fontWeight: "600",
                        fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
                        boxShadow: "0 6px 20px rgba(15, 23, 42, 0.18)",
                        userSelect: "none",
                        backdropFilter: "blur(8px)"
                    });

                    const makePopBtn = (label) => {
                        const b = document.createElement("button");
                        b.type = "button";
                        b.textContent = label;
                        Object.assign(b.style, {
                            height: "24px",
                            padding: "0 9px",
                            borderRadius: "999px",
                            border: "none",
                            background: "transparent",
                            color: "#1e293b",
                            fontSize: "12px",
                            fontWeight: "600",
                            cursor: "pointer",
                            whiteSpace: "nowrap"
                        });
                        b.addEventListener("mouseenter", () => { b.style.background = "rgba(74, 144, 217, 0.12)"; });
                        b.addEventListener("mouseleave", () => { b.style.background = "transparent"; });
                        return b;
                    };

                    const clipBtn = makePopBtn(${JSON.stringify(`✂ ${ht("剪藏", "Clip")}`)});
                    const sep = document.createElement("span");
                    Object.assign(sep.style, { width: "1px", height: "14px", background: "rgba(15, 23, 42, 0.14)" });
                    const agentBtn = makePopBtn(${JSON.stringify(`✦ ${ht("问 Agent", "Ask Agent")}`)});
                    pop.append(clipBtn, sep, agentBtn);
                    document.documentElement.appendChild(pop);

                    let pendingText = "";
                    const hidePop = () => { pop.style.display = "none"; pendingText = ""; };

                    clipBtn.addEventListener("mousedown", (ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        const sel = window.getSelection && window.getSelection();
                        if (!sel || sel.rangeCount === 0 || !sel.toString().trim()) { hidePop(); return; }
                        const box = document.createElement("div");
                        for (let i = 0; i < sel.rangeCount; i++) {
                            box.appendChild(sel.getRangeAt(i).cloneContents());
                        }
                        box.querySelectorAll("a[href]").forEach((el) => {
                            try { el.setAttribute("href", new URL(el.getAttribute("href"), location.href).href); } catch {}
                        });
                        box.querySelectorAll("img[src]").forEach((el) => {
                            try { el.setAttribute("src", new URL(el.getAttribute("src"), location.href).href); } catch {}
                        });
                        box.querySelectorAll("script, style, noscript, [data-index-clip-pop]").forEach((el) => el.remove());
                        const html = box.innerHTML.trim();
                        hidePop();
                        try { sel.removeAllRanges(); } catch {}
                        if (html) console.debug(clipPrefix + encodeURIComponent(html));
                    }, true);

                    agentBtn.addEventListener("mousedown", (ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        const text = pendingText.slice(0, 3500);
                        hidePop();
                        try { window.getSelection()?.removeAllRanges(); } catch {}
                        if (text) console.debug(agentPrefix + encodeURIComponent(text));
                    }, true);

                    let selTimer = 0;
                    const syncSelectionPop = () => {
                        clearTimeout(selTimer);
                        selTimer = setTimeout(() => {
                            const sel = window.getSelection();
                            const text = sel ? sel.toString().trim() : "";
                            if (!text || !sel || sel.rangeCount === 0) { hidePop(); return; }
                            const rect = sel.getRangeAt(0).getBoundingClientRect();
                            if (!rect || (rect.width === 0 && rect.height === 0)) { hidePop(); return; }
                            pendingText = text;
                            pop.style.display = "inline-flex";
                            const pw = pop.offsetWidth || 168;
                            const left = Math.max(8, Math.min(window.innerWidth - pw - 8, rect.left + rect.width / 2 - pw / 2));
                            const top = rect.top > 40 ? rect.top - 38 : Math.min(window.innerHeight - 38, rect.bottom + 8);
                            pop.style.left = left + "px";
                            pop.style.top = top + "px";
                        }, 60);
                    };

                    document.addEventListener("mouseup", syncSelectionPop, true);
                    document.addEventListener("keyup", syncSelectionPop, true);
                    document.addEventListener("scroll", hidePop, true);
                    document.addEventListener("mousedown", (ev) => {
                        if (!pop.contains(ev.target)) hidePop();
                    }, true);

                    const origOpen = window.open;
                    window.open = function(url, target, features) {
                        if (typeof url === "string" && url.trim()) {
                            try {
                                const resolved = new URL(url, window.location.href).href;
                                if (/^https?:\\/\\//i.test(resolved)) {
                                    console.debug(openPrefix + resolved);
                                    return null;
                                }
                            } catch {}
                        }
                        return origOpen ? origOpen.call(window, url, target, features) : null;
                    };

                    document.addEventListener("submit", (ev) => {
                        const form = ev.target;
                        if (form && form.tagName === "FORM" && form.target === "_blank") {
                            form.target = "_self";
                        }
                    }, true);

                    document.addEventListener("click", (ev) => {
                        const a = ev.target && ev.target.closest ? ev.target.closest("a[href]") : null;
                        if (!a || a.hasAttribute("download")) return;
                        const href = a.href || "";
                        if (!/^https?:\\/\\//i.test(href)) return;
                        if (a.target === "_blank" || ev.metaKey || ev.ctrlKey) {
                            ev.preventDefault();
                            ev.stopPropagation();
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
                } else if (msg.startsWith(clipTextPrefix)) {
                    try {
                        const html = decodeURIComponent(msg.slice(clipTextPrefix.length)).trim();
                        if (html) void runClipToChildDoc(html, "part");
                    } catch {
                        // ignore malformed payload
                    }
                } else if (msg.startsWith(agentTextPrefix)) {
                    try {
                        const text = decodeURIComponent(msg.slice(agentTextPrefix.length)).trim();
                        if (text) void sendTextToAgent(text, true);
                    } catch {
                        // ignore malformed payload
                    }
                }
            });

            mounted?.startNavigation();
        }
    });
}

export function unregisterHomepageWebTab(): void {
    registeredPluginName = "";
    destroyWebSessionAcceleration();
}
