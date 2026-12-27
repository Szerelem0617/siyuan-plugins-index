<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount } from "svelte";
    import { Protyle, fetchSyncPost, openTab, type App } from "siyuan";
    import { extractDisplayHost, normalizeExternalUrl } from "./home-actions";
    import { getLiveHomeThemeStyle, ht, notifyLeaveHomepage } from "./home-ui";
    import { openInSiYuanWebTab } from "./web-tab";

    export type GlanceTarget =
        | {
              kind: "doc";
              app: App;
              blockId: string;
              title?: string;
              isDoc?: boolean;
          }
        | {
              kind: "url";
              app: App;
              url: string;
              title?: string;
          };

    export let target: GlanceTarget;
    export let zIndex = 20;

    const dispatch = createEventDispatcher<{ close: void }>();

    let hostEl: HTMLDivElement | null = null;
    let protyleInstance: Protyle | null = null;
    let webviewEl: any = null;

    let displayTitle = target.title?.trim() || (target.kind === "url" ? extractDisplayHost(target.url) : ht("文档预览", "Document Preview"));
    let currentUrl = target.kind === "url" ? normalizeExternalUrl(target.url) : "";
    let loading = target.kind === "url";
    let canGoBack = false;
    let canGoForward = false;

    const themeStyle = getLiveHomeThemeStyle();
    const isDocTarget = target.kind === "doc";
    const isRootDoc = target.kind === "doc" && target.isDoc !== false;

    function buildCleanChromeUserAgent(): string {
        return (navigator.userAgent || "")
            .replace(/\s*Electron\/[^\s]+/gi, "")
            .replace(/\s*SiYuan\/[^\s]+/gi, "")
            .trim();
    }

    function close(): void {
        dispatch("close");
    }

    function handleKeydown(ev: KeyboardEvent): void {
        if (ev.key !== "Escape" || ev.defaultPrevented || ev.isComposing) return;
        if (document.querySelector(".b3-menu:not(.fn__none), .b3-dialog--open")) return;
        ev.preventDefault();
        ev.stopPropagation();
        close();
    }

    function promoteToTab(splitRight = false): void {
        if (target.kind === "doc") {
            const { app, blockId } = target;
            const docOpts = isRootDoc ? { id: blockId } : { id: blockId, zoomIn: false };
            close();
            notifyLeaveHomepage();
            openTab({
                app,
                doc: docOpts,
                ...(splitRight ? { position: "right" as const } : {})
            });
            return;
        }
        const urlToOpen = currentUrl || target.url;
        const titleToOpen = displayTitle || extractDisplayHost(urlToOpen);
        close();
        if (!openInSiYuanWebTab(target.app, urlToOpen, titleToOpen, { splitRight })) {
            window.open(urlToOpen, "_blank", "noopener,noreferrer");
        }
    }

    function openExternal(): void {
        const urlToOpen = currentUrl || (target.kind === "url" ? target.url : "");
        if (!urlToOpen) return;
        window.open(urlToOpen, "_blank", "noopener,noreferrer");
    }

    function syncWebNavState(): void {
        if (!webviewEl) return;
        try {
            canGoBack = Boolean(webviewEl.canGoBack?.());
            canGoForward = Boolean(webviewEl.canGoForward?.());
        } catch {
            // webview not ready yet
        }
    }

    function mountDocProtyle(): void {
        if (target.kind !== "doc" || !hostEl) return;
        const { app, blockId } = target;
        const protyleEl = document.createElement("div");
        protyleEl.className = "fn__flex-1";
        hostEl.appendChild(protyleEl);

        try {
            protyleInstance = new Protyle(app, protyleEl, {
                blockId,
                action: isRootDoc ? ["cb-get-all"] : ["cb-get-context", "cb-get-hl"],
                render: {
                    scroll: true,
                    gutter: true,
                    breadcrumb: !isRootDoc,
                    breadcrumbDocName: !isRootDoc,
                    background: isRootDoc,
                    title: isRootDoc
                },
                typewriterMode: false
            });
            console.log("[IndexOS:Glance] Protyle mounted", { blockId, isRootDoc, zIndex });
        } catch (err) {
            console.error("[IndexOS:Glance] Protyle mount failed", err);
        }

        if (!target.title?.trim()) {
            void fetchSyncPost("/api/block/getDocInfo", { id: blockId }).then((res) => {
                const name = typeof res?.data?.name === "string" ? res.data.name.trim() : "";
                if (name) displayTitle = name;
            });
        }
    }

    function mountUrlWebview(): void {
        if (target.kind !== "url" || !hostEl || !currentUrl) return;
        const wv = document.createElement("webview") as any;
        wv.className = "glance-webview";
        wv.setAttribute("partition", "persist:indexos-web");
        wv.setAttribute("allowpopups", "true");
        const cleanUa = buildCleanChromeUserAgent();
        if (cleanUa) wv.setAttribute("useragent", cleanUa);
        wv.setAttribute("src", currentUrl);

        wv.addEventListener("did-start-loading", () => {
            loading = true;
            syncWebNavState();
        });
        wv.addEventListener("did-stop-loading", () => {
            loading = false;
            syncWebNavState();
        });
        wv.addEventListener("did-fail-load", () => {
            loading = false;
            syncWebNavState();
        });
        wv.addEventListener("page-title-updated", (ev: any) => {
            const nextTitle = typeof ev?.title === "string" ? ev.title.trim() : "";
            if (nextTitle) displayTitle = nextTitle;
        });
        wv.addEventListener("did-navigate", (ev: any) => {
            if (typeof ev?.url === "string" && ev.url) currentUrl = ev.url;
            syncWebNavState();
        });
        wv.addEventListener("did-navigate-in-page", (ev: any) => {
            if (typeof ev?.url === "string" && ev.url) currentUrl = ev.url;
            syncWebNavState();
        });
        wv.addEventListener("new-window", (ev: any) => {
            const nextUrl = typeof ev?.url === "string" ? normalizeExternalUrl(ev.url) : "";
            if (nextUrl) {
                ev.preventDefault?.();
                currentUrl = nextUrl;
                wv.loadURL?.(nextUrl);
            }
        });
        wv.addEventListener("dom-ready", () => {
            try {
                wv.executeJavaScript(`(() => {
                    if (window.__indexosGlanceBlankHooked) return;
                    window.__indexosGlanceBlankHooked = true;
                    document.addEventListener("click", (e) => {
                        const a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
                        if (!a) return;
                        if (a.target === "_blank") {
                            a.removeAttribute("target");
                        }
                    }, true);
                })()`).catch(() => {});
            } catch {
                // ignore script injection errors
            }
        });

        hostEl.appendChild(wv);
        webviewEl = wv;
    }

    onMount(() => {
        window.addEventListener("keydown", handleKeydown, true);
        if (target.kind === "doc") {
            mountDocProtyle();
        } else {
            mountUrlWebview();
        }
    });

    onDestroy(() => {
        window.removeEventListener("keydown", handleKeydown, true);
        if (protyleInstance) {
            try { protyleInstance.destroy(); } catch { /* ignore */ }
            protyleInstance = null;
        }
        if (webviewEl) {
            try { webviewEl.remove(); } catch { /* ignore */ }
            webviewEl = null;
        }
    });
</script>

<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
<div
    class="indexos-home-modal-backdrop glance-backdrop"
    data-indexos-home-theme={themeStyle}
    style={`z-index:${zIndex};`}
    on:click|self={close}
>
    <div class="glance-shell" role="dialog" aria-modal="true" aria-label={displayTitle}>
        <header class="glance-bar">
            <div class="glance-left">
                {#if !isDocTarget}
                    <div class="glance-nav">
                        <button
                            type="button"
                            class="glance-icon-btn"
                            disabled={!canGoBack}
                            on:click={() => webviewEl?.goBack?.()}
                            title={ht("后退", "Back")}
                            aria-label={ht("后退", "Back")}
                        >←</button>
                        <button
                            type="button"
                            class="glance-icon-btn"
                            disabled={!canGoForward}
                            on:click={() => webviewEl?.goForward?.()}
                            title={ht("前进", "Forward")}
                            aria-label={ht("前进", "Forward")}
                        >→</button>
                        <button
                            type="button"
                            class="glance-icon-btn"
                            on:click={() => (loading ? webviewEl?.stop?.() : webviewEl?.reload?.())}
                            title={loading ? ht("停止加载", "Stop") : ht("刷新", "Reload")}
                            aria-label={loading ? ht("停止加载", "Stop") : ht("刷新", "Reload")}
                        >{loading ? "✕" : "↻"}</button>
                    </div>
                {/if}
                <span class="glance-glyph" aria-hidden="true">{isDocTarget ? (isRootDoc ? "📄" : "◈") : "🌐"}</span>
                <span class="glance-title" title={displayTitle}>{displayTitle}</span>
                <span class="glance-meta">
                    {isDocTarget
                        ? (isRootDoc ? ht("文档预览", "Doc Glance") : ht("块预览", "Block Glance"))
                        : extractDisplayHost(currentUrl)}
                </span>
            </div>

            <div class="glance-actions">
                {#if !isDocTarget}
                    <button
                        type="button"
                        class="glance-btn"
                        on:click={openExternal}
                        title={ht("在系统浏览器中打开", "Open in External Browser")}
                    >
                        {ht("外部", "Browser")} ↗
                    </button>
                {/if}
                <button
                    type="button"
                    class="glance-btn"
                    on:click={() => promoteToTab(true)}
                    title={ht("在右侧分屏作为正式页签打开", "Open in Right Split Tab")}
                >
                    ◫ {ht("分屏", "Split")}
                </button>
                <button
                    type="button"
                    class="glance-btn primary"
                    on:click={() => promoteToTab(false)}
                    title={ht("转为思源正式页签（退出预览）", "Expand to Full Tab")}
                >
                    ↗ {ht("转为页签", "Expand")}
                </button>
                <button
                    type="button"
                    class="glance-close-btn"
                    on:click={close}
                    title={ht("关闭预览 (Esc)", "Close Glance (Esc)")}
                    aria-label={ht("关闭预览", "Close Glance")}
                >
                    ×
                </button>
            </div>
        </header>

        {#if loading}
            <div class="glance-progress" aria-hidden="true"></div>
        {/if}

        <div class="glance-body" bind:this={hostEl}></div>
    </div>
</div>

<style>
    .glance-backdrop {
        padding: clamp(14px, 3vh, 32px);
        background: rgba(11, 20, 38, 0.34);
        backdrop-filter: blur(6px);
        -webkit-backdrop-filter: blur(6px);
        animation: glance-fade-in 0.14s ease-out;
    }

    .glance-shell {
        position: relative;
        width: min(960px, 90vw);
        height: min(780px, 86vh);
        display: flex;
        flex-direction: column;
        border-radius: 16px;
        overflow: hidden;
        background: var(--b3-theme-background);
        border: 1px solid var(--home-glass-border-strong);
        box-shadow: 0 24px 64px rgba(10, 22, 46, 0.32), 0 4px 16px rgba(10, 22, 46, 0.14);
        animation: glance-pop-in 0.16s cubic-bezier(0.22, 1, 0.36, 1);
        font-family: var(--b3-font-family);
    }

    .glance-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        height: 44px;
        padding: 0 12px 0 14px;
        flex-shrink: 0;
        background: var(--b3-theme-surface);
        border-bottom: 1px solid var(--b3-border-color);
        user-select: none;
    }

    .glance-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
    }

    .glance-nav {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        flex-shrink: 0;
    }

    .glance-icon-btn {
        width: 26px;
        height: 26px;
        border-radius: 6px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--b3-theme-on-surface);
        font-size: 13px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transition: background 0.14s ease, opacity 0.14s ease;
    }

    .glance-icon-btn:hover:not(:disabled) {
        background: var(--b3-list-hover, var(--home-glass-hover));
        color: var(--b3-theme-on-background);
    }

    .glance-icon-btn:disabled {
        opacity: 0.34;
        cursor: default;
    }

    .glance-glyph {
        font-size: 14px;
        flex-shrink: 0;
    }

    .glance-title {
        font-size: 13px;
        font-weight: 600;
        color: var(--b3-theme-on-background);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        min-width: 0;
    }

    .glance-meta {
        font-size: 11px;
        color: var(--b3-theme-on-surface-light, var(--b3-theme-on-surface));
        padding: 2px 7px;
        border-radius: 999px;
        background: var(--b3-theme-background);
        border: 1px solid var(--b3-border-color);
        flex-shrink: 0;
        white-space: nowrap;
    }

    .glance-actions {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
    }

    .glance-btn {
        height: 27px;
        padding: 0 10px;
        border-radius: 7px;
        border: 1px solid var(--b3-border-color);
        background: var(--b3-theme-background);
        color: var(--b3-theme-on-background);
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        white-space: nowrap;
        transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
    }

    .glance-btn:hover {
        background: var(--b3-list-hover, var(--home-glass-hover));
        border-color: var(--indexos-accent-primary);
    }

    .glance-btn.primary {
        background: var(--indexos-accent-primary);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-btn-primary-text, #fff);
    }

    .glance-btn.primary:hover {
        background: var(--indexos-accent-hover);
        border-color: var(--indexos-accent-hover);
    }

    .glance-close-btn {
        width: 27px;
        height: 27px;
        border-radius: 7px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--b3-theme-on-surface);
        font-size: 18px;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transition: background 0.14s ease, color 0.14s ease;
    }

    .glance-close-btn:hover {
        background: var(--b3-list-hover, var(--home-glass-hover));
        color: var(--b3-theme-on-background);
    }

    .glance-progress {
        height: 2px;
        width: 100%;
        flex-shrink: 0;
        background: linear-gradient(90deg, transparent, var(--indexos-accent-primary), transparent);
        background-size: 200% 100%;
        animation: glance-progress 1.1s linear infinite;
    }

    .glance-body {
        flex: 1;
        min-height: 0;
        position: relative;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        background: var(--b3-theme-background);
    }

    .glance-body :global(.protyle) {
        flex: 1;
        min-height: 0;
        width: 100%;
        height: 100%;
    }

    .glance-body :global(.glance-webview) {
        flex: 1;
        width: 100%;
        height: 100%;
        border: none;
        background: #fff;
    }

    @keyframes glance-fade-in {
        from { opacity: 0; }
        to { opacity: 1; }
    }

    @keyframes glance-pop-in {
        from {
            opacity: 0;
            transform: scale(0.97) translateY(8px);
        }
        to {
            opacity: 1;
            transform: scale(1) translateY(0);
        }
    }

    @keyframes glance-progress {
        0% { background-position: 100% 0; }
        100% { background-position: -100% 0; }
    }

    @media (prefers-reduced-motion: reduce) {
        .glance-backdrop,
        .glance-shell,
        .glance-progress {
            animation: none !important;
        }
    }
</style>
