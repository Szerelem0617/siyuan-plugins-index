<script lang="ts">
    import { onMount } from "svelte";
    import { ht } from "../home-ui";

    type T = $$Generic;

    export let items: T[] = [];
    export let rows = 2;
    export let minColWidth = 225;
    export let gap = 9;
    export let itemHeight = 52;
    export let loading = false;
    export let loadingText = ht("正在读取…", "Loading…");
    export let emptyText = ht("暂无内容", "No items");
    export let resetKey = "";

    let stageEl: HTMLDivElement | null = null;
    let cols = 2;
    let page = 0;
    let lastResetKey = resetKey;

    function measureCols(width: number): void {
        if (width <= 0) return;
        cols = Math.max(1, Math.floor((width + gap) / (minColWidth + gap)));
    }

    onMount(() => {
        if (!stageEl) return;
        measureCols(stageEl.clientWidth);
        const ro = new ResizeObserver((entries) => {
            const w = entries[0]?.contentRect.width;
            if (typeof w === "number" && w > 0) {
                measureCols(w);
            }
        });
        ro.observe(stageEl);
        return () => ro.disconnect();
    });

    $: if (resetKey !== lastResetKey) {
        lastResetKey = resetKey;
        page = 0;
    }

    $: pageSize = Math.max(1, cols * rows);
    $: totalPages = Math.max(1, Math.ceil(items.length / pageSize));
    $: if (page >= totalPages) {
        page = totalPages - 1;
    }
    $: pageStart = page * pageSize;
    $: pageItems = items.slice(pageStart, pageStart + pageSize);
    $: stageHeight = rows * itemHeight + Math.max(0, rows - 1) * gap;

    function prevPage(): void {
        if (page > 0) page -= 1;
    }

    function nextPage(): void {
        if (page < totalPages - 1) page += 1;
    }
</script>

<div class="jcp-root">
    <div class="jcp-toolbar">
        <div class="jcp-toolbar-left">
            <slot name="toolbar" total={items.length} />
        </div>
        <div class="jcp-toolbar-right">
            <slot name="toolbar-right" />
            {#if totalPages > 1}
                <div class="jcp-pager" aria-label={ht("分页切换", "Pagination")}>
                    <button
                        type="button"
                        class="jcp-page-btn"
                        disabled={page === 0}
                        on:click={prevPage}
                        title={ht("上一页", "Previous page")}
                        aria-label={ht("上一页", "Previous page")}
                    >
                        ‹
                    </button>
                    <span class="jcp-page-num">{page + 1}/{totalPages}</span>
                    <button
                        type="button"
                        class="jcp-page-btn"
                        disabled={page >= totalPages - 1}
                        on:click={nextPage}
                        title={ht("下一页", "Next page")}
                        aria-label={ht("下一页", "Next page")}
                    >
                        ›
                    </button>
                </div>
            {/if}
        </div>
    </div>

    <div
        bind:this={stageEl}
        class="jcp-stage"
        style={`min-height:${stageHeight}px;--jcp-cols:${cols};--jcp-row-h:${itemHeight}px;--jcp-gap:${gap}px;`}
    >
        {#if loading && items.length === 0}
            <div class="jcp-grid" aria-busy="true" aria-label={loadingText}>
                {#each Array(pageSize) as _, i (i)}
                    <div class="jcp-skel-card" aria-hidden="true">
                        <span class="jcp-skel-glyph"></span>
                        <span class="jcp-skel-lines">
                            <span class="jcp-skel-line is-title"></span>
                            <span class="jcp-skel-line is-meta"></span>
                        </span>
                    </div>
                {/each}
            </div>
        {:else if items.length === 0}
            <div class="jcp-empty">
                <slot name="empty">{emptyText}</slot>
            </div>
        {:else}
            <div class="jcp-grid">
                {#each pageItems as item, idx (pageStart + idx)}
                    <slot name="item" {item} index={pageStart + idx} />
                {/each}
            </div>
        {/if}
    </div>
</div>

<style>
    .jcp-root {
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 0;
    }

    .jcp-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        height: 28px;
        min-width: 0;
    }

    .jcp-toolbar-left {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .jcp-toolbar-right {
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        gap: 6px;
    }

    .jcp-pager {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        height: 24px;
        padding: 0 3px;
        border-radius: 7px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
    }

    .jcp-page-btn {
        width: 20px;
        height: 18px;
        padding: 0;
        border: none;
        border-radius: 5px;
        background: transparent;
        color: var(--home-text-hero);
        font-size: 13px;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background 0.14s ease, color 0.14s ease, opacity 0.14s ease;
    }

    .jcp-page-btn:hover:not(:disabled) {
        background: var(--home-glass-strong);
        color: var(--deck-chip-text, var(--index-accent-primary));
    }

    .jcp-page-btn:disabled {
        opacity: 0.32;
        cursor: default;
    }

    .jcp-page-num {
        min-width: 26px;
        text-align: center;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        font-weight: 600;
        color: var(--home-text-sub);
        font-variant-numeric: tabular-nums;
    }

    .jcp-stage {
        display: flex;
        flex-direction: column;
        min-width: 0;
    }

    .jcp-empty {
        flex: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 8px;
        text-align: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }

    .jcp-skel-card {
        display: flex;
        align-items: center;
        gap: 9px;
        padding: 7px 11px;
        border-radius: var(--home-bento-radius-card);
        border: 1px solid var(--home-glass-divider);
        background: var(--home-glass-soft);
        animation: jcpSkelPulse 1.5s ease-in-out infinite;
    }

    .jcp-skel-glyph {
        width: 26px;
        height: 26px;
        border-radius: 7px;
        background: var(--home-glass-divider);
        flex-shrink: 0;
    }

    .jcp-skel-lines {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 6px;
    }

    .jcp-skel-line {
        display: block;
        height: 8px;
        border-radius: 999px;
        background: var(--home-glass-divider);
    }

    .jcp-skel-line.is-title {
        width: 68%;
    }

    .jcp-skel-line.is-meta {
        width: 44%;
        height: 6px;
        opacity: 0.7;
    }

    @keyframes jcpSkelPulse {
        0%, 100% { opacity: 0.52; }
        50% { opacity: 0.88; }
    }

    @media (prefers-reduced-motion: reduce) {
        .jcp-skel-card {
            animation: none;
            opacity: 0.65;
        }
    }

    .jcp-grid {
        display: grid;
        grid-template-columns: repeat(var(--jcp-cols, 2), minmax(0, 1fr));
        grid-auto-rows: var(--jcp-row-h, 52px);
        gap: var(--jcp-gap, 9px);
    }

    .jcp-grid > :global(*) {
        height: 100%;
        box-sizing: border-box;
    }

    .jcp-grid > :global(.ix-bento-item:not(.sr-doc-row)) {
        padding-top: 7px;
        padding-bottom: 7px;
    }
</style>
