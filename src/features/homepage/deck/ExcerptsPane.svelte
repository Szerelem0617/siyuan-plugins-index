<script lang="ts">
    import { createEventDispatcher, onMount, tick } from "svelte";
    import { showMessage, type App } from "siyuan";
    import { openJumpBlock } from "../home-actions";
    import { glanceDocTrackEdit, handleGlanceClick } from "../home-glance";
    import { quickAddDocToFlashcard } from "../home-flashcards";
    import { clickOpenHint, homeClickOpenMode, ht, notifyHomeDataChanged, onHomeDataChanged } from "../home-ui";
    import { homeWidgetPrefsStore, type ExcerptStyleKind } from "../home-widget-prefs";
    import {
        appendExcerptNoteToTodayDailyNote,
        fetchReviewExcerpts,
        type ExcerptItem,
        type ExcerptSegment
    } from "../home-knowledge";
    import ExcerptsSourceModal from "./ExcerptsSourceModal.svelte";

    export let app: App;
    export let excludeDocId = "";

    const dispatch = createEventDispatcher<{
        cardAdded: void;
        openTab: "random";
    }>();

    type ExcerptFilter = "__all__" | ExcerptStyleKind;

    const STYLE_META: Record<ExcerptStyleKind, {
        icon: string; zh: string; en: string; sampleZh: string; sampleEn: string; group: "inline" | "block";
    }> = {
        mark: { icon: "✦", zh: "标记", en: "Highlight", sampleZh: "高亮重点", sampleEn: "Mark", group: "inline" },
        u: { icon: "U", zh: "下划线", en: "Underline", sampleZh: "关键句", sampleEn: "Underline", group: "inline" },
        text: { icon: "🎨", zh: "彩字", en: "Colored", sampleZh: "外观上色", sampleEn: "Color", group: "inline" },
        "inline-memo": { icon: "💬", zh: "备注", en: "Memo", sampleZh: "行内批注", sampleEn: "Memo", group: "inline" },
        code: { icon: "</>", zh: "行内代码", en: "Code", sampleZh: "git diff", sampleEn: "git diff", group: "inline" },
        kbd: { icon: "⌨", zh: "键盘", en: "Shortcut", sampleZh: "⌘K", sampleEn: "⌘K", group: "inline" },
        "block-color": { icon: "🖍", zh: "块上色", en: "Block Tint", sampleZh: "整块底色", sampleEn: "Tint", group: "block" },
        quote: { icon: "❞", zh: "引述", en: "Quote", sampleZh: "引述 / 提示块", sampleEn: "Quote", group: "block" }
    };

    let enabledStyles: ExcerptStyleKind[] = homeWidgetPrefsStore.getExcerpts().styles;
    let filter: ExcerptFilter = "__all__";
    let items: ExcerptItem[] = [];
    let styleCounts: Record<ExcerptStyleKind, number> = {
        mark: 0, u: 0, text: 0, "inline-memo": 0, code: 0, kbd: 0, "block-color": 0, quote: 0
    };
    let loading = true;
    let index = 0;
    let copiedKey = "";
    let copyTimer: ReturnType<typeof setTimeout> | null = null;
    let noting = false;
    let thoughtDraft = "";
    let savingThought = false;
    let thoughtInputEl: HTMLInputElement | null = null;
    let notedKeys = new Set<string>();
    let cardingKeys = new Set<string>();
    let cardedKeys = new Set<string>();
    let sourceModalOpen = false;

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
    $: openHint = clickOpenHint($homeClickOpenMode, "other", "点击悬浮定位原块", "点击页签定位原块", "Click to Glance block", "Click to open block tab");

    const resetNote = () => { noting = false; thoughtDraft = ""; };

    function selectFilter(next: ExcerptFilter): void {
        if (filter === next) return;
        filter = next;
        index = 0;
        resetNote();
    }

    function stepCard(delta: -1 | 1): void {
        if (total <= 1) return;
        index = (index + delta + total) % total;
        resetNote();
    }

    const segStyle = (seg: ExcerptSegment) =>
        `${seg.color ? `color:${seg.color};` : ""}${seg.backgroundColor ? `background-color:${seg.backgroundColor};` : ""}` || undefined;
    const blockTintStyle = (it: ExcerptItem) =>
        `${it.blockColor ? `color:${it.blockColor};` : ""}${it.blockBg ? `background-color:${it.blockBg};` : ""}` || undefined;

    function openItem(it: ExcerptItem, ev: MouseEvent): void {
        handleGlanceClick(
            ev,
            () => glanceDocTrackEdit(app, it.blockId, it.rootId, it.docTitle),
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
        copyTimer = setTimeout(() => { copyTimer = null; copiedKey = ""; }, 1400);
        const preview = text.length > 26 ? `${text.slice(0, 26)}…` : text;
        showMessage(it.hasInlineFocus ? ht(`已复制重点：${preview}`, `Copied focus: ${preview}`) : ht("已复制本段摘录", "Excerpt copied"), 1600);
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
            const ok = await appendExcerptNoteToTodayDailyNote(target.blockId, target.docTitle, target.focusText, clean);
            if (!ok) {
                showMessage(ht("写入今日日记失败，请确认已打开至少一个笔记本", "Failed to save to daily note"), 2600, "error");
                return;
            }
            notedKeys = new Set(notedKeys).add(target.key);
            resetNote();
            showMessage(ht("已连同原块引用写入今日日记", "Reflection saved to daily note"), 1800);
        } finally {
            savingThought = false;
        }
    }

    function handleThoughtKeyDown(ev: KeyboardEvent): void {
        if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); resetNote(); }
        else if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); void submitThought(); }
    }

    async function handleQuickCard(it: ExcerptItem, ev: MouseEvent): Promise<void> {
        ev.stopPropagation();
        if (cardingKeys.has(it.key)) return;
        cardingKeys = new Set(cardingKeys).add(it.key);
        try {
            if (await quickAddDocToFlashcard(it.blockId, it.docTitle)) {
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
        homeWidgetPrefsStore.setExcerpts({ styles: enabledStyles.filter(k => k !== kind) });
        enabledStyles = homeWidgetPrefsStore.getExcerpts().styles;
        if (filter === kind) filter = "__all__";
        index = 0;
        resetNote();
        void refresh();
    }

    function applySources(nextList: ExcerptStyleKind[]): void {
        sourceModalOpen = false;
        if (nextList.join(",") === enabledStyles.join(",")) return;
        homeWidgetPrefsStore.setExcerpts({ styles: nextList });
        enabledStyles = homeWidgetPrefsStore.getExcerpts().styles;
        if (filter !== "__all__" && !enabledStyles.includes(filter)) filter = "__all__";
        index = 0;
        resetNote();
        void refresh();
    }

    export async function refresh(): Promise<void> {
        loading = true;
        resetNote();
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
        return () => { active = false; unsubPrefs(); unsubData(); if (copyTimer) clearTimeout(copyTimer); };
    });
</script>

<div class="ex-wrap">
    <div class="ex-toolbar">
        <div class="ex-filters" role="tablist">
            {#if !singleSourceMode}
                <button type="button" role="tab" class="ix-chip-btn" class:active={filter === "__all__"} aria-selected={filter === "__all__"} on:click={() => selectFilter("__all__")}>
                    {ht("全部", "All")}
                </button>
            {/if}

            {#each enabledStyles as st (st)}
                {@const meta = STYLE_META[st]}
                {@const isActive = singleSourceMode || filter === st}
                <div class="ex-pill-group" class:active={isActive} class:is-single={singleSourceMode}>
                    <button type="button" role="tab" class="ex-pill-main" aria-selected={isActive} on:click={() => { if (!singleSourceMode) selectFilter(st); }}>
                        <span class:is-u={st === "u"} class:is-code={st === "code"}>{meta.icon}</span>
                        <span>{ht(meta.zh, meta.en)}</span>
                        {#if styleCounts[st] > 0}
                            <span class="ex-pill-cnt ix-mono">{styleCounts[st]}</span>
                        {/if}
                    </button>
                    {#if !singleSourceMode}
                        <button type="button" class="ex-pill-del" on:click={(ev) => removeEnabledStyle(st, ev)} title={ht(`移出「${meta.zh}」`, `Remove ${meta.en}`)} aria-label={`移出 ${meta.zh}`}>×</button>
                    {/if}
                </div>
            {/each}

            <button type="button" class="ex-add-btn" on:click={() => { sourceModalOpen = true; }} title={ht("添加或管理摘录来源", "Manage excerpt sources")} aria-label={ht("管理摘录来源", "Manage excerpt sources")}>+</button>
        </div>

        {#if total > 0}
            <div class="ix-pager">
                <button type="button" class="ix-page-btn" disabled={total <= 1} on:click={() => stepCard(-1)} aria-label={ht("上一条", "Previous")}>‹</button>
                <span class="ix-page-ind">{index + 1}/{total}</span>
                <button type="button" class="ix-page-btn" disabled={total <= 1} on:click={() => stepCard(1)} aria-label={ht("下一条", "Next")}>›</button>
            </div>
        {/if}
    </div>

    <div class="ex-stage">
        {#if loading && items.length === 0}
            <div class="ex-skeleton" aria-hidden="true">
                <span class="ex-sk w1"></span><span class="ex-sk w2"></span><span class="ex-sk w3"></span>
            </div>
        {:else if !currentItem}
            <div class="ex-empty">
                <span>
                    {filter !== "__all__"
                        ? ht(`当前来源「${STYLE_META[filter].zh}」暂无摘录`, `No excerpts found for "${STYLE_META[filter].en}"`)
                        : ht(`已选来源（${enabledStyles.map(k => STYLE_META[k].zh).join(" / ")}）暂无摘录，点「+」添加格式或去旧记重温划重点`, "No excerpts yet — click '+' to add formats or highlight in Revisit")}
                </span>
                <div class="ex-empty-actions">
                    <button type="button" class="ix-chip-btn active" on:click={() => { sourceModalOpen = true; }}>+ {ht("添加来源", "Add Sources")}</button>
                    <button type="button" class="ix-chip-btn" on:click={() => dispatch("openTab", "random")}>🎲 {ht("去旧记重温标注", "Highlight in Revisit")}</button>
                </div>
            </div>
        {:else}
            <article class="ex-reader-card">
                <button type="button" class="ex-reader-body" on:click={(ev) => openItem(currentItem, ev)} title={`${openHint}\n${currentItem.notebookName}${currentItem.hpath}`}>
                    <p class="ex-quote" class:has-block-tint={Boolean(currentItem.blockBg || currentItem.blockColor)} style={blockTintStyle(currentItem)}>
                        {#each currentItem.segments as seg, segIdx (segIdx)}
                            {#if seg.isMemoNote}
                                <span class="ex-memo-chip" title={seg.text}>💬 {seg.text}</span>
                            {:else}
                                <span
                                    class:ex-seg-mark={seg.mark}
                                    class:ex-seg-u={seg.underline}
                                    class:ex-seg-strong={seg.strong}
                                    class:ex-seg-em={seg.em}
                                    class:ex-seg-s={seg.strike}
                                    class:ex-seg-code={seg.code}
                                    class:ex-seg-kbd={seg.kbd}
                                    class:ex-seg-bg={Boolean(seg.backgroundColor)}
                                    class:ex-seg-memo={Boolean(seg.memo)}
                                    style={segStyle(seg)}
                                    title={seg.memo && seg.memo.trim() ? seg.memo : undefined}
                                >{seg.text}</span>
                            {/if}
                        {/each}
                    </p>
                </button>

                {#if noting}
                    <div class="ex-note-bar">
                        <input bind:this={thoughtInputEl} type="text" class="ex-note-input" bind:value={thoughtDraft} disabled={savingThought} placeholder={ht("写一句此刻感悟，回车连同原块引用存入今日日记…", "Write a reflection — Enter saves to daily note…")} on:keydown={handleThoughtKeyDown} />
                        <button type="button" class="ex-note-submit" disabled={savingThought || !thoughtDraft.trim()} on:click={() => void submitThought()}>{savingThought ? "…" : ht("写入", "Save")}</button>
                        <button type="button" class="ix-page-btn" disabled={savingThought} on:click={resetNote} title={ht("取消 (Esc)", "Cancel (Esc)")}>×</button>
                    </div>
                {:else}
                    <footer class="ex-reader-foot">
                        <button type="button" class="ex-meta-btn" on:click={(ev) => openItem(currentItem, ev)} title={`${currentItem.notebookName}${currentItem.hpath}`}>
                            <span class="ex-kind-tag">
                                {#each currentItem.matchedStyles as st, sIdx (st)}
                                    {#if sIdx > 0}<span class="ex-sep">·</span>{/if}
                                    <span class:is-u={st === "u"} class:is-code={st === "code"}>{STYLE_META[st].icon}</span>
                                    {#if currentItem.matchedStyles.length === 1}{ht(STYLE_META[st].zh, STYLE_META[st].en)}{/if}
                                {/each}
                            </span>
                            <span class="ex-source">{currentItem.docTitle}</span>
                            {#if currentItem.notebookName}<span class="ex-nb">· {currentItem.notebookName}</span>{/if}
                        </button>
                        <div class="ex-micro-actions">
                            <button type="button" class="ex-act-btn" class:is-done={copiedKey === currentItem.key} on:click={(ev) => void handleCopyFocus(currentItem, ev)} title={currentItem.hasInlineFocus ? ht(`复制重点：「${currentItem.focusText}」`, `Copy: "${currentItem.focusText}"`) : ht("复制本段摘录全文", "Copy excerpt")}>
                                {copiedKey === currentItem.key ? ht("✓ 已复制", "✓ Copied") : (currentItem.hasInlineFocus ? ht("📋 复制重点", "📋 Copy") : ht("📋 复制", "📋 Copy"))}
                            </button>
                            <button type="button" class="ex-act-btn" class:is-done={notedKeys.has(currentItem.key)} on:click={(ev) => void openNoteComposer(ev)} title={ht("写一句此刻感悟，连同本块引用存入今日日记", "Write a reflection linked to daily note")}>
                                {notedKeys.has(currentItem.key) ? ht("✓ 已记感悟", "✓ Noted") : ht("✍️ 记感悟", "✍️ Reflect")}
                            </button>
                            <button type="button" class="ex-act-btn" class:is-done={cardedKeys.has(currentItem.key)} disabled={cardingKeys.has(currentItem.key)} on:click={(ev) => void handleQuickCard(currentItem, ev)} title={ht("一键加入思源闪卡复习流", "Add to SiYuan Flashcards")}>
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
    <ExcerptsSourceModal
        selected={enabledStyles}
        styleMeta={STYLE_META}
        on:close={() => { sourceModalOpen = false; }}
        on:save={(ev) => applySources(ev.detail)}
    />
{/if}

<style>
    .ex-wrap { flex: 1; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
    .ex-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; height: 28px; min-width: 0; }
    .ex-filters { flex: 1; min-width: 0; display: flex; align-items: center; gap: 5px; overflow-x: auto; scrollbar-width: none; }
    .ex-filters::-webkit-scrollbar { display: none; }

    .ex-pill-group {
        flex-shrink: 0; display: inline-flex; align-items: center; height: 23px;
        border-radius: 6px; border: 1px solid var(--home-glass-border); background: var(--home-glass-soft);
        color: var(--home-text-sub); font-size: 11px; font-weight: 600; white-space: nowrap;
        transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
    }
    .ex-pill-group:hover { border-color: var(--deck-border-tint, var(--home-glass-border-strong)); color: var(--home-text-hero); }
    .ex-pill-group.active { border-color: var(--deck-accent, var(--home-season-lake)); background: var(--deck-chip-bg, var(--home-chip-active-bg)); color: var(--deck-chip-text, var(--home-text-hero)); }
    .ex-pill-group.is-single { border-color: transparent; background: transparent; color: var(--home-text-sub); }
    .ex-pill-group.is-single .ex-pill-main { padding-left: 2px; cursor: default; }
    .ex-pill-main { display: inline-flex; align-items: center; gap: 4px; height: 100%; padding: 0 8px; border: none; background: transparent; color: inherit; font: inherit; cursor: pointer; }
    .ex-pill-del { width: 16px; height: 16px; margin: 0 3px 0 -3px; padding: 0; border: none; border-radius: 4px; background: transparent; color: inherit; font-size: 12px; line-height: 1; opacity: 0.45; cursor: pointer; }
    .ex-pill-group:hover .ex-pill-del { opacity: 0.85; }
    .ex-pill-del:hover { opacity: 1; background: rgba(15, 36, 59, 0.08); }
    .ex-pill-cnt { font-size: 10px; opacity: 0.78; }

    .ex-add-btn {
        flex-shrink: 0; width: 23px; height: 23px; padding: 0; border-radius: 6px;
        border: 1px dashed var(--home-glass-border-strong); background: transparent;
        color: var(--home-text-sub); font-size: 13px; font-weight: 600; line-height: 1;
        display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
        opacity: 0; pointer-events: none; transition: opacity 0.16s ease, border-color 0.14s ease, color 0.14s ease, background 0.14s ease;
    }
    .ex-wrap:hover .ex-add-btn,
    .ex-wrap:focus-within .ex-add-btn { opacity: 1; pointer-events: auto; }
    .ex-add-btn:hover { border-color: var(--deck-accent, var(--home-season-lake)); color: var(--deck-chip-text, var(--home-text-hero)); background: var(--deck-chip-bg, var(--home-glass-soft)); }

    .ex-stage { flex: 1; min-height: 113px; display: flex; flex-direction: column; min-width: 0; }
    .ex-reader-card {
        flex: 1; min-height: 0; display: flex; flex-direction: column; justify-content: space-between; gap: 6px;
        padding: 4px 2px 0;
    }
    .ex-reader-body {
        flex: 1; min-height: 0; width: 100%; padding: 0 0 0 10px; border: none;
        border-left: 2.5px solid var(--deck-accent, var(--home-season-lake));
        background: transparent; color: inherit; text-align: left; display: flex; align-items: center; cursor: pointer;
    }
    .ex-quote {
        margin: 0; width: 100%; font-size: 12.5px; line-height: 1.56; color: var(--home-text-hero);
        display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word;
    }
    .ex-quote.has-block-tint { padding: 3px 7px; border-radius: 6px; }

    .ex-reader-foot { height: 24px; display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; padding-top: 4px; border-top: 1px solid var(--home-glass-divider); }
    .ex-meta-btn { flex: 1; min-width: 0; display: inline-flex; align-items: center; gap: 5px; padding: 0; border: none; background: transparent; color: var(--home-text-sub); font-size: 11px; cursor: pointer; text-align: left; }
    .ex-meta-btn:hover .ex-source { color: var(--home-text-hero); }
    .ex-kind-tag { flex-shrink: 0; display: inline-flex; align-items: center; gap: 3px; padding: 1px 6px; border-radius: 5px; font-size: 10px; font-weight: 700; background: var(--deck-chip-bg, var(--home-glass-soft)); color: var(--deck-chip-text, var(--home-text-sub)); }
    .ex-source { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
    .ex-nb { flex-shrink: 0; font-size: 10.5px; opacity: 0.72; white-space: nowrap; }
    .ex-micro-actions { flex-shrink: 0; display: inline-flex; align-items: center; gap: 4px; opacity: 0.48; transition: opacity 0.16s ease; }
    .ex-reader-card:hover .ex-micro-actions,
    .ex-micro-actions:focus-within { opacity: 1; }
    .ex-act-btn {
        height: 21px; padding: 0 7px; border-radius: 5px; border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft); color: var(--home-text-sub); font-size: 10.5px; font-weight: 600; white-space: nowrap; cursor: pointer;
    }
    .ex-act-btn:hover:not(:disabled) { border-color: var(--deck-accent, var(--home-season-lake)); background: var(--deck-chip-bg, var(--home-chip-active-bg)); color: var(--deck-chip-text, var(--home-text-hero)); }
    .ex-act-btn.is-done { border-color: rgba(5, 150, 105, 0.35); background: rgba(5, 150, 105, 0.12); color: var(--index-status-success); }

    .ex-note-bar { height: 26px; display: flex; align-items: center; gap: 5px; padding-top: 3px; border-top: 1px solid var(--home-glass-divider); }
    .ex-note-input { flex: 1; min-width: 0; height: 24px; padding: 0 8px; border-radius: 6px; border: 1px solid var(--deck-accent, var(--home-season-lake)); background: var(--home-search-focus-bg, var(--home-glass-soft)); color: var(--home-text-hero); font-size: 11.5px; outline: none; box-sizing: border-box; }
    .ex-note-submit { height: 24px; padding: 0 9px; border-radius: 6px; border: 1px solid var(--deck-accent, var(--home-season-lake)); background: var(--deck-accent, var(--home-season-lake)); color: #fff; font-size: 11px; font-weight: 700; cursor: pointer; flex-shrink: 0; }
    .ex-note-submit:disabled { opacity: 0.42; cursor: default; }

    .is-u { text-decoration: underline; text-underline-offset: 2px; font-weight: 700; }
    .is-code { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 10px; font-weight: 700; }
    .ex-sep { opacity: 0.48; }
    .ex-seg-mark { background: var(--b3-protyle-inline-mark-background, rgba(250, 204, 21, 0.34)); color: var(--b3-protyle-inline-mark-color, inherit); padding: 0 2px; border-radius: 3px; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
    .ex-seg-u { border-bottom: 1.5px solid currentColor; color: var(--b3-protyle-inline-u-color, inherit); padding-bottom: 0.5px; }
    .ex-seg-strong { font-weight: 700; }
    .ex-seg-em { font-style: italic; }
    .ex-seg-s { text-decoration: line-through; opacity: 0.68; }
    .ex-seg-code { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; padding: 0.5px 4px; border-radius: 4px; border: 1px solid var(--home-glass-divider); background: var(--home-glass-soft); box-decoration-break: clone; -webkit-box-decoration-break: clone; }
    .ex-seg-kbd { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 10.5px; font-weight: 600; padding: 0 5px; margin: 0 1px; border-radius: 4px; border: 1px solid var(--home-glass-border-strong); border-bottom-width: 2px; background: var(--home-glass-soft); color: var(--home-text-hero); box-decoration-break: clone; -webkit-box-decoration-break: clone; }
    .ex-seg-bg { padding: 0 3px; border-radius: 3px; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
    .ex-seg-memo { background: var(--b3-card-info-background, rgba(59, 130, 246, 0.14)); border-bottom: 1.5px solid var(--b3-card-info-color, var(--home-season-lake)); padding: 0 2px; border-radius: 3px 3px 0 0; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
    .ex-memo-chip { display: inline; margin: 0 2px 0 3px; padding: 0 4px; border-radius: 4px; font-size: 11px; background: var(--b3-card-info-background, rgba(59, 130, 246, 0.14)); color: var(--b3-card-info-color, var(--home-season-lake)); box-decoration-break: clone; -webkit-box-decoration-break: clone; }

    .ex-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 9px; padding: 12px; border-radius: 9px; border: 1px dashed var(--home-glass-border); background: var(--home-glass-soft); font-size: 11.5px; color: var(--home-text-sub); text-align: center; }
    .ex-empty-actions { display: inline-flex; align-items: center; gap: 7px; }
    .ex-skeleton { flex: 1; display: flex; flex-direction: column; justify-content: center; gap: 9px; padding: 12px 14px; border-radius: 9px; border: 1px solid var(--home-glass-divider); background: var(--home-glass-soft); }
    .ex-sk { height: 12px; border-radius: 4px; background: var(--home-glass-divider); }
    .ex-sk.w1 { width: 92%; } .ex-sk.w2 { width: 78%; } .ex-sk.w3 { width: 46%; }

    @media (hover: none) { .ex-add-btn, .ex-micro-actions { opacity: 1; pointer-events: auto; } }
    @container (max-width: 480px) { .ex-nb { display: none; } }
</style>
