<script lang="ts">
    import { onMount } from "svelte";
    import type { App } from "siyuan";
    import { fetchKnowledgeHub, type KnowledgeHubData } from "../home-queries";
    import { openRootDocument } from "../home-actions";
    import { glanceDoc, handleGlanceClick } from "../home-glance";
    import { ht } from "../home-ui";
    import JumpCollectionPane from "./JumpCollectionPane.svelte";

    export let app: App;
    export let excludeDocId = "";

    type HubMode = "hot" | "backlinks";

    let mode: HubMode = "hot";
    let loading = false;
    let data: KnowledgeHubData | null = null;

    export async function refresh(): Promise<void> {
        loading = true;
        try {
            data = await fetchKnowledgeHub(12, excludeDocId);
        } finally {
            loading = false;
        }
    }

    $: items = data ? (mode === "hot" ? data.hotDocs : data.backlinkHubs) : [];
    $: maxScore = items.reduce((acc, it) => Math.max(acc, it.score), 0);

    onMount(() => {
        void refresh();
    });
</script>

<JumpCollectionPane
    {items}
    {loading}
    resetKey={mode}
    loadingText={ht("正在分析知识库热点…", "Analyzing knowledge hubs…")}
    emptyText={mode === "hot"
        ? ht("近 30 天暂无高频编辑文档", "No active documents in the last 30 days")
        : ht("知识库暂无双向链接引用记录", "No backlinks found in workspace")}
>
    <div slot="toolbar" class="khub-toolbar">
        <div class="khub-switch" role="tablist">
            <button
                type="button"
                role="tab"
                class="khub-tab"
                class:active={mode === "hot"}
                aria-selected={mode === "hot"}
                on:click={() => { mode = "hot"; }}
            >
                🔥 {ht("近期高频", "Hot 30d")}
            </button>
            <button
                type="button"
                role="tab"
                class="khub-tab"
                class:active={mode === "backlinks"}
                aria-selected={mode === "backlinks"}
                on:click={() => { mode = "backlinks"; }}
            >
                🔗 {ht("反链枢纽", "Backlinks")}
            </button>
        </div>
        <span class="khub-desc">
            {mode === "hot"
                ? ht("近 30 天打磨最密集的活跃文档", "Most actively edited in 30d")
                : ht("被双向链接引用最多的核心枢纽", "Most referenced hubs")}
        </span>
    </div>

    <button
        slot="item"
        let:item
        type="button"
        class="ix-bento-item khub-item"
        on:click={(ev) => handleGlanceClick(ev, () => glanceDoc(app, item.id, item.title), () => openRootDocument(app, item.id), "knowledge-hub")}
        title={`${item.notebookName}${item.hpath}`}
    >
        <span class="ix-bento-glyph">
            {#if item.iconIsImage}
                <img src={`/emojis/${item.iconText}`} alt="" />
            {:else}
                {item.iconText || "📄"}
            {/if}
        </span>
        <span class="khub-main">
            <span class="khub-title-row">
                <span class="ix-bento-item-title">{item.title}</span>
                <span class="khub-score">
                    {mode === "hot" ? ht(`${item.score} 块`, `${item.score} blks`) : ht(`${item.score} 引`, `${item.score} refs`)}
                </span>
            </span>
            <span class="khub-bar-row">
                <span class="khub-nb">{item.notebookName}</span>
                <span class="khub-track">
                    <span
                        class="khub-fill"
                        style={`width:${maxScore > 0 ? Math.max(8, Math.round((item.score / maxScore) * 100)) : 0}%`}
                    ></span>
                </span>
            </span>
        </span>
    </button>
</JumpCollectionPane>

<style>
    .khub-toolbar {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
    }

    .khub-desc {
        font-size: 11.5px;
        color: var(--home-text-sub);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    @container (max-width: 480px) {
        .khub-desc {
            display: none;
        }
    }

    .khub-switch {
        display: inline-flex;
        gap: 2px;
        padding: 2px;
        border-radius: 7px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
        flex-shrink: 0;
    }

    .khub-tab {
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

    .khub-tab.active {
        background: var(--home-glass-strong);
        color: var(--deck-chip-text, var(--home-text-hero));
    }

    .khub-item {
        align-items: center;
    }

    .khub-main {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 4px;
    }

    .khub-title-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }

    .khub-score {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        font-weight: 700;
        color: var(--deck-chip-text, var(--home-text-hero));
        flex-shrink: 0;
    }

    .khub-bar-row {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .khub-nb {
        font-size: 10.5px;
        color: var(--home-text-sub);
        max-width: 44%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex-shrink: 0;
    }

    .khub-track {
        flex: 1;
        height: 4px;
        border-radius: 999px;
        background: var(--home-glass-soft);
        overflow: hidden;
    }

    .khub-fill {
        display: block;
        height: 100%;
        border-radius: 999px;
        background: var(--deck-accent, var(--home-season-sakura));
        opacity: 0.86;
        transition: width 0.25s cubic-bezier(0.22, 1, 0.36, 1);
    }
</style>
