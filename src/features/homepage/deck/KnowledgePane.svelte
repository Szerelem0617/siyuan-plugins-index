<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import { fetchSyncPost, showMessage, type App } from "siyuan";
    import {
        formatRelativeSiYuanTime,
        type DormantNote,
        type OnThisDayNote,
        type WorkspaceDocSummary
    } from "../home-queries";
    import { openRootDocument } from "../home-actions";
    import { glanceDoc, handleGlanceClick } from "../home-glance";
    import { ht, notifyHomeDataChanged } from "../home-ui";
    import {
        openNativeFlashcardReview,
        quickAddDocToFlashcard,
        type FlashcardOverview
    } from "../home-flashcards";
    import JumpCollectionPane from "./JumpCollectionPane.svelte";

    export let app: App;
    export let mode: "flashcards" | "random" | "onthisday" | "dormant";
    export let loading = false;
    export let flashcardOverview: FlashcardOverview | null = null;
    export let randomDocs: WorkspaceDocSummary[] = [];
    export let onThisDayDocs: OnThisDayNote[] = [];
    export let dormantDocs: DormantNote[] = [];

    const dispatch = createEventDispatcher<{
        cardAdded: void;
        docDeleted: string;
        openTab: "random";
    }>();

    let cardingDocIds = new Set<string>();
    let confirmingDeleteId: string | null = null;
    let deletingDocIds = new Set<string>();

    function formatDormantAge(days: number): string {
        if (days >= 365) {
            const years = (days / 365).toFixed(1).replace(/\.0$/, "");
            return ht(`${years} 年未改`, `${years}y idle`);
        }
        const months = Math.max(3, Math.round(days / 30));
        return ht(`${months} 月未改`, `${months}mo idle`);
    }

    async function handleDeleteDormant(doc: DormantNote, ev: MouseEvent): Promise<void> {
        ev.stopPropagation();
        if (deletingDocIds.has(doc.id)) return;
        if (!doc.box || !doc.path) {
            showMessage(ht("缺少文档路径信息，请打开文档后删除", "Missing document path"), 2600, "error");
            return;
        }
        deletingDocIds = new Set(deletingDocIds).add(doc.id);
        try {
            const res = await fetchSyncPost("/api/filetree/removeDoc", {
                notebook: doc.box,
                path: doc.path
            });
            if (res?.code !== 0) {
                showMessage(ht(`删除文档失败：${res?.msg || "未知错误"}`, `Delete failed: ${res?.msg || "Unknown"}`), 2800, "error");
                return;
            }
            confirmingDeleteId = null;
            dormantDocs = dormantDocs.filter(d => d.id !== doc.id);
            dispatch("docDeleted", doc.id);
            notifyHomeDataChanged("doc");
            showMessage(ht(`已删除「${doc.title}」`, `Deleted "${doc.title}"`), 2000);
        } finally {
            const next = new Set(deletingDocIds);
            next.delete(doc.id);
            deletingDocIds = next;
        }
    }

    async function handleQuickCard(docId: string, docTitle: string, ev: MouseEvent): Promise<void> {
        ev.stopPropagation();
        if (cardingDocIds.has(docId)) return;
        cardingDocIds = new Set(cardingDocIds).add(docId);
        try {
            const ok = await quickAddDocToFlashcard(docId, docTitle);
            if (ok) {
                dispatch("cardAdded");
                notifyHomeDataChanged("flashcard");
            }
        } finally {
            const next = new Set(cardingDocIds);
            next.delete(docId);
            cardingDocIds = next;
        }
    }

    $: flashcardSets = flashcardOverview?.reviewSets ?? [];
</script>

{#if mode === "flashcards"}
    <JumpCollectionPane
        items={flashcardSets}
        loading={loading && !flashcardOverview}
        resetKey="flashcards"
        loadingText={ht("正在读取闪卡进度…", "Loading flashcards…")}
        emptyText={!flashcardOverview || flashcardOverview.totalCards === 0
            ? ht("暂无闪卡，可在「随机漫步」中悬停旧笔记一键制卡", "No flashcards yet — hover any note in Random to add")
            : ht("全部闪卡位于默认复习流，点击右上角开始复习", "All cards are in the default review deck")}
    >
        <div slot="toolbar" class="fc-summary">
            {#if flashcardOverview}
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
                {#if flashcardOverview.totalDue === 0 && flashcardOverview.totalCards > 0}
                    <span class="fc-clear-tag">{ht("今日已清零 ✓", "All caught up ✓")}</span>
                {/if}
            {:else}
                <span class="kp-hint">{ht("思源原生闪卡复习进度", "SiYuan Flashcard progress")}</span>
            {/if}
        </div>

        <div slot="empty" class="kp-action-empty">
            {#if !flashcardOverview || flashcardOverview.totalCards === 0}
                <span>{ht("暂无闪卡，可以从旧笔记中随手挑一篇一键制卡", "No flashcards yet — pick an old note to make one")}</span>
                <button type="button" class="kp-empty-cta" on:click={() => dispatch("openTab", "random")}>
                    🎲 {ht("去随机漫步挑一篇", "Explore Random Notes")}
                </button>
            {:else if flashcardOverview.totalDue > 0}
                <span>{ht(`有 ${flashcardOverview.totalDue} 张待复习闪卡位于默认复习流`, `${flashcardOverview.totalDue} due cards in default deck`)}</span>
                <button type="button" class="kp-empty-cta" on:click={() => openNativeFlashcardReview(app)}>
                    ▶ {ht("进入复习流", "Start Review")}
                </button>
            {:else}
                <span>{ht("今日待复习已全部清零 ✓", "All due flashcards cleared ✓")}</span>
                <button type="button" class="kp-empty-cta" on:click={() => dispatch("openTab", "random")}>
                    🎲 {ht("去随机漫步逛逛", "Browse Random Notes")}
                </button>
            {/if}
        </div>

        <button
            slot="item"
            let:item
            type="button"
            class="ix-bento-item"
            on:click={() => openNativeFlashcardReview(app, item)}
            title={ht(`打开「${item.name}」复习流`, `Study "${item.name}"`)}
        >
            <span class="ix-bento-glyph">🃏</span>
            <span class="ix-bento-main">
                <span class="ix-bento-item-title">{item.name}</span>
                <span class="ix-bento-item-meta">{ht(`共 ${item.total} 张卡片`, `${item.total} cards`)}</span>
            </span>
            <span class="fc-due-pill" class:has-due={item.due > 0}>
                {item.due > 0 ? ht(`${item.due} 待复习`, `${item.due} due`) : ht("已清零", "Done")}
            </span>
        </button>
    </JumpCollectionPane>
{:else if mode === "random"}
    <JumpCollectionPane
        items={randomDocs}
        {loading}
        resetKey="random"
        loadingText={ht("正在漫游知识库…", "Shuffling notes…")}
        emptyText={ht("知识库暂无可抽取文档", "No documents available")}
    >
        <span slot="toolbar" class="kp-hint">
            {ht("随机重温旧笔记 · 悬停可一键制卡", "Rediscover notes · hover to make a flashcard")}
        </span>

        <div slot="item" let:item class="ix-bento-item sr-doc-row">
            <button
                type="button"
                class="sr-doc-jump"
                on:click={(ev) => handleGlanceClick(ev, () => glanceDoc(app, item.id, item.title), () => openRootDocument(app, item.id), "knowledge-random")}
                title={`${item.notebookName}${item.hpath}`}
            >
                <span class="ix-bento-glyph">
                    {#if item.iconIsImage}
                        <img src={`/emojis/${item.iconText}`} alt="" />
                    {:else}
                        {item.iconText || "📄"}
                    {/if}
                </span>
                <span class="ix-bento-main">
                    <span class="ix-bento-item-title">{item.title}</span>
                    <span class="ix-bento-item-meta">{item.notebookName}{item.hpath}</span>
                </span>
                {#if item.updated}
                    <span class="ix-bento-item-time">{formatRelativeSiYuanTime(item.updated)}</span>
                {/if}
            </button>
            <button
                type="button"
                class="sr-card-btn"
                disabled={cardingDocIds.has(item.id)}
                on:click={(ev) => void handleQuickCard(item.id, item.title, ev)}
                title={ht("一键制卡加入思源闪卡", "Add to SiYuan Flashcards")}
                aria-label={`将 ${item.title} 加入闪卡`}
            >
                🃏
            </button>
        </div>
    </JumpCollectionPane>
{:else if mode === "onthisday"}
    <JumpCollectionPane
        items={onThisDayDocs}
        {loading}
        resetKey="onthisday"
        loadingText={ht("正在检索往年今日…", "Loading On This Day…")}
        emptyText={ht("往年的今天暂未创建过文档", "No notes created on this date in previous years")}
    >
        <span slot="toolbar" let:total class="kp-hint">
            {total > 0
                ? ht(`往年的今天共创建 ${total} 篇 · 悬停可制卡`, `${total} notes on this day · hover to make card`)
                : ht("回顾往年今日写下的笔记", "Notes created on this date in past years")}
        </span>

        <div slot="empty" class="kp-action-empty">
            <span>{ht("往年的今天暂未创建过文档", "No notes created on this date in previous years")}</span>
            <button type="button" class="kp-empty-cta" on:click={() => dispatch("openTab", "random")}>
                🎲 {ht("随机漫步重温旧笔记", "Try Random Walk")}
            </button>
        </div>

        <div slot="item" let:item class="ix-bento-item sr-doc-row">
            <button
                type="button"
                class="sr-doc-jump"
                on:click={(ev) => handleGlanceClick(ev, () => glanceDoc(app, item.id, item.title), () => openRootDocument(app, item.id), "knowledge-onthisday")}
                title={`${item.createdYear} 年今日 · ${item.notebookName}${item.hpath}`}
            >
                <span class="sr-year">{item.createdYear}</span>
                <span class="ix-bento-main">
                    <span class="ix-bento-item-title">{item.title}</span>
                    <span class="ix-bento-item-meta">{item.notebookName}{item.hpath}</span>
                </span>
                <span class="ix-bento-item-time">{ht(`${item.yearsAgo} 年前`, `${item.yearsAgo}y ago`)}</span>
            </button>
            <button
                type="button"
                class="sr-card-btn"
                disabled={cardingDocIds.has(item.id)}
                on:click={(ev) => void handleQuickCard(item.id, item.title, ev)}
                title={ht("一键制卡加入思源闪卡", "Add to SiYuan Flashcards")}
                aria-label={`将 ${item.title} 加入闪卡`}
            >
                🃏
            </button>
        </div>
    </JumpCollectionPane>
{:else}
    <JumpCollectionPane
        items={dormantDocs}
        {loading}
        resetKey="dormant"
        loadingText={ht("正在打捞沉睡笔记…", "Scanning dormant notes…")}
        emptyText={ht("暂无超过 90 天未更新的沉睡笔记", "No notes untouched for 90+ days")}
    >
        <span slot="toolbar" class="kp-hint">
            {ht("超过 90 天未更新 · 悬停可制卡或清理删除", "Untouched 90+ days · hover to card or delete")}
        </span>

        <div slot="item" let:item class="ix-bento-item sr-doc-row">
            <button
                type="button"
                class="sr-doc-jump"
                on:click={(ev) => handleGlanceClick(ev, () => glanceDoc(app, item.id, item.title), () => openRootDocument(app, item.id), "knowledge-dormant")}
                title={`${item.notebookName}${item.hpath}`}
            >
                <span class="ix-bento-glyph">
                    {#if item.iconIsImage}
                        <img src={`/emojis/${item.iconText}`} alt="" />
                    {:else}
                        {item.iconText || "📄"}
                    {/if}
                </span>
                <span class="ix-bento-main">
                    <span class="ix-bento-item-title">{item.title}</span>
                    <span class="ix-bento-item-meta">{item.notebookName}{item.hpath}</span>
                </span>
                {#if confirmingDeleteId !== item.id}
                    <span class="ix-bento-item-time">{formatDormantAge(item.dormantDays)}</span>
                {/if}
            </button>
            {#if confirmingDeleteId === item.id}
                <div class="sr-del-confirm">
                    <button
                        type="button"
                        class="sr-del-ok"
                        disabled={deletingDocIds.has(item.id)}
                        on:click={(ev) => void handleDeleteDormant(item, ev)}
                    >
                        {deletingDocIds.has(item.id) ? "…" : ht("删除", "Delete")}
                    </button>
                    <button
                        type="button"
                        class="sr-del-cancel"
                        on:click|stopPropagation={() => { confirmingDeleteId = null; }}
                    >
                        {ht("取消", "Cancel")}
                    </button>
                </div>
            {:else}
                <button
                    type="button"
                    class="sr-card-btn"
                    disabled={cardingDocIds.has(item.id)}
                    on:click={(ev) => void handleQuickCard(item.id, item.title, ev)}
                    title={ht("一键制卡加入思源闪卡", "Add to SiYuan Flashcards")}
                    aria-label={`将 ${item.title} 加入闪卡`}
                >
                    🃏
                </button>
                <button
                    type="button"
                    class="sr-card-btn is-danger"
                    on:click|stopPropagation={() => { confirmingDeleteId = item.id; }}
                    title={ht("删除这篇沉睡笔记", "Delete this dormant note")}
                    aria-label={`删除 ${item.title}`}
                >
                    🗑
                </button>
            {/if}
        </div>
    </JumpCollectionPane>
{/if}

<style>
    .kp-hint {
        font-size: 11.5px;
        color: var(--home-text-sub);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .kp-action-empty {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
    }

    .kp-empty-cta {
        height: 26px;
        padding: 0 11px;
        border-radius: 999px;
        border: 1px solid var(--deck-border-tint, var(--home-glass-border-strong));
        background: var(--deck-chip-bg, var(--home-glass-soft));
        color: var(--deck-chip-text, var(--home-text-hero));
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.14s ease, border-color 0.14s ease, transform 0.12s ease;
    }

    .kp-empty-cta:hover {
        border-color: var(--deck-accent, var(--index-accent-primary));
        transform: translateY(-1px);
    }

    .fc-summary {
        display: flex;
        align-items: center;
        flex-wrap: nowrap;
        gap: 8px;
        min-width: 0;
        font-size: 12px;
        color: var(--home-text-sub);
    }

    .fc-stat {
        display: inline-flex;
        align-items: baseline;
        gap: 4px;
        white-space: nowrap;
    }

    .fc-stat-num {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 13.5px;
        font-weight: 700;
        color: var(--home-text-hero);
    }

    .fc-stat-num.accent {
        color: var(--deck-chip-text, var(--index-accent-primary));
    }

    .fc-stat-label {
        font-size: 11px;
    }

    .fc-sep {
        opacity: 0.45;
    }

    .fc-clear-tag {
        font-size: 11px;
        font-weight: 600;
        color: var(--index-status-success);
        white-space: nowrap;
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
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--index-accent-badge-text));
    }

    .sr-doc-row {
        padding: 0;
        gap: 0;
        cursor: default;
    }

    .sr-doc-jump {
        flex: 1 1 auto;
        min-width: 0;
        height: 100%;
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
        margin-right: 4px;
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

    .sr-card-btn.is-danger:hover:not(:disabled) {
        border-color: rgba(220, 38, 38, 0.45);
        background: rgba(220, 38, 38, 0.12);
    }

    .sr-del-confirm {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        margin-right: 6px;
        flex-shrink: 0;
    }

    .sr-del-ok,
    .sr-del-cancel {
        height: 22px;
        padding: 0 7px;
        border-radius: 5px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
    }

    .sr-del-ok {
        border: 1px solid var(--index-status-error);
        background: var(--index-status-error);
        color: #fff;
    }

    .sr-del-cancel {
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
    }

    .sr-year {
        padding: 2px 6px;
        border-radius: 3px;
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--index-accent-badge-text));
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        font-weight: 700;
        flex-shrink: 0;
    }
</style>
