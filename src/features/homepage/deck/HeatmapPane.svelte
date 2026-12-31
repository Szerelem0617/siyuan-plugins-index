<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import type { App } from "siyuan";
    import {
        fetchDocsByDateKey,
        fetchMonthlyCalendarActivity,
        formatRelativeSiYuanTime,
        type MonthlyCalendarActivity,
        type WorkspaceDocSummary
    } from "../home-queries";
    import { openRootDocument } from "../home-actions";
    import { glanceDoc, handleGlanceClick } from "../home-glance";
    import { fetchDayRetroSummary, type DayRetroSummary } from "../home-knowledge";
    import { formatDurationHours, getISOWeekKey, getMondayKey } from "../home-timeplan";
    import { formatDateKey } from "../home-utils";
    import { ht, isZhLocale, onHomeDataChanged, requestFocusHomepageTab } from "../home-ui";
    import {
        WEEKLY_METRICS,
        weeklyReviewStore,
        type MonthlyRadarSummary,
        type WeeklyMetricKey
    } from "../home-weekly-review";

    export let app: App;
    export let excludeDocId = "";

    interface CalDayCell {
        key: string;
        day: number;
        inMonth: boolean;
        isToday: boolean;
        isFuture: boolean;
        count: number;
        level: 0 | 1 | 2 | 3 | 4;
        hasDaily: boolean;
    }

    interface CalWeekRow {
        mondayKey: string;
        isoWeek: string;
        shortWeek: string;
        isFuture: boolean;
        hasRating: boolean;
        avgScore: number;
        cells: CalDayCell[];
    }

    const now = new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const todayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

    let viewYear = now.getFullYear();
    let viewMonth = now.getMonth() + 1;
    let selectedDateKey = todayKey;
    let selectedWeekKey = getMondayKey(todayKey);
    let rightMode: "month" | "week" | "day" = "month";
    let radarRev = 0;

    let monthLoading = false;
    let dayLoading = false;
    let monthData: MonthlyCalendarActivity = {
        countsByDate: {},
        dailyNoteByDate: {},
        totalEdits: 0,
        activeDays: 0,
        maxDaily: 0
    };
    let dayDailyNoteId = "";
    let dayRetro: DayRetroSummary | null = null;
    let dayDocs: WorkspaceDocSummary[] = [];
    let dayPage = 0;
    let dayLoadSeq = 0;

    const WEEKDAYS = isZhLocale()
        ? ["一", "二", "三", "四", "五", "六", "日"]
        : ["M", "T", "W", "T", "F", "S", "S"];

    function formatKey(y: number, m: number, d: number): string {
        return formatDateKey(new Date(y, m - 1, d));
    }

    function calcLevel(count: number, maxDaily: number): 0 | 1 | 2 | 3 | 4 {
        if (count <= 0) return 0;
        const cap = Math.max(8, maxDaily);
        const ratio = count / cap;
        if (ratio <= 0.25) return 1;
        if (ratio <= 0.52) return 2;
        if (ratio <= 0.8) return 3;
        return 4;
    }

    function formatDateLabel(dateKey: string): string {
        const parts = dateKey.split("-").map(Number);
        if (parts.length !== 3) return dateKey;
        return isZhLocale() ? `${parts[1]}月${parts[2]}日` : `${parts[1]}/${parts[2]}`;
    }

    async function loadMonth(): Promise<void> {
        monthLoading = true;
        try {
            monthData = await fetchMonthlyCalendarActivity(viewYear, viewMonth);
        } finally {
            monthLoading = false;
        }
    }

    async function loadDay(dateKey: string): Promise<void> {
        const seq = ++dayLoadSeq;
        dayLoading = true;
        dayPage = 0;
        try {
            const res = await fetchDocsByDateKey(dateKey, 18, excludeDocId);
            if (seq !== dayLoadSeq) return;
            const resolvedDailyId = res.dailyNoteId || monthData.dailyNoteByDate[dateKey] || "";
            dayDailyNoteId = resolvedDailyId;
            dayDocs = res.docs;
            if (resolvedDailyId) {
                const retro = await fetchDayRetroSummary(resolvedDailyId, dateKey);
                if (seq === dayLoadSeq) dayRetro = retro;
            } else {
                dayRetro = null;
            }
        } finally {
            if (seq === dayLoadSeq) dayLoading = false;
        }
    }

    function openSelectedDaily(ev: MouseEvent): void {
        if (!dayDailyNoteId) return;
        handleGlanceClick(
            ev,
            () => glanceDoc(app, dayDailyNoteId, `${selectedDateKey} ${ht("日记", "Daily")}`),
            () => openRootDocument(app, dayDailyNoteId)
        );
    }

    export async function refresh(): Promise<void> {
        await Promise.all([weeklyReviewStore.init(), loadMonth(), loadDay(selectedDateKey)]);
        radarRev += 1;
    }

    function shiftMonth(delta: number): void {
        const d = new Date(viewYear, viewMonth - 1 + delta, 1);
        viewYear = d.getFullYear();
        viewMonth = d.getMonth() + 1;
        const isCurrentMonth = viewYear === now.getFullYear() && viewMonth === now.getMonth() + 1;
        selectedDateKey = isCurrentMonth ? todayKey : formatKey(viewYear, viewMonth, 1);
        selectedWeekKey = getMondayKey(selectedDateKey);
        if (rightMode === "week") rightMode = "month";
        void Promise.all([loadMonth(), loadDay(selectedDateKey)]);
    }

    function jumpToToday(): void {
        viewYear = now.getFullYear();
        viewMonth = now.getMonth() + 1;
        selectedDateKey = todayKey;
        selectedWeekKey = getMondayKey(todayKey);
        void Promise.all([loadMonth(), loadDay(todayKey)]);
    }

    function selectDay(cell: CalDayCell): void {
        if (!cell.inMonth || cell.isFuture) return;
        selectedDateKey = cell.key;
        selectedWeekKey = getMondayKey(cell.key);
        rightMode = "day";
        void loadDay(cell.key);
    }

    function selectWeek(row: CalWeekRow): void {
        if (row.isFuture) return;
        if (rightMode === "week" && selectedWeekKey === row.mondayKey) {
            rightMode = "month";
            return;
        }
        selectedWeekKey = row.mondayKey;
        rightMode = "week";
    }

    // ─── 月 / 周 6 维雷达图 SVG 几何（高占比六边形 + 顶点内联分数） ───
    const RADAR_CX = 118;
    const RADAR_CY = 73;
    const RADAR_R = 54;
    const RADAR_LEVELS = [1, 2, 3, 4, 5];

    interface RadarLabelAnchor {
        x: number;
        y: number;
        anchor: "middle" | "start" | "end";
    }

    const RADAR_LABEL_ANCHORS: readonly RadarLabelAnchor[] = [
        { x: 118, y: 10, anchor: "middle" },
        { x: 171, y: 44, anchor: "start" },
        { x: 171, y: 102, anchor: "start" },
        { x: 118, y: 138, anchor: "middle" },
        { x: 65, y: 102, anchor: "end" },
        { x: 65, y: 44, anchor: "end" }
    ];

    function radarVertex(idx: number, ratio: number): { x: number; y: number } {
        const angle = -Math.PI / 2 + (idx * Math.PI * 2) / WEEKLY_METRICS.length;
        return {
            x: RADAR_CX + Math.cos(angle) * RADAR_R * ratio,
            y: RADAR_CY + Math.sin(angle) * RADAR_R * ratio
        };
    }

    function polygonPoints(values: Record<WeeklyMetricKey, number>): string {
        return WEEKLY_METRICS.map((m, idx) => {
            const val = values[m.key] || 0;
            const pt = radarVertex(idx, val / 5);
            return `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
        }).join(" ");
    }

    function ringPoints(level: number): string {
        const ratio = level / 5;
        return WEEKLY_METRICS.map((_, idx) => {
            const pt = radarVertex(idx, ratio);
            return `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
        }).join(" ");
    }

    $: monthlyRadar = (radarRev, weeklyReviewStore.getMonthlyRadarSummary(viewYear, viewMonth)) as MonthlyRadarSummary;
    $: selectedWeekReflection = (radarRev, weeklyReviewStore.getReflection(selectedWeekKey));
    $: selectedWeekShort = getISOWeekKey(selectedWeekKey).split("-")[1] || "W";
    $: selectedWeekSummary = (() => {
        const scores = selectedWeekReflection.scores;
        const values = {} as Record<WeeklyMetricKey, number>;
        let sum = 0;
        let cnt = 0;
        for (const m of WEEKLY_METRICS) {
            const v = scores[m.key] || 0;
            values[m.key] = v;
            if (v > 0) {
                sum += v;
                cnt += 1;
            }
        }
        return {
            values,
            rated: cnt > 0,
            avgScore: cnt > 0 ? Math.round((sum / cnt) * 10) / 10 : 0,
            noteToNext: selectedWeekReflection.noteToNext.trim()
        };
    })();

    $: activeRadarValues = rightMode === "week" ? selectedWeekSummary.values : monthlyRadar.values;
    $: activeRadarHasData = rightMode === "week" ? selectedWeekSummary.rated : monthlyRadar.ratedWeeks > 0;
    $: activeRadarAvg = rightMode === "week" ? selectedWeekSummary.avgScore : monthlyRadar.avgScore;
    $: curPoly = polygonPoints(activeRadarValues);
    $: curDots = WEEKLY_METRICS.map((m, idx) => {
        const val = activeRadarValues[m.key] || 0;
        const pt = radarVertex(idx, val / 5);
        return { key: m.key, x: pt.x, y: pt.y, val };
    });
    $: refPoly = rightMode === "week"
        ? (monthlyRadar.ratedWeeks > 0 ? polygonPoints(monthlyRadar.values) : "")
        : (monthlyRadar.hasPrev ? polygonPoints(monthlyRadar.prevValues) : "");
    $: radarLabels = WEEKLY_METRICS.map((m, idx) => {
        const pos = RADAR_LABEL_ANCHORS[idx];
        const val = activeRadarValues[m.key] || 0;
        return { ...m, x: pos.x, y: pos.y, anchor: pos.anchor, val };
    });

    $: isCurrentMonth = viewYear === now.getFullYear() && viewMonth === now.getMonth() + 1;

    $: calendarRows = (() => {
        void radarRev;
        const firstDay = new Date(viewYear, viewMonth - 1, 1);
        const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();
        const leadBlank = (firstDay.getDay() + 6) % 7;
        const rowCount = Math.ceil((leadBlank + daysInMonth) / 7);

        const rows: CalWeekRow[] = [];
        for (let r = 0; r < rowCount; r++) {
            const cells: CalDayCell[] = [];
            let sampleKey = "";
            for (let c = 0; c < 7; c++) {
                const i = r * 7 + c;
                const dayNum = i - leadBlank + 1;
                if (dayNum < 1 || dayNum > daysInMonth) {
                    cells.push({
                        key: `pad-${i}`,
                        day: 0,
                        inMonth: false,
                        isToday: false,
                        isFuture: false,
                        count: 0,
                        level: 0,
                        hasDaily: false
                    });
                    continue;
                }
                const key = formatKey(viewYear, viewMonth, dayNum);
                if (!sampleKey) sampleKey = key;
                const cellMs = new Date(viewYear, viewMonth - 1, dayNum).getTime();
                const isFuture = cellMs > todayMs;
                const count = isFuture ? 0 : (monthData.countsByDate[key] || 0);
                cells.push({
                    key,
                    day: dayNum,
                    inMonth: true,
                    isToday: key === todayKey,
                    isFuture,
                    count,
                    level: isFuture ? 0 : calcLevel(count, monthData.maxDaily),
                    hasDaily: Boolean(monthData.dailyNoteByDate[key])
                });
            }
            const mondayKey = getMondayKey(sampleKey || formatKey(viewYear, viewMonth, 1));
            const isoWeek = getISOWeekKey(mondayKey);
            const shortWeek = isoWeek.split("-")[1] || "W";
            const [my, mm, md] = mondayKey.split("-").map(Number);
            const mondayMs = new Date(my, (mm || 1) - 1, md || 1).getTime();
            const refl = weeklyReviewStore.getReflection(mondayKey);
            let sum = 0;
            let cnt = 0;
            for (const m of WEEKLY_METRICS) {
                const v = refl.scores[m.key] || 0;
                if (v > 0) {
                    sum += v;
                    cnt += 1;
                }
            }
            rows.push({
                mondayKey,
                isoWeek,
                shortWeek,
                isFuture: mondayMs > todayMs,
                hasRating: cnt > 0,
                avgScore: cnt > 0 ? Math.round((sum / cnt) * 10) / 10 : 0,
                cells
            });
        }
        return rows;
    })();

    $: weekRowsCount = Math.max(5, calendarRows.length);
    $: selectedDayCount = monthData.countsByDate[selectedDateKey] || 0;
    $: dayPageSize = dayRetro ? 2 : 3;
    $: totalDayPages = Math.max(1, Math.ceil(dayDocs.length / dayPageSize));
    $: if (dayPage >= totalDayPages) dayPage = totalDayPages - 1;
    $: visibleDayDocs = dayDocs.slice(dayPage * dayPageSize, (dayPage + 1) * dayPageSize);

    let syncTimer: ReturnType<typeof setTimeout> | null = null;

    onMount(() => {
        void refresh();
        const unsubData = onHomeDataChanged(() => {
            if (syncTimer) clearTimeout(syncTimer);
            syncTimer = setTimeout(() => {
                syncTimer = null;
                void refresh();
            }, 300);
        });
        const unsubReview = weeklyReviewStore.subscribe(() => {
            radarRev += 1;
        });
        return () => {
            unsubData();
            unsubReview();
        };
    });

    onDestroy(() => {
        if (syncTimer) clearTimeout(syncTimer);
    });
</script>

<div class="cal-wrap">
    <section class="cal-left">
            <div class="cal-nav">
                <div class="cal-nav-left">
                    <button type="button" class="cal-nav-btn" on:click={() => shiftMonth(-1)} aria-label={ht("上个月", "Previous month")}>‹</button>
                    <span class="cal-month-title">{viewYear}.{String(viewMonth).padStart(2, "0")}</span>
                    <button type="button" class="cal-nav-btn" disabled={isCurrentMonth} on:click={() => shiftMonth(1)} aria-label={ht("下个月", "Next month")}>›</button>
                    {#if !isCurrentMonth}
                        <button type="button" class="cal-today-btn" on:click={jumpToToday}>{ht("本月", "Now")}</button>
                    {/if}
                </div>
                <span class="cal-month-stat" title={ht("本月活跃天数与更新块数", "Active days & edits this month")}>
                    {monthLoading && monthData.activeDays === 0 ? "…" : ht(`${monthData.activeDays}天 · ${monthData.totalEdits}块`, `${monthData.activeDays}d · ${monthData.totalEdits}`)}
                </span>
            </div>

            <div class="cal-weekdays" aria-hidden="true">
                <span class="cal-wk-hd">{ht("周", "W")}</span>
                {#each WEEKDAYS as wd}
                    <span>{wd}</span>
                {/each}
            </div>

            <div class="cal-grid" style={`grid-template-rows: repeat(${weekRowsCount}, minmax(0, 1fr));`}>
                {#each calendarRows as row (row.mondayKey)}
                    <div
                        class="cal-week-row"
                        class:is-wk-selected={rightMode === "week" && selectedWeekKey === row.mondayKey}
                    >
                        <button
                            type="button"
                            class="cal-wk-btn"
                            class:is-active={rightMode === "week" && selectedWeekKey === row.mondayKey}
                            class:has-rating={row.hasRating}
                            disabled={row.isFuture}
                            on:click={() => selectWeek(row)}
                            title={row.isFuture
                                ? ""
                                : `${row.isoWeek}${row.hasRating ? ht(` · 均分 ★${row.avgScore.toFixed(1)}（点击查看周态）`, ` · ★${row.avgScore.toFixed(1)} (click for week pulse)`) : ht(" · 点击查看本周状态", " · Click for week pulse")}`}
                        >
                            <span>{row.shortWeek}</span>
                            {#if row.hasRating}
                                <span class="cal-wk-dot" aria-hidden="true"></span>
                            {/if}
                        </button>
                        {#each row.cells as cell (cell.key)}
                            {#if !cell.inMonth}
                                <span class="cal-cell is-pad" aria-hidden="true"></span>
                            {:else}
                                <button
                                    type="button"
                                    class={`cal-cell lvl-${cell.level}`}
                                    class:is-today={cell.isToday}
                                    class:is-selected={rightMode === "day" && selectedDateKey === cell.key}
                                    class:is-future={cell.isFuture}
                                    disabled={cell.isFuture}
                                    on:click={() => selectDay(cell)}
                                    title={cell.isFuture
                                        ? ""
                                        : `${cell.key} · ${cell.count} ${ht("块更新", "edits")}${cell.hasDaily ? ht(" · 含日记", " · Daily Note") : ""}`}
                                >
                                    <span>{cell.day}</span>
                                    {#if cell.hasDaily}
                                        <span class="cal-daily-dot" aria-hidden="true"></span>
                                    {/if}
                                </button>
                            {/if}
                        {/each}
                    </div>
                {/each}
            </div>
        </section>

    <section class="cal-right">
        <div class="cal-day-head">
            <div class="cal-mode-seg" role="tablist">
                <button
                    type="button"
                    role="tab"
                    class="cal-mode-btn"
                    class:active={rightMode === "month"}
                    aria-selected={rightMode === "month"}
                    on:click={() => { rightMode = "month"; }}
                >
                    {ht("月态", "Month")}
                </button>
                <button
                    type="button"
                    role="tab"
                    class="cal-mode-btn"
                    class:active={rightMode === "week"}
                    aria-selected={rightMode === "week"}
                    on:click={() => { rightMode = "week"; }}
                >
                    {selectedWeekShort}
                </button>
                <button
                    type="button"
                    role="tab"
                    class="cal-mode-btn"
                    class:active={rightMode === "day"}
                    aria-selected={rightMode === "day"}
                    on:click={() => { rightMode = "day"; }}
                >
                    {formatDateLabel(selectedDateKey)}
                </button>
            </div>

            <div class="cal-day-actions">
                {#if rightMode === "month"}
                    {#if monthlyRadar.ratedWeeks > 0}
                        <span class="cal-radar-weeks-pill">{ht(`${monthlyRadar.ratedWeeks}/${monthlyRadar.totalWeeks}周`, `${monthlyRadar.ratedWeeks}/${monthlyRadar.totalWeeks}w`)}</span>
                        <span class="cal-radar-avg" title={ht(`本月已评 ${monthlyRadar.ratedWeeks}/${monthlyRadar.totalWeeks} 周 · 虚线为上月均值`, `${monthlyRadar.ratedWeeks}/${monthlyRadar.totalWeeks} weeks rated · dashed = prev month`)}>
                            ★ {monthlyRadar.avgScore.toFixed(1)}
                        </span>
                    {/if}
                {:else if rightMode === "week"}
                    {#if selectedWeekSummary.rated}
                        <span class="cal-radar-avg" title={ht(`${selectedWeekShort} 均分 · 虚线为本月均值`, `${selectedWeekShort} avg · dashed = month avg`)}>
                            ★ {selectedWeekSummary.avgScore.toFixed(1)}
                        </span>
                    {/if}
                {:else}
                    {#if dayDailyNoteId}
                        <button
                            type="button"
                            class="cal-daily-btn"
                            on:click={openSelectedDaily}
                            title={ht("打开当日日记（⌥+点击悬浮预览）", "Open daily note (Alt+Click to Glance)")}
                        >
                            {ht("日记 ↗", "Daily ↗")}
                        </button>
                    {/if}
                    {#if totalDayPages > 1}
                        <div class="cal-pager">
                            <button type="button" class="cal-page-btn" disabled={dayPage === 0} on:click={() => { dayPage -= 1; }} aria-label={ht("上一页", "Prev")}>‹</button>
                            <span class="cal-page-num">{dayPage + 1}/{totalDayPages}</span>
                            <button type="button" class="cal-page-btn" disabled={dayPage >= totalDayPages - 1} on:click={() => { dayPage += 1; }} aria-label={ht("下一页", "Next")}>›</button>
                        </div>
                    {/if}
                {/if}
            </div>
        </div>

        {#if rightMode === "month" || rightMode === "week"}
            <div class="cal-radar-body">
                {#if !activeRadarHasData}
                    <button
                        type="button"
                        class="cal-radar-empty"
                        on:click={() => requestFocusHomepageTab("weekly-review")}
                    >
                        <span>{rightMode === "week"
                            ? ht(`${selectedWeekShort} 暂无周评数据`, `No rating for ${selectedWeekShort}`)
                            : ht("本月暂无周评数据", "No weekly ratings yet")}</span>
                        <span class="cal-radar-empty-cta">{ht("去每周回顾打分 →", "Rate in Weekly Review →")}</span>
                    </button>
                {:else}
                    <svg class="cal-radar-svg" viewBox="0 0 236 146" role="img" aria-label={ht("6 维状态雷达图", "6-dimension radar")}>
                        {#each RADAR_LEVELS as lv}
                            <polygon points={ringPoints(lv)} class="cal-radar-ring" />
                        {/each}
                        {#each WEEKLY_METRICS as _, idx}
                            {@const edge = radarVertex(idx, 1)}
                            <line x1={RADAR_CX} y1={RADAR_CY} x2={edge.x} y2={edge.y} class="cal-radar-axis" />
                        {/each}
                        {#if refPoly}
                            <polygon points={refPoly} class="cal-radar-prev" />
                        {/if}
                        <polygon points={curPoly} class="cal-radar-cur" />
                        {#each curDots as dot (dot.key)}
                            {#if dot.val > 0}
                                <circle cx={dot.x} cy={dot.y} r="2.3" class="cal-radar-dot" />
                            {/if}
                        {/each}
                        {#each radarLabels as lb (lb.key)}
                            <text
                                x={lb.x}
                                y={lb.y}
                                text-anchor={lb.anchor}
                                dominant-baseline="central"
                                class="cal-radar-lbl"
                            >
                                <title>{`${ht(lb.label, lb.labelEn)}：${lb.val > 0 ? `${lb.val.toFixed(1)}/5` : ht("未评", "—")}`}</title>
                                <tspan class="cal-radar-name">{ht(lb.shortLabel, lb.shortLabelEn)}</tspan>
                                <tspan class="cal-radar-val" dx="3">{lb.val > 0 ? lb.val.toFixed(1) : "—"}</tspan>
                            </text>
                        {/each}
                    </svg>
                    {#if rightMode === "week" && selectedWeekSummary.noteToNext}
                        <div class="cal-week-note" title={selectedWeekSummary.noteToNext}>
                            ✉️ {selectedWeekSummary.noteToNext}
                        </div>
                    {/if}
                {/if}
            </div>
        {:else}

            {#if dayRetro}
                <div class="cal-retro-strip">
                    {#if dayRetro.habits}
                        <button
                            type="button"
                            class="cal-retro-pill"
                            class:is-done={dayRetro.habits.done >= dayRetro.habits.total && dayRetro.habits.total > 0}
                            on:click={openSelectedDaily}
                            title={dayRetro.habits.detail ? `${ht("习惯打卡", "Habits")} · ${dayRetro.habits.detail}` : ht("当日习惯打卡记录", "Daily habits")}
                        >
                            💧 {dayRetro.habits.done}/{dayRetro.habits.total}
                        </button>
                    {/if}
                    {#if dayRetro.pomodoro}
                        <button
                            type="button"
                            class="cal-retro-pill"
                            on:click={openSelectedDaily}
                            title={ht(`当日专注 ${dayRetro.pomodoro.count} 个番茄（共 ${dayRetro.pomodoro.minutes} 分钟）`, `${dayRetro.pomodoro.count} Pomodoros (${dayRetro.pomodoro.minutes}m)`)}
                        >
                            🍅 {dayRetro.pomodoro.count}
                        </button>
                    {/if}
                    {#if dayRetro.timeplan}
                        <button
                            type="button"
                            class="cal-retro-pill"
                            on:click={openSelectedDaily}
                            title={dayRetro.timeplan.detail}
                        >
                            🧱 {dayRetro.timeplan.totalPlannedHours > 0
                                ? ht(`完成 ${dayRetro.timeplan.completionPct}%`, `Done ${dayRetro.timeplan.completionPct}%`)
                                : formatDurationHours(dayRetro.timeplan.actualHours)}
                        </button>
                    {/if}
                </div>
            {/if}

            <div class="cal-day-body">
                {#if dayLoading && dayDocs.length === 0}
                    <div class="cal-day-empty">{ht("正在读取当日文档…", "Loading documents…")}</div>
                {:else if dayDocs.length === 0}
                    <div class="cal-day-empty">{ht("这一天暂无文档更新记录", "No document edits on this day")}</div>
                {:else}
                    <div class="cal-doc-list">
                        {#each visibleDayDocs as doc (doc.id)}
                            <button
                                type="button"
                                class="cal-doc-item"
                                on:click={(ev) => handleGlanceClick(ev, () => glanceDoc(app, doc.id, doc.title), () => openRootDocument(app, doc.id))}
                                title={`${doc.notebookName}${doc.hpath}`}
                            >
                                <span class="cal-doc-icon">
                                    {#if doc.iconIsImage}
                                        <img src={`/emojis/${doc.iconText}`} alt="" />
                                    {:else}
                                        {doc.iconText || "📄"}
                                    {/if}
                                </span>
                                <span class="cal-doc-title">{doc.title}</span>
                                <span class="cal-doc-meta">{doc.notebookName}</span>
                                {#if doc.updated}
                                    <span class="cal-doc-time">{formatRelativeSiYuanTime(doc.updated)}</span>
                                {/if}
                            </button>
                        {/each}
                    </div>
                {/if}
            </div>
        {/if}
    </section>
</div>

<style>
    .cal-wrap {
        flex: 1;
        display: flex;
        align-items: stretch;
        gap: 10px;
        min-height: 151px;
        min-width: 0;
    }

    .cal-left {
        flex: 0 0 222px;
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
    }

    .cal-mode-seg {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 1px;
        border-radius: 6px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
    }

    .cal-mode-btn {
        height: 20px;
        padding: 0 7px;
        border: none;
        border-radius: 5px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 10.5px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
        transition: background 130ms ease, color 130ms ease;
    }

    .cal-mode-btn.active {
        background: var(--home-glass-strong);
        color: var(--home-text-hero);
        box-shadow: 0 1px 2px rgba(15, 36, 59, 0.08);
    }

    .cal-radar-weeks-pill {
        font-size: 10px;
        color: var(--home-text-sub);
        opacity: 0.78;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
    }

    .cal-radar-avg {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 700;
        color: #d97706;
        white-space: nowrap;
    }

    .cal-radar-body {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 2px;
        margin-top: -2px;
    }

    .cal-radar-svg {
        width: 100%;
        height: 100%;
        max-height: 158px;
        min-height: 0;
        flex: 1;
        overflow: visible;
    }

    .cal-radar-ring {
        fill: none;
        stroke: var(--home-glass-divider);
        stroke-width: 0.85;
    }

    .cal-radar-axis {
        stroke: var(--home-glass-divider);
        stroke-width: 0.75;
    }

    .cal-radar-prev {
        fill: none;
        stroke: var(--home-text-sub);
        stroke-width: 1.1;
        stroke-dasharray: 2.5 2;
        opacity: 0.48;
    }

    .cal-radar-cur {
        fill: color-mix(in srgb, var(--deck-accent, #ea5b99) 24%, transparent);
        stroke: var(--deck-accent, #ea5b99);
        stroke-width: 1.7;
        stroke-linejoin: round;
    }

    .cal-radar-dot {
        fill: var(--deck-accent, #ea5b99);
    }

    .cal-radar-lbl {
        font-size: 9.5px;
    }

    .cal-radar-name {
        font-weight: 600;
        fill: var(--home-text-sub);
    }

    .cal-radar-val {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-weight: 700;
        fill: var(--home-text-hero);
    }

    .cal-week-note {
        max-width: 100%;
        font-size: 10px;
        color: var(--home-text-sub);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        opacity: 0.86;
        padding: 0 4px;
    }

    .cal-radar-empty {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        padding: 10px 14px;
        border: 1px dashed var(--home-glass-border);
        border-radius: 9px;
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11px;
        cursor: pointer;
        transition: border-color 140ms ease, color 140ms ease;
    }

    .cal-radar-empty:hover {
        border-color: var(--deck-accent, #ea5b99);
        color: var(--home-text-hero);
    }

    .cal-radar-empty-cta {
        font-weight: 700;
        color: var(--deck-chip-text, var(--index-accent-primary));
    }

    .cal-nav {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        height: 24px;
    }

    .cal-nav-left {
        display: inline-flex;
        align-items: center;
        gap: 4px;
    }

    .cal-nav-btn {
        width: 20px;
        height: 20px;
        padding: 0;
        border: 1px solid var(--home-glass-border);
        border-radius: 5px;
        background: var(--home-glass-soft);
        color: var(--home-text-hero);
        font-size: 13px;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
    }

    .cal-nav-btn:hover:not(:disabled) {
        background: var(--home-glass-strong);
        border-color: var(--deck-accent, var(--index-accent-primary));
    }

    .cal-nav-btn:disabled {
        opacity: 0.35;
        cursor: default;
    }

    .cal-month-title {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 12px;
        font-weight: 700;
        color: var(--home-text-hero);
        font-variant-numeric: tabular-nums;
    }

    .cal-today-btn {
        height: 20px;
        padding: 0 6px;
        border: 1px solid var(--home-glass-border);
        border-radius: 5px;
        background: var(--home-glass-soft);
        color: var(--deck-chip-text, var(--index-accent-primary));
        font-size: 10px;
        font-weight: 600;
        cursor: pointer;
    }

    .cal-month-stat {
        font-size: 10.5px;
        color: var(--home-text-sub);
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
    }

    .cal-weekdays {
        display: grid;
        grid-template-columns: 24px repeat(7, minmax(0, 1fr));
        gap: 3px;
        height: 14px;
        text-align: center;
        font-size: 9.5px;
        font-weight: 600;
        color: var(--home-text-sub);
        opacity: 0.78;
    }

    .cal-wk-hd {
        font-size: 8.5px;
        opacity: 0.65;
    }

    .cal-grid {
        flex: 1;
        display: grid;
        gap: 2px;
        min-height: 0;
    }

    .cal-week-row {
        display: grid;
        grid-template-columns: 24px repeat(7, minmax(0, 1fr));
        gap: 3px;
        padding: 1px 1px 1px 0;
        border-radius: 6px;
        transition: background 0.14s ease, box-shadow 0.14s ease;
    }

    .cal-week-row:has(.cal-wk-btn:not(:disabled):hover) {
        background: color-mix(in srgb, var(--deck-accent, var(--home-season-sakura)) 10%, transparent);
    }

    .cal-week-row.is-wk-selected {
        background: color-mix(in srgb, var(--deck-accent, var(--home-season-sakura)) 14%, transparent);
        box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--deck-accent, var(--home-season-sakura)) 36%, transparent);
    }

    .cal-wk-btn {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0;
        border: 1px solid transparent;
        border-radius: 5px;
        background: transparent;
        color: var(--home-text-sub);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 8.5px;
        font-weight: 600;
        line-height: 1;
        opacity: 0.52;
        cursor: pointer;
        transition: opacity 0.13s ease, background 0.13s ease, color 0.13s ease, border-color 0.13s ease;
    }

    .cal-wk-btn:disabled {
        opacity: 0.22;
        cursor: default;
    }

    .cal-wk-btn.has-rating {
        opacity: 0.84;
    }

    .cal-wk-btn:not(:disabled):hover {
        opacity: 1;
        color: var(--home-text-hero);
        background: var(--home-glass-strong);
        border-color: var(--deck-accent, var(--home-season-sakura));
    }

    .cal-wk-btn.is-active {
        opacity: 1;
        background: var(--deck-accent, var(--home-season-sakura));
        color: #fff;
    }

    .cal-wk-dot {
        position: absolute;
        top: 1.5px;
        right: 1.5px;
        width: 3px;
        height: 3px;
        border-radius: 999px;
        background: #f59e0b;
    }

    .cal-wk-btn.is-active .cal-wk-dot {
        background: #fff;
    }

    .cal-cell {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0;
        border: 1px solid transparent;
        border-radius: 5px;
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        font-weight: 600;
        line-height: 1;
        cursor: pointer;
        transition: border-color 0.12s ease, background 0.12s ease, transform 0.1s ease;
    }

    .cal-cell.is-pad {
        background: transparent;
        cursor: default;
        pointer-events: none;
    }

    .cal-cell.is-future {
        opacity: 0.34;
        cursor: default;
    }

    .cal-cell.lvl-1 {
        background: color-mix(in srgb, var(--deck-accent, var(--home-season-sakura)) 16%, transparent);
        color: var(--home-text-hero);
    }

    .cal-cell.lvl-2 {
        background: color-mix(in srgb, var(--deck-accent, var(--home-season-sakura)) 34%, transparent);
        color: var(--home-text-hero);
    }

    .cal-cell.lvl-3 {
        background: color-mix(in srgb, var(--deck-accent, var(--home-season-sakura)) 58%, transparent);
        color: #fff;
    }

    .cal-cell.lvl-4 {
        background: var(--deck-accent, var(--home-season-sakura));
        color: #fff;
    }

    .cal-cell:not(.is-pad):not(.is-future):hover {
        border-color: var(--deck-accent, var(--index-accent-primary));
        transform: scale(1.06);
        z-index: 1;
    }

    .cal-cell.is-today {
        border-color: var(--deck-accent, var(--index-accent-primary));
        font-weight: 800;
    }

    .cal-cell.is-selected {
        border-color: var(--home-text-hero);
        box-shadow: 0 0 0 1px var(--deck-accent, var(--index-accent-primary));
    }

    .cal-daily-dot {
        position: absolute;
        bottom: 1.5px;
        right: 2px;
        width: 3.5px;
        height: 3.5px;
        border-radius: 999px;
        background: var(--deck-chip-text, var(--index-accent-primary));
    }

    .cal-cell.lvl-3 .cal-daily-dot,
    .cal-cell.lvl-4 .cal-daily-dot {
        background: rgba(255, 255, 255, 0.9);
    }

    .cal-right {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding-left: 14px;
        border-left: 1px solid var(--home-glass-divider);
    }

    .cal-retro-strip {
        display: flex;
        align-items: center;
        gap: 5px;
        height: 22px;
        min-width: 0;
        overflow-x: auto;
        scrollbar-width: none;
        flex-shrink: 0;
    }

    .cal-retro-strip::-webkit-scrollbar {
        display: none;
    }

    .cal-retro-pill {
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        gap: 3px;
        height: 20px;
        padding: 0 7px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-hero);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        font-weight: 600;
        white-space: nowrap;
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease;
    }

    .cal-retro-pill:hover {
        border-color: var(--deck-accent, var(--index-accent-primary));
        background: var(--home-glass-strong);
    }

    .cal-retro-pill.is-done {
        border-color: color-mix(in srgb, #10B981 48%, transparent);
        background: color-mix(in srgb, #10B981 12%, var(--home-glass-strong));
        color: #047857;
    }

    :global(html[data-theme-mode="dark"]) .cal-retro-pill.is-done,
    :global(.theme-dark) .cal-retro-pill.is-done {
        color: #6EE7B7;
    }

    .cal-wrap.is-narrow .cal-right {
        padding-left: 0;
        border-left: none;
    }

    .cal-day-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        height: 24px;
    }

    .cal-day-title-wrap {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
    }

    .cal-back-btn {
        height: 22px;
        padding: 0 7px;
        border: 1px solid var(--home-glass-border);
        border-radius: 5px;
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
    }

    .cal-day-title {
        font-size: 12px;
        font-weight: 700;
        color: var(--home-text-hero);
        white-space: nowrap;
    }

    .cal-day-count {
        padding: 1px 6px;
        border-radius: 999px;
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--index-accent-badge-text));
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        font-weight: 700;
        white-space: nowrap;
    }

    .cal-day-actions {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
    }

    .cal-daily-btn {
        height: 22px;
        padding: 0 7px;
        border: 1px solid var(--home-glass-border);
        border-radius: 5px;
        background: var(--home-glass-soft);
        color: var(--deck-chip-text, var(--index-accent-primary));
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
    }

    .cal-daily-btn:hover {
        background: var(--home-glass-strong);
        border-color: var(--deck-accent, var(--index-accent-primary));
    }

    .cal-pager {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        height: 22px;
        padding: 0 2px;
        border-radius: 6px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
    }

    .cal-page-btn {
        width: 18px;
        height: 18px;
        padding: 0;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: var(--home-text-hero);
        font-size: 12px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
    }

    .cal-page-btn:disabled {
        opacity: 0.32;
        cursor: default;
    }

    .cal-page-num {
        min-width: 22px;
        text-align: center;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        font-weight: 600;
        color: var(--home-text-sub);
    }

    .cal-day-body {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
    }

    .cal-day-empty {
        flex: 1;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }

    .cal-doc-list {
        display: flex;
        flex-direction: column;
        gap: 5px;
    }

    .cal-doc-item {
        display: flex;
        align-items: center;
        gap: 8px;
        height: 36px;
        padding: 0 10px;
        border-radius: 8px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        color: var(--home-text-hero);
        text-align: left;
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease, transform 0.12s ease;
    }

    .cal-doc-item:hover {
        background: var(--home-glass-hover);
        border-color: var(--home-glass-border-hover);
        transform: translateY(-1px);
    }

    .cal-doc-icon {
        width: 18px;
        height: 18px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        flex-shrink: 0;
    }

    .cal-doc-icon img {
        width: 14px;
        height: 14px;
        object-fit: contain;
    }

    .cal-doc-title {
        flex: 1 1 auto;
        min-width: 0;
        font-size: 12px;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .cal-doc-meta {
        font-size: 10.5px;
        color: var(--home-text-sub);
        max-width: 28%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex-shrink: 0;
    }

    .cal-doc-time {
        font-size: 10px;
        color: var(--home-text-sub);
        opacity: 0.78;
        white-space: nowrap;
        flex-shrink: 0;
    }
</style>
