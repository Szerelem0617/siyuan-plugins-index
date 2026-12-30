<script lang="ts">
    import { onMount } from "svelte";
    import type { App } from "siyuan";
    import {
        fetchWorkspaceDatabases,
        formatRelativeSiYuanTime,
        type WorkspaceDatabaseItem
    } from "../home-queries";
    import { openJumpBlock } from "../home-actions";
    import { glanceBlock, handleGlanceClick } from "../home-glance";
    import { ht } from "../home-ui";
    import JumpCollectionPane from "./JumpCollectionPane.svelte";

    export let app: App;

    type SortMode = "rows" | "updated";

    let sortMode: SortMode = "rows";
    let loading = false;
    let databases: WorkspaceDatabaseItem[] = [];

    export async function refresh(): Promise<void> {
        loading = true;
        try {
            databases = await fetchWorkspaceDatabases(24);
        } finally {
            loading = false;
        }
    }

    function layoutGlyph(layout: string): string {
        switch (layout) {
            case "kanban": return "◫";
            case "gallery": return "▦";
            case "calendar": return "📅";
            case "list": return "≡";
            default: return "⊞";
        }
    }

    function toJumpBlock(db: WorkspaceDatabaseItem) {
        return {
            id: db.blockId,
            rootId: db.rootId,
            type: "av",
            title: db.name,
            notebookName: db.notebookName,
            hpath: db.hpath,
            iconText: layoutGlyph(db.primaryLayout),
            iconIsImage: false,
            updated: db.updated
        };
    }

    $: sortedItems = [...databases].sort((a, b) => {
        if (sortMode === "updated") {
            return b.updated.localeCompare(a.updated);
        }
        if (b.rowCount !== a.rowCount) return b.rowCount - a.rowCount;
        return b.updated.localeCompare(a.updated);
    });

    $: totalRows = databases.reduce((sum, db) => sum + db.rowCount, 0);
    $: maxRows = databases.reduce((max, db) => Math.max(max, db.rowCount), 0);

    onMount(() => {
        void refresh();
    });
</script>

<JumpCollectionPane
    items={sortedItems}
    {loading}
    resetKey={sortMode}
    loadingText={ht("正在扫描工作区数据库…", "Scanning databases…")}
    emptyText={ht("工作区暂无思源属性视图（数据库）", "No Attribute View databases found")}
>
    <div slot="toolbar" class="dbp-toolbar">
        <div class="dbp-switch" role="tablist">
            <button
                type="button"
                role="tab"
                class="dbp-tab"
                class:active={sortMode === "rows"}
                aria-selected={sortMode === "rows"}
                on:click={() => { sortMode = "rows"; }}
            >
                {ht("按条数", "By Rows")}
            </button>
            <button
                type="button"
                role="tab"
                class="dbp-tab"
                class:active={sortMode === "updated"}
                aria-selected={sortMode === "updated"}
                on:click={() => { sortMode = "updated"; }}
            >
                {ht("最近更新", "Recent")}
            </button>
        </div>
        <span class="dbp-summary">
            {#if databases.length > 0}
                {ht(`共 ${databases.length} 个数据库 · ${totalRows} 条记录`, `${databases.length} DBs · ${totalRows} rows`)}
            {:else}
                {ht("思源属性视图（AV）直达", "SiYuan Attribute Views")}
            {/if}
        </span>
    </div>

    <button
        slot="item"
        let:item
        type="button"
        class="ix-bento-item dbp-item"
        on:click={(ev) => {
            const blk = toJumpBlock(item);
            handleGlanceClick(ev, () => glanceBlock(app, blk), () => openJumpBlock(app, blk), "av-database");
        }}
        title={`${item.name} · ${item.notebookName}${item.hpath}（${item.rowCount} 条 / ${item.colCount} 列 / ${item.viewCount} 视图）`}
    >
        <span class="ix-bento-glyph dbp-glyph">{layoutGlyph(item.primaryLayout)}</span>
        <span class="dbp-main">
            <span class="dbp-title-row">
                <span class="ix-bento-item-title">{item.name}</span>
                <span class="dbp-count">{ht(`${item.rowCount} 条`, `${item.rowCount}`)}</span>
            </span>
            <span class="dbp-bar-row">
                <span class="dbp-meta">
                    {sortMode === "updated" && item.updated
                        ? formatRelativeSiYuanTime(item.updated)
                        : `${item.notebookName} · ${item.viewCount}${ht("视图", "v")}`}
                </span>
                <span class="dbp-track">
                    <span
                        class="dbp-fill"
                        style={`width:${maxRows > 0 && item.rowCount > 0 ? Math.max(8, Math.round((item.rowCount / maxRows) * 100)) : 0}%`}
                    ></span>
                </span>
            </span>
        </span>
    </button>
</JumpCollectionPane>

<style>
    .dbp-toolbar {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
    }

    .dbp-switch {
        display: inline-flex;
        gap: 2px;
        padding: 2px;
        border-radius: 7px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
        flex-shrink: 0;
    }

    .dbp-tab {
        height: 22px;
        padding: 0 8px;
        border: none;
        border-radius: 5px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.14s ease, color 0.14s ease;
    }

    .dbp-tab.active {
        background: var(--home-glass-strong);
        color: var(--deck-chip-text, var(--home-text-hero));
    }

    .dbp-summary {
        font-size: 11.5px;
        color: var(--home-text-sub);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
    }

    @container (max-width: 480px) {
        .dbp-summary {
            display: none;
        }
    }

    .dbp-item {
        align-items: center;
    }

    .dbp-glyph {
        color: var(--deck-chip-text, var(--index-accent-primary));
        font-weight: 700;
    }

    .dbp-main {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 4px;
    }

    .dbp-title-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }

    .dbp-count {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        font-weight: 700;
        color: var(--deck-chip-text, var(--home-text-hero));
        flex-shrink: 0;
    }

    .dbp-bar-row {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .dbp-meta {
        font-size: 10.5px;
        color: var(--home-text-sub);
        max-width: 54%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex-shrink: 0;
    }

    .dbp-track {
        flex: 1;
        height: 4px;
        border-radius: 999px;
        background: var(--home-glass-soft);
        overflow: hidden;
    }

    .dbp-fill {
        display: block;
        height: 100%;
        border-radius: 999px;
        background: var(--deck-accent, var(--home-season-sakura));
        opacity: 0.86;
        transition: width 0.25s cubic-bezier(0.22, 1, 0.36, 1);
    }
</style>
