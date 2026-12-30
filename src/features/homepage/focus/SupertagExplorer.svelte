<script lang="ts">
    import type { App } from "siyuan";
    import {
        formatRelativeSiYuanTime,
        type SupertagEntityBlockItem,
        type WorkspaceSupertagSummary
    } from "../home-queries";
    import { openJumpBlock } from "../home-actions";
    import { glanceBlock, handleGlanceClick } from "../home-glance";
    import { getBlockTypeGlyph } from "../deck/deck-types";
    import { ht } from "../home-ui";
    import JumpCollectionPane from "../deck/JumpCollectionPane.svelte";

    export let app: App;
    export let devModeEnabled = false;
    export let entries: WorkspaceSupertagSummary[] = [];
    export let selectedName: string | null = null;
    export let drillItems: SupertagEntityBlockItem[] = [];
    export let loading = false;
    export let drillLoading = false;
    export let draggingKey: string | null = null;
    export let pinnedTabIds: Set<string> = new Set();

    export let onSelect: (name: string) => void;
    export let onBack: () => void;
    export let onPin: (name: string) => void;
    export let onDragStart: (name: string, ev: DragEvent) => void;
    export let onDragEnd: (ev: DragEvent) => void;

    let activeFilter = "";
    let lastSelectedName: string | null = null;

    $: if (selectedName !== lastSelectedName) {
        lastSelectedName = selectedName;
        activeFilter = "";
    }

    // 从当前 Supertag 实体中动态提炼状态值与子标签作为一键筛选胶囊
    $: filterOptions = (() => {
        const statuses = new Set<string>();
        const subtags = new Set<string>();
        for (const item of drillItems) {
            if (item.status) statuses.add(item.status);
            if (item.subtag) subtags.add(item.subtag);
        }
        const out: Array<{ key: string; label: string }> = [];
        for (const st of statuses) out.push({ key: `status:${st}`, label: st });
        for (const sub of subtags) out.push({ key: `sub:${sub}`, label: `.${sub}` });
        return out.slice(0, 6);
    })();

    $: filteredDrillItems = (() => {
        if (!activeFilter) return drillItems;
        if (activeFilter.startsWith("status:")) {
            const target = activeFilter.slice(7);
            return drillItems.filter(it => it.status === target);
        }
        if (activeFilter.startsWith("sub:")) {
            const target = activeFilter.slice(4);
            return drillItems.filter(it => it.subtag === target);
        }
        return drillItems;
    })();
</script>

{#if !devModeEnabled}
    <JumpCollectionPane
        items={[]}
        emptyText={ht("✦ 超级标签为实验功能，请在插件设置中开启「开发者模式」后使用", "✦ Supertags require Developer Mode in plugin settings")}
    >
        <span slot="toolbar" class="st-hint">
            {ht("✦ Index 超级标签实体工作台", "✦ Index Supertag Entity Explorer")}
        </span>
    </JumpCollectionPane>
{:else if selectedName}
    <JumpCollectionPane
        items={filteredDrillItems}
        loading={drillLoading}
        resetKey={`st:${selectedName}:${activeFilter}`}
        loadingText={ht("正在读取超级标签实体…", "Loading entities…")}
        emptyText={activeFilter
            ? ht("当前筛选条件下暂无匹配实体", "No entities match this filter")
            : ht(`暂无带有 #${selectedName} 超级标签的内容`, `No blocks with #${selectedName}`)}
    >
        <div slot="toolbar" class="st-drill-bar">
            <div class="st-crumb">
                <button type="button" class="st-back-btn" on:click={onBack}>
                    ← {ht("超级标签", "Supertags")}
                </button>
                <span class="st-sep">/</span>
                <span
                    class="st-current"
                    draggable="true"
                    title={ht("拖到页签栏固定为独立页签，或拖出卡片外拆分", "Drag to pin as tab or split into card")}
                    on:dragstart={(ev) => onDragStart(selectedName, ev)}
                    on:dragend={onDragEnd}
                >
                    ✦ #{selectedName}
                </span>
            </div>

            {#if filterOptions.length > 0}
                <div class="st-filters" role="tablist">
                    <button
                        type="button"
                        role="tab"
                        class="st-filter-pill"
                        class:active={activeFilter === ""}
                        aria-selected={activeFilter === ""}
                        on:click={() => { activeFilter = ""; }}
                    >
                        {ht("全部", "All")}
                    </button>
                    {#each filterOptions as opt (opt.key)}
                        <button
                            type="button"
                            role="tab"
                            class="st-filter-pill"
                            class:active={activeFilter === opt.key}
                            aria-selected={activeFilter === opt.key}
                            on:click={() => { activeFilter = activeFilter === opt.key ? "" : opt.key; }}
                        >
                            {opt.label}
                        </button>
                    {/each}
                </div>
            {/if}
        </div>

        <svelte:fragment slot="toolbar-right">
            {#if !pinnedTabIds.has(`supertag:${selectedName}`)}
                <button
                    type="button"
                    class="st-pin-btn"
                    on:click={() => onPin(selectedName)}
                    title={ht("将此超级标签固定为独立页签", "Pin as standalone tab")}
                >
                    + {ht("固定页签", "Pin")}
                </button>
            {/if}
        </svelte:fragment>

        <button
            slot="item"
            let:item
            type="button"
            class="ix-bento-item"
            on:click={(ev) => handleGlanceClick(ev, () => glanceBlock(app, item), () => openJumpBlock(app, item), "supertag-entity")}
            title={`${item.notebookName}${item.hpath}`}
        >
            <span class="ix-bento-glyph">
                {#if item.iconIsImage}
                    <img src={`/emojis/${item.iconText}`} alt="" />
                {:else if item.iconText}
                    {item.iconText}
                {:else}
                    <span class="st-type-glyph">{getBlockTypeGlyph(item.type)}</span>
                {/if}
            </span>
            <span class="ix-bento-main">
                <span class="st-entity-title-row">
                    <span class="ix-bento-item-title">{item.title}</span>
                    {#if item.status}
                        <span class="st-pill is-status">{item.status}</span>
                    {:else if item.subtag}
                        <span class="st-pill is-subtag">.{item.subtag}</span>
                    {/if}
                </span>
                <span class="ix-bento-item-meta">{item.notebookName}{item.hpath}</span>
            </span>
            {#if item.updated}
                <span class="ix-bento-item-time">{formatRelativeSiYuanTime(item.updated)}</span>
            {/if}
        </button>
    </JumpCollectionPane>
{:else}
    <JumpCollectionPane
        items={entries}
        {loading}
        resetKey="supertags-overview"
        loadingText={ht("正在读取超级标签…", "Loading supertags…")}
        emptyText={ht("暂无已启用的超级标签", "No enabled supertags")}
    >
        <span slot="toolbar" let:total class="st-hint">
            {ht(`共 ${total} 个超级标签 · 点击按属性筛选实体，拖拽可固定页签`, `${total} supertags · click to filter entities, drag to pin`)}
        </span>

        <button
            slot="item"
            let:item
            type="button"
            draggable="true"
            class="ix-bento-item st-overview-card"
            class:is-dragging={draggingKey === `supertag:${item.name}`}
            title={item.desc ? `#${item.name} · ${item.desc}` : `#${item.name}`}
            on:click={() => onSelect(item.name)}
            on:dragstart={(ev) => onDragStart(item.name, ev)}
            on:dragend={onDragEnd}
        >
            <span class="ix-bento-glyph st-glyph">✦</span>
            <span class="ix-bento-main">
                <span class="st-entity-title-row">
                    <span class="ix-bento-item-title">#{item.name}</span>
                    <span class="st-count-badge">{item.count}</span>
                </span>
                <span class="ix-bento-item-meta">
                    {#if item.subtagCount > 0}
                        {ht(`${item.subtagCount} 子标签`, `${item.subtagCount} subtags`)}{item.desc ? ` · ${item.desc}` : ""}
                    {:else if item.desc}
                        {item.desc}
                    {:else}
                        {ht(`${item.fieldCount} 个结构字段`, `${item.fieldCount} fields`)}
                    {/if}
                </span>
            </span>
            <span class="st-grip" aria-hidden="true">⋮⋮</span>
        </button>
    </JumpCollectionPane>
{/if}

<style>
    .st-hint {
        font-size: 11.5px;
        color: var(--home-text-sub);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .st-overview-card.is-dragging {
        opacity: 0.45;
    }

    .st-glyph {
        color: var(--deck-chip-text, var(--index-accent-primary));
        font-weight: 700;
    }

    .st-grip {
        font-size: 10px;
        letter-spacing: -1px;
        color: var(--home-text-sub);
        opacity: 0.3;
        cursor: grab;
        flex-shrink: 0;
        transition: opacity 0.14s ease;
    }

    .st-overview-card:hover .st-grip {
        opacity: 0.8;
    }

    .st-drill-bar {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
    }

    .st-crumb {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        flex-shrink: 0;
    }

    .st-back-btn {
        height: 24px;
        padding: 0 8px;
        border-radius: 6px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
    }

    .st-back-btn:hover {
        background: var(--home-glass-strong);
        border-color: var(--deck-accent, var(--index-accent-primary));
        color: var(--home-text-hero);
    }

    .st-sep {
        font-size: 11px;
        color: var(--home-text-sub);
        opacity: 0.5;
    }

    .st-current {
        font-size: 12px;
        font-weight: 700;
        color: var(--home-text-hero);
        cursor: grab;
        white-space: nowrap;
    }

    .st-filters {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        min-width: 0;
        overflow-x: auto;
        scrollbar-width: none;
    }

    .st-filters::-webkit-scrollbar {
        display: none;
    }

    @container (max-width: 480px) {
        .st-sep,
        .st-current {
            display: none;
        }
    }

    .st-filter-pill {
        height: 22px;
        padding: 0 7px;
        border-radius: 5px;
        border: 1px solid var(--home-glass-divider);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 10.5px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
        flex-shrink: 0;
        transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
    }

    .st-filter-pill.active {
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        border-color: var(--deck-border-tint, var(--home-glass-border-strong));
        color: var(--deck-chip-text, var(--index-accent-badge-text));
    }

    .st-pin-btn {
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
    }

    .st-pin-btn:hover {
        background: var(--home-glass-strong);
        border-color: var(--deck-accent, var(--index-accent-primary));
    }

    .st-entity-title-row {
        display: flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
    }

    .st-entity-title-row :global(.ix-bento-item-title) {
        flex: 0 1 auto;
        min-width: 0;
    }

    .st-count-badge {
        padding: 0 5px;
        border-radius: 999px;
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--index-accent-badge-text));
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        font-weight: 700;
        flex-shrink: 0;
    }

    .st-pill {
        flex-shrink: 0;
        padding: 1px 5px;
        border-radius: 4px;
        font-size: 9.5px;
        font-weight: 700;
        line-height: 1.35;
        white-space: nowrap;
    }

    .st-pill.is-status {
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--index-accent-badge-text));
    }

    .st-pill.is-subtag {
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
        color: var(--home-text-sub);
    }

    .st-type-glyph {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 700;
    }
</style>
