<script lang="ts">
    import type { App } from "siyuan";
    import type { BlockJumpItem, WorkspaceNamedCount } from "../home-queries";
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
    $: groupLabel = isSupertag ? "全部 Supertag" : isTag ? "全部标签" : "全部书签";
    $: emptyGroupLabel = isSupertag ? "可用 Supertag" : isTag ? "工作区标签" : "工作区书签";
    $: chipPrefix = isSupertag ? "✦" : isTag ? "#" : "🔖";
</script>

{#if selectedName}
    <div class="drill-wrap">
        <div class="drill-bar">
            <div class="drill-crumb">
                <button type="button" class="drill-back-btn" on:click={onBack}>
                    ← {groupLabel}
                </button>
                <span class="drill-sep">/</span>
                <span
                    class="drill-current"
                    draggable="true"
                    title="拖到页签栏固定为页签，或拖出卡片外拆分为独立卡"
                    on:dragstart={(ev) => onDragStart(selectedName, ev)}
                    on:dragend={onDragEnd}
                >
                    {isSupertag ? `✦ #${selectedName}` : isTag ? `#${selectedName}` : `🔖 ${selectedName}`}
                </span>
            </div>
            {#if !pinnedTabIds.has(`${kind}:${selectedName}`)}
                <button
                    type="button"
                    class="drill-pin-btn"
                    on:click={() => onPin(selectedName)}
                    title="将此项固定为独立页签"
                >
                    + 固定为页签
                </button>
            {/if}
        </div>

        <FocusBlockGrid
            {app}
            items={drillItems}
            loading={drillLoading}
            emptyText={isSupertag
                ? `暂无带有 #${selectedName} 超级标签的内容`
                : `暂无属于 ${isTag ? `标签 #${selectedName}#` : `书签「${selectedName}」`} 的块`}
        />
    </div>
{:else if loading && entries.length === 0}
    <div class="ix-bento-empty">正在读取{emptyGroupLabel}…</div>
{:else if entries.length === 0}
    <div class="ix-bento-empty">暂无{emptyGroupLabel}</div>
{:else}
    <div class="overview-chip-grid">
        {#each entries as entry (entry.name)}
            {@const dragKey = `${kind}:${entry.name}`}
            <button
                type="button"
                draggable="true"
                class="overview-chip"
                class:is-dragging={draggingKey === dragKey}
                title="点击查看内容；拖到页签栏或卡片外可拆分为专属页签"
                on:click={() => onSelect(entry.name)}
                on:dragstart={(ev) => onDragStart(entry.name, ev)}
                on:dragend={onDragEnd}
            >
                <span class="overview-chip-grip" aria-hidden="true">⋮⋮</span>
                <span class="overview-chip-prefix">{chipPrefix}</span>
                <span class="overview-chip-name">{entry.name}</span>
                <span class="overview-chip-count">{entry.count}</span>
            </button>
        {/each}
    </div>
{/if}

<style>
    .overview-chip-grid {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }

    .overview-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        max-width: 100%;
        padding: 7px 11px 7px 8px;
        border-radius: var(--home-bento-radius-card);
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        color: var(--home-text-hero);
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease, transform 0.14s ease, opacity 0.14s ease;
    }

    .overview-chip:hover {
        background: var(--home-glass-hover);
        border-color: var(--home-glass-border-hover);
        transform: translateY(-1px);
    }

    .overview-chip.is-dragging {
        opacity: 0.45;
    }

    .overview-chip-grip {
        font-size: 9px;
        letter-spacing: -1px;
        color: var(--home-text-sub);
        opacity: 0.34;
        cursor: grab;
        transition: opacity 0.14s ease;
    }

    .overview-chip:hover .overview-chip-grip {
        opacity: 0.82;
    }

    .overview-chip-prefix {
        font-size: 11.5px;
        color: var(--index-accent-primary);
        flex-shrink: 0;
    }

    .overview-chip-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .overview-chip-count {
        padding: 1px 6px;
        border-radius: 999px;
        background: var(--home-chip-active-bg);
        color: var(--index-accent-badge-text);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        font-weight: 600;
        flex-shrink: 0;
    }

    .drill-wrap {
        display: flex;
        flex-direction: column;
        gap: 10px;
    }

    .drill-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-bottom: 8px;
        border-bottom: 1px solid var(--home-glass-divider);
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
        border-color: var(--index-accent-primary);
        color: var(--home-text-hero);
    }

    .drill-sep {
        font-size: 11px;
        color: var(--home-text-sub);
        opacity: 0.55;
    }

    .drill-current {
        font-size: 12.5px;
        font-weight: 700;
        color: var(--home-text-hero);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        cursor: grab;
    }

    .drill-pin-btn {
        height: 24px;
        padding: 0 9px;
        border-radius: 6px;
        border: 1px solid var(--home-glass-border-strong);
        background: var(--home-chip-active-bg);
        color: var(--index-accent-primary);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        flex-shrink: 0;
        transition: border-color 0.14s ease;
    }

    .drill-pin-btn:hover {
        border-color: var(--index-accent-primary);
    }
</style>
