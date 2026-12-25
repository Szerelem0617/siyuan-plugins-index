<script lang="ts">
    import { onMount } from "svelte";
    import type { App } from "siyuan";
    import {
        fetchOnThisDayDocuments,
        fetchRandomDocuments,
        formatRelativeSiYuanTime,
        type OnThisDayNote,
        type WorkspaceDocSummary
    } from "./home-queries";
    import { openRootDocument } from "./home-actions";

    type SerendipityTab = "random" | "onthisday";

    interface SerendipityConfig {
        activeTab?: SerendipityTab;
        limit?: number;
    }

    export let app: App;
    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;
    export let getHomeDocId: (() => string) | undefined = undefined;

    let activeTab: SerendipityTab = "random";
    let limit = 6;
    let loading = false;
    let randomDocs: WorkspaceDocSummary[] = [];
    let onThisDayDocs: OnThisDayNote[] = [];

    function parseConfig(raw: string): void {
        try {
            const p = JSON.parse(raw || "{}") as SerendipityConfig;
            if (p?.activeTab === "random" || p?.activeTab === "onthisday") {
                activeTab = p.activeTab;
            }
            if (typeof p?.limit === "number" && p.limit >= 2 && p.limit <= 12) {
                limit = p.limit;
            }
        } catch {
            // keep defaults
        }
    }

    function persistConfig(): void {
        setContent?.(JSON.stringify({ activeTab, limit }));
    }

    function switchTab(next: SerendipityTab): void {
        if (activeTab === next) return;
        activeTab = next;
        persistConfig();
        if (next === "onthisday" && onThisDayDocs.length === 0) {
            void loadActive();
        } else if (next === "random" && randomDocs.length === 0) {
            void loadActive();
        }
    }

    async function loadActive(): Promise<void> {
        loading = true;
        const excludeId = getHomeDocId?.() || "";
        try {
            if (activeTab === "random") {
                randomDocs = await fetchRandomDocuments(limit, excludeId);
            } else {
                onThisDayDocs = await fetchOnThisDayDocuments(excludeId);
            }
        } finally {
            loading = false;
        }
    }

    export function refresh(): void {
        void loadActive();
    }

    parseConfig(content);

    onMount(() => {
        void loadActive();
    });
</script>

<div class="sr-panel indexos-glass-panel">
    <div class="sr-header">
        <div class="sr-tabs">
            <button type="button" class="sr-tab" class:active={activeTab === "random"} on:click={() => switchTab("random")}>
                🎲 随机漫游
            </button>
            <button type="button" class="sr-tab" class:active={activeTab === "onthisday"} on:click={() => switchTab("onthisday")}>
                📅 往年今日
                {#if onThisDayDocs.length > 0}
                    <span class="tab-badge">{onThisDayDocs.length}</span>
                {/if}
            </button>
        </div>

        <button
            type="button"
            class="sr-refresh"
            disabled={loading}
            on:click={() => void loadActive()}
            title={activeTab === "random" ? "换一批随机笔记" : "刷新往年今日"}
        >
            {activeTab === "random" ? "↻ 换一批" : "↻ 刷新"}
        </button>
    </div>

    <div class="sr-body">
        {#key activeTab}
            <div class="sr-tab-pane">
                {#if activeTab === "random"}
            {#if loading && randomDocs.length === 0}
                <div class="sr-empty">正在漫游知识库…</div>
            {:else if randomDocs.length === 0}
                <div class="sr-empty">知识库暂无可抽取文档</div>
            {:else}
                <div class="sr-grid">
                    {#each randomDocs as doc (doc.id)}
                        <button
                            type="button"
                            class="sr-card"
                            on:click={() => openRootDocument(app, doc.id)}
                            title={`${doc.notebookName}${doc.hpath}`}
                        >
                            <span class="sr-icon">
                                {#if doc.iconIsImage}
                                    <img src={`/emojis/${doc.iconText}`} alt="" />
                                {:else}
                                    {doc.iconText || "📄"}
                                {/if}
                            </span>
                            <span class="sr-main">
                                <span class="sr-title">{doc.title}</span>
                                <span class="sr-meta">{doc.notebookName}{doc.hpath}</span>
                            </span>
                            {#if doc.updated}
                                <span class="sr-time">{formatRelativeSiYuanTime(doc.updated)}</span>
                            {/if}
                        </button>
                    {/each}
                </div>
            {/if}
        {:else}
            {#if loading && onThisDayDocs.length === 0}
                <div class="sr-empty">正在检索往年今日…</div>
            {:else if onThisDayDocs.length === 0}
                <div class="sr-empty">往年的今天暂未创建过文档</div>
            {:else}
                <div class="sr-grid">
                    {#each onThisDayDocs as doc (doc.id)}
                        <button
                            type="button"
                            class="sr-card"
                            on:click={() => openRootDocument(app, doc.id)}
                            title={`${doc.createdYear} 年今日 · ${doc.notebookName}${doc.hpath}`}
                        >
                            <span class="sr-year">{doc.createdYear}</span>
                            <span class="sr-main">
                                <span class="sr-title">{doc.title}</span>
                                <span class="sr-meta">{doc.notebookName}{doc.hpath}</span>
                            </span>
                            <span class="sr-time">{doc.yearsAgo} 年前</span>
                        </button>
                    {/each}
                </div>
            {/if}
        {/if}
            </div>
        {/key}
    </div>
</div>

<style>
    .sr-panel {
        display: flex;
        flex-direction: column;
        overflow: hidden;
        user-select: none;
        font-family: var(--b3-font-family);
    }

    .sr-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        min-height: var(--home-bento-header-height);
        padding: 7px var(--home-bento-px);
        box-sizing: border-box;
        border-bottom: 1px solid var(--home-glass-divider);
    }

    .sr-tabs {
        display: inline-flex;
        gap: 3px;
        padding: 2px;
        border-radius: 8px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
    }

    .sr-tab {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 26px;
        padding: 0 10px;
        border: 1px solid transparent;
        border-radius: 6px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
    }

    .sr-tab.active {
        background: var(--home-glass-strong);
        border-color: var(--home-glass-border);
        color: var(--home-text-hero);
        box-shadow: 0 1px 4px rgba(15, 36, 59, 0.07);
    }

    .tab-badge {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 10px;
        padding: 0 5px;
        border-radius: 2px;
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
    }

    .sr-refresh {
        height: 26px;
        padding: 0 10px;
        border-radius: var(--home-bento-radius-control);
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        transition: border-color 0.15s ease, color 0.15s ease;
    }

    .sr-refresh:hover:not(:disabled) {
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
    }

    .sr-body {
        padding: var(--home-bento-body-pad);
    }

    .sr-tab-pane {
        animation: srTabIn 0.12s cubic-bezier(0.22, 1, 0.36, 1);
    }

    @keyframes srTabIn {
        from {
            opacity: 0;
            transform: translateY(3px);
        }
        to {
            opacity: 1;
            transform: translateY(0);
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .sr-tab-pane {
            animation: none;
        }
    }

    .sr-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(225px, 1fr));
        gap: 9px;
    }

    @container (max-width: 480px) {
        .sr-grid {
            grid-template-columns: 1fr;
        }
    }

    .sr-card {
        display: flex;
        align-items: center;
        gap: 9px;
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        padding: 9px 11px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        color: var(--indexos-text-main);
        text-align: left;
        cursor: pointer;
        transition: border-color 0.15s ease, transform 0.14s ease, box-shadow 0.16s ease;
    }

    .sr-card:hover {
        border-color: var(--home-glass-border-hover);
        box-shadow: var(--home-glass-specular), var(--home-glass-shadow-hover);
        transform: translateY(-1.5px);
    }

    .sr-icon {
        width: 26px;
        height: 26px;
        border-radius: 7px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 13px;
        flex-shrink: 0;
    }

    .sr-icon img {
        width: 15px;
        height: 15px;
        object-fit: contain;
    }

    .sr-year {
        padding: 2px 6px;
        border-radius: 3px;
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        font-weight: 700;
        flex-shrink: 0;
    }

    .sr-main {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    .sr-title {
        font-size: 12.5px;
        font-weight: 600;
        color: var(--home-text-hero);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .sr-meta {
        font-size: 10.5px;
        color: var(--home-text-sub);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .sr-time {
        flex-shrink: 0;
        font-size: 10.5px;
        color: var(--home-text-sub);
        opacity: 0.82;
    }

    .sr-empty {
        padding: 18px 12px;
        text-align: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }
</style>
