<script lang="ts">
    import type { App } from "siyuan";
    import type { BlockJumpItem, WorkspaceNamedCount } from "../home-queries";
    import { ht } from "../home-ui";
    import JumpCollectionPane from "../deck/JumpCollectionPane.svelte";
    import FocusBlockGrid from "./FocusBlockGrid.svelte";

    export type SimpleIndexKind = "bookmark" | "tag";

    export let app: App;
    export let activeKind: SimpleIndexKind = "bookmark";
    export let bookmarks: WorkspaceNamedCount[] = [];
    export let tags: WorkspaceNamedCount[] = [];
    export let selectedName: string | null = null;
    export let drillItems: BlockJumpItem[] = [];
    export let loading = false;
    export let drillLoading = false;
    export let draggingKey: string | null = null;
    export let pinnedTabIds: Set<string> = new Set();

    export let onKindChange: (kind: SimpleIndexKind) => void;
    export let onSelect: (kind: SimpleIndexKind, name: string) => void;
    export let onBack: () => void;
    export let onPin: (kind: SimpleIndexKind, name: string) => void;
    export let onDragStart: (kind: SimpleIndexKind, name: string, ev: DragEvent) => void;
    export let onDragEnd: (ev: DragEvent) => void;

    $: isTag = activeKind === "tag";
    $: entries = isTag ? tags : bookmarks;
    $: groupLabel = isTag ? ht("标签", "Tags") : ht("书签", "Bookmarks");
    $: emptyGroupLabel = isTag ? ht("工作区标签", "tags") : ht("工作区书签", "bookmarks");
    $: chipPrefix = isTag ? "#" : "🔖";
</script>

{#if selectedName}
    <FocusBlockGrid
        {app}
        items={drillItems}
        loading={drillLoading}
        resetKey={`${activeKind}:${selectedName}`}
        emptyText={`暂无属于 ${isTag ? `标签 #${selectedName}#` : `书签「${selectedName}」`} 的块`}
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
                on:dragstart={(ev) => onDragStart(activeKind, selectedName, ev)}
                on:dragend={onDragEnd}
            >
                {isTag ? `#${selectedName}` : `🔖 ${selectedName}`}
            </span>
        </div>

        <svelte:fragment slot="toolbar-right">
            {#if !pinnedTabIds.has(`${activeKind}:${selectedName}`)}
                <button
                    type="button"
                    class="drill-pin-btn"
                    on:click={() => onPin(activeKind, selectedName)}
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
        resetKey={`bt:${activeKind}`}
        loadingText={`正在读取${emptyGroupLabel}…`}
        emptyText={`暂无${emptyGroupLabel}`}
    >
        <div slot="toolbar" class="tax-toolbar">
            <div class="tax-switch" role="tablist">
                <button
                    type="button"
                    role="tab"
                    class="tax-tab"
                    class:active={activeKind === "bookmark"}
                    aria-selected={activeKind === "bookmark"}
                    on:click={() => onKindChange("bookmark")}
                >
                    🔖 {ht("书签", "Bookmarks")}{#if bookmarks.length > 0}<span class="tax-num">{bookmarks.length}</span>{/if}
                </button>
                <button
                    type="button"
                    role="tab"
                    class="tax-tab"
                    class:active={activeKind === "tag"}
                    aria-selected={activeKind === "tag"}
                    on:click={() => onKindChange("tag")}
                >
                    # {ht("标签", "Tags")}{#if tags.length > 0}<span class="tax-num">{tags.length}</span>{/if}
                </button>
            </div>
            <span class="tax-hint">
                {ht("点击查看内容，拖拽可固定为独立页签", "Click to view, drag to pin tab")}
            </span>
        </div>

        <button
            slot="item"
            let:item
            type="button"
            draggable="true"
            class="ix-bento-item overview-card"
            class:is-dragging={draggingKey === `${activeKind}:${item.name}`}
            title={ht("点击查看内容；拖到页签栏或卡片外可拆分为专属页签", "Click to view; drag to pin or split")}
            on:click={() => onSelect(activeKind, item.name)}
            on:dragstart={(ev) => onDragStart(activeKind, item.name, ev)}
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
    .tax-toolbar {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
    }

    .tax-switch {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 2px;
        border-radius: 7px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
        flex-shrink: 0;
    }

    .tax-tab {
        display: inline-flex;
        align-items: center;
        gap: 4px;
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
        transition: background 0.14s ease, color 0.14s ease;
    }

    .tax-tab.active {
        background: var(--home-glass-strong);
        color: var(--deck-chip-text, var(--home-text-hero));
    }

    .tax-num {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        opacity: 0.8;
    }

    .tax-hint {
        font-size: 11px;
        color: var(--home-text-sub);
        opacity: 0.82;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    @container (max-width: 480px) {
        .tax-hint {
            display: none;
        }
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
