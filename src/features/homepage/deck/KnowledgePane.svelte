<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import type { App } from "siyuan";
    import {
        formatRelativeSiYuanTime,
        type OnThisDayNote,
        type WorkspaceDocSummary
    } from "../home-queries";
    import { openRootDocument } from "../home-actions";
    import { glanceDoc, handleGlanceClick } from "../home-glance";
    import { ht } from "../home-ui";
    import {
        openNativeFlashcardReview,
        quickAddDocToFlashcard,
        type FlashcardOverview
    } from "../home-flashcards";

    export let app: App;
    export let mode: "flashcards" | "random" | "onthisday";
    export let loading = false;
    export let flashcardOverview: FlashcardOverview | null = null;
    export let randomDocs: WorkspaceDocSummary[] = [];
    export let onThisDayDocs: OnThisDayNote[] = [];

    const dispatch = createEventDispatcher<{ cardAdded: void }>();

    let cardingDocIds = new Set<string>();

    async function handleQuickCard(docId: string, docTitle: string, ev: MouseEvent): Promise<void> {
        ev.stopPropagation();
        if (cardingDocIds.has(docId)) return;
        cardingDocIds = new Set(cardingDocIds).add(docId);
        try {
            const ok = await quickAddDocToFlashcard(docId, docTitle);
            if (ok) dispatch("cardAdded");
        } finally {
            const next = new Set(cardingDocIds);
            next.delete(docId);
            cardingDocIds = next;
        }
    }
</script>

{#if mode === "flashcards"}
    {#if loading && !flashcardOverview}
        <div class="ix-bento-empty">{ht("正在读取闪卡进度…", "Loading flashcards…")}</div>
    {:else if !flashcardOverview || flashcardOverview.totalCards === 0}
        <div class="ix-bento-empty">{ht("暂无闪卡，可在「随机漫步」中悬停旧笔记一键制卡", "No flashcards yet — hover any note in Random to add")}</div>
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
{:else if mode === "random"}
    {#if loading && randomDocs.length === 0}
        <div class="ix-bento-empty">{ht("正在漫游知识库…", "Shuffling notes…")}</div>
    {:else if randomDocs.length === 0}
        <div class="ix-bento-empty">{ht("知识库暂无可抽取文档", "No documents available")}</div>
    {:else}
        <div class="ix-bento-grid">
            {#each randomDocs as doc (doc.id)}
                <div class="ix-bento-item sr-doc-row">
                    <button
                        type="button"
                        class="sr-doc-jump"
                        on:click={(ev) => handleGlanceClick(ev, () => glanceDoc(app, doc.id, doc.title), () => openRootDocument(app, doc.id), "knowledge-random")}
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
                        title={ht("一键制卡加入思源闪卡", "Add to SiYuan Flashcards")}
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
        <div class="ix-bento-empty">{ht("正在检索往年今日…", "Loading On This Day…")}</div>
    {:else if onThisDayDocs.length === 0}
        <div class="ix-bento-empty">{ht("往年的今天暂未创建过文档", "No notes created on this date in previous years")}</div>
    {:else}
        <div class="ix-bento-grid">
            {#each onThisDayDocs as doc (doc.id)}
                <div class="ix-bento-item sr-doc-row">
                    <button
                        type="button"
                        class="sr-doc-jump"
                        on:click={(ev) => handleGlanceClick(ev, () => glanceDoc(app, doc.id, doc.title), () => openRootDocument(app, doc.id), "knowledge-onthisday")}
                        title={`${doc.createdYear} 年今日 · ${doc.notebookName}${doc.hpath}`}
                    >
                        <span class="sr-year">{doc.createdYear}</span>
                        <span class="ix-bento-main">
                            <span class="ix-bento-item-title">{doc.title}</span>
                            <span class="ix-bento-item-meta">{doc.notebookName}{doc.hpath}</span>
                        </span>
                        <span class="ix-bento-item-time">{ht(`${doc.yearsAgo} 年前`, `${doc.yearsAgo}y ago`)}</span>
                    </button>
                    <button
                        type="button"
                        class="sr-card-btn"
                        disabled={cardingDocIds.has(doc.id)}
                        on:click={(ev) => void handleQuickCard(doc.id, doc.title, ev)}
                        title={ht("一键制卡加入思源闪卡", "Add to SiYuan Flashcards")}
                        aria-label={`将 ${doc.title} 加入闪卡`}
                    >
                        🃏
                    </button>
                </div>
            {/each}
        </div>
    {/if}
{/if}

<style>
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
        color: var(--index-accent-primary);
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
        color: var(--index-status-success);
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
        color: var(--index-accent-badge-text);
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
        color: var(--index-accent-badge-text);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        font-weight: 700;
        flex-shrink: 0;
    }
</style>
