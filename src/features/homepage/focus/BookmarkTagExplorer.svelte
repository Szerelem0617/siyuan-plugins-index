<script lang="ts">
    import type { App } from "siyuan";
    import type { BlockJumpItem, WorkspaceNamedCount } from "../home-queries";
    import { ht } from "../home-ui";
    import JumpCollectionPane from "../deck/JumpCollectionPane.svelte";
    import FocusBlockGrid from "./FocusBlockGrid.svelte";

    export let app: App;
    export let kind: "bookmark" | "tag" | "supertag";
    export let entries: WorkspaceNamedCount[] = [];
    export let selectedName: string | null = null;
    export let drillItems: BlockJumpItem[] = [];
    export let loading = false;
    export let drillLoading = false;
    export let draggingKey: string | null = null;
    export let pinnedTabIds: Set<string> = new Set();

    export let onSelect: (name: string) => void;
    export let onBack: () => void;
    export let onPin: (name: string) => void;
    export let onDragStart: (name: string, ev: DragEvent) => void;
    export let onDragEnd: (ev: DragEvent) => void;

    $: isTag = kind === "tag";
    $: isSupertag = kind === "supertag";
    $: groupLabel = isSupertag ? ht("全部 Supertag", "All Supertags") : isTag ? ht("全部标签", "All Tags") : ht("全部书签", "All Bookmarks");
    $: emptyGroupLabel = isSupertag ? ht("可用 Supertag", "Supertags") : isTag ? ht("工作区标签", "tags") : ht("工作区书签", "bookmarks");
    $: chipPrefix = isSupertag ? "✦" : isTag ? "#" : "🔖";
</script>

{#if selectedName}
    <FocusBlockGrid
        {app}
        items={drillItems}
        loading={drillLoading}
        resetKey={`${kind}:${selectedName}`}
        emptyText={isSupertag
            ? `暂无带有 #${selectedName} 超级标签的内容`
            : `暂无属于 ${isTag ? `标签 #${selectedName}#` : `书签「${selectedName}」`} 的块`}
    >
        <div slot="toolbar" class="drill-crumb">
            <button type="button" class="drill-back-btn" on:click={onBack}>
                ← {groupLabel}
            </button>
            <span class="drill-sep">/</span>
            <span
                class="drill-current"
                draggable="true"
                title={ht("拖到页签栏固定为页签，或拖出卡片外拆分为独立卡", "Drag to pin as tab or split into a card")}
                on:dragstart={(ev) => onDragStart(selectedName, ev)}
                on:dragend={onDragEnd}
            >
                {isSupertag ? `✦ #${selectedName}` : isTag ? `#${selectedName}` : `🔖 ${selectedName}`}
            </span>
        </div>

        <svelte:fragment slot="toolbar-right">
            {#if !pinnedTabIds.has(`${kind}:${selectedName}`)}
                <button
                    type="button"
                    class="drill-pin-btn"
                    on:click={() => onPin(selectedName)}
                    title={ht("将此项固定为独立页签", "Pin as standalone tab")}
                >
                    + {ht("固定页签", "Pin")}
                </button>
            {/if}
        </svelte:fragment>
    </FocusBlockGrid>
{:else}
    <JumpCollectionPane
        items={entries}
        {loading}
        resetKey={`overview:${kind}`}
        loadingText={`正在读取${emptyGroupLabel}…`}
        emptyText={`暂无${emptyGroupLabel}`}
    >
        <span slot="toolbar" let:total class="overview-hint">
            {ht(`共 ${total} 项 · 点击查看，拖拽可拆为独立页签`, `${total} items · click to open, drag to pin`)}
        </span>

        <button
            slot="item"
            let:item
            type="button"
            draggable="true"
            class="ix-bento-item overview-card"
            class:is-dragging={draggingKey === `${kind}:${item.name}`}
            title={ht("点击查看内容；拖到页签栏或卡片外可拆分为专属页签", "Click to view; drag to pin or split")}
            on:click={() => onSelect(item.name)}
            on:dragstart={(ev) => onDragStart(item.name, ev)}
            on:dragend={onDragEnd}
        >
            <span class="ix-bento-glyph overview-glyph">{chipPrefix}</span>
            <span class="ix-bento-main">
                <span class="ix-bento-item-title">{item.name}</span>
                <span class="ix-bento-item-meta">{ht(`${item.count} 条关联内容`, `${item.count} blocks`)}</span>
            </span>
            <span class="overview-grip" aria-hidden="true">⋮⋮</span>
        </button>
    </JumpCollectionPane>
{/if}

<style>
    .overview-hint {
        font-size: 11.5px;
        color: var(--home-text-sub);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .overview-card.is-dragging {
        opacity: 0.45;
    }

    .overview-glyph {
        color: var(--deck-chip-text, var(--index-accent-primary));
        font-weight: 700;
    }

    .overview-grip {
        font-size: 10px;
        letter-spacing: -1px;
        color: var(--home-text-sub);
        opacity: 0.3;
        cursor: grab;
        flex-shrink: 0;
        transition: opacity 0.14s ease;
    }

    .overview-card:hover .overview-grip {
        opacity: 0.8;
    }

    .drill-crumb {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
    }

    .drill-back-btn {
        height: 24px;
        padding: 0 8px;
        border-radius: 6px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        flex-shrink: 0;
        transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
    }

    .drill-back-btn:hover {
        background: var(--home-glass-strong);
        border-color: var(--deck-accent, var(--index-accent-primary));
        color: var(--home-text-hero);
    }

    .drill-sep {
        font-size: 11px;
        color: var(--home-text-sub);
        opacity: 0.55;
        flex-shrink: 0;
    }

    .drill-current {
        font-size: 12px;
        font-weight: 700;
        color: var(--home-text-hero);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        cursor: grab;
    }

    .drill-pin-btn {
        height: 24px;
        padding: 0 8px;
        border-radius: 6px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--deck-chip-text, var(--index-accent-primary));
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
        flex-shrink: 0;
        transition: background 0.14s ease, border-color 0.14s ease;
    }

    .drill-pin-btn:hover {
        background: var(--home-glass-strong);
        border-color: var(--deck-accent, var(--index-accent-primary));
    }
</style>
