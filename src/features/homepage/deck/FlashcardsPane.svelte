<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import type { App } from "siyuan";
    import { handleGlanceClick } from "../home-glance";
    import { homeClickOpenMode, ht, isGlanceDefaultForZone } from "../home-ui";
    import {
        openFloatingFlashcardReview,
        openNativeFlashcardReview,
        type FlashcardOverview
    } from "../home-flashcards";
    import JumpCollectionPane from "./JumpCollectionPane.svelte";

    export let app: App;
    export let loading = false;
    export let flashcardOverview: FlashcardOverview | null = null;

    const dispatch = createEventDispatcher<{
        openTab: "random" | "excerpts";
    }>();

    $: flashcardSets = flashcardOverview?.reviewSets ?? [];
    $: glanceFirst = isGlanceDefaultForZone($homeClickOpenMode);

    function launchReview(ev: MouseEvent, reviewSet?: { id: string; name: string }): void {
        handleGlanceClick(
            ev,
            () => openFloatingFlashcardReview(app, reviewSet),
            () => openNativeFlashcardReview(app, reviewSet)
        );
    }
</script>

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
                <span class="fc-stat-num ix-mono" class:accent={flashcardOverview.totalDue > 0}>{flashcardOverview.totalDue}</span>
                <span class="fc-stat-label">{ht("待复习", "Due")}</span>
            </span>
            <span class="fc-sep">·</span>
            <span class="fc-stat">
                <span class="fc-stat-num ix-mono">{flashcardOverview.reviewedToday}</span>
                <span class="fc-stat-label">{ht("今日已学", "Reviewed")}</span>
            </span>
            <span class="fc-sep">·</span>
            <span class="fc-stat">
                <span class="fc-stat-num ix-mono">{flashcardOverview.totalCards}</span>
                <span class="fc-stat-label">{ht("总卡片", "Total")}</span>
            </span>
            {#if flashcardOverview.totalDue > 0}
                <button
                    type="button"
                    class="fc-study-btn"
                    on:click={(ev) => launchReview(ev)}
                    title={glanceFirst
                        ? ht("悬浮窗原地复习（不离开主页）· ⌥+点击打开思源原生页签", "Floating review (stay on homepage) · Alt+Click native tab")
                        : ht("打开思源原生复习页签 · ⌥+点击悬浮窗原地复习", "Open native review tab · Alt+Click floating modal")}
                >
                    ▶ {ht("开始复习", "Study")}
                </button>
            {:else if flashcardOverview.totalCards > 0}
                <span class="fc-clear-tag">{ht("今日已清零 ✓", "All caught up ✓")}</span>
            {/if}
        {:else}
            <span class="fc-hint">{ht("思源原生闪卡复习进度", "SiYuan Flashcard progress")}</span>
        {/if}
    </div>

    <div slot="empty" class="fc-empty">
        {#if !flashcardOverview || flashcardOverview.totalCards === 0}
            <span>{ht("暂无闪卡，可以从旧笔记中随手挑一篇一键制卡", "No flashcards yet — pick an old note to make one")}</span>
            <button type="button" class="ix-chip-btn" on:click={() => dispatch("openTab", "random")}>
                🎲 {ht("去旧记重温挑一篇", "Explore Revisit")}
            </button>
        {:else if flashcardOverview.totalDue > 0}
            {#if flashcardOverview.nextDuePreview}
                <button
                    type="button"
                    class="fc-preview-card"
                    on:click={(ev) => launchReview(ev)}
                    title={glanceFirst
                        ? ht("点击悬浮开刷（不离开主页）· ⌥+点击打开思源原生页签", "Click for floating review · Alt+Click for native tab")
                        : ht("点击打开思源原生页签 · ⌥+点击悬浮开刷", "Click for native tab · Alt+Click for floating review")}
                >
                    <div class="fc-preview-top">
                        <span class="fc-preview-badge">🃏 {ht("下一张到期", "Up Next")}</span>
                        <span class="fc-preview-doc">{flashcardOverview.nextDuePreview.docTitle}</span>
                        <span class="fc-preview-cta">▶ {glanceFirst ? ht("悬浮开刷", "Glance") : ht("页签开刷", "Study")}</span>
                    </div>
                    <p class="fc-preview-text">{flashcardOverview.nextDuePreview.text}</p>
                </button>
            {:else}
                <span>{ht(`有 ${flashcardOverview.totalDue} 张待复习闪卡位于默认复习流`, `${flashcardOverview.totalDue} due cards in default deck`)}</span>
                <button type="button" class="ix-chip-btn" on:click={(ev) => launchReview(ev)}>
                    ▶ {glanceFirst ? ht("悬浮开始复习", "Start Review") : ht("打开复习页签", "Open Review Tab")}
                </button>
            {/if}
        {:else}
            <span>{ht("今日待复习已全部清零 ✓", "All due flashcards cleared ✓")}</span>
            <button type="button" class="ix-chip-btn" on:click={() => dispatch("openTab", "excerpts")}>
                💬 {ht("去摘录回味逛逛", "Browse Excerpts")}
            </button>
        {/if}
    </div>

    <button
        slot="item"
        let:item
        type="button"
        class="ix-bento-item"
        on:click={(ev) => launchReview(ev, item)}
        title={glanceFirst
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

<style>
    .fc-hint {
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
        margin-left: auto;
        font-size: 10.5px;
        font-weight: 600;
        color: var(--index-status-success);
        white-space: nowrap;
    }

    .fc-study-btn {
        margin-left: auto;
        height: 24px;
        padding: 0 10px;
        border-radius: 7px;
        border: 1px solid color-mix(in srgb, var(--deck-accent, var(--index-accent-primary)) 45%, transparent);
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--index-accent-primary));
        font-size: 11.5px;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
        flex-shrink: 0;
        transition: background 0.14s ease, border-color 0.14s ease, transform 0.12s ease;
    }

    .fc-study-btn:hover {
        background: var(--deck-accent, var(--index-accent-primary));
        border-color: var(--deck-accent, var(--index-accent-primary));
        color: #ffffff;
        transform: translateY(-0.5px);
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

    .fc-empty {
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
</style>
