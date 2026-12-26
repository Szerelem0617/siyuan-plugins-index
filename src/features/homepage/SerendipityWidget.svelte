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

<div class="ix-bento indexos-glass-panel">
    <div class="ix-bento-head">
        <div class="sr-tabs">
            <button type="button" class="sr-tab" class:active={activeTab === "random"} on:click={() => switchTab("random")}>
                🎲 随机漫游
            </button>
            <button type="button" class="sr-tab" class:active={activeTab === "onthisday"} on:click={() => switchTab("onthisday")}>
                📅 往年今日
                {#if onThisDayDocs.length > 0}
                    <span class="ix-bento-badge">{onThisDayDocs.length}</span>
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

    <div class="ix-bento-body">
        {#key activeTab}
            <div class="ix-bento-pane">
                {#if activeTab === "random"}
            {#if loading && randomDocs.length === 0}
                <div class="ix-bento-empty">正在漫游知识库…</div>
            {:else if randomDocs.length === 0}
                <div class="ix-bento-empty">知识库暂无可抽取文档</div>
            {:else}
                <div class="ix-bento-grid">
                    {#each randomDocs as doc (doc.id)}
                        <button
                            type="button"
                            class="ix-bento-item"
                            on:click={() => openRootDocument(app, doc.id)}
                            title={`${doc.notebookName}${doc.hpath}`}
                        >
                            <span class="ix-bento-glyph">
                                {#if doc.iconIsImage}
                                    <img src={`/emojis/${doc.iconText}`} alt="" />
                                {:else}
                                    {doc.iconText || "📄"}
                                {/if}
                            </span>
                            <span class="ix-bento-main">
                                <span class="ix-bento-item-title">{doc.title}</span>
                                <span class="ix-bento-item-meta">{doc.notebookName}{doc.hpath}</span>
                            </span>
                            {#if doc.updated}
                                <span class="ix-bento-item-time">{formatRelativeSiYuanTime(doc.updated)}</span>
                            {/if}
                        </button>
                    {/each}
                </div>
            {/if}
        {:else}
            {#if loading && onThisDayDocs.length === 0}
                <div class="ix-bento-empty">正在检索往年今日…</div>
            {:else if onThisDayDocs.length === 0}
                <div class="ix-bento-empty">往年的今天暂未创建过文档</div>
            {:else}
                <div class="ix-bento-grid">
                    {#each onThisDayDocs as doc (doc.id)}
                        <button
                            type="button"
                            class="ix-bento-item"
                            on:click={() => openRootDocument(app, doc.id)}
                            title={`${doc.createdYear} 年今日 · ${doc.notebookName}${doc.hpath}`}
                        >
                            <span class="sr-year">{doc.createdYear}</span>
                            <span class="ix-bento-main">
                                <span class="ix-bento-item-title">{doc.title}</span>
                                <span class="ix-bento-item-meta">{doc.notebookName}{doc.hpath}</span>
                            </span>
                            <span class="ix-bento-item-time">{doc.yearsAgo} 年前</span>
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
</style>
