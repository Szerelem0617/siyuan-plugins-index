<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import type { App } from "siyuan";
    import { fetchActivityHeatmap, fetchTodayTodos, fetchPendingTodos } from "../home-queries";
    import { fetchFlashcardOverview, openNativeFlashcardReview } from "../home-flashcards";
    import { ht, isZhLocale, onHomeDataChanged } from "../home-ui";

    export let app: App;

    interface WeekDayCell {
        key: string;
        label: string;
        count: number;
        level: 0 | 1 | 2 | 3;
        isToday: boolean;
        isFuture: boolean;
    }

    let loading = true;
    let todayEdits = 0;
    let pendingTodos = 0;
    let todayTodosDone = 0;
    let todayTodosTotal = 0;
    let dueCards = 0;
    let streakDays = 0;
    let weekCells: WeekDayCell[] = [];
    let weekActiveDays = 0;

    function formatKey(d: Date): string {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }

    function calcWeekLevel(count: number, maxDaily: number): 0 | 1 | 2 | 3 {
        if (count <= 0) return 0;
        const cap = Math.max(6, maxDaily);
        const ratio = count / cap;
        if (ratio <= 0.32) return 1;
        if (ratio <= 0.68) return 2;
        return 3;
    }

    export async function refresh(): Promise<void> {
        loading = true;
        try {
            const [heat, todayTaskData, allPending, flashcards] = await Promise.all([
                fetchActivityHeatmap(45),
                fetchTodayTodos(40),
                fetchPendingTodos(40),
                fetchFlashcardOverview()
            ]);

            const now = new Date();
            now.setHours(0, 0, 0, 0);
            const todayKey = formatKey(now);
            const todayMs = now.getTime();

            todayEdits = heat.countsByDate[todayKey] || 0;
            streakDays = heat.currentStreak;
            dueCards = flashcards.totalDue;
            pendingTodos = allPending.length;

            const todayAll = [...todayTaskData.dailyNoteTasks, ...todayTaskData.createdTodayTasks];
            todayTodosTotal = todayAll.length;
            todayTodosDone = todayAll.filter(t => t.checked).length;

            // 构建本周一至周日 7 天节律条
            const monOffset = (now.getDay() + 6) % 7;
            const monday = new Date(now);
            monday.setDate(monday.getDate() - monOffset);
            const dayLabels = isZhLocale()
                ? ["一", "二", "三", "四", "五", "六", "日"]
                : ["M", "T", "W", "T", "F", "S", "S"];

            const cells: WeekDayCell[] = [];
            let active = 0;
            for (let i = 0; i < 7; i++) {
                const cur = new Date(monday);
                cur.setDate(monday.getDate() + i);
                const key = formatKey(cur);
                const isFuture = cur.getTime() > todayMs;
                const count = isFuture ? 0 : (heat.countsByDate[key] || 0);
                if (count > 0) active++;
                cells.push({
                    key,
                    label: dayLabels[i],
                    count,
                    level: isFuture ? 0 : calcWeekLevel(count, heat.maxDaily),
                    isToday: key === todayKey,
                    isFuture
                });
            }
            weekCells = cells;
            weekActiveDays = active;
        } finally {
            loading = false;
        }
    }

    let syncTimer: ReturnType<typeof setTimeout> | null = null;

    onMount(() => {
        void refresh();
        const unsub = onHomeDataChanged(() => {
            if (syncTimer) clearTimeout(syncTimer);
            syncTimer = setTimeout(() => {
                syncTimer = null;
                void refresh();
            }, 260);
        });
        return () => {
            unsub();
            if (syncTimer) clearTimeout(syncTimer);
        };
    });

    onDestroy(() => {
        if (syncTimer) clearTimeout(syncTimer);
    });
</script>

<div class="ov-wrap">
    <div class="ov-stats">
        <div class="ov-card">
            <span class="ov-num accent">{loading && weekCells.length === 0 ? "…" : todayEdits}</span>
            <span class="ov-label">{ht("今日更新块", "Edits Today")}</span>
        </div>

        <div class="ov-card">
            <span class="ov-num">{loading && weekCells.length === 0 ? "…" : pendingTodos}</span>
            <span class="ov-label">
                {todayTodosTotal > 0
                    ? ht(`待办未完 · 今日 ${todayTodosDone}/${todayTodosTotal}`, `Open · Today ${todayTodosDone}/${todayTodosTotal}`)
                    : ht("待办未完", "Open Todos")}
            </span>
        </div>

        <button
            type="button"
            class="ov-card ov-card--btn"
            disabled={dueCards <= 0}
            on:click={() => { if (dueCards > 0) openNativeFlashcardReview(app); }}
            title={dueCards > 0 ? ht("点击进入思源原生闪卡复习", "Click to start flashcard review") : ht("今日闪卡已清零", "All flashcards done")}
        >
            <span class="ov-num" class:accent={dueCards > 0}>{loading && weekCells.length === 0 ? "…" : dueCards}</span>
            <span class="ov-label">{dueCards > 0 ? ht("闪卡待复习 ▸", "Cards Due ▸") : ht("闪卡已清零", "Cards Clear")}</span>
        </button>

        <div class="ov-card">
            <span class="ov-num streak">{loading && weekCells.length === 0 ? "…" : streakDays}</span>
            <span class="ov-label">{ht("连续活跃天数", "Day Streak")}</span>
        </div>
    </div>

    {#if weekCells.length > 0}
        <div class="ov-week">
            <div class="ov-week-head">
                <span class="ov-week-title">{ht("本周创作节律", "Weekly Rhythm")}</span>
                <span class="ov-week-meta">{ht(`已活跃 ${weekActiveDays} / 7 天`, `${weekActiveDays} / 7 active days`)}</span>
            </div>
            <div class="ov-week-strip">
                {#each weekCells as cell (cell.key)}
                    <div
                        class="ov-day"
                        class:is-today={cell.isToday}
                        class:is-future={cell.isFuture}
                        title={cell.isFuture ? cell.key : ht(`${cell.key} · ${cell.count} 个更新块`, `${cell.key} · ${cell.count} edits`)}
                    >
                        <span class="ov-day-lbl">{cell.label}</span>
                        <span class={`ov-day-bar lvl-${cell.level}`}></span>
                    </div>
                {/each}
            </div>
        </div>
    {/if}
</div>

<style>
    .ov-wrap {
        flex: 1;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 8px;
    }

    .ov-stats {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 9px;
    }

    @container (max-width: 480px) {
        .ov-stats {
            grid-template-columns: repeat(2, minmax(0, 1fr));
        }
    }

    .ov-card {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 3px;
        padding: 9px 8px;
        border-radius: var(--home-bento-radius-card);
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        text-align: center;
    }

    .ov-card--btn {
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease, transform 0.14s ease;
    }

    .ov-card--btn:hover:not(:disabled) {
        border-color: var(--deck-accent, var(--index-accent-primary));
        background: var(--home-glass-hover);
        transform: translateY(-1px);
    }

    .ov-card--btn:disabled {
        cursor: default;
    }

    .ov-num {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 20px;
        font-weight: 700;
        line-height: 1.15;
        color: var(--home-text-hero);
        font-variant-numeric: tabular-nums;
    }

    .ov-num.accent {
        color: var(--deck-chip-text, var(--index-accent-primary));
    }

    .ov-num.streak {
        color: var(--index-detached-gold);
    }

    .ov-label {
        font-size: 11px;
        color: var(--home-text-sub);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 100%;
    }

    .ov-week {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px 12px;
        border-radius: var(--home-bento-radius-card);
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
    }

    .ov-week-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11.5px;
    }

    .ov-week-title {
        font-weight: 600;
        color: var(--home-text-hero);
    }

    .ov-week-meta {
        color: var(--home-text-sub);
        font-variant-numeric: tabular-nums;
    }

    .ov-week-strip {
        display: grid;
        grid-template-columns: repeat(7, minmax(0, 1fr));
        gap: 6px;
    }

    .ov-day {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
    }

    .ov-day.is-future {
        opacity: 0.42;
    }

    .ov-day-lbl {
        font-size: 10.5px;
        color: var(--home-text-sub);
        font-weight: 500;
    }

    .ov-day.is-today .ov-day-lbl {
        color: var(--deck-chip-text, var(--index-accent-primary));
        font-weight: 700;
    }

    .ov-day-bar {
        width: 100%;
        height: 7px;
        border-radius: 999px;
        background: var(--home-glass-divider);
        border: 1px solid transparent;
        transition: background 0.18s ease, border-color 0.18s ease;
    }

    .ov-day.is-today .ov-day-bar {
        border-color: var(--deck-accent, var(--index-accent-primary));
    }

    .ov-day-bar.lvl-1 {
        background: color-mix(in srgb, var(--deck-accent, var(--index-accent-primary)) 32%, transparent);
    }

    .ov-day-bar.lvl-2 {
        background: color-mix(in srgb, var(--deck-accent, var(--index-accent-primary)) 62%, transparent);
    }

    .ov-day-bar.lvl-3 {
        background: var(--deck-accent, var(--index-accent-primary));
        box-shadow: 0 0 6px var(--deck-accent-glow, var(--index-accent-glow));
    }
</style>
