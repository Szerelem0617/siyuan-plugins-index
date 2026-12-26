<script context="module" lang="ts">
    export type WidgetPreviewKind =
        | "today-todos"
        | "recent-focus"
        | "bookmarks"
        | "tags"
        | "activity-heatmap"
        | "habit-strip"
        | "countdown"
        | "time-progress"
        | "serendipity"
        | "home-hero";

    export interface WidgetCatalogItem {
        key: WidgetPreviewKind;
        widgetId: string;
        name: string;
        desc: string;
        content: string;
    }

    export const DEFAULT_HERO_WIDGET_CONTENT = JSON.stringify({
        shortcuts: [
            {
                id: "sc-default-daily-note",
                kind: "cmd",
                label: "今日笔记",
                target: "index.openDailyNote",
                icon: "📅"
            }
        ]
    });

    export const TODAY_TODOS_WIDGET_CONTENT = JSON.stringify({
        tabs: [{ id: "today-todos", kind: "today-todos", label: "今日任务" }],
        activeTabId: "today-todos"
    });

    export const BOOKMARKS_WIDGET_CONTENT = JSON.stringify({
        tabs: [{ id: "bookmarks", kind: "bookmarks", label: "书签" }],
        activeTabId: "bookmarks"
    });

    export const TAGS_WIDGET_CONTENT = JSON.stringify({
        tabs: [{ id: "tags", kind: "tags", label: "标签" }],
        activeTabId: "tags"
    });

    export const HOMEPAGE_WIDGET_CATALOG: readonly WidgetCatalogItem[] = [
        {
            key: "today-todos",
            widgetId: "recent-focus",
            name: "今日任务",
            desc: "今日日记与今日新建待办分开聚合，支持卡内直勾与快记",
            content: TODAY_TODOS_WIDGET_CONTENT
        },
        {
            key: "recent-focus",
            widgetId: "recent-focus",
            name: "最近编辑与展示板",
            desc: "最近编辑、未完成待办、书签、标签与核心空间自由组合",
            content: "{}"
        },
        {
            key: "bookmarks",
            widgetId: "recent-focus",
            name: "书签浏览",
            desc: "默认展示全部书签，点击两步跳转，拖拽单项可拆分独立页签",
            content: BOOKMARKS_WIDGET_CONTENT
        },
        {
            key: "tags",
            widgetId: "recent-focus",
            name: "标签浏览",
            desc: "默认展示全部标签，点击两步跳转，拖拽单项可拆分独立页签",
            content: TAGS_WIDGET_CONTENT
        },
        {
            key: "activity-heatmap",
            widgetId: "activity-heatmap",
            name: "创作热力图",
            desc: "全年创作活跃度热力网格与连续打卡统计",
            content: "{}"
        },
        {
            key: "habit-strip",
            widgetId: "habit-strip",
            name: "每日习惯打卡",
            desc: "轻量每日习惯追踪条与连续坚持记录",
            content: "{}"
        },
        {
            key: "countdown",
            widgetId: "countdown",
            name: "倒计时与里程碑",
            desc: "重要日程、考试或项目节点倒计时",
            content: "{}"
        },
        {
            key: "time-progress",
            widgetId: "time-progress",
            name: "时光进度条",
            desc: "年、月、周、日时间进度直观可视化",
            content: "{}"
        },
        {
            key: "serendipity",
            widgetId: "serendipity",
            name: "知识偶遇与往年今日",
            desc: "随机漫步旧笔记与往年今日回顾",
            content: "{}"
        },
        {
            key: "home-hero",
            widgetId: "home-hero",
            name: "起始页头与搜索",
            desc: "时钟、天光云影控制器、全能搜索与快捷方式",
            content: DEFAULT_HERO_WIDGET_CONTENT
        }
    ];
</script>

<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import { ht, onModalEscape, portalToBody } from "./home-ui";

    export let existingKeys: Set<string> = new Set();
    export let onInsert: (item: WidgetCatalogItem) => Promise<boolean>;

    const dispatch = createEventDispatcher<{ close: void }>();

    let busy = false;

    function close(): void {
        if (busy) return;
        dispatch("close");
    }

    async function handleCardClick(item: WidgetCatalogItem): Promise<void> {
        if (busy) return;
        busy = true;
        try {
            const ok = await onInsert(item);
            if (ok) dispatch("close");
        } finally {
            busy = false;
        }
    }
</script>

<div
    use:portalToBody
    class="indexos-home-modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label={ht("添加主页组件", "Add Homepage Widget")}
    tabindex="-1"
    on:click|self={close}
    on:keydown={(ev) => onModalEscape(ev, close)}
>
    <div class="widget-picker-card indexos-home-modal-card indexos-glass-panel">
        <div class="picker-head">
            <div class="picker-head-text">
                <span class="indexos-home-modal-title">{ht("添加主页组件", "Add Homepage Widget")}</span>
                <span class="picker-subtitle">
                    {ht("点击组件卡片添加到主页，可用思源拖拽自由分栏排版", "Click a widget card to insert; drag blocks natively in SiYuan for columns")}
                </span>
            </div>

            <button type="button" class="indexos-home-modal-close" on:click={close} aria-label={ht("关闭", "Close")}>×</button>
        </div>

        <div class="picker-grid">
            {#each HOMEPAGE_WIDGET_CATALOG as item (item.key)}
                {@const alreadyInHome = existingKeys.has(item.key)}
                <button
                    type="button"
                    class="widget-card"
                    disabled={busy}
                    on:click={() => void handleCardClick(item)}
                >
                    <div class="widget-thumb" aria-hidden="true">
                        {#if item.key === "today-todos"}
                            <div class="mini-stack">
                                <div class="mini-sec-bar"><span class="mini-pill accent"></span><span class="mini-line xs"></span></div>
                                <div class="mini-row"><span class="mini-chk done"></span><span class="mini-line lg muted"></span></div>
                                <div class="mini-row"><span class="mini-chk"></span><span class="mini-line md"></span></div>
                                <div class="mini-sec-bar"><span class="mini-pill"></span><span class="mini-line xs"></span></div>
                                <div class="mini-row"><span class="mini-chk"></span><span class="mini-line sm"></span></div>
                            </div>
                        {:else if item.key === "recent-focus"}
                            <div class="mini-stack">
                                <div class="mini-tabs"><span class="mini-tab active"></span><span class="mini-tab"></span></div>
                                <div class="mini-cards-2x2">
                                    <span class="mini-tile"></span>
                                    <span class="mini-tile"></span>
                                    <span class="mini-tile"></span>
                                    <span class="mini-tile"></span>
                                </div>
                            </div>
                        {:else if item.key === "bookmarks" || item.key === "tags"}
                            <div class="mini-chips">
                                <span class="mini-chip accent"></span>
                                <span class="mini-chip"></span>
                                <span class="mini-chip sm"></span>
                                <span class="mini-chip"></span>
                                <span class="mini-chip accent sm"></span>
                                <span class="mini-chip"></span>
                            </div>
                        {:else if item.key === "activity-heatmap"}
                            <div class="mini-heat">
                                {#each [1, 3, 2, 0, 2, 4, 3, 1, 2, 0, 3, 4, 2, 1, 0, 2, 4, 3, 2, 1, 3, 2, 4, 1] as lvl}
                                    <span class={`mini-cell l${lvl}`}></span>
                                {/each}
                            </div>
                        {:else if item.key === "habit-strip"}
                            <div class="mini-habits">
                                <div class="mini-habit"><span class="mini-dot done"></span><span class="mini-line sm"></span><span class="mini-dot done"></span></div>
                                <div class="mini-habit"><span class="mini-dot done"></span><span class="mini-line md"></span><span class="mini-dot"></span></div>
                                <div class="mini-habit"><span class="mini-dot"></span><span class="mini-line sm"></span><span class="mini-dot done"></span></div>
                            </div>
                        {:else if item.key === "countdown"}
                            <div class="mini-countdown">
                                <div class="mini-cd-box">
                                    <span class="mini-cd-num">12</span>
                                    <span class="mini-line xs"></span>
                                </div>
                                <div class="mini-cd-box">
                                    <span class="mini-cd-num subtle">45</span>
                                    <span class="mini-line xs"></span>
                                </div>
                            </div>
                        {:else if item.key === "time-progress"}
                            <div class="mini-bars">
                                <div class="mini-bar-track"><span class="mini-bar-fill" style="width: 82%"></span></div>
                                <div class="mini-bar-track"><span class="mini-bar-fill" style="width: 64%"></span></div>
                                <div class="mini-bar-track"><span class="mini-bar-fill" style="width: 48%"></span></div>
                            </div>
                        {:else if item.key === "serendipity"}
                            <div class="mini-seren">
                                <span class="mini-line md"></span>
                                <span class="mini-line lg muted"></span>
                                <span class="mini-line sm muted"></span>
                            </div>
                        {:else}
                            <div class="mini-hero">
                                <span class="mini-clock">12:00</span>
                                <span class="mini-search-pill"></span>
                                <div class="mini-drops">
                                    <span class="mini-drop"></span>
                                    <span class="mini-drop"></span>
                                    <span class="mini-drop"></span>
                                </div>
                            </div>
                        {/if}

                        {#if alreadyInHome}
                            <span class="in-home-badge">{ht("已在主页", "Added")}</span>
                        {/if}
                    </div>

                    <div class="widget-info">
                        <span class="widget-name">{item.name}</span>
                        <span class="widget-desc">{item.desc}</span>
                    </div>
                </button>
            {/each}
        </div>
    </div>
</div>

<style>
    .widget-picker-card {
        width: min(650px, 100%);
        max-height: min(84vh, 680px);
        padding: 18px 20px;
        gap: 14px;
    }

    .picker-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
    }

    .picker-head-text {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
    }

    .picker-subtitle {
        font-size: 11.5px;
        color: var(--home-text-sub);
    }

    .picker-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px;
        overflow-y: auto;
        padding: 1px;
    }

    @media (max-width: 560px) {
        .picker-grid {
            grid-template-columns: 1fr;
        }
    }

    .widget-card {
        display: flex;
        flex-direction: column;
        gap: 9px;
        padding: 10px;
        border-radius: 11px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        color: var(--indexos-text-main);
        text-align: left;
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease, transform 0.14s ease, box-shadow 0.16s ease;
    }

    .widget-card:hover:not(:disabled) {
        border-color: var(--indexos-accent-primary);
        background: var(--home-glass-hover);
        box-shadow: var(--home-glass-specular), var(--home-glass-shadow-hover);
        transform: translateY(-1.5px);
    }

    .widget-card:disabled {
        opacity: 0.6;
        cursor: wait;
    }

    .widget-thumb {
        position: relative;
        height: 66px;
        padding: 8px 10px;
        box-sizing: border-box;
        border-radius: 8px;
        border: 1px solid var(--home-glass-divider);
        background: var(--home-glass-soft);
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
    }

    .in-home-badge {
        position: absolute;
        top: 6px;
        right: 6px;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 10px;
        font-weight: 600;
        line-height: 1.4;
        background: var(--home-glass-strong);
        border: 1px solid var(--home-glass-border);
        color: var(--home-text-sub);
    }

    .widget-info {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 0 2px;
    }

    .widget-name {
        font-size: 13px;
        font-weight: 700;
        color: var(--home-text-hero);
    }

    .widget-desc {
        font-size: 11px;
        line-height: 1.38;
        color: var(--home-text-sub);
    }

    /* ─── Bento 缩略图微件 ─── */
    .mini-stack {
        width: 100%;
        display: flex;
        flex-direction: column;
        gap: 5px;
    }

    .mini-sec-bar,
    .mini-row,
    .mini-tabs {
        display: flex;
        align-items: center;
        gap: 5px;
    }

    .mini-pill {
        width: 16px;
        height: 4px;
        border-radius: 999px;
        background: var(--home-glass-border-strong);
    }

    .mini-pill.accent {
        background: var(--indexos-accent-primary);
    }

    .mini-chk {
        width: 8px;
        height: 8px;
        border-radius: 999px;
        border: 1.4px solid var(--home-glass-border-strong);
        flex-shrink: 0;
    }

    .mini-chk.done {
        border-color: var(--indexos-status-success);
        background: var(--indexos-status-success);
    }

    .mini-line {
        height: 5px;
        border-radius: 999px;
        background: var(--home-glass-border-strong);
    }

    .mini-line.xs { width: 22%; }
    .mini-line.sm { width: 42%; }
    .mini-line.md { width: 64%; }
    .mini-line.lg { width: 82%; }
    .mini-line.muted { opacity: 0.45; }

    .mini-tab {
        width: 28px;
        height: 7px;
        border-radius: 4px;
        background: var(--home-glass-divider);
    }

    .mini-tab.active {
        background: var(--indexos-accent-primary);
        opacity: 0.72;
    }

    .mini-cards-2x2 {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 5px;
    }

    .mini-tile {
        height: 15px;
        border-radius: 4px;
        background: var(--home-glass-strong);
        border: 1px solid var(--home-glass-border);
    }

    .mini-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        width: 90%;
        justify-content: center;
    }

    .mini-chip {
        width: 40px;
        height: 14px;
        border-radius: 5px;
        background: var(--home-glass-strong);
        border: 1px solid var(--home-glass-border);
    }

    .mini-chip.sm {
        width: 28px;
    }

    .mini-chip.accent {
        border-color: var(--indexos-accent-primary);
        background: var(--home-chip-active-bg);
    }

    .mini-heat {
        display: grid;
        grid-template-columns: repeat(8, 1fr);
        gap: 4px;
        width: 86%;
    }

    .mini-cell {
        height: 10px;
        border-radius: 2.5px;
        background: var(--home-glass-divider);
    }

    .mini-cell.l1 { background: rgba(74, 144, 217, 0.25); }
    .mini-cell.l2 { background: rgba(74, 144, 217, 0.48); }
    .mini-cell.l3 { background: rgba(74, 144, 217, 0.72); }
    .mini-cell.l4 { background: var(--indexos-accent-primary); }

    .mini-habits {
        width: 100%;
        display: flex;
        flex-direction: column;
        gap: 6px;
    }

    .mini-habit {
        display: flex;
        align-items: center;
        gap: 6px;
    }

    .mini-dot {
        width: 9px;
        height: 9px;
        border-radius: 999px;
        border: 1.4px solid var(--home-glass-border-strong);
    }

    .mini-dot.done {
        background: var(--indexos-accent-primary);
        border-color: var(--indexos-accent-primary);
    }

    .mini-countdown {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 8px;
        width: 82%;
    }

    .mini-cd-box {
        padding: 5px 8px;
        border-radius: 6px;
        background: var(--home-glass-strong);
        border: 1px solid var(--home-glass-border);
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 3px;
    }

    .mini-cd-num {
        font-size: 16px;
        font-weight: 700;
        line-height: 1;
        color: var(--indexos-accent-primary);
        font-variant-numeric: tabular-nums;
    }

    .mini-cd-num.subtle {
        color: var(--home-text-hero);
        opacity: 0.75;
    }

    .mini-bars {
        width: 90%;
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .mini-bar-track {
        width: 100%;
        height: 6px;
        border-radius: 999px;
        background: var(--home-glass-divider);
        overflow: hidden;
    }

    .mini-bar-fill {
        display: block;
        height: 100%;
        border-radius: 999px;
        background: var(--indexos-accent-primary);
        opacity: 0.78;
    }

    .mini-seren {
        width: 88%;
        padding: 8px 10px;
        border-radius: 7px;
        background: var(--home-glass-strong);
        border: 1px solid var(--home-glass-border);
        display: flex;
        flex-direction: column;
        gap: 5px;
    }

    .mini-hero {
        width: 100%;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 5px;
    }

    .mini-clock {
        font-size: 13px;
        font-weight: 600;
        line-height: 1;
        color: var(--home-text-hero);
        font-variant-numeric: tabular-nums;
    }

    .mini-search-pill {
        width: 68%;
        height: 10px;
        border-radius: 999px;
        background: var(--home-glass-strong);
        border: 1px solid var(--home-glass-border-strong);
    }

    .mini-drops {
        display: flex;
        gap: 6px;
    }

    .mini-drop {
        width: 11px;
        height: 11px;
        border-radius: 999px;
        background: var(--home-glass-strong);
        border: 1px solid var(--home-glass-border);
    }
</style>
