<script lang="ts">
    import type { App } from "siyuan";
    import { formatRelativeSiYuanTime, type BlockJumpItem } from "../home-queries";
    import { openJumpBlock } from "../home-actions";
    import { getBlockTypeGlyph } from "./focus-types";

    export let app: App;
    export let items: BlockJumpItem[] = [];
    export let loading = false;
    export let emptyText = "暂无内容";
</script>

{#if loading && items.length === 0}
    <div class="focus-empty">正在加载…</div>
{:else if items.length === 0}
    <div class="focus-empty">{emptyText}</div>
{:else}
    <div class="focus-grid">
        {#each items as blk (blk.id)}
            <button
                type="button"
                class="focus-item"
                on:click={() => openJumpBlock(app, blk)}
                title={`${blk.notebookName}${blk.hpath}`}
            >
                <span class="focus-icon">
                    {#if blk.iconIsImage}
                        <img src={`/emojis/${blk.iconText}`} alt="" />
                    {:else if blk.iconText}
                        {blk.iconText}
                    {:else}
                        <span class="type-glyph">{getBlockTypeGlyph(blk.type)}</span>
                    {/if}
                </span>
                <span class="focus-main">
                    <span class="focus-title">{blk.title}</span>
                    <span class="focus-meta">{blk.notebookName}{blk.hpath}</span>
                </span>
                {#if blk.updated}
                    <span class="focus-time">{formatRelativeSiYuanTime(blk.updated)}</span>
                {/if}
            </button>
        {/each}
    </div>
{/if}

<style>
    .focus-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(225px, 1fr));
        gap: 9px;
    }

    @container (max-width: 480px) {
        .focus-grid {
            grid-template-columns: 1fr;
        }
    }

    .focus-item {
        display: flex;
        align-items: center;
        gap: 9px;
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        padding: 9px 11px;
        border-radius: var(--home-bento-radius-card);
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        color: var(--indexos-text-main);
        text-align: left;
        cursor: pointer;
        transition: border-color 0.15s ease, background 0.15s ease, transform 0.14s ease, box-shadow 0.18s ease;
    }

    .focus-item:hover {
        background: var(--home-glass-hover);
        border-color: var(--home-glass-border-hover);
        box-shadow: var(--home-glass-specular), var(--home-glass-shadow-hover);
        transform: translateY(-1.5px);
    }

    .focus-icon {
        width: 26px;
        height: 26px;
        border-radius: 7px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 13px;
        color: var(--indexos-accent-primary);
        flex-shrink: 0;
    }

    .focus-icon img {
        width: 15px;
        height: 15px;
        object-fit: contain;
    }

    .type-glyph {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 700;
    }

    .focus-main {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    .focus-title {
        font-size: 12.5px;
        font-weight: 600;
        color: var(--home-text-hero);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .focus-meta {
        font-size: 10.5px;
        color: var(--home-text-sub);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .focus-time {
        flex-shrink: 0;
        font-size: 10.5px;
        color: var(--home-text-sub);
        opacity: 0.82;
    }

    .focus-empty {
        padding: 20px 12px;
        text-align: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }
</style>
