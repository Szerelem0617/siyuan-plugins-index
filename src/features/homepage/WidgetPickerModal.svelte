<script context="module" lang="ts">
    export type WidgetPreviewKind =
        | "recent-focus"
        | "activity-heatmap"
        | "habit-strip"
        | "time-milestones"
        | "serendipity"
        | "home-hero";

    export interface WidgetCatalogItem {
        key: WidgetPreviewKind;
        widgetId: string;
        name: string;
        nameEn: string;
        desc: string;
        descEn: string;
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

    export const HOMEPAGE_WIDGET_CATALOG: readonly WidgetCatalogItem[] = [
        {
            key: "recent-focus",
            widgetId: "recent-focus",
            name: "最近编辑与展示板",
            nameEn: "Recent & Focus Board",
            desc: "最近编辑、今日任务、待办、书签、标签、Supertag 与核心空间自由组合",
            descEn: "Combine recent docs, today's tasks, todos, bookmarks, tags, and spaces",
            content: "{}"
        },
        {
            key: "activity-heatmap",
            widgetId: "activity-heatmap",
            name: "创作热力图",
            nameEn: "Activity Heatmap",
            desc: "全年创作活跃度热力网格与连续打卡统计",
            descEn: "Annual writing activity heatmap and streak stats",
            content: "{}"
        },
        {
            key: "habit-strip",
            widgetId: "habit-strip",
            name: "每日习惯打卡",
            nameEn: "Daily Habits",
            desc: "打卡数据写入当日日记属性，支持计次与真实连续统计",
            descEn: "Check-ins saved to daily note attributes with real SQL streaks",
            content: "{}"
        },
        {
            key: "time-milestones",
            widgetId: "time-milestones",
            name: "时间与里程碑",
            nameEn: "Time & Milestones",
            desc: "年/月/周/日时光进度与重要节点倒计时合一",
            descEn: "Year/month/week/day progress bars and milestone countdowns",
            content: "{}"
        },
        {
            key: "serendipity",
            widgetId: "serendipity",
            name: "知识回顾与闪卡",
            nameEn: "Review & Flashcards",
            desc: "思源闪卡待复习总览、随机漫步旧笔记（可一键制卡）与往年今日回顾",
            descEn: "SiYuan flashcard due summary, random note walk, and On This Day",
            content: "{}"
        },
        {
            key: "home-hero",
            widgetId: "home-hero",
            name: "起始页头与搜索",
            nameEn: "Hero & OmniSearch",
            desc: "时钟、天光云影控制器、全能搜索与快捷方式",
            descEn: "Clock, Sky & Cloud controls, OmniSearch, and shortcuts",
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

    $: visibleCatalog = HOMEPAGE_WIDGET_CATALOG.filter(
        item => !(item.key === "home-hero" && existingKeys.has("home-hero"))
    );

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
            {#each visibleCatalog as item (item.key)}
                {@const alreadyInHome = existingKeys.has(item.key)}
                <button
                    type="button"
                    class="widget-card"
                    disabled={busy}
                    on:click={() => void handleCardClick(item)}
                >
                    <div class="widget-thumb" aria-hidden="true">
                        {#if item.key === "recent-focus"}
                            <div class="mini-stack">
                                <div class="mini-tabs"><span class="mini-tab active"></span><span class="mini-tab"></span></div>
                                <div class="mini-cards-2x2">
                                    <span class="mini-tile"></span>
                                    <span class="mini-tile"></span>
                                    <span class="mini-tile"></span>
                                    <span class="mini-tile"></span>
                                </div>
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
                        {:else if item.key === "time-milestones"}
                            <div class="mini-tm">
                                <div class="mini-bars">
                                    <div class="mini-bar-track"><span class="mini-bar-fill" style="width: 78%"></span></div>
                                    <div class="mini-bar-track"><span class="mini-bar-fill" style="width: 54%"></span></div>
                                </div>
                                <div class="mini-cd-box">
                                    <span class="mini-cd-num">12</span>
                                    <span class="mini-line xs"></span>
                                </div>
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
                        <span class="widget-name">{ht(item.name, item.nameEn)}</span>
                        <span class="widget-desc">{ht(item.desc, item.descEn)}</span>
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

    .mini-tabs {
        display: flex;
        align-items: center;
        gap: 5px;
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

    .mini-tm {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 90%;
    }

    .mini-cd-box {
        width: 46px;
        flex-shrink: 0;
        padding: 5px 6px;
        border-radius: 6px;
        background: var(--home-glass-strong);
        border: 1px solid var(--home-glass-border);
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 3px;
    }

    .mini-cd-num {
        font-size: 15px;
        font-weight: 700;
        line-height: 1;
        color: var(--indexos-accent-primary);
        font-variant-numeric: tabular-nums;
    }

    .mini-bars {
        flex: 1;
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
