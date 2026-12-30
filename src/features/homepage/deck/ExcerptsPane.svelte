<script lang="ts">
    import { createEventDispatcher, onMount } from "svelte";
    import type { App } from "siyuan";
    import { openJumpBlock } from "../home-actions";
    import { glanceDoc, handleGlanceClick } from "../home-glance";
    import { quickAddDocToFlashcard } from "../home-flashcards";
    import { ht, notifyHomeDataChanged, onHomeDataChanged } from "../home-ui";
    import {
        fetchReviewExcerpts,
        type ExcerptItem,
        type ExcerptLabelCount
    } from "../home-knowledge";

    export let app: App;
    export let excludeDocId = "";

    const dispatch = createEventDispatcher<{
        cardAdded: void;
        openTab: "random";
    }>();

    type ExcerptFilter = "__all__" | "__highlights__" | string;

    let filter: ExcerptFilter = "__all__";
    let items: ExcerptItem[] = [];
    let labels: ExcerptLabelCount[] = [];
    let loading = true;
    let page = 0;
    let cols = 2;
    let cardingKeys = new Set<string>();
    let gridEl: HTMLDivElement | null = null;

    $: filteredItems = (() => {
        if (filter === "__all__") return items;
        if (filter === "__highlights__") return items.filter(it => it.sourceKind !== "label");
        return items.filter(it => it.sourceKind === "label" && it.label === filter);
    })();

    // 若当前选中的自定义 Label 已被删空，自动回退到「全部」
    $: if (filter !== "__all__" && filter !== "__highlights__" && !labels.some(l => l.name === filter)) {
        filter = "__all__";
        page = 0;
    }

    $: pageSize = Math.max(1, cols);
    $: pageCount = Math.max(1, Math.ceil(filteredItems.length / pageSize));
    $: if (page >= pageCount) page = pageCount - 1;
    $: visibleItems = filteredItems.slice(page * pageSize, (page + 1) * pageSize);

    function selectFilter(next: ExcerptFilter): void {
        if (filter === next) return;
        filter = next;
        page = 0;
    }

    function openItem(it: ExcerptItem, ev: MouseEvent): void {
        handleGlanceClick(
            ev,
            () => glanceDoc(app, it.blockId, it.docTitle),
            () => openJumpBlock(app, { id: it.blockId }),
            "knowledge-excerpt"
        );
    }

    async function handleQuickCard(it: ExcerptItem, ev: MouseEvent): Promise<void> {
        ev.stopPropagation();
        if (cardingKeys.has(it.key)) return;
        cardingKeys = new Set(cardingKeys).add(it.key);
        try {
            const ok = await quickAddDocToFlashcard(it.blockId, it.docTitle);
            if (ok) {
                dispatch("cardAdded");
                notifyHomeDataChanged("flashcard");
            }
        } finally {
            const next = new Set(cardingKeys);
            next.delete(it.key);
            cardingKeys = next;
        }
    }

    export async function refresh(): Promise<void> {
        loading = true;
        try {
            const data = await fetchReviewExcerpts(excludeDocId);
            items = data.items;
            labels = data.labels;
            page = 0;
        } finally {
            loading = false;
        }
    }

    onMount(() => {
        void refresh();
        const unsub = onHomeDataChanged((scope) => {
            if (scope === "doc") void refresh();
        });
        let ro: ResizeObserver | null = null;
        if (gridEl && typeof ResizeObserver !== "undefined") {
            const updateCols = () => {
                const w = gridEl?.clientWidth || 0;
                cols = w > 0 && w < 440 ? 1 : 2;
            };
            updateCols();
            ro = new ResizeObserver(updateCols);
            ro.observe(gridEl);
        }
        return () => {
            unsub();
            ro?.disconnect();
        };
    });
</script>

<div class="ex-wrap">
    <div class="ex-toolbar">
        <div class="ex-filters" role="tablist">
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
            <button
                type="button"
                role="tab"
                class="ex-pill"
                class:active={filter === "__highlights__"}
                aria-selected={filter === "__highlights__"}
                on:click={() => selectFilter("__highlights__")}
            >
                {ht("高亮引述", "Highlights")}
            </button>
            {#each labels as lb (lb.name)}
                <button
                    type="button"
                    role="tab"
                    class="ex-pill is-label"
                    class:active={filter === lb.name}
                    aria-selected={filter === lb.name}
                    on:click={() => selectFilter(lb.name)}
                >
                    🏷️ {lb.name}
                    <span class="ex-pill-cnt">{lb.count}</span>
                </button>
            {/each}
        </div>

        {#if pageCount > 1}
            <div class="ex-pager">
                <button
                    type="button"
                    class="ex-page-btn"
                    disabled={page === 0}
                    on:click={() => { page = Math.max(0, page - 1); }}
                    aria-label={ht("上一页", "Previous page")}
                >‹</button>
                <span class="ex-page-ind">{page + 1}/{pageCount}</span>
                <button
                    type="button"
                    class="ex-page-btn"
                    disabled={page >= pageCount - 1}
                    on:click={() => { page = Math.min(pageCount - 1, page + 1); }}
                    aria-label={ht("下一页", "Next page")}
                >›</button>
            </div>
        {/if}
    </div>

    <div class="ex-stage" bind:this={gridEl}>
        {#if loading && items.length === 0}
            <div class="ex-grid" style={`--ex-cols:${cols};`}>
                {#each Array(cols) as _, i (i)}
                    <div class="ex-skeleton" aria-hidden="true">
                        <span class="ex-sk-tag"></span>
                        <span class="ex-sk-line w1"></span>
                        <span class="ex-sk-line w2"></span>
                    </div>
                {/each}
            </div>
        {:else if visibleItems.length === 0}
            <div class="ex-empty">
                <span>
                    {ht(
                        "暂无摘录或已标笔记，可在「旧记重温」给笔记打 Label，或在笔记中使用 ==高亮== / 引述块",
                        "No excerpts yet — label notes in Revisit or use ==highlights== / blockquotes"
                    )}
                </span>
                <button type="button" class="ex-empty-cta" on:click={() => dispatch("openTab", "random")}>
                    🎲 {ht("去旧记重温打标", "Label notes in Revisit")}
                </button>
            </div>
        {:else}
            <div class="ex-grid" style={`--ex-cols:${cols};`}>
                {#each visibleItems as it (it.key)}
                    <div class="ex-card">
                        <button
                            type="button"
                            class="ex-card-btn"
                            on:click={(ev) => openItem(it, ev)}
                            title={`${it.notebookName}${it.hpath}`}
                        >
                            <div class="ex-card-top">
                                <span class="ex-kind-tag" class:is-label={it.sourceKind === "label"}>
                                    {#if it.sourceKind === "label"}
                                        🏷️ {it.label}
                                    {:else if it.sourceKind === "mark"}
                                        ✦ {ht("高亮", "Highlight")}
                                    {:else}
                                        ❞ {ht("引述", "Quote")}
                                    {/if}
                                </span>
                                <span class="ex-source" title={`${it.notebookName}${it.hpath}`}>
                                    {it.docTitle}
                                </span>
                            </div>
                            <p class="ex-quote">{it.text}</p>
                        </button>
                        <button
                            type="button"
                            class="ex-card-fc"
                            disabled={cardingKeys.has(it.key)}
                            on:click={(ev) => void handleQuickCard(it, ev)}
                            title={ht("一键制卡加入思源闪卡", "Add to SiYuan Flashcards")}
                            aria-label={`将 ${it.docTitle} 加入闪卡`}
                        >
                            🃏
                        </button>
                    </div>
                {/each}
            </div>
        {/if}
    </div>
</div>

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
        gap: 4px;
        overflow-x: auto;
        scrollbar-width: none;
    }

    .ex-filters::-webkit-scrollbar {
        display: none;
    }

    .ex-pill {
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 23px;
        padding: 0 8px;
        border-radius: 6px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
        transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
    }

    .ex-pill:hover {
        border-color: var(--deck-border-tint, var(--home-glass-border-strong));
        color: var(--home-text-hero);
    }

    .ex-pill.active {
        border-color: var(--deck-accent, var(--home-season-lake));
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--home-text-hero));
    }

    .ex-pill-cnt {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        opacity: 0.78;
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
        min-width: 24px;
        text-align: center;
    }

    .ex-stage {
        height: 113px;
        display: flex;
        flex-direction: column;
        min-width: 0;
    }

    .ex-grid {
        flex: 1;
        display: grid;
        grid-template-columns: repeat(var(--ex-cols, 2), minmax(0, 1fr));
        gap: 9px;
        min-height: 0;
    }

    .ex-card {
        position: relative;
        display: flex;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        overflow: hidden;
        transition: border-color 0.14s ease, box-shadow 0.16s ease, transform 0.14s ease;
    }

    .ex-card:hover {
        border-color: var(--deck-accent, var(--home-season-lake));
        box-shadow: var(--home-glass-specular), var(--home-glass-shadow-hover);
        transform: translateY(-1px);
    }

    .ex-card-btn {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 9px 11px;
        border: none;
        background: transparent;
        color: inherit;
        text-align: left;
        cursor: pointer;
    }

    .ex-card-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-width: 0;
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
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        border: 1px solid var(--home-glass-divider);
    }

    .ex-kind-tag.is-label {
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--home-text-hero));
        border-color: var(--deck-border-tint, transparent);
    }

    .ex-source {
        flex: 1;
        min-width: 0;
        text-align: right;
        font-size: 10.5px;
        color: var(--home-text-sub);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        padding-right: 18px;
    }

    .ex-quote {
        margin: 0;
        font-size: 12px;
        line-height: 1.5;
        color: var(--home-text-hero);
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
        word-break: break-word;
    }

    .ex-card-fc {
        position: absolute;
        top: 6px;
        right: 6px;
        width: 22px;
        height: 22px;
        padding: 0;
        border-radius: 6px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        font-size: 11px;
        cursor: pointer;
        opacity: 0;
        transition: opacity 0.14s ease, border-color 0.14s ease;
    }

    .ex-card:hover .ex-card-fc,
    .ex-card-fc:focus-visible {
        opacity: 1;
    }

    .ex-card-fc:hover {
        border-color: var(--deck-accent, var(--home-season-lake));
    }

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

    .ex-empty-cta:hover {
        border-color: var(--deck-accent, var(--home-season-lake));
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
    }

    .ex-skeleton {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 11px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-divider);
        background: var(--home-glass-soft);
    }

    .ex-sk-tag {
        width: 56px;
        height: 16px;
        border-radius: 5px;
        background: var(--home-glass-divider);
    }

    .ex-sk-line {
        height: 12px;
        border-radius: 4px;
        background: var(--home-glass-divider);
    }

    .ex-sk-line.w1 { width: 92%; }
    .ex-sk-line.w2 { width: 68%; }
</style>
