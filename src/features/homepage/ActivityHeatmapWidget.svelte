<script lang="ts">
    import { onMount } from "svelte";
    import { fetchActivityHeatmap, type ActivityHeatmapData } from "./home-queries";

    type RangeMode = "half" | "year";

    interface HeatmapPersistedConfig {
        range?: RangeMode;
    }

    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;

    let range: RangeMode = "half";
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

    function parseConfig(raw: string): void {
        try {
            const parsed = JSON.parse(raw || "{}") as HeatmapPersistedConfig;
            if (parsed?.range === "half" || parsed?.range === "year") {
                range = parsed.range;
            }
        } catch {
            // keep default
        }
    }

    function setRange(next: RangeMode): void {
        if (range === next) return;
        range = next;
        setContent?.(JSON.stringify({ range }));
        void refresh();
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

        // 对齐到包含今天的最后一周周六，往前推 totalWeeks 周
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

    export async function refresh(): Promise<void> {
        loading = true;
        try {
            data = await fetchActivityHeatmap(range === "year" ? 370 : 190);
        } finally {
            loading = false;
        }
    }

    parseConfig(content);

    onMount(() => {
        void refresh();
    });
</script>

<div class="heatmap-panel indexos-glass-panel">
    <header class="heatmap-header">
        <div class="title-group">
            <span class="title-icon" aria-hidden="true">❖</span>
            <span class="title-text">创作热力图</span>
            <span class="hover-readout">
                {#if hoveredCell}
                    {hoveredCell.dateKey} · <strong>{hoveredCell.count}</strong> 个更新块
                {:else}
                    近 {range === "year" ? "一年" : "半年"}共 <strong>{data.totalEdits}</strong> 次块更新
                {/if}
            </span>
        </div>

        <div class="header-right">
            <div class="stat-pills">
                <span class="stat-pill" title="累计活跃天数">
                    活跃 <strong>{data.activeDays}</strong> 天
                </span>
                <span class="stat-pill streak" title="当前连续活跃天数">
                    连续 <strong>{data.currentStreak}</strong> 天
                </span>
            </div>

            <div class="range-switch" role="group" aria-label="时间范围">
                <button
                    type="button"
                    class="range-btn"
                    class:active={range === "half"}
                    on:click={() => setRange("half")}
                >
                    半年
                </button>
                <button
                    type="button"
                    class="range-btn"
                    class:active={range === "year"}
                    on:click={() => setRange("year")}
                >
                    全年
                </button>
            </div>

            <button
                type="button"
                class="refresh-btn"
                on:click={() => void refresh()}
                disabled={loading}
                title="刷新统计"
                aria-label="刷新统计"
            >
                {loading ? "…" : "↻"}
            </button>
        </div>
    </header>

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

    <footer class="heatmap-footer">
        <span class="legend-note">按每日更新块数统计</span>
        <div class="legend-scale">
            <span>少</span>
            <span class="heat-cell lvl-0"></span>
            <span class="heat-cell lvl-1"></span>
            <span class="heat-cell lvl-2"></span>
            <span class="heat-cell lvl-3"></span>
            <span class="heat-cell lvl-4"></span>
            <span>多</span>
        </div>
    </footer>
</div>

<style>
    .heatmap-panel {
        display: flex;
        flex-direction: column;
        width: 100%;
        overflow: hidden;
        user-select: none;
        font-family: var(--b3-font-family);
    }

    .heatmap-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        min-height: var(--home-bento-header-height);
        padding: 7px var(--home-bento-px);
        box-sizing: border-box;
        border-bottom: 1px solid var(--home-glass-divider);
    }

    .title-group {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
    }

    .title-icon {
        font-size: 13px;
        color: var(--indexos-accent-primary);
    }

    .title-text {
        font-size: 13px;
        font-weight: 700;
        color: var(--home-text-hero);
    }

    .hover-readout {
        font-size: 11.5px;
        color: var(--home-text-sub);
    }

    .hover-readout strong {
        color: var(--indexos-accent-primary);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }

    .header-right {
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
        color: var(--indexos-accent-badge-text);
    }

    .stat-pill.streak strong {
        color: var(--indexos-accent-badge-text);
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

    .refresh-btn {
        width: 26px;
        height: 26px;
        border-radius: var(--home-bento-radius-control);
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 12px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
    }

    .refresh-btn:hover:not(:disabled) {
        background: var(--home-glass-strong);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
    }

    .heatmap-scroll {
        padding: 14px 16px 8px;
        overflow-x: auto;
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
        border-color: var(--indexos-accent-primary);
        z-index: 2;
    }

    .heat-cell.is-future {
        opacity: 0;
        pointer-events: none;
    }

    /* 水滴冰蓝 5 级热力色阶（同时适配深浅双主题） */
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
        background: var(--indexos-accent-primary);
        box-shadow: 0 0 8px var(--indexos-accent-glow);
    }

    .heatmap-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 6px 16px 12px;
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
