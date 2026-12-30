<script lang="ts">
    import { onDestroy } from "svelte";
    import { showMessage, type App } from "siyuan";
    import { dispatchCommand } from "../command/dispatcher/dispatcher-core";
    import { openShortcutTarget, normalizeExternalUrl, parseSiYuanBlockId } from "./home-actions";
    import { ensureTodayDailyNoteId } from "./home-habits";
    import { glanceDoc, glanceUrl, shouldUseGlance } from "./home-glance";
    import {
        getLiveHomeGlobalSettings,
        ht,
        parseSearchEngine,
        registerAddHeroUrlShortcutHandler,
        resolveUrlOpenBehavior,
        setLiveHeroSearchConfig,
        subscribeHomeGlobalSettings,
        type HeroTitleMode,
        type HomeShortcut,
        type OmniSearchEngine,
        type SubtitleMode,
        type UrlOpenMode
    } from "./home-ui";
    import { preconnectWebUrls } from "./web-session";
    import { openInSiYuanWebTab } from "./web-tab";
    import HeroSkyControls from "./HeroSkyControls.svelte";
    import HomeOmniSearch from "./HomeOmniSearch.svelte";
    import HeroShortcutsDock from "./HeroShortcutsDock.svelte";
    import HeroSettingsModal from "./HeroSettingsModal.svelte";
    import ShortcutEditorModal from "./ShortcutEditorModal.svelte";

    interface HeroPersistedConfig {
        titleMode?: HeroTitleMode;
        title?: string;
        subtitle?: string;
        subtitleMode?: SubtitleMode;
        shortcutsCollapsed?: boolean;
        shortcuts?: HomeShortcut[];
        searchEngine?: OmniSearchEngine;
    }

    export let app: App;
    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;

    let skyControlsRef: HeroSkyControls | null = null;
    let titleMode: HeroTitleMode = "clock";
    let customTitle = "";
    let customSubtitle = "";
    let subtitleMode: SubtitleMode = "greeting";
    let shortcutsCollapsed = false;
    let shortcuts: HomeShortcut[] = [];
    let searchEngine: OmniSearchEngine = "siyuan";

    const initialGlobal = getLiveHomeGlobalSettings();
    let dailyNotebookId = initialGlobal.dailyNotebookId;
    let urlOpenMode: UrlOpenMode = initialGlobal.urlOpenMode;

    const unsubGlobal = subscribeHomeGlobalSettings((next) => {
        dailyNotebookId = next.dailyNotebookId;
        urlOpenMode = next.urlOpenMode;
    });
    registerAddHeroUrlShortcutHandler((rawUrl, rawLabel) => {
        const cleanUrl = normalizeExternalUrl(rawUrl);
        if (!cleanUrl) return "exists";
        if (shortcuts.some(s => s.kind === "url" && normalizeExternalUrl(s.target) === cleanUrl)) {
            return "exists";
        }
        const label = (rawLabel || cleanUrl).trim().slice(0, 28);
        shortcuts = [
            ...shortcuts,
            {
                id: `sc-web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
                kind: "url",
                label,
                target: cleanUrl,
                icon: "🌐"
            }
        ];
        persistConfig();
        return "added";
    });
    onDestroy(() => {
        unsubGlobal();
        registerAddHeroUrlShortcutHandler(null);
    });

    let settingsModalOpen = false;
    let shortcutModalOpen = false;
    let editingShortcut: HomeShortcut | null = null;

    function syncLiveSearchConfig(): void {
        setLiveHeroSearchConfig({ shortcuts, searchEngine });
        const warmUrls: string[] = [];
        for (const sc of shortcuts) {
            if (sc.kind === "url") warmUrls.push(sc.target);
        }
        if (searchEngine === "baidu") warmUrls.push("https://www.baidu.com");
        else if (searchEngine === "google") warmUrls.push("https://www.google.com");
        preconnectWebUrls(warmUrls, 5);
    }

    function parseConfig(raw: string): void {
        try {
            const p = JSON.parse(raw || "{}") as HeroPersistedConfig;
            if (!p || typeof p !== "object") return;
            customTitle = typeof p.title === "string" ? p.title : "";
            if (p.titleMode === "brand" || p.titleMode === "clock" || p.titleMode === "custom") {
                titleMode = p.titleMode === "custom" && !customTitle.trim() ? "clock" : p.titleMode;
            } else {
                titleMode = customTitle.trim() ? "custom" : "clock";
            }
            customSubtitle = typeof p.subtitle === "string" ? p.subtitle : "";
            if (p.subtitleMode === "greeting" || p.subtitleMode === "quote" || p.subtitleMode === "custom") {
                subtitleMode = p.subtitleMode;
            } else {
                subtitleMode = customSubtitle ? "custom" : "greeting";
            }
            shortcutsCollapsed = Boolean(p.shortcutsCollapsed);
            shortcuts = Array.isArray(p.shortcuts)
                ? p.shortcuts.filter(s => s && s.id && s.target && s.label)
                : [];
            searchEngine = parseSearchEngine(p.searchEngine);
        } catch {
            // malformed JSON keeps defaults
        }
        syncLiveSearchConfig();
    }

    function persistConfig(): void {
        syncLiveSearchConfig();
        const payload: HeroPersistedConfig = {
            ...(titleMode !== "clock" ? { titleMode } : {}),
            ...(titleMode === "custom" && customTitle.trim() ? { title: customTitle.trim() } : {}),
            ...(subtitleMode !== "greeting" ? { subtitleMode } : {}),
            ...(subtitleMode === "custom" && customSubtitle.trim() ? { subtitle: customSubtitle.trim() } : {}),
            ...(shortcutsCollapsed ? { shortcutsCollapsed: true } : {}),
            ...(searchEngine !== "siyuan" ? { searchEngine } : {}),
            shortcuts
        };
        setContent?.(JSON.stringify(payload));
    }

    async function runShortcut(sc: HomeShortcut, altKey = false): Promise<void> {
        if (sc.kind === "cmd" && sc.target === "index.openDailyNote" && shouldUseGlance(altKey, "jump")) {
            const dailyId = await ensureTodayDailyNoteId();
            if (dailyId) {
                glanceDoc(app, dailyId, sc.label, true);
                return;
            }
        }
        if (sc.kind === "doc" && shouldUseGlance(altKey, "jump")) {
            const blockId = parseSiYuanBlockId(sc.target) || sc.target.trim();
            if (blockId) glanceDoc(app, blockId, sc.label, true);
            return;
        }
        if (sc.kind === "url" && altKey) {
            glanceUrl(app, sc.target, sc.label);
            return;
        }
        if (sc.kind === "cmd") {
            const res = await dispatchCommand(sc.target, sc.cmdParams, { executionMode: "foreground" });
            if (!res.success) {
                showMessage(ht(`命令执行失败：${res.detail || "未知错误"}`, `Command failed: ${res.detail || "Unknown"}`), 3000, "error");
            }
            return;
        }
        const { openInTab, splitRight } = resolveUrlOpenBehavior(sc.openMode, urlOpenMode, false);
        openShortcutTarget(app, sc.kind, sc.target, {
            openInTab,
            title: sc.label,
            splitRight,
            openInTabFn: (url, title, split) => openInSiYuanWebTab(app, url, title, { splitRight: split })
        });
    }

    function openSettings(): void {
        settingsModalOpen = true;
    }

    function handleSaveSettings(ev: CustomEvent<{
        titleMode: HeroTitleMode;
        title: string;
        subtitle: string;
        subtitleMode: SubtitleMode;
        searchEngine: OmniSearchEngine;
    }>): void {
        const d = ev.detail;
        titleMode = d.titleMode;
        customTitle = d.title;
        customSubtitle = d.subtitle;
        subtitleMode = d.subtitleMode;
        searchEngine = d.searchEngine;
        settingsModalOpen = false;
        persistConfig();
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

    export function refresh(): void {
        skyControlsRef?.updateClock();
    }

    parseConfig(content);
</script>

<div class="hero-stage">
    <HeroSkyControls
        bind:this={skyControlsRef}
        {titleMode}
        {customTitle}
        {customSubtitle}
        {subtitleMode}
        on:openSettings={openSettings}
    />

    <HomeOmniSearch
        {app}
        {shortcuts}
        {dailyNotebookId}
        {urlOpenMode}
        {searchEngine}
    />

    <HeroShortcutsDock
        {shortcuts}
        collapsed={shortcutsCollapsed}
        on:run={(ev) => void runShortcut(ev.detail.item, ev.detail.altKey)}
        on:add={() => { editingShortcut = null; shortcutModalOpen = true; }}
        on:edit={(ev) => { editingShortcut = ev.detail; shortcutModalOpen = true; }}
        on:toggleCollapse={() => { shortcutsCollapsed = !shortcutsCollapsed; persistConfig(); }}
    />
</div>

{#if settingsModalOpen}
    <HeroSettingsModal
        {titleMode}
        title={customTitle}
        subtitle={customSubtitle}
        {subtitleMode}
        {searchEngine}
        on:close={() => { settingsModalOpen = false; }}
        on:save={handleSaveSettings}
    />
{/if}

{#if shortcutModalOpen}
    <ShortcutEditorModal
        editingItem={editingShortcut}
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
</style>
