<script lang="ts">
    import { createEventDispatcher, onMount } from "svelte";
    import { fetchActivityHeatmap, type ActivityHeatmapData } from "../home-queries";
    import { ht } from "../home-ui";
    import type { HeatmapTabConfig } from "./deck-types";

    type RangeMode = "half" | "year";

    export let config: HeatmapTabConfig = {};

    const dispatch = createEventDispatcher<{ change: HeatmapTabConfig }>();

    let range: RangeMode = config.range === "year" ? "year" : "half";
    let loading = true;
    let data: ActivityHeatmapData = {
        countsByDate: {},
        totalEdits: 0,
        activeDays: 0,
        currentStreak: 0,
        maxDaily: 0
    };
    let hoveredCell: { dateKey: string; count: number } | null = null;

    interface HeatCell {
        dateKey: string;
        count: number;
        level: 0 | 1 | 2 | 3 | 4;
        isFuture: boolean;
    }

    function setRange(next: RangeMode): void {
        if (range === next) return;
        range = next;
        dispatch("change", { range });
        void loadHeatmap(true);
    }

    function formatKey(d: Date): string {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }

    function calcLevel(count: number, maxDaily: number): 0 | 1 | 2 | 3 | 4 {
        if (count <= 0) return 0;
        const cap = Math.max(8, maxDaily);
        const ratio = count / cap;
        if (ratio <= 0.25) return 1;
        if (ratio <= 0.5) return 2;
        if (ratio <= 0.78) return 3;
        return 4;
    }

    $: totalWeeks = range === "year" ? 52 : 26;

    $: gridModel = (() => {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const todayMs = today.getTime();

        const end = new Date(today);
        end.setDate(end.getDate() + (6 - end.getDay()));

        const start = new Date(end);
        start.setDate(start.getDate() - totalWeeks * 7 + 1);

        const weeks: HeatCell[][] = [];
        const monthLabels: Array<{ col: number; label: string }> = [];
        let lastMonth = -1;

        const cursor = new Date(start);
        for (let w = 0; w < totalWeeks; w++) {
            const col: HeatCell[] = [];
            for (let d = 0; d < 7; d++) {
                const key = formatKey(cursor);
                const isFuture = cursor.getTime() > todayMs;
                const count = isFuture ? 0 : (data.countsByDate[key] || 0);
                if (d === 0) {
                    const m = cursor.getMonth();
                    if (m !== lastMonth) {
                        monthLabels.push({ col: w, label: `${m + 1}月` });
                        lastMonth = m;
                    }
                }
                col.push({
                    dateKey: key,
                    count,
                    level: isFuture ? 0 : calcLevel(count, data.maxDaily),
                    isFuture
                });
                cursor.setDate(cursor.getDate() + 1);
            }
            weeks.push(col);
        }

        return { weeks, monthLabels };
    })();

    const HEATMAP_REFRESH_MIN_MS = 120_000;
    let lastLoadedAt = 0;

    async function loadHeatmap(force = false): Promise<void> {
        const now = Date.now();
        if (!force && lastLoadedAt > 0 && now - lastLoadedAt < HEATMAP_REFRESH_MIN_MS) return;
        loading = true;
        try {
            data = await fetchActivityHeatmap(range === "year" ? 370 : 190);
            lastLoadedAt = Date.now();
        } finally {
            loading = false;
        }
    }

    export async function refresh(force = false): Promise<void> {
        await loadHeatmap(force);
    }

    onMount(() => {
        void loadHeatmap(true);
    });
</script>

<div class="hm-wrap">
    <div class="hm-toolbar">
        <span class="hover-readout">
            {#if hoveredCell}
                {hoveredCell.dateKey} · <strong>{hoveredCell.count}</strong> {ht("个更新块", "blocks")}
            {:else if loading && lastLoadedAt === 0}
                {ht("正在统计活跃度…", "Loading activity…")}
            {:else}
                {ht(`近${range === "year" ? "一年" : "半年"}共`, range === "year" ? "Past year:" : "Past 6m:")} <strong>{data.totalEdits}</strong> {ht("次块更新", "edits")}
            {/if}
        </span>

        <div class="hm-controls">
            <div class="stat-pills">
                <span class="stat-pill" title={ht("累计活跃天数", "Active days")}>
                    {ht("活跃", "Active")} <strong>{data.activeDays}</strong>{ht("天", "d")}
                </span>
                <span class="stat-pill streak" title={ht("当前连续活跃天数", "Current streak")}>
                    {ht("连续", "Streak")} <strong>{data.currentStreak}</strong>{ht("天", "d")}
                </span>
            </div>

            <div class="range-switch" role="group" aria-label={ht("时间范围", "Range")}>
                <button
                    type="button"
                    class="range-btn"
                    class:active={range === "half"}
                    on:click={() => setRange("half")}
                >
                    {ht("半年", "6M")}
                </button>
                <button
                    type="button"
                    class="range-btn"
                    class:active={range === "year"}
                    on:click={() => setRange("year")}
                >
                    {ht("全年", "1Y")}
                </button>
            </div>
        </div>
    </div>

    <div class="heatmap-scroll">
        <div class="heatmap-canvas">
            <div class="month-row" style={`grid-template-columns: repeat(${totalWeeks}, 1fr);`}>
                {#each gridModel.monthLabels as ml (ml.col)}
                    <span class="month-label" style={`grid-column: ${ml.col + 1};`}>{ml.label}</span>
                {/each}
            </div>

            <div class="matrix-wrap">
                <div class="weekday-col" aria-hidden="true">
                    <span></span>
                    <span>一</span>
                    <span></span>
                    <span>三</span>
                    <span></span>
                    <span>五</span>
                    <span></span>
                </div>

                <div class="weeks-grid" style={`grid-template-columns: repeat(${totalWeeks}, minmax(10px, 1fr));`}>
                    {#each gridModel.weeks as week, wIdx (wIdx)}
                        <div class="week-col">
                            {#each week as cell (cell.dateKey)}
                                <div
                                    class={`heat-cell lvl-${cell.level}`}
                                    class:is-future={cell.isFuture}
                                    role="img"
                                    aria-label={`${cell.dateKey}: ${cell.count} 个更新块`}
                                    title={cell.isFuture ? "" : `${cell.dateKey} · ${cell.count} 个更新块`}
                                    on:mouseenter={() => { if (!cell.isFuture) hoveredCell = { dateKey: cell.dateKey, count: cell.count }; }}
                                    on:mouseleave={() => { hoveredCell = null; }}
                                ></div>
                            {/each}
                        </div>
                    {/each}
                </div>
            </div>
        </div>
    </div>

    <div class="heatmap-footer">
        <span class="legend-note">{ht("按每日更新块数统计", "Daily updated blocks")}</span>
        <div class="legend-scale">
            <span>{ht("少", "Less")}</span>
            <span class="heat-cell lvl-0"></span>
            <span class="heat-cell lvl-1"></span>
            <span class="heat-cell lvl-2"></span>
            <span class="heat-cell lvl-3"></span>
            <span class="heat-cell lvl-4"></span>
            <span>{ht("多", "More")}</span>
        </div>
    </div>
</div>

<style>
    .hm-wrap {
        display: flex;
        flex-direction: column;
        gap: 10px;
    }

    .hm-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 8px;
    }

    .hover-readout {
        font-size: 11.5px;
        color: var(--home-text-sub);
    }

    .hover-readout strong {
        color: var(--index-accent-primary);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }

    .hm-controls {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
    }

    .stat-pills {
        display: inline-flex;
        align-items: center;
        gap: 6px;
    }

    .stat-pill {
        font-size: 11px;
        color: var(--home-text-sub);
        padding: 2px 8px;
        border-radius: 3px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
    }

    .stat-pill strong {
        color: var(--home-text-hero);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }

    .stat-pill.streak {
        background: var(--home-chip-active-bg);
        color: var(--index-accent-badge-text);
    }

    .stat-pill.streak strong {
        color: var(--index-accent-badge-text);
    }

    .range-switch {
        display: inline-flex;
        padding: 2px;
        border-radius: 8px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
    }

    .range-btn {
        height: 22px;
        padding: 0 9px;
        border: none;
        border-radius: 6px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
    }

    .range-btn.active {
        background: var(--home-glass-strong);
        color: var(--home-text-hero);
        box-shadow: 0 1px 4px rgba(15, 36, 59, 0.07);
    }

    .heatmap-scroll {
        overflow-x: auto;
        padding-bottom: 2px;
    }

    .heatmap-canvas {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 340px;
    }

    .month-row {
        display: grid;
        gap: 3px;
        padding-left: 20px;
        height: 14px;
    }

    .month-label {
        font-size: 10px;
        color: var(--home-text-sub);
        white-space: nowrap;
        line-height: 14px;
    }

    .matrix-wrap {
        display: flex;
        align-items: stretch;
        gap: 6px;
    }

    .weekday-col {
        width: 14px;
        flex-shrink: 0;
        display: grid;
        grid-template-rows: repeat(7, 1fr);
        gap: 3px;
        font-size: 9.5px;
        color: var(--home-text-sub);
        opacity: 0.78;
        align-items: center;
    }

    .weeks-grid {
        flex: 1;
        display: grid;
        gap: 3px;
    }

    .week-col {
        display: grid;
        grid-template-rows: repeat(7, 1fr);
        gap: 3px;
    }

    .heat-cell {
        width: 100%;
        aspect-ratio: 1;
        min-width: 10px;
        max-width: 15px;
        border-radius: 3.5px;
        border: 1px solid rgba(161, 196, 230, 0.22);
        transition: transform 0.12s ease, border-color 0.12s ease;
    }

    .heat-cell:not(.is-future):hover {
        transform: scale(1.22);
        border-color: var(--index-accent-primary);
        z-index: 2;
    }

    .heat-cell.is-future {
        opacity: 0;
        pointer-events: none;
    }

    .heat-cell.lvl-0 {
        background: var(--home-glass-soft);
    }

    .heat-cell.lvl-1 {
        background: rgba(161, 196, 230, 0.42);
    }

    .heat-cell.lvl-2 {
        background: rgba(96, 165, 250, 0.62);
    }

    .heat-cell.lvl-3 {
        background: rgba(56, 130, 218, 0.82);
    }

    .heat-cell.lvl-4 {
        background: var(--index-accent-primary);
        box-shadow: 0 0 8px var(--index-accent-glow);
    }

    .heatmap-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 10.5px;
        color: var(--home-text-sub);
    }

    .legend-scale {
        display: inline-flex;
        align-items: center;
        gap: 4px;
    }

    .legend-scale .heat-cell {
        width: 11px;
        height: 11px;
        min-width: 11px;
        pointer-events: none;
    }
</style>
