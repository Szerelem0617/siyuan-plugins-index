<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { showMessage, type App } from "siyuan";
    import { dispatchCommand } from "../command/dispatcher/dispatcher-core";
    import { fetchOpenNotebooks, type WorkspaceNotebook } from "./home-queries";
    import { extractDisplayHost, openShortcutTarget } from "./home-actions";
    import {
        ht,
        isZhLocale,
        parseSearchEngine,
        parseUrlOpenMode,
        resolveUrlOpenBehavior,
        setLiveHeroSearchConfig,
        type HeroTitleMode,
        type HomeShortcut,
        type OmniSearchEngine,
        type SubtitleMode,
        type UrlOpenMode
    } from "./home-ui";
    import { openInSiYuanWebTab, supportsInAppWebview } from "./web-tab";
    import HomeOmniSearch from "./HomeOmniSearch.svelte";
    import HeroSettingsModal from "./HeroSettingsModal.svelte";
    import ShortcutEditorModal from "./ShortcutEditorModal.svelte";

    interface HeroPersistedConfig {
        titleMode?: HeroTitleMode;
        title?: string;
        subtitle?: string;
        subtitleMode?: SubtitleMode;
        shortcutsCollapsed?: boolean;
        shortcuts?: HomeShortcut[];
        dailyNotebookId?: string;
        urlOpenMode?: UrlOpenMode;
        searchEngine?: OmniSearchEngine;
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
    const brandGradUid = `ix-brand-${Math.random().toString(36).slice(2, 8)}`;

    let titleMode: HeroTitleMode = "brand";
    let customTitle = "";
    let customSubtitle = "";
    let subtitleMode: SubtitleMode = "greeting";
    let quoteIndex = Math.floor(Math.random() * CURATED_QUOTES.length);
    let shortcutsCollapsed = false;
    let shortcuts: HomeShortcut[] = [];
    let dailyNotebookId = "";
    let urlOpenMode: UrlOpenMode = "external";
    let searchEngine: OmniSearchEngine = "siyuan";
    let notebooks: WorkspaceNotebook[] = [];

    let clockStr = "";
    let dateStr = "";
    let greetingStr = "";
    let clockTimer: ReturnType<typeof setInterval> | null = null;

    let settingsModalOpen = false;
    let shortcutModalOpen = false;
    let editingShortcut: HomeShortcut | null = null;

    function syncLiveSearchConfig(): void {
        setLiveHeroSearchConfig({ shortcuts, dailyNotebookId, urlOpenMode, searchEngine });
    }

    function parseConfig(raw: string): void {
        try {
            const p = JSON.parse(raw || "{}") as HeroPersistedConfig;
            if (!p || typeof p !== "object") return;
            customTitle = typeof p.title === "string" ? p.title : "";
            if (p.titleMode === "brand" || p.titleMode === "clock" || p.titleMode === "custom") {
                titleMode = p.titleMode === "custom" && !customTitle.trim() ? "brand" : p.titleMode;
            } else if (customTitle.trim()) {
                titleMode = "custom";
            } else {
                titleMode = "brand";
            }
            customSubtitle = typeof p.subtitle === "string" ? p.subtitle : "";
            if (p.subtitleMode === "greeting" || p.subtitleMode === "quote" || p.subtitleMode === "custom") {
                subtitleMode = p.subtitleMode;
            } else if (customSubtitle) {
                subtitleMode = "custom";
            } else {
                subtitleMode = "greeting";
            }
            shortcutsCollapsed = Boolean(p.shortcutsCollapsed);
            shortcuts = Array.isArray(p.shortcuts)
                ? p.shortcuts.filter(s => s && s.id && s.target && s.label)
                : [];
            if (typeof p.dailyNotebookId === "string") dailyNotebookId = p.dailyNotebookId;
            urlOpenMode = parseUrlOpenMode(p.urlOpenMode);
            searchEngine = parseSearchEngine(p.searchEngine);
        } catch {
            // keep defaults on malformed JSON
        }
        syncLiveSearchConfig();
    }

    function persistConfig(): void {
        syncLiveSearchConfig();
        const payload: HeroPersistedConfig = {
            ...(titleMode !== "brand" ? { titleMode } : {}),
            ...(titleMode === "custom" && customTitle.trim() ? { title: customTitle.trim() } : {}),
            ...(subtitleMode !== "greeting" ? { subtitleMode } : {}),
            ...(subtitleMode === "custom" && customSubtitle.trim() ? { subtitle: customSubtitle.trim() } : {}),
            ...(shortcutsCollapsed ? { shortcutsCollapsed: true } : {}),
            ...(dailyNotebookId ? { dailyNotebookId } : {}),
            ...(urlOpenMode !== "external" ? { urlOpenMode } : {}),
            ...(searchEngine !== "siyuan" ? { searchEngine } : {}),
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

    async function runShortcut(sc: HomeShortcut, altKey = false): Promise<void> {
        if (sc.kind === "cmd") {
            const res = await dispatchCommand(sc.target, sc.cmdParams, { executionMode: "foreground" });
            if (!res.success) {
                showMessage(ht(`命令执行失败：${res.detail || "未知错误"}`, `Command failed: ${res.detail || "Unknown"}`), 3000, "error");
            }
            return;
        }
        const { openInTab, splitRight } = resolveUrlOpenBehavior(sc.openMode, urlOpenMode, altKey);
        openShortcutTarget(app, sc.kind, sc.target, {
            openInTab,
            title: sc.label,
            splitRight,
            openInTabFn: (url, title, split) => openInSiYuanWebTab(app, url, title, { splitRight: split })
        });
    }

    function openSettings(): void {
        settingsModalOpen = true;
        if (notebooks.length === 0) {
            void fetchOpenNotebooks().then(list => { notebooks = list; });
        }
    }

    function handleSaveSettings(ev: CustomEvent<{
        titleMode: HeroTitleMode;
        title: string;
        subtitle: string;
        subtitleMode: SubtitleMode;
        dailyNotebookId: string;
        urlOpenMode: UrlOpenMode;
        searchEngine: OmniSearchEngine;
    }>): void {
        const d = ev.detail;
        titleMode = d.titleMode;
        customTitle = d.title;
        customSubtitle = d.subtitle;
        subtitleMode = d.subtitleMode;
        dailyNotebookId = d.dailyNotebookId;
        urlOpenMode = d.urlOpenMode;
        searchEngine = d.searchEngine;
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
    <!-- 1. Index 专属视觉主标（默认）/ 实时时钟 / 自定义标题 + 问候与日期副标 -->
    <div class="hero-identity">
        <div class="hero-title-row">
            {#if titleMode === "brand"}
                <h1 class="hero-brand" aria-label="Index">
                    <svg
                        class="hero-brand-svg"
                        viewBox="0 0 320 84"
                        role="img"
                        aria-label="Index"
                    >
                        <defs>
                            <linearGradient id={`${brandGradUid}-ink`} x1="0%" y1="0%" x2="0%" y2="100%">
                                <stop offset="0%" stop-color="var(--home-brand-ink-top)" />
                                <stop offset="56%" stop-color="var(--home-brand-ink-mid)" />
                                <stop offset="100%" stop-color="var(--home-brand-ink-bot)" />
                            </linearGradient>
                            <linearGradient id={`${brandGradUid}-gold`} gradientUnits="userSpaceOnUse" x1="120" y1="2" x2="200" y2="26">
                                <stop offset="0%" stop-color="var(--home-brand-gold-hi)" />
                                <stop offset="52%" stop-color="var(--home-brand-gold)" />
                                <stop offset="100%" stop-color="var(--home-brand-gold-lo)" />
                            </linearGradient>
                        </defs>

                        <!-- 顶部禁书目录徽记：展开魔道书 + 移动教会尖顶十字饰 + 两侧金丝卷草 -->
                        <g class="brand-crest" fill="none" stroke={`url(#${brandGradUid}-gold)`} stroke-linecap="round" stroke-linejoin="round">
                            <!-- 移动教会纤细哥特十字尖顶 -->
                            <g class="brand-cross-glow">
                                <path d="M 160 2.2 L 160 12.2" stroke-width="1.35" />
                                <path d="M 155.2 6.0 L 164.8 6.0" stroke-width="1.3" />
                                <path d="M 160 4.5 L 161.5 6.0 L 160 7.5 L 158.5 6.0 Z" fill={`url(#${brandGradUid}-gold)`} stroke="none" />
                            </g>

                            <!-- 展开的禁书目录典籍 -->
                            <path d="M 160 23.0 C 154.6 19.8 148.6 19.6 143 21.0 L 143 13.6 C 148.6 12.2 154.6 12.6 160 15.8" stroke-width="1.35" />
                            <path d="M 160 23.0 C 165.4 19.8 171.4 19.6 177 21.0 L 177 13.6 C 171.4 12.2 165.4 12.6 160 15.8" stroke-width="1.35" />
                            <path d="M 160 15.8 L 160 23.0" stroke-width="1.25" />
                            <path d="M 140.8 22.3 C 147.2 21.0 154.0 21.3 160 24.3 C 166.0 21.3 172.8 21.0 179.2 22.3" stroke-width="1.0" opacity="0.74" />

                            <!-- 修道服金纹卷草耳饰 -->
                            <path d="M 135.5 18.4 C 131.6 18.4 130.0 15.6 126.0 16.2 C 123.8 16.6 123.2 18.2 124.9 19.0" stroke-width="1.05" opacity="0.78" />
                            <path d="M 184.5 18.4 C 188.4 18.4 190.0 15.6 194.0 16.2 C 196.2 16.6 196.8 18.2 195.1 19.0" stroke-width="1.05" opacity="0.78" />
                        </g>

                        <!-- 典雅高对比衬线字标：Index -->
                        <text
                            x="160"
                            y="76"
                            text-anchor="middle"
                            fill={`url(#${brandGradUid}-ink)`}
                            class="brand-wordmark-text"
                        >Index</text>
                    </svg>
                </h1>
            {:else if titleMode === "custom" && customTitle}
                <h1 class="hero-clock hero-custom-title">{customTitle}</h1>
            {:else}
                <h1 class="hero-clock">{clockStr}</h1>
            {/if}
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
                {#if titleMode !== "clock" && clockStr}
                    <span class="sub-dot">·</span>
                    <span class="sub-clock">{clockStr}</span>
                {/if}
            </div>
        {/if}
    </div>

    <!-- 2. 无模式清透搜索胶囊（与 ⌥⇧Space 悬浮搜索共用同一组件） -->
    <HomeOmniSearch
        {app}
        {shortcuts}
        {dailyNotebookId}
        {urlOpenMode}
        {searchEngine}
    />

    <!-- 3. 浏览器水滴圆泡快捷方式（保留经典单字/图标圆泡形态，升级晶莹玻璃质感） -->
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
                        <span class="droplet-circle" class:is-cmd={item.kind === "cmd"}>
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
                                <span class="ext-dot cmd" title={ht("快捷命令", "Command")}>⚡</span>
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
        {titleMode}
        title={customTitle}
        subtitle={customSubtitle}
        {subtitleMode}
        {dailyNotebookId}
        {urlOpenMode}
        {searchEngine}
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

    .hero-brand {
        margin: 0;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
    }

    .hero-brand-svg {
        width: clamp(232px, 28vw, 296px);
        height: auto;
        overflow: visible;
        filter: var(--home-brand-glow);
    }

    .brand-wordmark-text {
        font-family: "Didot", "Bodoni 72", "Iowan Old Style", "Playfair Display", "Cormorant Garamond", Georgia, "Times New Roman", serif;
        font-size: 62px;
        font-weight: 400;
        letter-spacing: 0.055em;
    }

    .brand-crest {
        transform-box: fill-box;
        transform-origin: center;
        animation: ix-crest-float 6.8s ease-in-out infinite;
    }

    .brand-cross-glow {
        animation: ix-cross-breathe 5.2s ease-in-out infinite;
    }

    @keyframes ix-crest-float {
        0%, 100% {
            transform: translateY(0px);
        }
        50% {
            transform: translateY(-1.6px);
        }
    }

    @keyframes ix-cross-breathe {
        0%, 100% {
            opacity: 0.76;
        }
        50% {
            opacity: 1;
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .brand-crest,
        .brand-cross-glow {
            animation: none;
        }
    }

    .hero-clock {
        margin: 0;
        font-size: clamp(40px, 5vw, 54px);
        font-weight: 300;
        letter-spacing: -0.02em;
        line-height: 1.06;
        font-variant-numeric: tabular-nums;
        color: var(--home-text-hero);
        text-shadow: 0 2px 16px rgba(161, 196, 230, 0.30);
    }

    .hero-custom-title {
        font-weight: 500;
        letter-spacing: 0.01em;
    }

    .ghost-edit-btn {
        position: absolute;
        right: -34px;
        width: 24px;
        height: 24px;
        border: 1px solid var(--home-glass-border);
        border-radius: 6px;
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11px;
        cursor: pointer;
        opacity: 0.46;
        transition: opacity 0.16s ease, background 0.16s ease, border-color 0.16s ease, color 0.16s ease;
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

    /* 副标题 / 名言：去框化轻盈排布，保持页头呼吸感与高级克制 */
    .hero-sub {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 3px 10px;
        border-radius: 6px;
        background: transparent;
        border: 1px solid transparent;
        font-size: 12.5px;
        font-weight: 500;
        color: var(--home-text-sub);
        text-shadow: var(--home-sub-shadow);
        letter-spacing: 0.03em;
        opacity: 0.94;
    }

    .sub-clock {
        font-variant-numeric: tabular-nums;
        font-weight: 600;
        color: var(--home-text-hero);
        opacity: 0.84;
    }

    .hero-sub.quote-pill {
        cursor: pointer;
        font-style: italic;
        transition: border-color 0.16s ease, background 0.16s ease, opacity 0.16s ease;
    }

    .hero-sub.quote-pill:hover {
        opacity: 1;
        border-color: var(--home-glass-border);
        background: var(--home-glass-soft);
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
        width: 90px;
    }

    .shortcut-btn {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 7px;
        width: 100%;
        padding: 7px 4px;
        border: 1px solid transparent;
        border-radius: 12px;
        background: transparent;
        color: var(--indexos-text-main);
        cursor: pointer;
        transition: background 0.18s ease, border-color 0.18s ease;
    }

    .shortcut-btn:hover {
        background: var(--home-glass-soft);
        border-color: var(--home-glass-divider);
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
        border: 1px solid var(--home-glass-border);
        backdrop-filter: blur(18px) saturate(1.65);
        -webkit-backdrop-filter: blur(18px) saturate(1.65);
        box-shadow: var(--home-droplet-shadow);
        transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.2s ease, border-color 0.2s ease, background 0.2s ease;
    }

    .droplet-circle.is-cmd {
        border-color: rgba(217, 167, 74, 0.45);
    }

    .shortcut-btn:hover .droplet-circle {
        background: var(--home-droplet-hover);
        transform: translateY(-2.5px);
        box-shadow: var(--home-droplet-shadow-hover);
        border-color: var(--home-glass-border-hover);
    }

    .droplet-circle.utility {
        background: var(--home-glass-soft);
        border: 1px dashed var(--home-glass-border-strong);
        box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.65);
    }

    .shortcut-btn:hover .droplet-circle.utility {
        border-style: solid;
        border-color: var(--indexos-accent-primary);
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
        font-size: 21px;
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

    .ext-dot.cmd {
        border-color: rgba(217, 167, 74, 0.62);
        color: #B47B1E;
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
        border-radius: 6px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--home-text-sub);
        font-size: 11px;
        line-height: 1;
        cursor: pointer;
        opacity: 0;
        transition: opacity 0.14s ease, color 0.14s ease, border-color 0.14s ease;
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
