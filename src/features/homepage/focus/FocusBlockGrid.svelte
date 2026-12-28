<script lang="ts">
    import type { App } from "siyuan";
    import { formatRelativeSiYuanTime, type BlockJumpItem } from "../home-queries";
    import { openJumpBlock } from "../home-actions";
    import { glanceBlock, handleGlanceClick } from "../home-glance";
    import { getBlockTypeGlyph } from "../deck/deck-types";

    export let app: App;
    export let items: BlockJumpItem[] = [];
    export let loading = false;
    export let emptyText = "暂无内容";
</script>

{#if loading && items.length === 0}
    <div class="ix-bento-empty">正在加载…</div>
{:else if items.length === 0}
    <div class="ix-bento-empty">{emptyText}</div>
{:else}
    <div class="ix-bento-grid">
        {#each items as blk (blk.id)}
            <button
                type="button"
                class="ix-bento-item"
                on:click={(ev) => handleGlanceClick(ev, () => glanceBlock(app, blk), () => openJumpBlock(app, blk), "focus-block-grid")}
                title={`${blk.notebookName}${blk.hpath}`}
            >
                <span class="ix-bento-glyph">
                    {#if blk.iconIsImage}
                        <img src={`/emojis/${blk.iconText}`} alt="" />
                    {:else if blk.iconText}
                        {blk.iconText}
                    {:else}
                        <span class="type-glyph">{getBlockTypeGlyph(blk.type)}</span>
                    {/if}
                </span>
                <span class="ix-bento-main">
                    <span class="ix-bento-item-title">{blk.title}</span>
                    <span class="ix-bento-item-meta">{blk.notebookName}{blk.hpath}</span>
                </span>
                {#if blk.updated}
                    <span class="ix-bento-item-time">{formatRelativeSiYuanTime(blk.updated)}</span>
                {/if}
            </button>
        {/each}
    </div>
{/if}

<style>
    .type-glyph {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 700;
    }
</style>
