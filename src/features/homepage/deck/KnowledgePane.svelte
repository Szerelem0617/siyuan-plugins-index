<script context="module" lang="ts">
    import type { RevisitDocItem, RevisitSourceMode } from "../home-knowledge";

    // 模块级缓存本批 8 篇整理队列：切到「摘录回味」或去打开文档改格式再回来时，
    // 已打标 / 已丢弃的条目绝不回弹，仅在主动点「换一批」时重新抽取 8 篇。
    let cachedSourceMode: RevisitSourceMode = "random";
    const cachedBatches = new Map<RevisitSourceMode, { items: RevisitDocItem[]; initialCount: number }>();
</script>

<script lang="ts">
    import { createEventDispatcher, onMount } from "svelte";
    import { fetchSyncPost, showMessage, type App } from "siyuan";
    import HomeModalShell from "../HomeModalShell.svelte";
    import { formatRelativeSiYuanTime } from "../home-queries";
    import { openRootDocument } from "../home-actions";
    import { glanceDoc, handleGlanceClick } from "../home-glance";
    import { ht, notifyHomeDataChanged } from "../home-ui";
    import {
        openNativeFlashcardReview,
        quickAddDocToFlashcard,
        type FlashcardOverview
    } from "../home-flashcards";
    import {
        PRESET_REVIEW_LABELS,
        REVISIT_BATCH_SIZE,
        appendDocRefToTodayDailyNote,
        fetchExistingReviewLabels,
        fetchRevisitBatch,
        saveDocReviewLabel,
        type ExcerptLabelCount
    } from "../home-knowledge";
    import JumpCollectionPane from "./JumpCollectionPane.svelte";

    export let app: App;
    export let mode: "flashcards" | "random";
    export let loading = false;
    export let excludeDocId = "";
    export let flashcardOverview: FlashcardOverview | null = null;

    const dispatch = createEventDispatcher<{
        cardAdded: void;
        openTab: "random" | "excerpts";
    }>();

    // ─── 旧记重温（Label or Discard，每批 8 篇）状态 ───
    let sourceMode: RevisitSourceMode = cachedSourceMode;
    const initCached = cachedBatches.get(sourceMode);
    let batch: RevisitDocItem[] = initCached ? initCached.items : [];
    let batchInitialCount = initCached ? initCached.initialCount : 0;
    let batchLoading = false;
    let batchLoadedOnce = Boolean(initCached);

    function syncBatchCache(nextItems: RevisitDocItem[], initialCount = batchInitialCount): void {
        batch = nextItems;
        batchInitialCount = initialCount;
        cachedBatches.set(sourceMode, { items: nextItems, initialCount });
    }

    let cardingDocIds = new Set<string>();
    let confirmingDeleteId: string | null = null;
    let deletingDocIds = new Set<string>();

    // Label 标记弹窗态
    let labelingDoc: RevisitDocItem | null = null;
    let existingLabels: ExcerptLabelCount[] = [];
    let formLabel = "";
    let formExcerpt = "";
    let formAppendRef = false;
    let formSaving = false;
    let formError = "";

    $: flashcardSets = flashcardOverview?.reviewSets ?? [];
    $: handledCount = Math.max(0, batchInitialCount - batch.length);
    $: customLabelSuggestions = existingLabels
        .map(l => l.name)
        .filter(name => !PRESET_REVIEW_LABELS.some(p => p.label === name || p.labelEn === name));

    export async function refreshBatch(nextSource?: RevisitSourceMode): Promise<void> {
        if (nextSource) {
            sourceMode = nextSource;
            cachedSourceMode = nextSource;
        }
        batchLoading = true;
        confirmingDeleteId = null;
        try {
            const list = await fetchRevisitBatch(sourceMode, excludeDocId);
            syncBatchCache(list, list.length);
            batchLoadedOnce = true;
        } finally {
            batchLoading = false;
        }
    }

    function switchSource(next: RevisitSourceMode): void {
        if (sourceMode === next && batchLoadedOnce) return;
        sourceMode = next;
        cachedSourceMode = next;
        confirmingDeleteId = null;
        const cached = cachedBatches.get(next);
        if (cached) {
            batch = cached.items;
            batchInitialCount = cached.initialCount;
            batchLoadedOnce = true;
            return;
        }
        void refreshBatch(next);
    }

    async function openLabelModal(doc: RevisitDocItem, ev: MouseEvent): Promise<void> {
        ev.stopPropagation();
        labelingDoc = doc;
        formLabel = doc.existingLabel || "";
        formExcerpt = doc.existingExcerpt || "";
        formAppendRef = false;
        formError = "";
        existingLabels = await fetchExistingReviewLabels();
    }

    async function submitLabel(): Promise<void> {
        if (!labelingDoc || formSaving) return;
        const cleanLabel = formLabel.trim();
        if (!cleanLabel) {
            formError = ht("请选择或输入一个 Label", "Please pick or enter a label");
            return;
        }
        formSaving = true;
        try {
            const target = labelingDoc;
            const ok = await saveDocReviewLabel(target.id, cleanLabel, formExcerpt);
            if (!ok) {
                formError = ht("写入文档 Label 属性失败", "Failed to save label");
                return;
            }
            if (formAppendRef) {
                await appendDocRefToTodayDailyNote(target.id, target.title);
            }
            // 标记完成后立即移出本批 8 篇队列，刷新才重抽下一批
            syncBatchCache(batch.filter(d => d.id !== target.id));
            labelingDoc = null;
            showMessage(
                formAppendRef
                    ? ht(`已标记「${cleanLabel}」并追加引用到今日日记`, `Labeled "${cleanLabel}" & linked in daily note`)
                    : ht(`已标记「${cleanLabel}」，可在「摘录回味」复习`, `Labeled "${cleanLabel}" — review in Excerpts`),
                2200
            );
        } finally {
            formSaving = false;
        }
    }

    function openDocForFormatting(): void {
        if (!labelingDoc) return;
        const target = labelingDoc;
        labelingDoc = null;
        openRootDocument(app, target.id);
    }

    async function handleDiscardDoc(doc: RevisitDocItem, ev: MouseEvent): Promise<void> {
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
            syncBatchCache(batch.filter(d => d.id !== doc.id));
            notifyHomeDataChanged("doc");
            showMessage(ht(`已丢弃「${doc.title}」`, `Discarded "${doc.title}"`), 1800);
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

    onMount(() => {
        if (mode === "random" && !batchLoadedOnce) {
            void refreshBatch();
        }
    });

    $: if (mode === "random" && !batchLoadedOnce && !batchLoading) {
        void refreshBatch();
    }
</script>

{#if mode === "flashcards"}
    <JumpCollectionPane
        items={flashcardSets}
        loading={loading && !flashcardOverview}
        resetKey="flashcards"
        loadingText={ht("正在读取闪卡进度…", "Loading flashcards…")}
        emptyText={!flashcardOverview || flashcardOverview.totalCards === 0
            ? ht("暂无闪卡，可在「旧记重温」或「摘录回味」中一键制卡", "No flashcards yet — hover any note in Revisit or Excerpts to add")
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
                    🎲 {ht("去旧记重温挑一篇", "Explore Revisit")}
                </button>
            {:else if flashcardOverview.totalDue > 0}
                <span>{ht(`有 ${flashcardOverview.totalDue} 张待复习闪卡位于默认复习流`, `${flashcardOverview.totalDue} due cards in default deck`)}</span>
                <button type="button" class="kp-empty-cta" on:click={() => openNativeFlashcardReview(app)}>
                    ▶ {ht("进入复习流", "Start Review")}
                </button>
            {:else}
                <span>{ht("今日待复习已全部清零 ✓", "All due flashcards cleared ✓")}</span>
                <button type="button" class="kp-empty-cta" on:click={() => dispatch("openTab", "excerpts")}>
                    💬 {ht("去摘录回味逛逛", "Browse Excerpts")}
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
{:else}
    <JumpCollectionPane
        items={batch}
        loading={batchLoading && batch.length === 0}
        resetKey={`revisit-${sourceMode}`}
        loadingText={ht("正在抽取本批 8 篇旧记…", "Drawing 8 notes…")}
        emptyText={ht("暂无可抽取文档", "No documents available")}
    >
        <div slot="toolbar" class="rv-toolbar">
            <div class="rv-seg" role="tablist">
                <button
                    type="button"
                    role="tab"
                    class="rv-seg-btn"
                    class:active={sourceMode === "random"}
                    aria-selected={sourceMode === "random"}
                    on:click={() => switchSource("random")}
                >
                    {ht("随机", "Random")}
                </button>
                <button
                    type="button"
                    role="tab"
                    class="rv-seg-btn"
                    class:active={sourceMode === "onthisday"}
                    aria-selected={sourceMode === "onthisday"}
                    on:click={() => switchSource("onthisday")}
                >
                    {ht("往年今日", "On This Day")}
                </button>
                <button
                    type="button"
                    role="tab"
                    class="rv-seg-btn"
                    class:active={sourceMode === "dormant"}
                    aria-selected={sourceMode === "dormant"}
                    on:click={() => switchSource("dormant")}
                >
                    {ht("沉睡", "Dormant")}
                </button>
            </div>

            {#if batchInitialCount > 0}
                <span class="rv-progress" title={ht("打标或丢弃后自动移出，点击右上角「换一批」重新抽取 8 篇", "Labeled or discarded items clear out until you shuffle a new batch")}>
                    {#if handledCount > 0}
                        {ht(`已整理 ${handledCount}/${batchInitialCount}`, `${handledCount}/${batchInitialCount} done`)}
                    {:else}
                        {ht(`本批 ${batch.length} 篇 · 悬停打标/丢弃`, `${batch.length} notes · hover to label or discard`)}
                    {/if}
                </span>
            {/if}
        </div>

        <div slot="empty" class="kp-action-empty">
            {#if batchInitialCount > 0 && batch.length === 0}
                <span>{ht(`本批 ${batchInitialCount} 篇旧记已全部整理完成 ✓`, `All ${batchInitialCount} notes in this batch triaged ✓`)}</span>
                <button type="button" class="kp-empty-cta" on:click={() => void refreshBatch()}>
                    ↻ {ht(`再抽 ${REVISIT_BATCH_SIZE} 篇`, `Draw ${REVISIT_BATCH_SIZE} more`)}
                </button>
            {:else if sourceMode === "onthisday"}
                <span>{ht("往年的今天暂未创建过文档", "No notes created on this date in past years")}</span>
                <button type="button" class="kp-empty-cta" on:click={() => switchSource("random")}>
                    🎲 {ht("切到随机抽取", "Switch to Random")}
                </button>
            {:else if sourceMode === "dormant"}
                <span>{ht("近 90 天都很活跃，暂无沉睡文档 ✓", "No dormant notes untouched for 90+ days ✓")}</span>
                <button type="button" class="kp-empty-cta" on:click={() => switchSource("random")}>
                    🎲 {ht("切到随机抽取", "Switch to Random")}
                </button>
            {:else}
                <span>{ht("知识库暂无可抽取文档", "No documents available")}</span>
            {/if}
        </div>

        <div slot="item" let:item class="ix-bento-item sr-doc-row">
            <button
                type="button"
                class="sr-doc-jump"
                on:click={(ev) => handleGlanceClick(ev, () => glanceDoc(app, item.id, item.title), () => openRootDocument(app, item.id), "knowledge-revisit")}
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
                    <span class="ix-bento-item-meta">
                        {#if item.existingLabel}
                            <span class="rv-inline-lbl">🏷️ {item.existingLabel}</span> ·
                        {/if}
                        {item.notebookName}{item.hpath}
                    </span>
                </span>
                {#if item.badgeText}
                    <span class="ix-bento-item-time">{item.badgeText}</span>
                {:else if item.updated}
                    <span class="ix-bento-item-time">{formatRelativeSiYuanTime(item.updated)}</span>
                {/if}
            </button>

            <div class="sr-row-actions">
                {#if confirmingDeleteId === item.id}
                    <button
                        type="button"
                        class="sr-del-confirm"
                        disabled={deletingDocIds.has(item.id)}
                        on:click={(ev) => void handleDiscardDoc(item, ev)}
                    >
                        {deletingDocIds.has(item.id) ? "…" : ht("删?", "Del?")}
                    </button>
                    <button
                        type="button"
                        class="sr-del-cancel"
                        on:click|stopPropagation={() => { confirmingDeleteId = null; }}
                        title={ht("取消", "Cancel")}
                    >
                        ×
                    </button>
                {:else}
                    <button
                        type="button"
                        class="sr-act-btn is-label"
                        on:click={(ev) => void openLabelModal(item, ev)}
                        title={ht("打 Label 沉淀到「摘录回味」（可顺手加引用或打开改格式）", "Label for Excerpts review (or link/format)")}
                        aria-label={`标记 ${item.title}`}
                    >
                        🏷️
                    </button>
                    <button
                        type="button"
                        class="sr-act-btn"
                        disabled={cardingDocIds.has(item.id)}
                        on:click={(ev) => void handleQuickCard(item.id, item.title, ev)}
                        title={ht("一键制卡加入思源闪卡", "Add to SiYuan Flashcards")}
                        aria-label={`将 ${item.title} 加入闪卡`}
                    >
                        🃏
                    </button>
                    <button
                        type="button"
                        class="sr-act-btn is-danger"
                        on:click|stopPropagation={() => { confirmingDeleteId = item.id; }}
                        title={ht("丢弃并删除这篇笔记", "Discard & delete this note")}
                        aria-label={`删除 ${item.title}`}
                    >
                        🗑
                    </button>
                {/if}
            </div>
        </div>
    </JumpCollectionPane>
{/if}

{#if labelingDoc}
    <HomeModalShell
        title={ht("标记整理", "Label & Curate")}
        subtitle={labelingDoc.title}
        compact
        on:close={() => { if (!formSaving) labelingDoc = null; }}
    >
        <div class="index-home-field">
            <span class="index-home-label">{ht("选择或输入 Label（将同步至「摘录回味」按标签复习）", "Pick or type a Label (syncs to Excerpts tab)")}</span>
            <div class="rv-label-pills">
                {#each PRESET_REVIEW_LABELS as p (p.label)}
                    <button
                        type="button"
                        class="rv-label-pill"
                        class:active={formLabel === p.label}
                        on:click={() => { formLabel = p.label; formError = ""; }}
                    >
                        {p.icon} {ht(p.label, p.labelEn)}
                    </button>
                {/each}
                {#each customLabelSuggestions as name (name)}
                    <button
                        type="button"
                        class="rv-label-pill"
                        class:active={formLabel === name}
                        on:click={() => { formLabel = name; formError = ""; }}
                    >
                        🏷️ {name}
                    </button>
                {/each}
            </div>
            <input
                type="text"
                class="index-glass-input"
                maxlength="16"
                placeholder={ht("自定义 Label，如 书摘 / 原则 / 项目复盘…", "Custom label…")}
                bind:value={formLabel}
                on:keydown={(ev) => { if (ev.key === "Enter" && !ev.isComposing) { ev.preventDefault(); void submitLabel(); } }}
            />
        </div>

        <div class="index-home-field">
            <label class="index-home-label" for="rv-excerpt-input">
                {ht("核心摘录 / 一句话批注（可选，留空自动截取正文首段）", "Key takeaway / quote (optional)")}
            </label>
            <input
                id="rv-excerpt-input"
                type="text"
                class="index-glass-input"
                maxlength="180"
                placeholder={ht("写一句精华摘要，供日后在「摘录回味」直接重温…", "One-line takeaway for Excerpts review…")}
                bind:value={formExcerpt}
                on:keydown={(ev) => { if (ev.key === "Enter" && !ev.isComposing) { ev.preventDefault(); void submitLabel(); } }}
            />
        </div>

        <label class="rv-ref-check">
            <input type="checkbox" bind:checked={formAppendRef} />
            <span>🔗 {ht("顺手在今日日记追加一条本文引用", "Also append a block reference in today's daily note")}</span>
        </label>

        {#if formError}
            <div class="index-form-error">{formError}</div>
        {/if}

        <div class="index-home-modal-footer">
            <button
                type="button"
                class="index-pill-btn"
                on:click={openDocForFormatting}
                title={ht("直接打开原文档进行格式整理或补充引用", "Open document to edit formatting")}
            >
                ↗ {ht("打开改格式", "Open Doc")}
            </button>
            <div class="index-home-actions">
                <button type="button" class="index-pill-btn" on:click={() => { labelingDoc = null; }}>{ht("取消", "Cancel")}</button>
                <button type="button" class="index-pill-btn primary" disabled={formSaving} on:click={() => void submitLabel()}>
                    {formSaving ? "…" : ht("保存标记", "Save Label")}
                </button>
            </div>
        </div>
    </HomeModalShell>
{/if}

<style>
    .kp-hint {
        font-size: 11px;
        color: var(--home-text-sub);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .fc-summary {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex-wrap: nowrap;
        overflow: hidden;
    }

    .fc-stat {
        display: inline-flex;
        align-items: baseline;
        gap: 4px;
        white-space: nowrap;
    }

    .fc-stat-num {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 13px;
        font-weight: 700;
        color: var(--home-text-hero);
    }

    .fc-stat-num.accent {
        color: var(--index-detached-gold);
    }

    .fc-stat-label {
        font-size: 11px;
        color: var(--home-text-sub);
    }

    .fc-sep {
        color: var(--home-text-sub);
        opacity: 0.4;
    }

    .fc-clear-tag {
        font-size: 10.5px;
        font-weight: 600;
        color: var(--index-status-success);
        white-space: nowrap;
    }

    .fc-due-pill {
        flex-shrink: 0;
        padding: 2px 7px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 600;
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        white-space: nowrap;
    }

    .fc-due-pill.has-due {
        background: rgba(217, 167, 74, 0.16);
        color: var(--index-detached-gold);
    }

    .rv-toolbar {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        width: 100%;
    }

    .rv-seg {
        display: inline-flex;
        gap: 2px;
        padding: 2px;
        border-radius: 7px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
        flex-shrink: 0;
    }

    .rv-seg-btn {
        height: 22px;
        padding: 0 8px;
        border: none;
        border-radius: 5px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
    }

    .rv-seg-btn.active {
        background: var(--home-glass-strong);
        color: var(--deck-chip-text, var(--home-text-hero));
    }

    .rv-progress {
        font-size: 11px;
        color: var(--home-text-sub);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .rv-inline-lbl {
        color: var(--deck-chip-text, var(--index-accent-primary));
        font-weight: 600;
    }

    .sr-doc-row {
        padding: 0;
        gap: 4px;
    }

    .sr-doc-jump {
        flex: 1;
        min-width: 0;
        height: 100%;
        display: flex;
        align-items: center;
        gap: 9px;
        padding: 0 6px 0 11px;
        border: none;
        background: transparent;
        color: inherit;
        text-align: left;
        cursor: pointer;
    }

    .sr-row-actions {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        margin-right: 6px;
        flex-shrink: 0;
    }

    .sr-act-btn {
        width: 24px;
        height: 24px;
        border: 1px solid transparent;
        border-radius: 6px;
        background: transparent;
        font-size: 12px;
        cursor: pointer;
        opacity: 0;
        transition: opacity 0.14s ease, background 0.14s ease, border-color 0.14s ease;
    }

    .sr-doc-row:hover .sr-act-btn,
    .sr-act-btn:focus-visible {
        opacity: 1;
    }

    .sr-act-btn:hover {
        background: var(--home-glass-soft);
        border-color: var(--home-glass-border);
    }

    .sr-act-btn.is-label:hover {
        border-color: var(--deck-accent, var(--home-season-lake));
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
    }

    .sr-act-btn.is-danger:hover {
        background: rgba(220, 38, 38, 0.14);
        border-color: rgba(220, 38, 38, 0.36);
    }

    .sr-del-confirm,
    .sr-del-cancel {
        height: 24px;
        padding: 0 7px;
        border-radius: 6px;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
        border: 1px solid transparent;
    }

    .sr-del-confirm {
        background: rgba(220, 38, 38, 0.14);
        border-color: rgba(220, 38, 38, 0.44);
        color: var(--index-status-error);
    }

    .sr-del-confirm:hover {
        background: var(--index-status-error);
        color: #fff;
    }

    .sr-del-cancel {
        padding: 0 6px;
        background: var(--home-glass-soft);
        border-color: var(--home-glass-border);
        color: var(--home-text-sub);
    }

    .kp-action-empty {
        flex: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 9px;
        padding: 12px;
        border-radius: 9px;
        border: 1px dashed var(--home-glass-border);
        background: var(--home-glass-soft);
        font-size: 11.5px;
        color: var(--home-text-sub);
        text-align: center;
    }

    .kp-empty-cta {
        height: 26px;
        padding: 0 11px;
        border-radius: 7px;
        border: 1px solid var(--deck-border-tint, var(--home-glass-border-strong));
        background: var(--home-glass-strong);
        color: var(--deck-chip-text, var(--home-text-hero));
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease;
    }

    .kp-empty-cta:hover {
        border-color: var(--deck-accent, var(--index-accent-primary));
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
    }

    .rv-label-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-bottom: 6px;
    }

    .rv-label-pill {
        height: 26px;
        padding: 0 9px;
        border-radius: 7px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-hero);
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease;
    }

    .rv-label-pill.active,
    .rv-label-pill:hover {
        border-color: var(--home-season-lake);
        background: color-mix(in srgb, var(--home-season-lake) 14%, var(--home-glass-strong));
    }

    .rv-ref-check {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        font-size: 12px;
        color: var(--home-text-hero);
        cursor: pointer;
    }
</style>
