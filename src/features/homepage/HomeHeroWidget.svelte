<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { showMessage, type App } from "siyuan";
    import { dispatchCommand } from "../command/dispatcher/dispatcher-core";
    import { fetchOpenNotebooks, type WorkspaceNotebook } from "./home-queries";
    import { extractDisplayHost, openShortcutTarget } from "./home-actions";
    import {
        ht,
        isZhLocale,
        setLiveHeroSearchConfig,
        type HomeShortcut,
        type SearchEnterAction,
        type SubtitleMode,
        type UrlOpenMode
    } from "./home-ui";
    import { openInSiYuanWebTab, supportsInAppWebview } from "./web-tab";
    import HomeOmniSearch from "./HomeOmniSearch.svelte";
    import HeroSettingsModal from "./HeroSettingsModal.svelte";
    import ShortcutEditorModal from "./ShortcutEditorModal.svelte";

    interface HeroPersistedConfig {
        title?: string;
        subtitle?: string;
        subtitleMode?: SubtitleMode;
        shortcutsCollapsed?: boolean;
        shortcuts?: HomeShortcut[];
        enterAction?: SearchEnterAction;
        dailyNotebookId?: string;
        urlOpenMode?: UrlOpenMode;
    }

    export let app: App;
    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;

    /** 精选名言池（副标题胶囊「随机名言」模式，随版本策划维护） */
    const CURATED_QUOTES: string[] = [
        "Inspired by love and guided by knowledge. — Bertrand Russell"
    ];

    const MONOGRAM_TONES = [
        { bg: "rgba(40, 81, 127, 0.14)", fg: "#28517F" },
        { bg: "rgba(56, 189, 248, 0.16)", fg: "#0284C7" },
        { bg: "rgba(5, 150, 105, 0.14)", fg: "#059669" },
        { bg: "rgba(99, 102, 241, 0.14)", fg: "#4F46E5" },
        { bg: "rgba(217, 167, 74, 0.18)", fg: "#B47B1E" },
        { bg: "rgba(14, 165, 233, 0.16)", fg: "#0369A1" }
    ];

    const canUseInAppWebview = supportsInAppWebview();

    let customTitle = "";
    let customSubtitle = "";
    let subtitleMode: SubtitleMode = "greeting";
    let quoteIndex = Math.floor(Math.random() * CURATED_QUOTES.length);
    let shortcutsCollapsed = false;
    let shortcuts: HomeShortcut[] = [];
    let enterAction: SearchEnterAction = "search";
    let dailyNotebookId = "";
    let urlOpenMode: UrlOpenMode = "external";
    let notebooks: WorkspaceNotebook[] = [];

    let clockStr = "";
    let dateStr = "";
    let greetingStr = "";
    let clockTimer: ReturnType<typeof setInterval> | null = null;

    let settingsModalOpen = false;
    let shortcutModalOpen = false;
    let editingShortcut: HomeShortcut | null = null;

    function syncLiveSearchConfig(): void {
        setLiveHeroSearchConfig({ shortcuts, enterAction, dailyNotebookId, urlOpenMode });
    }

    function parseConfig(raw: string): void {
        try {
            const p = JSON.parse(raw || "{}") as HeroPersistedConfig;
            if (!p || typeof p !== "object") return;
            customTitle = typeof p.title === "string" ? p.title : "";
            customSubtitle = typeof p.subtitle === "string" ? p.subtitle : "";
            if (p.subtitleMode === "greeting" || p.subtitleMode === "quote" || p.subtitleMode === "custom") {
                subtitleMode = p.subtitleMode;
            } else if (customSubtitle) {
                subtitleMode = "custom";
            }
            shortcutsCollapsed = Boolean(p.shortcutsCollapsed);
            shortcuts = Array.isArray(p.shortcuts)
                ? p.shortcuts.filter(s => s && s.id && s.target && s.label)
                : [];
            if (p.enterAction === "search" || p.enterAction === "none") enterAction = p.enterAction;
            if (typeof p.dailyNotebookId === "string") dailyNotebookId = p.dailyNotebookId;
            if (p.urlOpenMode === "external" || p.urlOpenMode === "tab") urlOpenMode = p.urlOpenMode;
        } catch {
            // keep defaults on malformed JSON
        }
        syncLiveSearchConfig();
    }

    function persistConfig(): void {
        syncLiveSearchConfig();
        const payload: HeroPersistedConfig = {
            ...(customTitle.trim() ? { title: customTitle.trim() } : {}),
            ...(subtitleMode !== "greeting" ? { subtitleMode } : {}),
            ...(subtitleMode === "custom" && customSubtitle.trim() ? { subtitle: customSubtitle.trim() } : {}),
            ...(shortcutsCollapsed ? { shortcutsCollapsed: true } : {}),
            ...(enterAction !== "search" ? { enterAction } : {}),
            ...(dailyNotebookId ? { dailyNotebookId } : {}),
            ...(urlOpenMode !== "external" ? { urlOpenMode } : {}),
            shortcuts
        };
        setContent?.(JSON.stringify(payload));
    }

    function updateClock(): void {
        const now = new Date();
        clockStr = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
        const h = now.getHours();
        if (isZhLocale()) {
            const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
            dateStr = `${now.getMonth() + 1}月${now.getDate()}日 · ${weekdays[now.getDay()]}`;
            greetingStr = h < 6 ? "夜深了" : h < 12 ? "早上好" : h < 14 ? "中午好" : h < 19 ? "下午好" : "晚上好";
        } else {
            dateStr = now.toLocaleDateString("en-US", { month: "short", day: "numeric", weekday: "short" });
            greetingStr = h < 6 ? "Late Night" : h < 12 ? "Good Morning" : h < 18 ? "Good Afternoon" : "Good Evening";
        }
    }

    function cycleQuote(): void {
        if (CURATED_QUOTES.length <= 1) return;
        quoteIndex = (quoteIndex + 1) % CURATED_QUOTES.length;
    }

    $: activeQuote = CURATED_QUOTES[quoteIndex % CURATED_QUOTES.length];

    function getTone(seed: string) {
        let hash = 0;
        for (let i = 0; i < seed.length; i++) {
            hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
        }
        return MONOGRAM_TONES[Math.abs(hash) % MONOGRAM_TONES.length];
    }

    function getMonogram(item: HomeShortcut): string {
        const clean = item.label.trim();
        if (clean) return Array.from(clean)[0].toUpperCase();
        const host = extractDisplayHost(item.target);
        return host ? host[0].toUpperCase() : "◈";
    }

    function resolveShortcutOpenInTab(sc: HomeShortcut, altKey = false): boolean {
        if (altKey) return true;
        if (sc.openMode === "tab") return true;
        if (sc.openMode === "external") return false;
        return urlOpenMode === "tab";
    }

    async function runShortcut(sc: HomeShortcut, altKey = false): Promise<void> {
        if (sc.kind === "cmd") {
            const res = await dispatchCommand(sc.target, sc.cmdParams, { executionMode: "foreground" });
            if (!res.success) {
                showMessage(ht(`命令执行失败：${res.detail || "未知错误"}`, `Command failed: ${res.detail || "Unknown"}`), 3000, "error");
            }
            return;
        }
        openShortcutTarget(app, sc.kind, sc.target, {
            openInTab: resolveShortcutOpenInTab(sc, altKey),
            title: sc.label,
            splitRight: true,
            openInTabFn: (url, title, splitRight) => openInSiYuanWebTab(app, url, title, { splitRight })
        });
    }

    function openSettings(): void {
        settingsModalOpen = true;
        if (notebooks.length === 0) {
            void fetchOpenNotebooks().then(list => { notebooks = list; });
        }
    }

    function handleSaveSettings(ev: CustomEvent<{
        title: string;
        subtitle: string;
        subtitleMode: SubtitleMode;
        enterAction: SearchEnterAction;
        dailyNotebookId: string;
        urlOpenMode: UrlOpenMode;
    }>): void {
        const d = ev.detail;
        customTitle = d.title;
        customSubtitle = d.subtitle;
        subtitleMode = d.subtitleMode;
        enterAction = d.enterAction;
        dailyNotebookId = d.dailyNotebookId;
        urlOpenMode = d.urlOpenMode;
        settingsModalOpen = false;
        persistConfig();
    }

    function openAddShortcut(): void {
        editingShortcut = null;
        shortcutModalOpen = true;
    }

    function openEditShortcut(item: HomeShortcut, ev: MouseEvent): void {
        ev.stopPropagation();
        editingShortcut = item;
        shortcutModalOpen = true;
    }

    function handleSaveShortcut(ev: CustomEvent<HomeShortcut>): void {
        const entry = ev.detail;
        shortcuts = editingShortcut
            ? shortcuts.map(s => (s.id === entry.id ? entry : s))
            : [...shortcuts, entry];
        persistConfig();
        shortcutModalOpen = false;
    }

    function handleDeleteShortcut(ev: CustomEvent<string>): void {
        shortcuts = shortcuts.filter(s => s.id !== ev.detail);
        persistConfig();
        shortcutModalOpen = false;
    }

    function handleMoveShortcut(ev: CustomEvent<{ id: string; delta: -1 | 1 }>): void {
        const idx = shortcuts.findIndex(s => s.id === ev.detail.id);
        const nextIdx = idx + ev.detail.delta;
        if (idx === -1 || nextIdx < 0 || nextIdx >= shortcuts.length) return;
        const copy = [...shortcuts];
        const [moved] = copy.splice(idx, 1);
        copy.splice(nextIdx, 0, moved);
        shortcuts = copy;
        persistConfig();
    }

    function toggleShortcutsCollapsed(): void {
        shortcutsCollapsed = !shortcutsCollapsed;
        persistConfig();
    }

    export function refresh(): void {
        updateClock();
    }

    parseConfig(content);
    updateClock();

    onMount(() => {
        clockTimer = setInterval(updateClock, 30000);
        void fetchOpenNotebooks().then(list => { notebooks = list; });
    });

    onDestroy(() => {
        if (clockTimer) clearInterval(clockTimer);
    });
</script>

<div class="hero-stage">
    <!-- 1. 极简清透时钟与副标题胶囊 -->
    <div class="hero-identity">
        <div class="hero-title-row">
            <h1 class="hero-clock">{customTitle || clockStr}</h1>
            <button
                type="button"
                class="ghost-edit-btn indexos-home-edit-only"
                on:click={openSettings}
                title={ht("配置起始页头", "Hero Settings")}
                aria-label={ht("配置起始页头", "Hero Settings")}
            >
                ✎
            </button>
        </div>

        {#if subtitleMode === "quote"}
            <button
                type="button"
                class="hero-sub quote-pill"
                on:click={cycleQuote}
                title={CURATED_QUOTES.length > 1 ? ht("点击切换下一句", "Click for next quote") : activeQuote}
            >
                {activeQuote}
            </button>
        {:else if subtitleMode === "custom" && customSubtitle}
            <div class="hero-sub">{customSubtitle}</div>
        {:else}
            <div class="hero-sub">
                <span>{greetingStr}</span>
                <span class="sub-dot">·</span>
                <span>{dateStr}</span>
            </div>
        {/if}
    </div>

    <!-- 2. 无模式清透搜索胶囊（与 ⌥⇧Space 悬浮搜索共用同一组件） -->
    <HomeOmniSearch
        {app}
        {shortcuts}
        {enterAction}
        {dailyNotebookId}
        {urlOpenMode}
    />

    <!-- 3. 水滴圆形快捷方式行（思源文档 / 外部链接 / 执行命令） -->
    <div class="shortcuts-dock">
        {#if !shortcutsCollapsed}
            {#each shortcuts as item (item.id)}
                {@const tone = getTone(item.label + item.target)}
                <div class="shortcut-slot">
                    <button
                        type="button"
                        class="shortcut-btn"
                        on:click={(ev) => void runShortcut(item, ev.altKey)}
                        title={item.kind === "cmd" || item.kind === "url" ? `${item.label} (${item.target})` : item.label}
                    >
                        <span class="droplet-circle">
                            {#if item.icon && item.iconIsImage}
                                <img class="droplet-img" src={`/emojis/${item.icon}`} alt="" />
                            {:else if item.icon}
                                <span class="droplet-emoji">{item.icon}</span>
                            {:else}
                                <span class="droplet-monogram" style={`background:${tone.bg};color:${tone.fg};`}>
                                    {getMonogram(item)}
                                </span>
                            {/if}
                            {#if item.kind === "url"}
                                <span class="ext-dot" title={ht("外部链接", "External Link")}>↗</span>
                            {:else if item.kind === "cmd"}
                                <span class="ext-dot" title={ht("快捷命令", "Command")}>⚡</span>
                            {/if}
                        </span>
                        <span class="shortcut-label">{item.label}</span>
                    </button>
                    <button
                        type="button"
                        class="shortcut-edit-trigger"
                        on:click={(ev) => openEditShortcut(item, ev)}
                        title={ht("编辑或移除快捷方式", "Edit shortcut")}
                        aria-label={item.label}
                    >
                        ⋯
                    </button>
                </div>
            {/each}

            <div class="shortcut-slot">
                <button
                    type="button"
                    class="shortcut-btn"
                    on:click={openAddShortcut}
                    title={ht("添加快捷方式", "Add shortcut")}
                >
                    <span class="droplet-circle utility">
                        <span class="droplet-plus">+</span>
                    </span>
                    <span class="shortcut-label">{ht("添加快捷方式", "Add Shortcut")}</span>
                </button>
            </div>
        {/if}

        {#if shortcuts.length >= 6 || shortcutsCollapsed}
            <div class="shortcut-slot">
                <button
                    type="button"
                    class="shortcut-btn"
                    on:click={toggleShortcutsCollapsed}
                    title={shortcutsCollapsed ? ht("展开快捷方式", "Expand") : ht("收起快捷方式", "Collapse")}
                >
                    <span class="droplet-circle utility">
                        <span class="droplet-toggle">{shortcutsCollapsed ? "▾" : "▴"}</span>
                    </span>
                    <span class="shortcut-label">
                        {shortcutsCollapsed ? `${ht("展开", "Show")} (${shortcuts.length})` : ht("收起", "Hide")}
                    </span>
                </button>
            </div>
        {/if}
    </div>
</div>

{#if settingsModalOpen}
    <HeroSettingsModal
        title={customTitle}
        subtitle={customSubtitle}
        {subtitleMode}
        {enterAction}
        {dailyNotebookId}
        {urlOpenMode}
        {notebooks}
        {canUseInAppWebview}
        on:close={() => { settingsModalOpen = false; }}
        on:save={handleSaveSettings}
    />
{/if}

{#if shortcutModalOpen}
    <ShortcutEditorModal
        editingItem={editingShortcut}
        {notebooks}
        {canUseInAppWebview}
        on:close={() => { shortcutModalOpen = false; }}
        on:save={handleSaveShortcut}
        on:delete={handleDeleteShortcut}
        on:move={handleMoveShortcut}
    />
{/if}

<style>
    .hero-stage {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 22px;
        padding: 20px 12px 18px;
        width: 100%;
        box-sizing: border-box;
        user-select: none;
        font-family: var(--b3-font-family);
    }

    .hero-identity {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        text-align: center;
    }

    .hero-title-row {
        position: relative;
        display: inline-flex;
        align-items: center;
        gap: 8px;
    }

    .hero-clock {
        margin: 0;
        font-size: clamp(38px, 4.8vw, 52px);
        font-weight: 300;
        letter-spacing: 0.04em;
        line-height: 1.1;
        font-variant-numeric: tabular-nums;
        color: var(--home-text-hero);
        text-shadow: 0 2px 18px rgba(161, 196, 230, 0.35);
    }

    .ghost-edit-btn {
        position: absolute;
        right: -32px;
        width: 26px;
        height: 26px;
        border: 1px solid var(--home-glass-border);
        border-radius: 999px;
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 12px;
        cursor: pointer;
        opacity: 0.56;
        transition: opacity 0.18s ease, background 0.18s ease, border-color 0.18s ease, color 0.18s ease;
    }

    .hero-identity:hover .ghost-edit-btn,
    .ghost-edit-btn:focus-visible {
        opacity: 0.92;
    }

    .ghost-edit-btn:hover {
        opacity: 1;
        background: var(--home-glass-strong);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
    }

    .hero-sub {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 4px 14px;
        border-radius: 999px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        box-shadow: var(--home-glass-specular);
        font-size: 12.5px;
        font-weight: 500;
        color: var(--home-text-sub);
        letter-spacing: 0.03em;
    }

    .hero-sub.quote-pill {
        cursor: pointer;
        font-style: italic;
        transition: border-color 0.16s ease, background 0.16s ease;
    }

    .hero-sub.quote-pill:hover {
        border-color: var(--home-glass-border-strong);
        background: var(--home-glass-strong);
    }

    .sub-dot {
        opacity: 0.5;
    }

    .shortcuts-dock {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 8px 14px;
        width: min(820px, 100%);
        padding-top: 2px;
    }

    .shortcut-slot {
        position: relative;
        width: 92px;
    }

    .shortcut-btn {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
        width: 100%;
        padding: 8px 4px;
        border: 1px solid transparent;
        border-radius: 16px;
        background: transparent;
        color: var(--indexos-text-main);
        cursor: pointer;
        transition: background 0.18s ease, border-color 0.18s ease;
    }

    .shortcut-btn:hover {
        background: var(--home-glass-soft);
        border-color: var(--home-glass-border);
    }

    .droplet-circle {
        position: relative;
        width: 48px;
        height: 48px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: var(--home-droplet-bg);
        border: 1px solid var(--home-glass-border-strong);
        backdrop-filter: blur(18px) saturate(1.3);
        -webkit-backdrop-filter: blur(18px) saturate(1.3);
        box-shadow: var(--home-droplet-shadow);
        transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.2s ease, border-color 0.2s ease;
    }

    .shortcut-btn:hover .droplet-circle {
        transform: translateY(-3px);
        box-shadow: var(--home-droplet-shadow-hover);
        border-color: var(--home-glass-border-hover);
    }

    .droplet-circle.utility {
        background: var(--home-glass-soft);
        border-style: dashed;
    }

    .droplet-emoji {
        font-size: 21px;
        line-height: 1;
    }

    .droplet-img {
        width: 24px;
        height: 24px;
        object-fit: contain;
    }

    .droplet-monogram {
        width: 30px;
        height: 30px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 13px;
        font-weight: 700;
    }

    .droplet-plus {
        font-size: 22px;
        font-weight: 300;
        color: var(--home-text-sub);
        line-height: 1;
    }

    .droplet-toggle {
        font-size: 14px;
        color: var(--home-text-sub);
        line-height: 1;
    }

    .ext-dot {
        position: absolute;
        right: -1px;
        bottom: -1px;
        width: 16px;
        height: 16px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 9px;
        font-weight: 700;
        background: var(--home-glass-strong);
        border: 1px solid var(--home-glass-border-strong);
        color: var(--indexos-accent-primary);
        box-shadow: 0 2px 6px rgba(15, 36, 59, 0.12);
    }

    .shortcut-label {
        width: 100%;
        font-size: 12px;
        font-weight: 500;
        color: var(--indexos-text-main);
        text-align: center;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        padding: 0 2px;
        box-sizing: border-box;
    }

    .shortcut-edit-trigger {
        position: absolute;
        top: 4px;
        right: 4px;
        width: 20px;
        height: 20px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--home-text-sub);
        font-size: 11px;
        line-height: 1;
        cursor: pointer;
        opacity: 0;
        transition: opacity 0.15s ease, color 0.15s ease, border-color 0.15s ease;
    }

    .shortcut-slot:hover .shortcut-edit-trigger,
    .shortcut-edit-trigger:focus-visible {
        opacity: 1;
    }

    .shortcut-edit-trigger:hover {
        color: var(--indexos-accent-primary);
        border-color: var(--indexos-accent-primary);
    }
</style>
