<script lang="ts">
    import { createEventDispatcher, onMount, tick } from "svelte";
    import { showMessage, type App } from "siyuan";
    import HomeModalShell from "../HomeModalShell.svelte";
    import { openJumpBlock } from "../home-actions";
    import { handleGlanceClick, openHomeGlance } from "../home-glance";
    import { quickAddDocToFlashcard } from "../home-flashcards";
    import { homeClickOpenMode, ht, isGlanceDefaultForZone, notifyHomeDataChanged, onHomeDataChanged } from "../home-ui";
    import {
        EXCERPT_STYLE_ORDER,
        homeWidgetPrefsStore,
        type ExcerptStyleKind
    } from "../home-widget-prefs";
    import {
        appendExcerptNoteToTodayDailyNote,
        fetchDocModStamp,
        fetchReviewExcerpts,
        type ExcerptItem,
        type ExcerptSegment
    } from "../home-knowledge";

    export let app: App;
    export let excludeDocId = "";

    const dispatch = createEventDispatcher<{
        cardAdded: void;
        openTab: "random";
    }>();

    type ExcerptFilter = "__all__" | ExcerptStyleKind;

    interface StyleMeta {
        icon: string;
        zh: string;
        en: string;
        sampleZh: string;
        sampleEn: string;
        group: "inline" | "block";
    }

    const STYLE_META: Record<ExcerptStyleKind, StyleMeta> = {
        mark: { icon: "✦", zh: "标记", en: "Highlight", sampleZh: "高亮重点", sampleEn: "Mark", group: "inline" },
        u: { icon: "U", zh: "下划线", en: "Underline", sampleZh: "关键句", sampleEn: "Underline", group: "inline" },
        text: { icon: "🎨", zh: "彩字", en: "Colored", sampleZh: "外观上色", sampleEn: "Color", group: "inline" },
        "inline-memo": { icon: "💬", zh: "备注", en: "Memo", sampleZh: "行内批注", sampleEn: "Memo", group: "inline" },
        code: { icon: "</>", zh: "行内代码", en: "Code", sampleZh: "git diff", sampleEn: "git diff", group: "inline" },
        kbd: { icon: "⌨", zh: "键盘", en: "Shortcut", sampleZh: "⌘K", sampleEn: "⌘K", group: "inline" },
        "block-color": { icon: "🖍", zh: "块上色", en: "Block Tint", sampleZh: "整块底色", sampleEn: "Tint", group: "block" },
        quote: { icon: "❞", zh: "引述", en: "Quote", sampleZh: "引述 / 提示块", sampleEn: "Quote", group: "block" }
    };

    const INLINE_STYLES = EXCERPT_STYLE_ORDER.filter(k => STYLE_META[k].group === "inline");
    const BLOCK_STYLES = EXCERPT_STYLE_ORDER.filter(k => STYLE_META[k].group === "block");

    let enabledStyles: ExcerptStyleKind[] = homeWidgetPrefsStore.getExcerpts().styles;
    let filter: ExcerptFilter = "__all__";
    let items: ExcerptItem[] = [];
    let styleCounts: Record<ExcerptStyleKind, number> = {
        mark: 0,
        u: 0,
        text: 0,
        "inline-memo": 0,
        code: 0,
        kbd: 0,
        "block-color": 0,
        quote: 0
    };
    let loading = true;
    let index = 0;

    // 单条精读微动作态
    let copiedKey = "";
    let copyTimer: ReturnType<typeof setTimeout> | null = null;
    let noting = false;
    let thoughtDraft = "";
    let savingThought = false;
    let thoughtInputEl: HTMLInputElement | null = null;
    let notedKeys = new Set<string>();
    let cardingKeys = new Set<string>();
    let cardedKeys = new Set<string>();

    // `+` 摘录来源配置弹窗
    let sourceModalOpen = false;
    let draftStyles: ExcerptStyleKind[] = [];

    $: singleSourceMode = enabledStyles.length <= 1;
    $: filteredItems = filter === "__all__" || singleSourceMode
        ? items
        : items.filter(it => it.matchedStyles.includes(filter));

    $: if (filter !== "__all__" && !enabledStyles.includes(filter)) {
        filter = "__all__";
        index = 0;
    }

    $: total = filteredItems.length;
    $: if (index >= total) index = Math.max(0, total - 1);
    $: currentItem = filteredItems[index] || null;

    function resetNoteComposer(): void {
        noting = false;
        thoughtDraft = "";
    }

    function selectFilter(next: ExcerptFilter): void {
        if (filter === next) return;
        filter = next;
        index = 0;
        resetNoteComposer();
    }

    function stepCard(delta: -1 | 1): void {
        if (total <= 1) return;
        index = (index + delta + total) % total;
        resetNoteComposer();
    }

    function buildSegmentInlineStyle(seg: ExcerptSegment): string {
        let s = "";
        if (seg.color) s += `color:${seg.color};`;
        if (seg.backgroundColor) s += `background-color:${seg.backgroundColor};`;
        return s;
    }

    function buildBlockTintStyle(it: ExcerptItem): string {
        let s = "";
        if (it.blockColor) s += `color:${it.blockColor};`;
        if (it.blockBg) s += `background-color:${it.blockBg};`;
        return s;
    }

    function openItem(it: ExcerptItem, ev: MouseEvent): void {
        handleGlanceClick(
            ev,
            () => {
                const beforePromise = fetchDocModStamp(it.rootId);
                openHomeGlance(
                    {
                        kind: "doc",
                        app,
                        blockId: it.blockId,
                        title: it.docTitle,
                        isDoc: it.blockId === it.rootId
                    },
                    () => {
                        void (async () => {
                            const before = await beforePromise;
                            await new Promise(resolve => setTimeout(resolve, 160));
                            const after = await fetchDocModStamp(it.rootId);
                            if (before && after && after !== before) {
                                notifyHomeDataChanged("doc");
                            }
                        })();
                    }
                );
            },
            () => openJumpBlock(app, { id: it.blockId, rootId: it.rootId })
        );
    }

    async function handleCopyFocus(it: ExcerptItem, ev: MouseEvent): Promise<void> {
        ev.stopPropagation();
        const text = it.focusText || it.text;
        if (!text) return;
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            showMessage(ht("复制失败，请检查剪贴板权限", "Copy failed"), 2200, "error");
            return;
        }
        copiedKey = it.key;
        if (copyTimer) clearTimeout(copyTimer);
        copyTimer = setTimeout(() => {
            copyTimer = null;
            copiedKey = "";
        }, 1400);
        const preview = text.length > 26 ? `${text.slice(0, 26)}…` : text;
        showMessage(
            it.hasInlineFocus
                ? ht(`已复制重点：${preview}`, `Copied focus: ${preview}`)
                : ht("已复制本段摘录", "Excerpt copied"),
            1600
        );
    }

    async function openNoteComposer(ev: MouseEvent): Promise<void> {
        ev.stopPropagation();
        noting = true;
        thoughtDraft = "";
        await tick();
        thoughtInputEl?.focus();
    }

    async function submitThought(): Promise<void> {
        if (!currentItem || savingThought) return;
        const clean = thoughtDraft.trim();
        if (!clean) return;
        savingThought = true;
        const target = currentItem;
        try {
            const ok = await appendExcerptNoteToTodayDailyNote(
                target.blockId,
                target.docTitle,
                target.focusText,
                clean
            );
            if (!ok) {
                showMessage(ht("写入今日日记失败，请确认已打开至少一个笔记本", "Failed to save to daily note"), 2600, "error");
                return;
            }
            notedKeys = new Set(notedKeys).add(target.key);
            resetNoteComposer();
            showMessage(ht("已连同原块引用写入今日日记", "Reflection saved to daily note"), 1800);
        } finally {
            savingThought = false;
        }
    }

    function handleThoughtKeyDown(ev: KeyboardEvent): void {
        if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            resetNoteComposer();
            return;
        }
        if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
            ev.preventDefault();
            void submitThought();
        }
    }

    async function handleQuickCard(it: ExcerptItem, ev: MouseEvent): Promise<void> {
        ev.stopPropagation();
        if (cardingKeys.has(it.key)) return;
        cardingKeys = new Set(cardingKeys).add(it.key);
        try {
            const ok = await quickAddDocToFlashcard(it.blockId, it.docTitle);
            if (ok) {
                cardedKeys = new Set(cardedKeys).add(it.key);
                dispatch("cardAdded");
                notifyHomeDataChanged("flashcard");
            }
        } finally {
            const next = new Set(cardingKeys);
            next.delete(it.key);
            cardingKeys = next;
        }
    }

    function removeEnabledStyle(kind: ExcerptStyleKind, ev: MouseEvent): void {
        ev.stopPropagation();
        if (enabledStyles.length <= 1) return;
        const next = enabledStyles.filter(k => k !== kind);
        homeWidgetPrefsStore.setExcerpts({ styles: next });
        enabledStyles = homeWidgetPrefsStore.getExcerpts().styles;
        if (filter === kind) filter = "__all__";
        index = 0;
        resetNoteComposer();
        void refresh();
    }

    function openSourceModal(): void {
        draftStyles = [...enabledStyles];
        sourceModalOpen = true;
    }

    function toggleDraftStyle(kind: ExcerptStyleKind): void {
        if (draftStyles.includes(kind)) {
            if (draftStyles.length <= 1) return;
            draftStyles = draftStyles.filter(k => k !== kind);
        } else {
            draftStyles = EXCERPT_STYLE_ORDER.filter(k => k === kind || draftStyles.includes(k));
        }
    }

    function saveSourceModal(): void {
        if (draftStyles.length === 0) return;
        const changed = draftStyles.join(",") !== enabledStyles.join(",");
        sourceModalOpen = false;
        if (!changed) return;
        homeWidgetPrefsStore.setExcerpts({ styles: draftStyles });
        enabledStyles = homeWidgetPrefsStore.getExcerpts().styles;
        if (filter !== "__all__" && !enabledStyles.includes(filter)) {
            filter = "__all__";
        }
        index = 0;
        resetNoteComposer();
        void refresh();
    }

    export async function refresh(): Promise<void> {
        loading = true;
        resetNoteComposer();
        try {
            const data = await fetchReviewExcerpts(excludeDocId, enabledStyles);
            items = data.items;
            styleCounts = data.styleCounts;
            index = 0;
        } finally {
            loading = false;
        }
    }

    onMount(() => {
        let active = true;
        void homeWidgetPrefsStore.init().then(() => {
            if (!active) return;
            enabledStyles = homeWidgetPrefsStore.getExcerpts().styles;
            void refresh();
        });
        const unsubPrefs = homeWidgetPrefsStore.subscribe(() => {
            const next = homeWidgetPrefsStore.getExcerpts().styles;
            if (next.join(",") !== enabledStyles.join(",")) {
                enabledStyles = next;
                void refresh();
            }
        });
        const unsubData = onHomeDataChanged((scope) => {
            if (scope === "doc") void refresh();
        });
        return () => {
            active = false;
            unsubPrefs();
            unsubData();
            if (copyTimer) clearTimeout(copyTimer);
        };
    });
</script>

<div class="ex-wrap">
    <div class="ex-toolbar">
        <div class="ex-filters" role="tablist">
            {#if !singleSourceMode}
                <button
                    type="button"
                    role="tab"
                    class="ex-pill"
                    class:active={filter === "__all__"}
                    aria-selected={filter === "__all__"}
                    on:click={() => selectFilter("__all__")}
                >
                    {ht("全部", "All")}
                </button>
            {/if}

            {#each enabledStyles as st (st)}
                {@const meta = STYLE_META[st]}
                {@const isActive = singleSourceMode || filter === st}
                <div class="ex-pill-group" class:active={isActive}>
                    <button
                        type="button"
                        role="tab"
                        class="ex-pill-main"
                        aria-selected={isActive}
                        on:click={() => { if (!singleSourceMode) selectFilter(st); }}
                    >
                        <span class="ex-pill-ico" class:is-u={st === "u"} class:is-code={st === "code"}>{meta.icon}</span>
                        <span>{ht(meta.zh, meta.en)}</span>
                        {#if styleCounts[st] > 0}
                            <span class="ex-pill-cnt">{styleCounts[st]}</span>
                        {/if}
                    </button>
                    {#if !singleSourceMode}
                        <button
                            type="button"
                            class="ex-pill-del"
                            on:click={(ev) => removeEnabledStyle(st, ev)}
                            title={ht(`移出「${meta.zh}」`, `Remove ${meta.en}`)}
                            aria-label={`移出 ${meta.zh}`}
                        >×</button>
                    {/if}
                </div>
            {/each}

            <button
                type="button"
                class="ex-add-btn"
                on:click={openSourceModal}
                title={ht("添加或管理摘录来源（标记 / 下划线 / 彩字 / 备注 / 行内代码 / 键盘 / 块上色 / 引述）", "Manage excerpt sources")}
                aria-label={ht("管理摘录来源", "Manage excerpt sources")}
            >+</button>
        </div>

        {#if total > 0}
            <div class="ex-pager">
                <button
                    type="button"
                    class="ex-page-btn"
                    disabled={total <= 1}
                    on:click={() => stepCard(-1)}
                    title={ht("上一条", "Previous")}
                    aria-label={ht("上一条", "Previous")}
                >‹</button>
                <span class="ex-page-ind">{index + 1}/{total}</span>
                <button
                    type="button"
                    class="ex-page-btn"
                    disabled={total <= 1}
                    on:click={() => stepCard(1)}
                    title={ht("下一条", "Next")}
                    aria-label={ht("下一条", "Next")}
                >›</button>
            </div>
        {/if}
    </div>

    <div class="ex-stage">
        {#if loading && items.length === 0}
            <div class="ex-skeleton" aria-hidden="true">
                <span class="ex-sk-line w1"></span>
                <span class="ex-sk-line w2"></span>
                <span class="ex-sk-line w3"></span>
            </div>
        {:else if !currentItem}
            <div class="ex-empty">
                <span>
                    {#if filter !== "__all__"}
                        {ht(`当前来源「${STYLE_META[filter].zh}」暂无摘录`, `No excerpts found for "${STYLE_META[filter].en}"`)}
                    {:else}
                        {ht(
                            `已选来源（${enabledStyles.map(k => STYLE_META[k].zh).join(" / ")}）暂无摘录，可点「+」勾选其他格式或去旧记重温划重点`,
                            `No excerpts yet for selected source(s) — click "+" to add formats or highlight in Revisit`
                        )}
                    {/if}
                </span>
                <div class="ex-empty-actions">
                    <button type="button" class="ex-empty-cta is-primary" on:click={openSourceModal}>
                        + {ht("添加来源", "Add Sources")}
                    </button>
                    <button type="button" class="ex-empty-cta" on:click={() => dispatch("openTab", "random")}>
                        🎲 {ht("去旧记重温标注", "Highlight in Revisit")}
                    </button>
                </div>
            </div>
        {:else}
            <article class="ex-reader-card">
                <button
                    type="button"
                    class="ex-reader-body"
                    on:click={(ev) => openItem(currentItem, ev)}
                    title={`${isGlanceDefaultForZone($homeClickOpenMode) ? ht("点击悬浮定位原块 · ⌥+点击打开页签", "Click to Glance block · Alt+Click to open tab") : ht("点击页签定位原块 · ⌥+点击悬浮预览", "Click to open block tab · Alt+Click to Glance")}\n${currentItem.notebookName}${currentItem.hpath}`}
                >
                    <p
                        class="ex-quote"
                        class:has-block-tint={Boolean(currentItem.blockBg || currentItem.blockColor)}
                        style={buildBlockTintStyle(currentItem) || undefined}
                    >
                        {#each currentItem.segments as seg, segIdx (segIdx)}
                            {#if seg.isMemoNote}
                                <span class="ex-memo-chip" title={seg.text}>💬 {seg.text}</span>
                            {:else}
                                <span
                                    class="ex-seg"
                                    class:ex-seg-mark={seg.mark}
                                    class:ex-seg-u={seg.underline}
                                    class:ex-seg-strong={seg.strong}
                                    class:ex-seg-em={seg.em}
                                    class:ex-seg-s={seg.strike}
                                    class:ex-seg-code={seg.code}
                                    class:ex-seg-kbd={seg.kbd}
                                    class:ex-seg-bg={Boolean(seg.backgroundColor)}
                                    class:ex-seg-memo={Boolean(seg.memo)}
                                    style={buildSegmentInlineStyle(seg) || undefined}
                                    title={seg.memo && seg.memo.trim() ? seg.memo : undefined}
                                >{seg.text}</span>
                            {/if}
                        {/each}
                    </p>
                </button>

                {#if noting}
                    <div class="ex-note-bar">
                        <input
                            bind:this={thoughtInputEl}
                            type="text"
                            class="ex-note-input"
                            bind:value={thoughtDraft}
                            disabled={savingThought}
                            placeholder={ht("写一句此刻感悟，回车连同原块引用存入今日日记…", "Write a reflection — Enter saves with block ref to daily note…")}
                            on:keydown={handleThoughtKeyDown}
                        />
                        <button
                            type="button"
                            class="ex-note-submit"
                            disabled={savingThought || !thoughtDraft.trim()}
                            on:click={() => void submitThought()}
                        >
                            {savingThought ? "…" : ht("写入", "Save")}
                        </button>
                        <button
                            type="button"
                            class="ex-note-cancel"
                            disabled={savingThought}
                            on:click={resetNoteComposer}
                            title={ht("取消 (Esc)", "Cancel (Esc)")}
                        >×</button>
                    </div>
                {:else}
                    <footer class="ex-reader-foot">
                        <button
                            type="button"
                            class="ex-meta-btn"
                            on:click={(ev) => openItem(currentItem, ev)}
                            title={`${currentItem.notebookName}${currentItem.hpath}`}
                        >
                            <span class="ex-kind-tag">
                                {#each currentItem.matchedStyles as st, sIdx (st)}
                                    {#if sIdx > 0}<span class="ex-kind-sep">·</span>{/if}
                                    <span class:is-u={st === "u"} class:is-code={st === "code"}>{STYLE_META[st].icon}</span>
                                    {#if currentItem.matchedStyles.length === 1}
                                        {ht(STYLE_META[st].zh, STYLE_META[st].en)}
                                    {/if}
                                {/each}
                            </span>
                            <span class="ex-source">{currentItem.docTitle}</span>
                            {#if currentItem.notebookName}
                                <span class="ex-nb">· {currentItem.notebookName}</span>
                            {/if}
                        </button>

                        <div class="ex-micro-actions">
                            <button
                                type="button"
                                class="ex-act-btn"
                                class:is-done={copiedKey === currentItem.key}
                                on:click={(ev) => void handleCopyFocus(currentItem, ev)}
                                title={currentItem.hasInlineFocus
                                    ? ht(`复制重点片段：「${currentItem.focusText}」`, `Copy focus: "${currentItem.focusText}"`)
                                    : ht("复制本段摘录全文", "Copy excerpt")}
                            >
                                {#if copiedKey === currentItem.key}
                                    ✓ {ht("已复制", "Copied")}
                                {:else}
                                    📋 {currentItem.hasInlineFocus ? ht("复制重点", "Copy") : ht("复制", "Copy")}
                                {/if}
                            </button>

                            <button
                                type="button"
                                class="ex-act-btn"
                                class:is-done={notedKeys.has(currentItem.key)}
                                on:click={(ev) => void openNoteComposer(ev)}
                                title={ht("顺手写一句此刻感悟，连同本块引用存入今日日记", "Write a quick reflection linked to today's daily note")}
                            >
                                {notedKeys.has(currentItem.key) ? ht("✓ 已记感悟", "✓ Noted") : ht("✍️ 记感悟", "✍️ Reflect")}
                            </button>

                            <button
                                type="button"
                                class="ex-act-btn"
                                class:is-done={cardedKeys.has(currentItem.key)}
                                disabled={cardingKeys.has(currentItem.key)}
                                on:click={(ev) => void handleQuickCard(currentItem, ev)}
                                title={ht("一键加入思源闪卡复习流", "Add to SiYuan Flashcards")}
                            >
                                {cardedKeys.has(currentItem.key) ? ht("✓ 已制卡", "✓ Carded") : ht("🃏 制卡", "🃏 Card")}
                            </button>
                        </div>
                    </footer>
                {/if}
            </article>
        {/if}
    </div>
</div>

{#if sourceModalOpen}
    <HomeModalShell
        title={ht("管理摘录来源", "Excerpt Sources")}
        subtitle={ht("仅按需查询已勾选的思源原生格式，不重复抓取书签与标签", "Only selected native formats are queried — fast & focused")}
        compact
        on:close={() => { sourceModalOpen = false; }}
    >
        <div class="src-section">
            <span class="src-section-lbl">{ht("行内格式", "Inline Formats")}</span>
            <div class="src-grid">
                {#each INLINE_STYLES as st (st)}
                    {@const meta = STYLE_META[st]}
                    {@const checked = draftStyles.includes(st)}
                    {@const isOnly = checked && draftStyles.length <= 1}
                    <button
                        type="button"
                        class="src-option"
                        class:active={checked}
                        disabled={isOnly}
                        on:click={() => toggleDraftStyle(st)}
                        title={isOnly ? ht("至少保留 1 个摘录来源", "Keep at least 1 source") : undefined}
                    >
                        <span class="src-opt-top">
                            <span class="src-opt-name">
                                <span class="src-opt-ico" class:is-u={st === "u"} class:is-code={st === "code"}>{meta.icon}</span>
                                {ht(meta.zh, meta.en)}
                            </span>
                            <span class="src-check">{checked ? "✓" : ""}</span>
                        </span>
                        <span class="src-sample">
                            {#if st === "mark"}
                                <span class="ex-seg-mark">{ht(meta.sampleZh, meta.sampleEn)}</span>
                            {:else if st === "u"}
                                <span class="ex-seg-u">{ht(meta.sampleZh, meta.sampleEn)}</span>
                            {:else if st === "text"}
                                <span class="src-sample-color">{ht(meta.sampleZh, meta.sampleEn)}</span>
                            {:else if st === "inline-memo"}
                                <span class="ex-seg-memo">{ht(meta.sampleZh, meta.sampleEn)}</span>
                            {:else if st === "code"}
                                <span class="ex-seg-code">{meta.sampleEn}</span>
                            {:else if st === "kbd"}
                                <span class="ex-seg-kbd">{meta.sampleEn}</span>
                            {/if}
                        </span>
                    </button>
                {/each}
            </div>
        </div>

        <div class="src-section">
            <span class="src-section-lbl">{ht("块级标注", "Block Formats")}</span>
            <div class="src-grid">
                {#each BLOCK_STYLES as st (st)}
                    {@const meta = STYLE_META[st]}
                    {@const checked = draftStyles.includes(st)}
                    {@const isOnly = checked && draftStyles.length <= 1}
                    <button
                        type="button"
                        class="src-option"
                        class:active={checked}
                        disabled={isOnly}
                        on:click={() => toggleDraftStyle(st)}
                        title={isOnly ? ht("至少保留 1 个摘录来源", "Keep at least 1 source") : undefined}
                    >
                        <span class="src-opt-top">
                            <span class="src-opt-name">
                                <span class="src-opt-ico">{meta.icon}</span>
                                {ht(meta.zh, meta.en)}
                            </span>
                            <span class="src-check">{checked ? "✓" : ""}</span>
                        </span>
                        <span class="src-sample src-sample-muted">{ht(meta.sampleZh, meta.sampleEn)}</span>
                    </button>
                {/each}
            </div>
        </div>

        <div class="index-home-modal-footer">
            <span class="src-footer-count">
                {ht(`已选 ${draftStyles.length} 项（至少保留 1 项）`, `${draftStyles.length} selected (min 1)`)}
            </span>
            <div class="index-home-actions">
                <button type="button" class="index-pill-btn" on:click={() => { sourceModalOpen = false; }}>
                    {ht("取消", "Cancel")}
                </button>
                <button type="button" class="index-pill-btn primary" disabled={draftStyles.length === 0} on:click={saveSourceModal}>
                    {ht("确定", "Apply")}
                </button>
            </div>
        </div>
    </HomeModalShell>
{/if}

<style>
    .ex-wrap {
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 0;
    }

    .ex-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        height: 28px;
        min-width: 0;
    }

    .ex-filters {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 5px;
        overflow-x: auto;
        scrollbar-width: none;
    }

    .ex-filters::-webkit-scrollbar {
        display: none;
    }

    .ex-pill,
    .ex-pill-group {
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        height: 23px;
        border-radius: 6px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11px;
        font-weight: 600;
        white-space: nowrap;
        transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
    }

    .ex-pill {
        padding: 0 8px;
        cursor: pointer;
    }

    .ex-pill-main {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 100%;
        padding: 0 8px;
        border: none;
        background: transparent;
        color: inherit;
        font: inherit;
        cursor: pointer;
    }

    .ex-pill-del {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 16px;
        height: 16px;
        margin-right: 3px;
        margin-left: -3px;
        padding: 0;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: inherit;
        font-size: 12px;
        line-height: 1;
        opacity: 0.45;
        cursor: pointer;
        transition: opacity 0.12s ease, background 0.12s ease;
    }

    .ex-pill-group:hover .ex-pill-del {
        opacity: 0.85;
    }

    .ex-pill-del:hover {
        opacity: 1;
        background: rgba(15, 36, 59, 0.08);
    }

    .ex-pill:hover,
    .ex-pill-group:hover {
        border-color: var(--deck-border-tint, var(--home-glass-border-strong));
        color: var(--home-text-hero);
    }

    .ex-pill.active,
    .ex-pill-group.active {
        border-color: var(--deck-accent, var(--home-season-lake));
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--home-text-hero));
    }

    .ex-pill-cnt {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        opacity: 0.78;
    }

    .ex-add-btn {
        flex-shrink: 0;
        width: 23px;
        height: 23px;
        padding: 0;
        border-radius: 6px;
        border: 1px dashed var(--home-glass-border-strong);
        background: transparent;
        color: var(--home-text-sub);
        font-size: 13px;
        font-weight: 600;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: border-color 0.14s ease, color 0.14s ease, background 0.14s ease;
    }

    .ex-add-btn:hover {
        border-color: var(--deck-accent, var(--home-season-lake));
        color: var(--deck-chip-text, var(--home-text-hero));
        background: var(--deck-chip-bg, var(--home-glass-soft));
    }

    .ex-pager {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        flex-shrink: 0;
    }

    .ex-page-btn {
        width: 22px;
        height: 22px;
        padding: 0;
        border-radius: 6px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-hero);
        font-size: 13px;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
    }

    .ex-page-btn:disabled {
        opacity: 0.36;
        cursor: default;
    }

    .ex-page-ind {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        color: var(--home-text-sub);
        min-width: 26px;
        text-align: center;
    }

    .ex-stage {
        height: 113px;
        display: flex;
        flex-direction: column;
        min-width: 0;
    }

    /* ─── Readwise 单条宽幅精读摘录卡 ─── */
    .ex-reader-card {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 6px;
        padding: 9px 12px 8px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        transition: border-color 0.14s ease, box-shadow 0.16s ease;
    }

    .ex-reader-card:hover {
        border-color: var(--deck-border-tint, var(--home-glass-border-strong));
        box-shadow: var(--home-glass-specular), var(--home-glass-shadow-hover);
    }

    .ex-reader-body {
        flex: 1;
        min-height: 0;
        width: 100%;
        padding: 0 0 0 10px;
        border: none;
        border-left: 2.5px solid var(--deck-accent, var(--home-season-lake));
        background: transparent;
        color: inherit;
        text-align: left;
        display: flex;
        align-items: center;
        cursor: pointer;
    }

    .ex-quote {
        margin: 0;
        width: 100%;
        font-size: 12.5px;
        line-height: 1.56;
        color: var(--home-text-hero);
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
        word-break: break-word;
    }

    .ex-quote.has-block-tint {
        padding: 3px 7px;
        border-radius: 6px;
    }

    .ex-reader-foot {
        height: 24px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-width: 0;
        padding-top: 4px;
        border-top: 1px solid var(--home-glass-divider);
    }

    .ex-meta-btn {
        flex: 1;
        min-width: 0;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 0;
        border: none;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 11px;
        cursor: pointer;
        text-align: left;
    }

    .ex-meta-btn:hover .ex-source {
        color: var(--home-text-hero);
    }

    .ex-kind-tag {
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 1px 6px;
        border-radius: 5px;
        font-size: 10px;
        font-weight: 700;
        background: var(--deck-chip-bg, var(--home-glass-soft));
        color: var(--deck-chip-text, var(--home-text-sub));
    }

    .ex-source {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: 600;
        color: var(--home-text-sub);
        transition: color 0.12s ease;
    }

    .ex-nb {
        flex-shrink: 0;
        font-size: 10.5px;
        opacity: 0.72;
        white-space: nowrap;
    }

    .ex-micro-actions {
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        gap: 4px;
    }

    .ex-act-btn {
        height: 21px;
        padding: 0 7px;
        border-radius: 5px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 10.5px;
        font-weight: 600;
        white-space: nowrap;
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
    }

    .ex-act-btn:hover:not(:disabled) {
        border-color: var(--deck-accent, var(--home-season-lake));
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--home-text-hero));
    }

    .ex-act-btn.is-done {
        border-color: rgba(5, 150, 105, 0.35);
        background: rgba(5, 150, 105, 0.12);
        color: var(--index-status-success);
    }

    /* ─── 原地写感悟输入条 ─── */
    .ex-note-bar {
        height: 26px;
        display: flex;
        align-items: center;
        gap: 5px;
        padding-top: 3px;
        border-top: 1px solid var(--home-glass-divider);
    }

    .ex-note-input {
        flex: 1;
        min-width: 0;
        height: 24px;
        padding: 0 8px;
        border-radius: 6px;
        border: 1px solid var(--deck-accent, var(--home-season-lake));
        background: var(--home-search-focus-bg, var(--home-glass-soft));
        color: var(--home-text-hero);
        font-size: 11.5px;
        outline: none;
        box-sizing: border-box;
    }

    .ex-note-submit {
        height: 24px;
        padding: 0 9px;
        border-radius: 6px;
        border: 1px solid var(--deck-accent, var(--home-season-lake));
        background: var(--deck-accent, var(--home-season-lake));
        color: #fff;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
        flex-shrink: 0;
    }

    .ex-note-submit:disabled {
        opacity: 0.42;
        cursor: default;
    }

    .ex-note-cancel {
        width: 22px;
        height: 24px;
        padding: 0;
        border-radius: 6px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 13px;
        cursor: pointer;
        flex-shrink: 0;
    }

    /* ─── 富文本行内样式原生还原 ─── */
    .ex-pill-ico.is-u,
    .ex-kind-tag .is-u,
    .src-opt-ico.is-u {
        text-decoration: underline;
        text-underline-offset: 2px;
        font-weight: 700;
    }

    .ex-pill-ico.is-code,
    .ex-kind-tag .is-code,
    .src-opt-ico.is-code {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        font-weight: 700;
    }

    .ex-kind-sep {
        opacity: 0.48;
    }

    .ex-seg-mark {
        background-color: var(--b3-protyle-inline-mark-background, rgba(250, 204, 21, 0.34));
        color: var(--b3-protyle-inline-mark-color, inherit);
        padding: 0 2px;
        border-radius: 3px;
        box-decoration-break: clone;
        -webkit-box-decoration-break: clone;
    }

    .ex-seg-u {
        border-bottom: 1.5px solid currentColor;
        color: var(--b3-protyle-inline-u-color, inherit);
        padding-bottom: 0.5px;
    }

    .ex-seg-strong {
        font-weight: 700;
    }

    .ex-seg-em {
        font-style: italic;
    }

    .ex-seg-s {
        text-decoration: line-through;
        opacity: 0.68;
    }

    .ex-seg-code {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        padding: 0.5px 4px;
        border-radius: 4px;
        border: 1px solid var(--home-glass-divider);
        background: var(--home-glass-soft);
        box-decoration-break: clone;
        -webkit-box-decoration-break: clone;
    }

    .ex-seg-kbd {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        font-weight: 600;
        padding: 0 5px;
        margin: 0 1px;
        border-radius: 4px;
        border: 1px solid var(--home-glass-border-strong);
        border-bottom-width: 2px;
        background: var(--home-glass-soft);
        color: var(--home-text-hero);
        box-decoration-break: clone;
        -webkit-box-decoration-break: clone;
    }

    .ex-seg-bg {
        padding: 0 3px;
        border-radius: 3px;
        box-decoration-break: clone;
        -webkit-box-decoration-break: clone;
    }

    .ex-seg-memo {
        background-color: var(--b3-card-info-background, rgba(59, 130, 246, 0.14));
        border-bottom: 1.5px solid var(--b3-card-info-color, var(--home-season-lake));
        padding: 0 2px;
        border-radius: 3px 3px 0 0;
        box-decoration-break: clone;
        -webkit-box-decoration-break: clone;
    }

    .ex-memo-chip {
        display: inline;
        margin: 0 2px 0 3px;
        padding: 0 4px;
        border-radius: 4px;
        font-size: 11px;
        background-color: var(--b3-card-info-background, rgba(59, 130, 246, 0.14));
        color: var(--b3-card-info-color, var(--home-season-lake));
        box-decoration-break: clone;
        -webkit-box-decoration-break: clone;
    }

    /* ─── 空态与骨架 ─── */
    .ex-empty {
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

    .ex-empty-actions {
        display: inline-flex;
        align-items: center;
        gap: 7px;
    }

    .ex-empty-cta {
        height: 26px;
        padding: 0 11px;
        border-radius: 7px;
        border: 1px solid var(--deck-border-tint, var(--home-glass-border-strong));
        background: var(--home-glass-strong);
        color: var(--deck-chip-text, var(--home-text-hero));
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
    }

    .ex-empty-cta.is-primary {
        border-color: var(--deck-accent, var(--home-season-lake));
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
    }

    .ex-empty-cta:hover {
        border-color: var(--deck-accent, var(--home-season-lake));
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
    }

    .ex-skeleton {
        flex: 1;
        display: flex;
        flex-direction: column;
        justify-content: center;
        gap: 9px;
        padding: 12px 14px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-divider);
        background: var(--home-glass-soft);
    }

    .ex-sk-line {
        height: 12px;
        border-radius: 4px;
        background: var(--home-glass-divider);
    }

    .ex-sk-line.w1 { width: 92%; }
    .ex-sk-line.w2 { width: 78%; }
    .ex-sk-line.w3 { width: 46%; }

    /* ─── `+` 摘录来源选择弹窗 ─── */
    .src-section {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }

    .src-section-lbl {
        font-size: 11px;
        font-weight: 700;
        color: var(--home-text-sub);
    }

    .src-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 7px;
    }

    .src-option {
        display: flex;
        flex-direction: column;
        gap: 5px;
        padding: 8px 10px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-hero);
        text-align: left;
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease;
    }

    .src-option:hover:not(:disabled) {
        border-color: var(--home-glass-border-strong);
        background: var(--home-glass-strong);
    }

    .src-option.active {
        border-color: var(--index-accent-primary);
        background: rgba(56, 132, 244, 0.08);
    }

    .src-option:disabled {
        cursor: default;
        opacity: 0.82;
    }

    .src-opt-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
    }

    .src-opt-name {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 12px;
        font-weight: 700;
    }

    .src-check {
        width: 16px;
        height: 16px;
        border-radius: 5px;
        border: 1px solid var(--home-glass-border-strong);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 11px;
        font-weight: 700;
        color: #fff;
        background: transparent;
    }

    .src-option.active .src-check {
        border-color: var(--index-accent-primary);
        background: var(--index-accent-primary);
    }

    .src-sample {
        font-size: 11px;
        color: var(--home-text-sub);
    }

    .src-sample-color {
        color: #C2410C;
        background: rgba(251, 146, 60, 0.16);
        padding: 0 4px;
        border-radius: 3px;
        font-weight: 600;
    }

    .src-sample-muted {
        opacity: 0.8;
    }

    .src-footer-count {
        font-size: 11px;
        color: var(--home-text-sub);
    }

    @container (max-width: 480px) {
        .ex-nb {
            display: none;
        }
    }
</style>
