<script lang="ts">
    import type { App } from "siyuan";
    import { formatRelativeSiYuanTime, type BlockJumpItem } from "../home-queries";
    import { openJumpBlock } from "../home-actions";
    import { glanceBlock, handleGlanceClick } from "../home-glance";
    import { getBlockTypeGlyph } from "../deck/deck-types";
    import { ht } from "../home-ui";
    import JumpCollectionPane from "../deck/JumpCollectionPane.svelte";

    export let app: App;
    export let items: BlockJumpItem[] = [];
    export let loading = false;
    export let emptyText = ht("暂无内容", "No items");
    export let summaryLabel = "";
    export let resetKey = "";
</script>

<JumpCollectionPane
    {items}
    {loading}
    {emptyText}
    {resetKey}
    loadingText={ht("正在加载…", "Loading…")}
>
    <svelte:fragment slot="toolbar" let:total>
        <slot name="toolbar" {total}>
            <span class="fbg-summary">
                {summaryLabel ? `${summaryLabel} · ` : ""}{ht(`共 ${total} 条`, `${total} items`)}
            </span>
        </slot>
    </svelte:fragment>

    <svelte:fragment slot="toolbar-right">
        <slot name="toolbar-right" />
    </svelte:fragment>

    <button
        slot="item"
        let:item
        type="button"
        class="ix-bento-item"
        on:click={(ev) => handleGlanceClick(ev, () => glanceBlock(app, item), () => openJumpBlock(app, item), "focus-block-grid")}
        title={`${item.notebookName}${item.hpath}`}
    >
        <span class="ix-bento-glyph">
            {#if item.iconIsImage}
                <img src={`/emojis/${item.iconText}`} alt="" />
            {:else if item.iconText}
                {item.iconText}
            {:else}
                <span class="type-glyph">{getBlockTypeGlyph(item.type)}</span>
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
</JumpCollectionPane>

<style>
    .fbg-summary {
        font-size: 11.5px;
        color: var(--home-text-sub);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .type-glyph {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 700;
    }
</style>
