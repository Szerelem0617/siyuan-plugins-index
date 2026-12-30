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
    import { formatDurationHours } from "../home-timeplan";
    import { formatDateKey } from "../home-utils";
    import { ht, isZhLocale, onHomeDataChanged } from "../home-ui";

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

    const now = new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const todayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

    let viewYear = now.getFullYear();
    let viewMonth = now.getMonth() + 1;
    let selectedDateKey = todayKey;

    let wrapEl: HTMLDivElement | null = null;
    let isNarrow = false;
    let narrowDrilled = false;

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
        await Promise.all([loadMonth(), loadDay(selectedDateKey)]);
    }

    function shiftMonth(delta: number): void {
        const d = new Date(viewYear, viewMonth - 1 + delta, 1);
        viewYear = d.getFullYear();
        viewMonth = d.getMonth() + 1;
        const isCurrentMonth = viewYear === now.getFullYear() && viewMonth === now.getMonth() + 1;
        selectedDateKey = isCurrentMonth ? todayKey : formatKey(viewYear, viewMonth, 1);
        narrowDrilled = false;
        void Promise.all([loadMonth(), loadDay(selectedDateKey)]);
    }

    function jumpToToday(): void {
        viewYear = now.getFullYear();
        viewMonth = now.getMonth() + 1;
        selectedDateKey = todayKey;
        narrowDrilled = false;
        void Promise.all([loadMonth(), loadDay(todayKey)]);
    }

    function selectDay(cell: CalDayCell): void {
        if (!cell.inMonth || cell.isFuture) return;
        selectedDateKey = cell.key;
        if (isNarrow) narrowDrilled = true;
        void loadDay(cell.key);
    }

    $: isCurrentMonth = viewYear === now.getFullYear() && viewMonth === now.getMonth() + 1;

    $: calendarWeeks = (() => {
        const firstDay = new Date(viewYear, viewMonth - 1, 1);
        const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();
        const leadBlank = (firstDay.getDay() + 6) % 7;
        const totalCells = Math.ceil((leadBlank + daysInMonth) / 7) * 7;

        const cells: CalDayCell[] = [];
        for (let i = 0; i < totalCells; i++) {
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
        return cells;
    })();

    $: weekRowsCount = Math.max(5, Math.ceil(calendarWeeks.length / 7));
    $: selectedDayCount = monthData.countsByDate[selectedDateKey] || 0;
    $: dayPageSize = dayRetro ? 2 : 3;
    $: totalDayPages = Math.max(1, Math.ceil(dayDocs.length / dayPageSize));
    $: if (dayPage >= totalDayPages) dayPage = totalDayPages - 1;
    $: visibleDayDocs = dayDocs.slice(dayPage * dayPageSize, (dayPage + 1) * dayPageSize);

    let syncTimer: ReturnType<typeof setTimeout> | null = null;

    onMount(() => {
        void refresh();
        const unsub = onHomeDataChanged(() => {
            if (syncTimer) clearTimeout(syncTimer);
            syncTimer = setTimeout(() => {
                syncTimer = null;
                void refresh();
            }, 300);
        });
        if (!wrapEl) return () => unsub();
        const checkWidth = (w: number) => {
            isNarrow = w > 0 && w < 520;
            if (!isNarrow) narrowDrilled = false;
        };
        checkWidth(wrapEl.clientWidth);
        const ro = new ResizeObserver((entries) => {
            const w = entries[0]?.contentRect.width;
            if (typeof w === "number") checkWidth(w);
        });
        ro.observe(wrapEl);
        return () => {
            unsub();
            ro.disconnect();
        };
    });

    onDestroy(() => {
        if (syncTimer) clearTimeout(syncTimer);
    });
</script>

<div bind:this={wrapEl} class="cal-wrap" class:is-narrow={isNarrow}>
    {#if !isNarrow || !narrowDrilled}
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
                {#each WEEKDAYS as wd}
                    <span>{wd}</span>
                {/each}
            </div>

            <div class="cal-grid" style={`grid-template-rows: repeat(${weekRowsCount}, minmax(0, 1fr));`}>
                {#each calendarWeeks as cell (cell.key)}
                    {#if !cell.inMonth}
                        <span class="cal-cell is-pad" aria-hidden="true"></span>
                    {:else}
                        <button
                            type="button"
                            class={`cal-cell lvl-${cell.level}`}
                            class:is-today={cell.isToday}
                            class:is-selected={selectedDateKey === cell.key}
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
        </section>
    {/if}

    {#if !isNarrow || narrowDrilled}
        <section class="cal-right">
            <div class="cal-day-head">
                <div class="cal-day-title-wrap">
                    {#if isNarrow}
                        <button type="button" class="cal-back-btn" on:click={() => { narrowDrilled = false; }}>
                            ← {ht("月历", "Cal")}
                        </button>
                    {/if}
                    <span class="cal-day-title">{formatDateLabel(selectedDateKey)}</span>
                    <span class="cal-day-count">{ht(`${selectedDayCount} 块`, `${selectedDayCount}`)}</span>
                </div>

                <div class="cal-day-actions">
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
                </div>
            </div>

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
                            🧱 {dayRetro.timeplan.elapsedPlannedHours > 0
                                ? ht(`履约 ${dayRetro.timeplan.adherencePct}%`, `${dayRetro.timeplan.adherencePct}%`)
                                : dayRetro.timeplan.actualHours > 0
                                    ? formatDurationHours(dayRetro.timeplan.actualHours)
                                    : ht(`规划 ${formatDurationHours(dayRetro.timeplan.totalPlannedHours)}`, `Plan ${formatDurationHours(dayRetro.timeplan.totalPlannedHours)}`)}
                        </button>
                    {/if}
                    {#if dayRetro.dailyQuestion}
                        <button
                            type="button"
                            class="cal-retro-pill"
                            on:click={openSelectedDaily}
                            title={dayRetro.dailyQuestion.question
                                ? `${dayRetro.dailyQuestion.question}\n— ${dayRetro.dailyQuestion.answer}`
                                : dayRetro.dailyQuestion.answer}
                        >
                            🪞 {ht("已答", "Q&A")}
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
        </section>
    {/if}
</div>

<style>
    .cal-wrap {
        display: flex;
        align-items: stretch;
        gap: 14px;
        height: 151px;
        min-width: 0;
    }

    .cal-left {
        flex: 0 0 258px;
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
    }

    .cal-wrap.is-narrow .cal-left {
        flex: 1 1 auto;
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
        grid-template-columns: repeat(7, minmax(0, 1fr));
        gap: 3px;
        height: 14px;
        text-align: center;
        font-size: 9.5px;
        font-weight: 600;
        color: var(--home-text-sub);
        opacity: 0.78;
    }

    .cal-grid {
        flex: 1;
        display: grid;
        grid-template-columns: repeat(7, minmax(0, 1fr));
        gap: 3px;
        min-height: 0;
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
