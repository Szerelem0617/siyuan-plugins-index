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
    import {
        fetchWorkspaceBookmarks,
        fetchWorkspaceSiYuanTags,
        formatRelativeSiYuanTime,
        type WorkspaceNamedCount
    } from "../home-queries";
    import { openRootDocument } from "../home-actions";
    import { glanceDoc, handleGlanceClick } from "../home-glance";
    import { homeClickOpenMode, ht, isGlanceDefaultForZone, notifyHomeDataChanged } from "../home-ui";
    import {
        openFloatingFlashcardReview,
        openNativeFlashcardReview,
        quickAddDocToFlashcard,
        type FlashcardOverview
    } from "../home-flashcards";
    import {
        REVISIT_BATCH_SIZE,
        appendDocRefToTodayDailyNote,
        fetchDocModStamp,
        fetchRevisitBatch,
        saveDocNativeMeta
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

    // 思源原生书签 / 标签快捷标注弹窗态（100% 写入思源原生 bookmark / tags 属性，零自定义属性）
    let curatingDoc: RevisitDocItem | null = null;
    let workspaceBookmarks: WorkspaceNamedCount[] = [];
    let workspaceTags: WorkspaceNamedCount[] = [];
    let formBookmark = "";
    let formTags: string[] = [];
    let formTagInput = "";
    let formAppendRef = false;
    let formSaving = false;
    let formError = "";

    $: flashcardSets = flashcardOverview?.reviewSets ?? [];
    $: handledCount = Math.max(0, batchInitialCount - batch.length);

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

    function handleRevisitRowClick(doc: RevisitDocItem, ev: MouseEvent): void {
        handleGlanceClick(ev, () => openDocInGlanceForCurate(doc), () => openRootDocument(app, doc.id));
    }

    function openDocInGlanceForCurate(doc: RevisitDocItem): void {
        const beforePromise = fetchDocModStamp(doc.id);
        glanceDoc(app, doc.id, doc.title, true, () => {
            void (async () => {
                const before = await beforePromise;
                await new Promise(resolve => setTimeout(resolve, 160));
                const after = await fetchDocModStamp(doc.id);
                if (before && after && after !== before) {
                    syncBatchCache(batch.filter(d => d.id !== doc.id));
                    notifyHomeDataChanged("doc");
                    showMessage(ht(`已渐进整理「${doc.title}」，标注已联动至摘录回味`, `Summarized "${doc.title}" — synced to Excerpts`), 2200);
                }
            })();
        });
    }

    async function openNativeCurateModal(doc: RevisitDocItem, ev: MouseEvent): Promise<void> {
        ev.stopPropagation();
        curatingDoc = doc;
        formBookmark = doc.bookmark;
        formTags = [...doc.tags];
        formTagInput = "";
        formAppendRef = false;
        formError = "";
        const [bms, tgs] = await Promise.all([
            fetchWorkspaceBookmarks(),
            fetchWorkspaceSiYuanTags()
        ]);
        workspaceBookmarks = bms.slice(0, 14);
        workspaceTags = tgs.slice(0, 18);
    }

    function toggleFormTag(tagName: string): void {
        if (formTags.includes(tagName)) {
            formTags = formTags.filter(t => t !== tagName);
        } else {
            formTags = [...formTags, tagName];
        }
        formError = "";
    }

    function commitTagInput(): void {
        const parts = formTagInput
            .split(/[,，\s]+/)
            .map(s => s.trim().replace(/^#+|#+$/g, ""))
            .filter(Boolean);
        if (parts.length === 0) return;
        const next = [...formTags];
        for (const p of parts) {
            if (!next.includes(p)) next.push(p);
        }
        formTags = next;
        formTagInput = "";
        formError = "";
    }

    async function submitNativeCurate(): Promise<void> {
        if (!curatingDoc || formSaving) return;
        commitTagInput();
        const target = curatingDoc;
        const cleanBookmark = formBookmark.trim();
        const changedMeta =
            cleanBookmark !== target.bookmark ||
            formTags.join(",") !== target.tags.join(",");
        if (!changedMeta && !formAppendRef) {
            formError = ht("请选择/输入书签、标签，或勾选追加到今日日记", "Pick a bookmark/tag or link to daily note");
            return;
        }
        formSaving = true;
        try {
            if (changedMeta) {
                const ok = await saveDocNativeMeta(target.id, cleanBookmark, formTags);
                if (!ok) {
                    formError = ht("写入思源原生书签/标签失败", "Failed to save bookmark/tags");
                    return;
                }
            }
            if (formAppendRef) {
                await appendDocRefToTodayDailyNote(target.id, target.title);
            }
            syncBatchCache(batch.filter(d => d.id !== target.id));
            curatingDoc = null;
            showMessage(
                formAppendRef
                    ? ht("已更新原生书签/标签并追加引用到今日日记", "Saved native bookmark/tags & linked to daily note")
                    : ht("已更新思源原生书签/标签，实时联动至快速跳转", "Saved native bookmark/tags"),
                2200
            );
        } finally {
            formSaving = false;
        }
    }

    function switchModalToGlance(): void {
        if (!curatingDoc) return;
        const target = curatingDoc;
        curatingDoc = null;
        openDocInGlanceForCurate(target);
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

    function launchFlashcardReview(ev: MouseEvent, reviewSet?: { id: string; name: string }): void {
        handleGlanceClick(
            ev,
            () => openFloatingFlashcardReview(app, reviewSet),
            () => openNativeFlashcardReview(app, reviewSet)
        );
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
                {#if flashcardOverview.nextDuePreview}
                    <button
                        type="button"
                        class="fc-preview-card"
                        on:click={(ev) => launchFlashcardReview(ev)}
                        title={isGlanceDefaultForZone($homeClickOpenMode)
                            ? ht("点击悬浮开刷（不离开主页）· ⌥+点击打开思源原生页签", "Click for floating review · Alt+Click for native tab")
                            : ht("点击打开思源原生页签 · ⌥+点击悬浮开刷", "Click for native tab · Alt+Click for floating review")}
                    >
                        <div class="fc-preview-top">
                            <span class="fc-preview-badge">🃏 {ht("下一张到期", "Up Next")}</span>
                            <span class="fc-preview-doc">{flashcardOverview.nextDuePreview.docTitle}</span>
                            <span class="fc-preview-cta">▶ {isGlanceDefaultForZone($homeClickOpenMode) ? ht("悬浮开刷", "Glance") : ht("页签开刷", "Study")}</span>
                        </div>
                        <p class="fc-preview-text">{flashcardOverview.nextDuePreview.text}</p>
                    </button>
                {:else}
                    <span>{ht(`有 ${flashcardOverview.totalDue} 张待复习闪卡位于默认复习流`, `${flashcardOverview.totalDue} due cards in default deck`)}</span>
                    <button type="button" class="kp-empty-cta" on:click={(ev) => launchFlashcardReview(ev)}>
                        ▶ {isGlanceDefaultForZone($homeClickOpenMode) ? ht("悬浮开始复习", "Start Review") : ht("打开复习页签", "Open Review Tab")}
                    </button>
                {/if}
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
            on:click={(ev) => launchFlashcardReview(ev, item)}
            title={isGlanceDefaultForZone($homeClickOpenMode)
                ? ht(`点击悬浮复习「${item.name}」· ⌥+点击打开原生页签`, `Study "${item.name}" in floating modal · Alt+Click native tab`)
                : ht(`点击打开原生复习页签「${item.name}」· ⌥+点击悬浮复习`, `Study "${item.name}" in native tab · Alt+Click floating modal`)}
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
                <span
                    class="rv-progress"
                    title={isGlanceDefaultForZone($homeClickOpenMode)
                        ? ht("单击悬浮精读标注（高亮/下划线/块上色/备注），⌥+点击打开页签；编辑、加书签标签或丢弃后自动移出本批", "Click to Glance & annotate (highlights, block colors, memos); Alt+Click to open tab")
                        : ht("单击打开页签，⌥+点击悬浮精读标注（高亮/下划线/块上色/备注）；加书签标签或丢弃后自动移出本批", "Click to open tab; Alt+Click to Glance & annotate")}
                >
                    {#if handledCount > 0}
                        {ht(`已整理 ${handledCount}/${batchInitialCount}`, `${handledCount}/${batchInitialCount} done`)}
                    {:else if isGlanceDefaultForZone($homeClickOpenMode)}
                        {ht("点击悬浮精读标注 · ⌥+点击开页签", "Click to Glance & annotate · Alt+Click tab")}
                    {:else}
                        {ht("点击打开页签 · ⌥+点击悬浮精读", "Click to open tab · Alt+Click Glance")}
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
                on:click={(ev) => handleRevisitRowClick(item, ev)}
                title={`${isGlanceDefaultForZone($homeClickOpenMode) ? ht("点击悬浮精读标注 · ⌥+点击打开页签", "Click to Glance & annotate · Alt+Click to open tab") : ht("点击打开页签 · ⌥+点击悬浮精读标注", "Click to open tab · Alt+Click to Glance & annotate")}\n${item.notebookName}${item.hpath}`}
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
                        {#if item.bookmark}
                            <span class="rv-inline-lbl">🔖 {item.bookmark}</span> ·
                        {/if}
                        {#if item.tags.length > 0}
                            <span class="rv-inline-lbl">#{item.tags[0]}{item.tags.length > 1 ? ` +${item.tags.length - 1}` : ""}</span> ·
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
                        on:click={(ev) => void openNativeCurateModal(item, ev)}
                        title={ht("添加思源原生书签 / 文档标签 / 追加今日日记引用", "Set native bookmark, tags, or link to daily note")}
                        aria-label={`书签或标签 ${item.title}`}
                    >
                        🔖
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

{#if curatingDoc}
    <HomeModalShell
        title={ht("渐进整理 · 原生书签与标签", "Progressive Summarize · Native Meta")}
        subtitle={curatingDoc.title}
        compact
        on:close={() => { if (!formSaving) curatingDoc = null; }}
    >
        <div class="rv-ps-tip">
            {isGlanceDefaultForZone($homeClickOpenMode)
                ? ht("💡 提示：直接单击笔记可悬浮打开，顺手用 ==标记== / 下划线 / 彩字 / 行内备注 / 块级上色 做渐进标注，所有原生标注将自动汇总到「摘录回味」。", "Tip: Click any note to Glance & annotate with marks, underlines, colors, memos, or block colors — all sync to Excerpts.")
                : ht("💡 提示：打开笔记（或 ⌥+点击悬浮打开）顺手用 ==标记== / 下划线 / 彩字 / 行内备注 / 块级上色 做渐进标注，所有原生标注将自动汇总到「摘录回味」。", "Tip: Open any note (or Alt+Click to Glance) and annotate with marks, underlines, colors, memos, or block colors — all sync to Excerpts.")}
        </div>

        <div class="index-home-field">
            <label class="index-home-label" for="rv-bm-input">
                🔖 {ht("思源原生书签（同步至书签面板与快速跳转）", "SiYuan Bookmark (syncs everywhere)")}
            </label>
            {#if workspaceBookmarks.length > 0}
                <div class="rv-label-pills">
                    {#each workspaceBookmarks as bm (bm.name)}
                        <button
                            type="button"
                            class="rv-label-pill"
                            class:active={formBookmark === bm.name}
                            on:click={() => { formBookmark = formBookmark === bm.name ? "" : bm.name; formError = ""; }}
                        >
                            🔖 {bm.name}
                        </button>
                    {/each}
                </div>
            {/if}
            <input
                id="rv-bm-input"
                type="text"
                class="index-glass-input"
                maxlength="32"
                placeholder={ht("选择上方已有书签，或输入新书签名（留空清除）…", "Pick or type a bookmark name…")}
                bind:value={formBookmark}
                on:keydown={(ev) => { if (ev.key === "Enter" && !ev.isComposing) { ev.preventDefault(); void submitNativeCurate(); } }}
            />
        </div>

        <div class="index-home-field">
            <label class="index-home-label" for="rv-tag-input">
                # {ht("思源原生文档标签（多选，同步至标签面板与快速跳转）", "SiYuan Document Tags (multi-select)")}
            </label>
            {#if formTags.length > 0}
                <div class="rv-selected-tags">
                    {#each formTags as t (t)}
                        <button
                            type="button"
                            class="rv-selected-tag"
                            on:click={() => toggleFormTag(t)}
                            title={ht("点击移除", "Click to remove")}
                        >
                            #{t} ×
                        </button>
                    {/each}
                </div>
            {/if}
            {#if workspaceTags.length > 0}
                <div class="rv-label-pills">
                    {#each workspaceTags as tg (tg.name)}
                        <button
                            type="button"
                            class="rv-label-pill"
                            class:active={formTags.includes(tg.name)}
                            on:click={() => toggleFormTag(tg.name)}
                        >
                            #{tg.name}
                        </button>
                    {/each}
                </div>
            {/if}
            <input
                id="rv-tag-input"
                type="text"
                class="index-glass-input"
                maxlength="64"
                placeholder={ht("输入新标签后回车添加（支持空格或逗号分隔多个）…", "Type tag(s) and press Enter…")}
                bind:value={formTagInput}
                on:keydown={(ev) => { if (ev.key === "Enter" && !ev.isComposing) { ev.preventDefault(); commitTagInput(); } }}
                on:blur={commitTagInput}
            />
        </div>

        <label class="rv-ref-check">
            <input type="checkbox" bind:checked={formAppendRef} />
            <span>🔗 {ht("顺手在今日日记追加一条本文双链引用", "Also append a block reference in today's daily note")}</span>
        </label>

        {#if formError}
            <div class="index-form-error">{formError}</div>
        {/if}

        <div class="index-home-modal-footer">
            <button
                type="button"
                class="index-pill-btn"
                on:click={switchModalToGlance}
                title={ht("在悬浮窗中打开原文，直接进行行内高亮、备注或块级上色", "Open in floating Glance to highlight & color blocks")}
            >
                ✨ {ht("悬浮精读标注", "Glance & Annotate")}
            </button>
            <div class="index-home-actions">
                <button type="button" class="index-pill-btn" on:click={() => { curatingDoc = null; }}>{ht("取消", "Cancel")}</button>
                <button type="button" class="index-pill-btn primary" disabled={formSaving} on:click={() => void submitNativeCurate()}>
                    {formSaving ? "…" : ht("保存整理", "Save")}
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

    .fc-preview-card {
        width: 100%;
        height: 100%;
        display: flex;
        flex-direction: column;
        justify-content: center;
        gap: 7px;
        padding: 10px 13px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        color: inherit;
        text-align: left;
        cursor: pointer;
        transition: border-color 0.14s ease, box-shadow 0.16s ease, transform 0.14s ease;
    }

    .fc-preview-card:hover {
        border-color: var(--deck-accent, var(--home-season-lake));
        box-shadow: var(--home-glass-specular), var(--home-glass-shadow-hover);
        transform: translateY(-1px);
    }

    .fc-preview-top {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
    }

    .fc-preview-badge {
        flex-shrink: 0;
        padding: 1px 6px;
        border-radius: 5px;
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--home-text-hero));
        font-size: 10px;
        font-weight: 700;
    }

    .fc-preview-doc {
        flex: 1;
        min-width: 0;
        font-size: 11px;
        color: var(--home-text-sub);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .fc-preview-cta {
        flex-shrink: 0;
        padding: 2px 8px;
        border-radius: 6px;
        background: var(--deck-accent, var(--home-season-lake));
        color: #FFFFFF;
        font-size: 10.5px;
        font-weight: 700;
    }

    .fc-preview-text {
        margin: 0;
        font-size: 12.5px;
        line-height: 1.5;
        color: var(--home-text-hero);
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        word-break: break-word;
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

    .rv-ps-tip {
        padding: 8px 10px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        font-size: 11.5px;
        line-height: 1.5;
        color: var(--home-text-sub);
    }

    .rv-selected-tags {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        margin-bottom: 6px;
    }

    .rv-selected-tag {
        height: 24px;
        padding: 0 8px;
        border-radius: 999px;
        border: 1px solid var(--home-season-lake);
        background: color-mix(in srgb, var(--home-season-lake) 16%, var(--home-glass-strong));
        color: var(--home-text-hero);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
    }

    .rv-label-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-bottom: 6px;
        max-height: 76px;
        overflow-y: auto;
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
