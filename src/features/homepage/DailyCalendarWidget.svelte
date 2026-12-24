<script lang="ts">
    import { onMount } from "svelte";
    import { showMessage, type App } from "siyuan";
    import {
        fetchMonthlyDailyNotes,
        fetchOpenNotebooks,
        openOrCreateDailyNoteByDate,
        openRootDocument,
        type WorkspaceNotebook
    } from "./root-data-source";

    interface DailyCalendarConfig {
        notebookId?: string;
    }

    interface DayCell {
        dateKey: string;
        dayNum: number;
        inMonth: boolean;
        isToday: boolean;
    }

    export let app: App;
    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;

    const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

    const nowInit = new Date();
    let viewYear = nowInit.getFullYear();
    let viewMonth = nowInit.getMonth() + 1; // 1-12
    let notebookId = "";
    let notebooks: WorkspaceNotebook[] = [];
    let dailyDocMap: Record<string, string> = {};
    let openingDate = "";

    function formatKey(y: number, m: number, d: number): string {
        return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }

    function todayKey(): string {
        const d = new Date();
        return formatKey(d.getFullYear(), d.getMonth() + 1, d.getDate());
    }

    function parseConfig(raw: string): void {
        try {
            const p = JSON.parse(raw || "{}") as DailyCalendarConfig;
            if (p && typeof p.notebookId === "string") {
                notebookId = p.notebookId;
            }
        } catch {
            // keep default
        }
    }

    function persistConfig(): void {
        setContent?.(JSON.stringify(notebookId ? { notebookId } : {}));
    }

    $: activeNotebookId =
        (notebookId && notebooks.some(n => n.id === notebookId) ? notebookId : notebooks[0]?.id) || "";

    $: activeNotebookName =
        notebooks.find(n => n.id === activeNotebookId)?.name || "";

    $: cells = (() => {
        const today = todayKey();
        const firstDay = new Date(viewYear, viewMonth - 1, 1);
        const startOffset = (firstDay.getDay() + 6) % 7; // Monday=0
        const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();
        const prevMonthDate = new Date(viewYear, viewMonth - 1, 0);
        const prevDays = prevMonthDate.getDate();
        const prevY = prevMonthDate.getFullYear();
        const prevM = prevMonthDate.getMonth() + 1;

        const nextMonthDate = new Date(viewYear, viewMonth, 1);
        const nextY = nextMonthDate.getFullYear();
        const nextM = nextMonthDate.getMonth() + 1;

        const list: DayCell[] = [];
        for (let i = startOffset - 1; i >= 0; i--) {
            const dNum = prevDays - i;
            const key = formatKey(prevY, prevM, dNum);
            list.push({ dateKey: key, dayNum: dNum, inMonth: false, isToday: key === today });
        }
        for (let dNum = 1; dNum <= daysInMonth; dNum++) {
            const key = formatKey(viewYear, viewMonth, dNum);
            list.push({ dateKey: key, dayNum: dNum, inMonth: true, isToday: key === today });
        }
        const remain = (7 - (list.length % 7)) % 7;
        for (let dNum = 1; dNum <= remain; dNum++) {
            const key = formatKey(nextY, nextM, dNum);
            list.push({ dateKey: key, dayNum: dNum, inMonth: false, isToday: key === today });
        }
        return list;
    })();

    async function loadMonthDots(): Promise<void> {
        if (!activeNotebookId) {
            dailyDocMap = {};
            return;
        }
        dailyDocMap = await fetchMonthlyDailyNotes(activeNotebookId, viewYear, viewMonth);
    }

    function shiftMonth(delta: -1 | 1): void {
        const d = new Date(viewYear, viewMonth - 1 + delta, 1);
        viewYear = d.getFullYear();
        viewMonth = d.getMonth() + 1;
        void loadMonthDots();
    }

    function jumpToToday(): void {
        const d = new Date();
        viewYear = d.getFullYear();
        viewMonth = d.getMonth() + 1;
        void loadMonthDots();
    }

    function handleNotebookChange(): void {
        persistConfig();
        void loadMonthDots();
    }

    async function handleDayClick(cell: DayCell): Promise<void> {
        if (!activeNotebookId || openingDate) return;
        const existingId = dailyDocMap[cell.dateKey];
        if (existingId) {
            openRootDocument(app, existingId);
            return;
        }
        openingDate = cell.dateKey;
        try {
            const res = await openOrCreateDailyNoteByDate(app, activeNotebookId, cell.dateKey);
            if (res.ok && res.docId) {
                dailyDocMap = { ...dailyDocMap, [cell.dateKey]: res.docId };
            } else {
                showMessage(`打开/创建 ${cell.dateKey} 日记失败：${res.error || "未知错误"}`, 3000, "error");
            }
        } finally {
            openingDate = "";
        }
    }

    export function refresh(): void {
        void loadMonthDots();
    }

    parseConfig(content);

    onMount(async () => {
        notebooks = await fetchOpenNotebooks();
        await loadMonthDots();
    });
</script>

<div class="cal-panel indexos-glass-panel">
    <div class="cal-header">
        <div class="cal-nav">
            <button type="button" class="nav-btn" on:click={() => shiftMonth(-1)} aria-label="上个月">‹</button>
            <span class="cal-month-title">{viewYear} 年 {viewMonth} 月</span>
            <button type="button" class="nav-btn" on:click={() => shiftMonth(1)} aria-label="下个月">›</button>
            <button type="button" class="today-btn" on:click={jumpToToday} title="回到本月">今</button>
        </div>

        <div class="cal-right">
            {#if notebooks.length > 0}
                <span class="nb-label">{activeNotebookName}</span>
                <select
                    class="nb-select indexos-home-edit-only"
                    bind:value={notebookId}
                    on:change={handleNotebookChange}
                    title="选择日记所在笔记本"
                >
                    <option value="">自动（{notebooks[0].name}）</option>
                    {#each notebooks as nb (nb.id)}
                        <option value={nb.id}>{nb.name}</option>
                    {/each}
                </select>
            {/if}
        </div>
    </div>

    <div class="cal-weekdays">
        {#each WEEKDAYS as wd}
            <span class="wd-cell">{wd}</span>
        {/each}
    </div>

    <div class="cal-grid">
        {#each cells as cell (cell.dateKey)}
            {@const hasNote = Boolean(dailyDocMap[cell.dateKey])}
            <button
                type="button"
                class="day-cell"
                class:muted={!cell.inMonth}
                class:today={cell.isToday}
                class:has-note={hasNote}
                disabled={openingDate === cell.dateKey}
                on:click={() => void handleDayClick(cell)}
                title={hasNote ? `${cell.dateKey} · 已有日记（点击打开）` : `${cell.dateKey} · 点击创建并打开日记`}
            >
                <span class="day-num">{cell.dayNum}</span>
                <span class="day-dot" class:visible={hasNote}></span>
            </button>
        {/each}
    </div>
</div>

<style>
    .cal-panel {
        padding: 13px 16px 15px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        user-select: none;
        font-family: var(--b3-font-family);
    }

    .cal-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
    }

    .cal-nav {
        display: inline-flex;
        align-items: center;
        gap: 6px;
    }

    .cal-month-title {
        font-size: 13px;
        font-weight: 700;
        color: var(--home-text-hero);
        min-width: 84px;
        text-align: center;
        font-variant-numeric: tabular-nums;
    }

    .nav-btn,
    .today-btn {
        height: 24px;
        min-width: 24px;
        padding: 0 6px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
    }

    .nav-btn:hover,
    .today-btn:hover {
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
    }

    .cal-right {
        display: inline-flex;
        align-items: center;
        gap: 6px;
    }

    .nb-label {
        font-size: 11px;
        color: var(--home-text-sub);
        padding: 2px 8px;
        border-radius: 999px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
    }

    .nb-select {
        height: 24px;
        padding: 0 8px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--indexos-text-main);
        font-size: 11px;
        outline: none;
        cursor: pointer;
    }

    .cal-weekdays {
        display: grid;
        grid-template-columns: repeat(7, 1fr);
        gap: 4px;
        text-align: center;
    }

    .wd-cell {
        font-size: 11px;
        font-weight: 600;
        color: var(--home-text-sub);
        opacity: 0.78;
        padding: 2px 0;
    }

    .cal-grid {
        display: grid;
        grid-template-columns: repeat(7, 1fr);
        gap: 4px;
    }

    .day-cell {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 2px;
        height: 36px;
        padding: 0;
        border-radius: 10px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--home-text-hero);
        font-size: 12.5px;
        font-weight: 500;
        font-variant-numeric: tabular-nums;
        cursor: pointer;
        transition: background 0.14s ease, border-color 0.14s ease;
    }

    .day-cell:hover {
        background: var(--home-glass-strong);
        border-color: var(--home-glass-border-strong);
    }

    .day-cell.muted {
        opacity: 0.36;
    }

    .day-cell.today {
        border-color: var(--indexos-accent-primary);
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-primary);
        font-weight: 700;
    }

    .day-dot {
        width: 4px;
        height: 4px;
        border-radius: 999px;
        background: transparent;
    }

    .day-dot.visible {
        background: var(--indexos-accent-primary);
    }
</style>
