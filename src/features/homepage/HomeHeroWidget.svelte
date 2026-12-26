<script lang="ts">
    import { onMount } from "svelte";
    import { showMessage, type App } from "siyuan";
    import { dispatchCommand } from "../command/dispatcher/dispatcher-core";
    import { fetchOpenNotebooks, type WorkspaceNotebook } from "./home-queries";
    import { openShortcutTarget } from "./home-actions";
    import {
        ht,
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
        dailyNotebookId?: string;
        urlOpenMode?: UrlOpenMode;
        searchEngine?: OmniSearchEngine;
    }

    export let app: App;
    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;

    const canUseInAppWebview = supportsInAppWebview();

    let skyControlsRef: HeroSkyControls | null = null;
    let titleMode: HeroTitleMode = "clock";
    let customTitle = "";
    let customSubtitle = "";
    let subtitleMode: SubtitleMode = "greeting";
    let shortcutsCollapsed = false;
    let shortcuts: HomeShortcut[] = [];
    let dailyNotebookId = "";
    let urlOpenMode: UrlOpenMode = "external";
    let searchEngine: OmniSearchEngine = "siyuan";
    let notebooks: WorkspaceNotebook[] = [];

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
            if (typeof p.dailyNotebookId === "string") dailyNotebookId = p.dailyNotebookId;
            urlOpenMode = parseUrlOpenMode(p.urlOpenMode);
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
            ...(dailyNotebookId ? { dailyNotebookId } : {}),
            ...(urlOpenMode !== "external" ? { urlOpenMode } : {}),
            ...(searchEngine !== "siyuan" ? { searchEngine } : {}),
            shortcuts
        };
        setContent?.(JSON.stringify(payload));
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

    onMount(() => {
        void fetchOpenNotebooks().then(list => { notebooks = list; });
    });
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
