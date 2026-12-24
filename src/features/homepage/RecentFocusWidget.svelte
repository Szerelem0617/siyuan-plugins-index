<script lang="ts">
    import { onMount } from "svelte";
    import type { App } from "siyuan";
    import {
        fetchBookmarkedDocuments,
        fetchRecentDocuments,
        formatRelativeSiYuanTime,
        openRootDocument,
        type WorkspaceDocSummary
    } from "./root-data-source";

    type FocusTab = "recent" | "bookmarks";

    interface FocusPersistedConfig {
        tab?: FocusTab;
        limit?: number;
    }

    export let app: App;
    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;
    export let getHomeDocId: (() => string) | undefined = undefined;

    let activeTab: FocusTab = "recent";
    let limit = 8;
    let items: WorkspaceDocSummary[] = [];
    let loading = true;

    function parseConfig(raw: string): void {
        try {
            const parsed = JSON.parse(raw || "{}") as FocusPersistedConfig;
            if (parsed && typeof parsed === "object") {
                if (parsed.tab === "recent" || parsed.tab === "bookmarks") {
                    activeTab = parsed.tab;
                }
                if (typeof parsed.limit === "number" && parsed.limit >= 4 && parsed.limit <= 20) {
                    limit = parsed.limit;
                }
            }
        } catch {
            // keep defaults
        }
    }

    function persistConfig(): void {
        setContent?.(JSON.stringify({ tab: activeTab, limit }));
    }

    export async function refresh(): Promise<void> {
        loading = true;
        try {
            if (activeTab === "recent") {
                items = await fetchRecentDocuments(limit, getHomeDocId?.() || "");
            } else {
                items = await fetchBookmarkedDocuments(limit);
            }
        } finally {
            loading = false;
        }
    }

    function switchTab(next: FocusTab): void {
        if (activeTab === next) return;
        activeTab = next;
        persistConfig();
        void refresh();
    }

    parseConfig(content);

    onMount(() => {
        void refresh();
    });
</script>

<div class="focus-panel indexos-glass-panel">
    <header class="focus-header">
        <div class="focus-tabs" role="tablist">
            <button
                type="button"
                role="tab"
                class="focus-tab"
                class:active={activeTab === "recent"}
                aria-selected={activeTab === "recent"}
                on:click={() => switchTab("recent")}
            >
                ⏱ 最近编辑
            </button>
            <button
                type="button"
                role="tab"
                class="focus-tab"
                class:active={activeTab === "bookmarks"}
                aria-selected={activeTab === "bookmarks"}
                on:click={() => switchTab("bookmarks")}
            >
                🔖 书签文档
            </button>
        </div>
        <button
            type="button"
            class="refresh-btn"
            on:click={() => void refresh()}
            disabled={loading}
            title="刷新"
            aria-label="刷新"
        >
            {loading ? "…" : "↻"}
        </button>
    </header>

    <div class="focus-body">
        {#if loading && items.length === 0}
            <div class="focus-empty">正在读取…</div>
        {:else if items.length === 0}
            <div class="focus-empty">
                {activeTab === "recent" ? "暂无最近编辑文档" : "暂无带有思源书签的文档"}
            </div>
        {:else}
            <div class="focus-grid">
                {#each items as doc (doc.id)}
                    <button
                        type="button"
                        class="focus-item"
                        on:click={() => openRootDocument(app, doc.id)}
                        title={`${doc.notebookName}${doc.hpath}`}
                    >
                        <span class="focus-icon">
                            {#if doc.iconIsImage}
                                <img src={`/emojis/${doc.iconText}`} alt="" />
                            {:else}
                                {doc.iconText || "📄"}
                            {/if}
                        </span>
                        <span class="focus-main">
                            <span class="focus-title">{doc.title}</span>
                            <span class="focus-meta">
                                {#if activeTab === "bookmarks" && doc.bookmark}
                                    <span class="bookmark-tag">{doc.bookmark}</span>
                                {:else}
                                    <span class="focus-nb">{doc.notebookName}</span>
                                {/if}
                            </span>
                        </span>
                        {#if doc.updated}
                            <span class="focus-time">{formatRelativeSiYuanTime(doc.updated)}</span>
                        {/if}
                    </button>
                {/each}
            </div>
        {/if}
    </div>
</div>

<style>
    .focus-panel {
        display: flex;
        flex-direction: column;
        width: 100%;
        overflow: hidden;
        user-select: none;
        font-family: var(--b3-font-family);
    }

    .focus-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 11px 16px;
        border-bottom: 1px solid var(--home-glass-divider);
    }

    .focus-tabs {
        display: inline-flex;
        gap: 4px;
        padding: 2px;
        border-radius: 999px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
    }

    .focus-tab {
        height: 24px;
        padding: 0 11px;
        border: none;
        border-radius: 999px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease;
    }

    .focus-tab.active {
        background: var(--home-glass-strong);
        color: var(--home-text-hero);
        box-shadow: 0 1px 4px rgba(40, 81, 127, 0.10);
    }

    .refresh-btn {
        width: 27px;
        height: 27px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 13px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
    }

    .refresh-btn:hover:not(:disabled) {
        background: var(--home-glass-strong);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
    }

    .focus-body {
        padding: 12px 16px 14px;
    }

    .focus-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
        gap: 8px;
    }

    @container (max-width: 480px) {
        .focus-grid {
            grid-template-columns: 1fr;
        }
    }

    .focus-item {
        display: flex;
        align-items: center;
        gap: 9px;
        width: 100%;
        padding: 9px 12px;
        border-radius: 13px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        color: var(--indexos-text-main);
        text-align: left;
        cursor: pointer;
        transition: border-color 0.16s ease, background 0.16s ease, transform 0.16s ease;
    }

    .focus-item:hover {
        background: var(--home-glass-hover);
        border-color: var(--home-glass-border-hover);
        transform: translateY(-1px);
    }

    .focus-icon {
        width: 24px;
        height: 24px;
        border-radius: 999px;
        background: var(--home-droplet-bg);
        border: 1px solid var(--home-glass-border);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        flex-shrink: 0;
    }

    .focus-icon img {
        width: 14px;
        height: 14px;
        object-fit: contain;
    }

    .focus-main {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    .focus-title {
        font-size: 12.5px;
        font-weight: 600;
        color: var(--home-text-hero);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .focus-meta {
        font-size: 10.5px;
        color: var(--home-text-sub);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .bookmark-tag {
        display: inline-block;
        padding: 0 6px;
        border-radius: 999px;
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
        font-weight: 600;
    }

    .focus-time {
        flex-shrink: 0;
        font-size: 10.5px;
        color: var(--home-text-sub);
        opacity: 0.82;
    }

    .focus-empty {
        padding: 18px 12px;
        text-align: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }
</style>
