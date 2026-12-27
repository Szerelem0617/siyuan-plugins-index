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
    import { glanceDoc, handleGlanceClick } from "./home-glance";
    import { ht } from "./home-ui";
    import {
        fetchFlashcardOverview,
        openNativeFlashcardReview,
        quickAddDocToFlashcard,
        type FlashcardOverview
    } from "./home-flashcards";

    type SerendipityTab = "flashcards" | "random" | "onthisday";

    interface SerendipityConfig {
        activeTab?: SerendipityTab;
        limit?: number;
    }

    export let app: App;
    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;
    export let getHomeDocId: (() => string) | undefined = undefined;

    let activeTab: SerendipityTab = "flashcards";
    let limit = 6;
    let loading = false;
    let flashcardOverview: FlashcardOverview | null = null;
    let randomDocs: WorkspaceDocSummary[] = [];
    let onThisDayDocs: OnThisDayNote[] = [];
    let cardingDocIds = new Set<string>();

    function parseConfig(raw: string): void {
        try {
            const p = JSON.parse(raw || "{}") as SerendipityConfig;
            if (p?.activeTab === "flashcards" || p?.activeTab === "random" || p?.activeTab === "onthisday") {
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
        if (next === "flashcards" && !flashcardOverview) {
            void loadActive();
        } else if (next === "onthisday" && onThisDayDocs.length === 0) {
            void loadActive();
        } else if (next === "random" && randomDocs.length === 0) {
            void loadActive();
        }
    }

    async function loadFlashcards(): Promise<void> {
        flashcardOverview = await fetchFlashcardOverview();
    }

    async function loadActive(): Promise<void> {
        loading = true;
        const excludeId = getHomeDocId?.() || "";
        try {
            if (activeTab === "flashcards") {
                await loadFlashcards();
            } else if (activeTab === "random") {
                randomDocs = await fetchRandomDocuments(limit, excludeId);
            } else {
                onThisDayDocs = await fetchOnThisDayDocuments(excludeId);
            }
        } finally {
            loading = false;
        }
    }

    async function handleQuickCard(docId: string, docTitle: string, ev: MouseEvent): Promise<void> {
        ev.stopPropagation();
        if (cardingDocIds.has(docId)) return;
        cardingDocIds = new Set(cardingDocIds).add(docId);
        try {
            const ok = await quickAddDocToFlashcard(docId, docTitle);
            if (ok) void loadFlashcards();
        } finally {
            const next = new Set(cardingDocIds);
            next.delete(docId);
            cardingDocIds = next;
        }
    }

    export function refresh(): void {
        void loadFlashcards();
        if (activeTab === "onthisday" && onThisDayDocs.length === 0) {
            void loadActive();
        }
    }

    parseConfig(content);

    onMount(() => {
        void loadActive();
        if (activeTab !== "flashcards") {
            void loadFlashcards();
        }
    });
</script>

<div class="ix-bento indexos-glass-panel">
    <div class="ix-bento-head">
        <div class="sr-tabs">
            <button type="button" class="sr-tab" class:active={activeTab === "flashcards"} on:click={() => switchTab("flashcards")}>
                🃏 {ht("待复习", "Review")}
                {#if flashcardOverview && flashcardOverview.totalDue > 0}
                    <span class="ix-bento-badge due">{flashcardOverview.totalDue}</span>
                {/if}
            </button>
            <button type="button" class="sr-tab" class:active={activeTab === "random"} on:click={() => switchTab("random")}>
                🎲 {ht("随机漫游", "Random")}
            </button>
            <button type="button" class="sr-tab" class:active={activeTab === "onthisday"} on:click={() => switchTab("onthisday")}>
                📅 {ht("往年今日", "On This Day")}
                {#if onThisDayDocs.length > 0}
                    <span class="ix-bento-badge">{onThisDayDocs.length}</span>
                {/if}
            </button>
        </div>

        {#if activeTab === "flashcards" && flashcardOverview && flashcardOverview.totalDue > 0}
            <button
                type="button"
                class="sr-review-cta"
                on:click={() => openNativeFlashcardReview(app)}
                title={ht("进入思源原生闪卡复习流", "Start native SiYuan flashcard review")}
            >
                ▶ {ht("开始复习", "Study")}
            </button>
        {:else}
            <button
                type="button"
                class="sr-refresh"
                disabled={loading}
                on:click={() => void loadActive()}
                title={activeTab === "random" ? ht("换一批随机笔记", "Shuffle notes") : activeTab === "onthisday" ? ht("刷新往年今日", "Refresh") : ht("刷新闪卡统计", "Refresh flashcards")}
            >
                {activeTab === "random" ? ht("↻ 换一批", "↻ Shuffle") : ht("↻ 刷新", "↻ Refresh")}
            </button>
        {/if}
    </div>

    <div class="ix-bento-body">
        {#key activeTab}
            <div class="ix-bento-pane">
                {#if activeTab === "flashcards"}
                    {#if loading && !flashcardOverview}
                        <div class="ix-bento-empty">{ht("正在读取闪卡进度…", "Loading flashcards…")}</div>
                    {:else if !flashcardOverview || flashcardOverview.totalCards === 0}
                        <div class="ix-bento-empty">{ht("暂无闪卡，可在「随机漫游」中悬停旧笔记一键制卡", "No flashcards yet — hover any note in Random to add")}</div>
                    {:else}
                        <div class="fc-summary">
                            <span class="fc-stat">
                                <span class="fc-stat-num" class:accent={flashcardOverview.totalDue > 0}>{flashcardOverview.totalDue}</span>
                                <span class="fc-stat-label">{ht("待复习", "Due")}</span>
                            </span>
                            <span class="fc-sep">·</span>
                            <span class="fc-stat">
                                <span class="fc-stat-num">{flashcardOverview.reviewedToday}</span>
                                <span class="fc-stat-label">{ht("今日已学", "Reviewed")}</span>
                            </span>
                            <span class="fc-sep">·</span>
                            <span class="fc-stat">
                                <span class="fc-stat-num">{flashcardOverview.totalCards}</span>
                                <span class="fc-stat-label">{ht("总卡片", "Total")}</span>
                            </span>
                            {#if flashcardOverview.totalDue === 0}
                                <span class="fc-clear-tag">{ht("今日已清零 ✓", "All caught up ✓")}</span>
                            {/if}
                        </div>

                        {#if flashcardOverview.reviewSets.length > 0}
                            <div class="ix-bento-grid">
                                {#each flashcardOverview.reviewSets as rs (rs.id)}
                                    <button
                                        type="button"
                                        class="ix-bento-item"
                                        on:click={() => openNativeFlashcardReview(app, rs)}
                                        title={ht(`打开「${rs.name}」复习流`, `Study "${rs.name}"`)}
                                    >
                                        <span class="ix-bento-glyph">🃏</span>
                                        <span class="ix-bento-main">
                                            <span class="ix-bento-item-title">{rs.name}</span>
                                            <span class="ix-bento-item-meta">{ht(`共 ${rs.total} 张卡片`, `${rs.total} cards`)}</span>
                                        </span>
                                        <span class="fc-due-pill" class:has-due={rs.due > 0}>
                                            {rs.due > 0 ? ht(`${rs.due} 待复习`, `${rs.due} due`) : ht("已清零", "Done")}
                                        </span>
                                    </button>
                                {/each}
                            </div>
                        {/if}
                    {/if}
                {:else if activeTab === "random"}
                    {#if loading && randomDocs.length === 0}
                        <div class="ix-bento-empty">正在漫游知识库…</div>
                    {:else if randomDocs.length === 0}
                        <div class="ix-bento-empty">知识库暂无可抽取文档</div>
                    {:else}
                        <div class="ix-bento-grid">
                            {#each randomDocs as doc (doc.id)}
                                <div class="ix-bento-item sr-doc-row">
                                    <button
                                        type="button"
                                        class="sr-doc-jump"
                                        on:click={(ev) => handleGlanceClick(ev, () => glanceDoc(app, doc.id, doc.title), () => openRootDocument(app, doc.id), "serendipity-doc")}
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
                                    <button
                                        type="button"
                                        class="sr-card-btn"
                                        disabled={cardingDocIds.has(doc.id)}
                                        on:click={(ev) => void handleQuickCard(doc.id, doc.title, ev)}
                                        title="一键制卡加入思源闪卡"
                                        aria-label={`将 ${doc.title} 加入闪卡`}
                                    >
                                        🃏
                                    </button>
                                </div>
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
                                <div class="ix-bento-item sr-doc-row">
                                    <button
                                        type="button"
                                        class="sr-doc-jump"
                                        on:click={(ev) => handleGlanceClick(ev, () => glanceDoc(app, doc.id, doc.title), () => openRootDocument(app, doc.id), "serendipity-doc")}
                                        title={`${doc.createdYear} 年今日 · ${doc.notebookName}${doc.hpath}`}
                                    >
                                        <span class="sr-year">{doc.createdYear}</span>
                                        <span class="ix-bento-main">
                                            <span class="ix-bento-item-title">{doc.title}</span>
                                            <span class="ix-bento-item-meta">{doc.notebookName}{doc.hpath}</span>
                                        </span>
                                        <span class="ix-bento-item-time">{doc.yearsAgo} 年前</span>
                                    </button>
                                    <button
                                        type="button"
                                        class="sr-card-btn"
                                        disabled={cardingDocIds.has(doc.id)}
                                        on:click={(ev) => void handleQuickCard(doc.id, doc.title, ev)}
                                        title="一键制卡加入思源闪卡"
                                        aria-label={`将 ${doc.title} 加入闪卡`}
                                    >
                                        🃏
                                    </button>
                                </div>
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

    .ix-bento-badge.due {
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
    }

    .sr-refresh,
    .sr-review-cta {
        height: 26px;
        padding: 0 10px;
        border-radius: var(--home-bento-radius-control);
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
    }

    .sr-refresh {
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
    }

    .sr-refresh:hover:not(:disabled) {
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
    }

    .sr-review-cta {
        border: 1px solid var(--indexos-accent-primary);
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
    }

    .sr-review-cta:hover {
        background: var(--indexos-accent-primary);
        color: #fff;
    }

    .fc-summary {
        display: flex;
        align-items: baseline;
        flex-wrap: wrap;
        gap: 8px;
        margin-bottom: 10px;
        padding: 0 2px;
        font-size: 12px;
        color: var(--home-text-sub);
    }

    .fc-stat {
        display: inline-flex;
        align-items: baseline;
        gap: 4px;
    }

    .fc-stat-num {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 14px;
        font-weight: 700;
        color: var(--home-text-hero);
    }

    .fc-stat-num.accent {
        color: var(--indexos-accent-primary);
    }

    .fc-stat-label {
        font-size: 11.5px;
    }

    .fc-sep {
        opacity: 0.45;
    }

    .fc-clear-tag {
        margin-left: auto;
        font-size: 11.5px;
        font-weight: 600;
        color: var(--indexos-status-success);
    }

    .fc-due-pill {
        padding: 2px 7px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 600;
        flex-shrink: 0;
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
    }

    .fc-due-pill.has-due {
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
    }

    .sr-doc-row {
        padding: 0;
        gap: 0;
        cursor: default;
    }

    .sr-doc-jump {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 9px;
        padding: 8px 10px;
        border: none;
        background: transparent;
        color: inherit;
        text-align: left;
        cursor: pointer;
    }

    .sr-card-btn {
        width: 26px;
        height: 26px;
        margin-right: 6px;
        border-radius: 6px;
        border: 1px solid transparent;
        background: transparent;
        font-size: 12px;
        cursor: pointer;
        flex-shrink: 0;
        opacity: 0;
        transition: opacity 0.14s ease, border-color 0.14s ease, background 0.14s ease;
    }

    .sr-doc-row:hover .sr-card-btn,
    .sr-card-btn:focus-visible {
        opacity: 0.85;
    }

    .sr-card-btn:hover:not(:disabled) {
        opacity: 1;
        border-color: var(--home-glass-border-strong);
        background: var(--home-glass-strong);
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
