<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { showMessage, type App } from "siyuan";
    import { fetchPendingTodos, fetchTodayTodos } from "../home-queries";
    import {
        fetchHabitHistory,
        fetchTodayPomodoroRecord,
        formatDayStamp
    } from "../home-habits";
    import {
        fetchFlashcardOverview,
        openFloatingFlashcardReview,
        openNativeFlashcardReview
    } from "../home-flashcards";
    import { fetchTodayDailyQuestionRecord } from "../home-knowledge";
    import {
        TIMEPLAN_SLOTS_COUNT,
        TIMEPLAN_START_HOUR,
        computeDayAdherence,
        formatDateKey,
        formatDurationHours,
        getISOWeekKey,
        getMondayKey,
        timePlanStore,
        type TimePlanCatCode,
        type TimePlanCategory
    } from "../home-timeplan";
    import { homeWidgetPrefsStore } from "../home-widget-prefs";
    import { openJumpBlock, openRootDocument } from "../home-actions";
    import { glanceDoc, handleGlanceClick } from "../home-glance";
    import { homeClickOpenMode, ht, isGlanceDefaultForZone, onHomeDataChanged, requestFocusHomepageTab } from "../home-ui";

    export let app: App;
    export let excludeDocId = "";

    interface ActiveTimeSpan {
        kind: "now" | "next";
        code: TimePlanCatCode;
        label: string;
        color: string;
        targetId?: string;
        targetTitle?: string;
        rangeText: string;
        remainMin: number;
    }

    let loading = true;
    let loadedOnce = false;

    // 1. 此刻聚焦条（联动时间规划 + 番茄 + 启发一问）
    let activeSpan: ActiveTimeSpan | null = null;
    let dailyNoteId = "";
    let dqAnswered = false;
    let dqSummaryTip = "";

    // 2. 今日收口 4 格
    let habitsDone = 0;
    let habitsTotal = 0;
    let habitsDetail = "";

    let todayTodosDone = 0;
    let todayTodosTotal = 0;
    let pendingTodos = 0;

    let completionPct = 0;
    let completedHours = 0;
    let adherencePct = 0;
    let elapsedPlannedHours = 0;
    let actualHours = 0;
    let totalPlannedHours = 0;
    let pomoCount = 0;
    let pomoMinutes = 0;

    let dueCards = 0;
    let totalCards = 0;

    function fmtClock(totalMin: number): string {
        const h = Math.floor(totalMin / 60);
        const m = totalMin % 60;
        return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    }

    function resolveCurrentTimeSpan(
        planSlots: string,
        categories: readonly TimePlanCategory[],
        nowMinutes: number
    ): ActiveTimeSpan | null {
        const catMap = new Map(categories.map(c => [c.code, c]));
        const startBase = TIMEPLAN_START_HOUR * 60;
        const curSlot = Math.floor((nowMinutes - startBase) / 30);

        const buildSpan = (kind: "now" | "next", s: number, e: number, code: TimePlanCatCode): ActiveTimeSpan | null => {
            const cat = catMap.get(code);
            if (!cat) return null;
            const sMin = startBase + s * 30;
            const eMin = startBase + (e + 1) * 30;
            return {
                kind,
                code,
                label: cat.label,
                color: cat.color,
                targetId: cat.targetId,
                targetTitle: cat.targetTitle,
                rangeText: `${fmtClock(sMin)}–${fmtClock(eMin)}`,
                remainMin: kind === "now" ? Math.max(1, eMin - nowMinutes) : Math.max(1, sMin - nowMinutes)
            };
        };

        if (curSlot >= 0 && curSlot < TIMEPLAN_SLOTS_COUNT && planSlots[curSlot] !== ".") {
            const code = planSlots[curSlot] as TimePlanCatCode;
            let s = curSlot;
            let e = curSlot;
            while (s > 0 && planSlots[s - 1] === code) s -= 1;
            while (e + 1 < TIMEPLAN_SLOTS_COUNT && planSlots[e + 1] === code) e += 1;
            return buildSpan("now", s, e, code);
        }

        const scanStart = Math.max(0, curSlot + 1);
        for (let i = scanStart; i < TIMEPLAN_SLOTS_COUNT; i++) {
            if (planSlots[i] !== ".") {
                const code = planSlots[i] as TimePlanCatCode;
                let e = i;
                while (e + 1 < TIMEPLAN_SLOTS_COUNT && planSlots[e + 1] === code) e += 1;
                return buildSpan("next", i, e, code);
            }
        }
        return null;
    }

    function computeTimePlanSnapshot(): void {
        const now = new Date();
        const todayKey = formatDateKey(now);
        const nowMinutes = now.getHours() * 60 + now.getMinutes();
        const mondayKey = getMondayKey(todayKey);
        const weekKey = getISOWeekKey(todayKey);
        const categories = timePlanStore.resolveWeekCategories(weekKey, mondayKey);
        const rec = timePlanStore.getDayRecord(todayKey);
        const stats = computeDayAdherence(rec, todayKey, todayKey, nowMinutes);

        activeSpan = resolveCurrentTimeSpan(rec.plan, categories, nowMinutes);
        completionPct = stats.completionPct;
        completedHours = stats.completedHours;
        adherencePct = stats.adherencePct;
        elapsedPlannedHours = stats.elapsedPlannedHours;
        actualHours = stats.actualHours;
        totalPlannedHours = stats.totalPlannedHours;
    }

    export async function refresh(): Promise<void> {
        loading = true;
        try {
            const now = new Date();
            const todayKey = formatDateKey(now);
            const todayStamp = formatDayStamp(now);

            const [, , todayTaskData, allPending, habitHist, pomoRec, flashcards, dqRec] = await Promise.all([
                timePlanStore.init(),
                homeWidgetPrefsStore.init(),
                fetchTodayTodos(40),
                fetchPendingTodos(40),
                fetchHabitHistory(1),
                fetchTodayPomodoroRecord(),
                fetchFlashcardOverview(),
                fetchTodayDailyQuestionRecord()
            ]);

            computeTimePlanSnapshot();

            dailyNoteId = todayTaskData.dailyNoteIds[0] || "";

            // 习惯打卡收口
            const habitDefs = homeWidgetPrefsStore.getHabits();
            const todayCounts = habitHist.get(todayStamp)?.counts || {};
            habitsTotal = habitDefs.length;
            let doneCnt = 0;
            const detailParts: string[] = [];
            for (const h of habitDefs) {
                const c = todayCounts[h.id] || 0;
                if (c >= h.target) doneCnt += 1;
                detailParts.push(`${h.icon}${h.label} ${c}/${h.target}`);
            }
            habitsDone = doneCnt;
            habitsDetail = detailParts.join(" · ");

            // 待办收口
            const todayAll = [...todayTaskData.dailyNoteTasks, ...todayTaskData.createdTodayTasks];
            todayTodosTotal = todayAll.length;
            todayTodosDone = todayAll.filter(t => t.checked).length;
            pendingTodos = allPending.length;

            // 番茄 & 闪卡 & 启发一问
            pomoCount = pomoRec.count;
            pomoMinutes = pomoRec.minutes;
            dueCards = flashcards.totalDue;
            totalCards = flashcards.totalCards;
            dqAnswered = Boolean(dqRec);
            dqSummaryTip = dqRec
                ? `${dqRec.question}\n— ${dqRec.answer}`
                : ht("启发一问尚未作答", "Thought prompt not answered yet");

            loadedOnce = true;
        } finally {
            loading = false;
        }
    }

    function openTarget(targetId: string, title: string, ev: MouseEvent, isDoc = false): void {
        handleGlanceClick(
            ev,
            () => glanceDoc(app, targetId, title, isDoc),
            () => (isDoc ? openRootDocument(app, targetId) : openJumpBlock(app, { id: targetId }))
        );
    }

    function jumpToWidgetTab(kind: string, label: string, ev: MouseEvent, dailyFallback = false): void {
        if (requestFocusHomepageTab(kind)) return;
        if (dailyFallback && dailyNoteId) {
            openTarget(dailyNoteId, ht("今日日记", "Daily Note"), ev, true);
            return;
        }
        showMessage(ht(`当前主页尚未添加「${label}」，可点右上角 + 添加`, `"${label}" is not on this homepage yet — add it via top-right +`), 2200, "info");
    }

    $: habitsPct = habitsTotal > 0 ? Math.min(100, Math.round((habitsDone / habitsTotal) * 100)) : 0;
    $: habitsClear = habitsTotal > 0 && habitsDone >= habitsTotal;
    $: todosPct = todayTodosTotal > 0 ? Math.min(100, Math.round((todayTodosDone / todayTodosTotal) * 100)) : (pendingTodos === 0 ? 100 : 0);
    $: todosClear = todayTodosTotal > 0 ? todayTodosDone >= todayTodosTotal : pendingTodos === 0;
    $: timePct = totalPlannedHours > 0 ? Math.min(100, completionPct) : (actualHours > 0 || pomoCount > 0 ? 100 : 0);
    $: timeGood = totalPlannedHours > 0 ? completionPct >= 80 : false;
    $: cardsClear = totalCards > 0 && dueCards === 0;

    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    let clockTimer: ReturnType<typeof setInterval> | null = null;

    onMount(() => {
        void refresh();
        const unsubData = onHomeDataChanged(() => {
            if (syncTimer) clearTimeout(syncTimer);
            syncTimer = setTimeout(() => {
                syncTimer = null;
                void refresh();
            }, 260);
        });
        const unsubPrefs = homeWidgetPrefsStore.subscribe(() => {
            if (loadedOnce) void refresh();
        });
        clockTimer = setInterval(() => {
            if (loadedOnce) computeTimePlanSnapshot();
        }, 60_000);
        return () => {
            unsubData();
            unsubPrefs();
            if (syncTimer) clearTimeout(syncTimer);
            if (clockTimer) clearInterval(clockTimer);
        };
    });

    onDestroy(() => {
        if (syncTimer) clearTimeout(syncTimer);
        if (clockTimer) clearInterval(clockTimer);
    });
</script>

<div class="ov-wrap">
    <!-- 1. 此刻聚焦条（联动时间规划当前/下一时段 + 绑定文档直达 + 番茄/每日一问状态） -->
    <div class="ov-now-bar" class:is-live={activeSpan?.kind === "now"}>
        {#if activeSpan}
            <div class="ov-now-main">
                <span
                    class="ov-now-dot"
                    class:is-pulse={activeSpan.kind === "now"}
                    style={`background:${activeSpan.color};`}
                    aria-hidden="true"
                ></span>
                <span class="ov-now-tag">
                    {activeSpan.kind === "now" ? ht("此刻", "Now") : ht("下段", "Next")}
                </span>
                <span class="ov-now-range">{activeSpan.rangeText}</span>
                <span class="ov-now-cat">{activeSpan.label}</span>
            </div>

            <div class="ov-now-right">
                {#if activeSpan.targetId}
                    <button
                        type="button"
                        class="ov-now-link"
                        on:click={(ev) => { if (activeSpan?.targetId) openTarget(activeSpan.targetId, activeSpan.targetTitle || activeSpan.label, ev, false); }}
                        title={`${ht("打开绑定目标：", "Open ")}${activeSpan.targetTitle || activeSpan.targetId}（${isGlanceDefaultForZone($homeClickOpenMode) ? ht("点击悬浮预览 · ⌥+点击开页签", "Click Glance · Alt+Click Tab") : ht("⌥+点击悬浮预览", "Alt+Click to Glance")}）`}
                    >
                        {activeSpan.targetTitle || ht("打开目标", "Open")} ↗
                    </button>
                {:else}
                    <span class="ov-now-rem">
                        {activeSpan.kind === "now"
                            ? ht(`余 ${activeSpan.remainMin}m`, `${activeSpan.remainMin}m left`)
                            : ht(`${activeSpan.remainMin}m 后`, `in ${activeSpan.remainMin}m`)}
                    </span>
                {/if}
            </div>
        {:else}
            <div class="ov-now-main">
                <span class="ov-now-idle-ico" aria-hidden="true">
                    {pomoCount > 0 ? "🍅" : "✦"}
                </span>
                <span class="ov-now-idle-txt">
                    {#if pomoCount > 0}
                        {ht(`今日已专注 ${pomoCount} 个番茄（${pomoMinutes}m）`, `${pomoCount} Pomodoros today (${pomoMinutes}m)`)}
                    {:else}
                        {ht("今日暂无排期", "No blocks planned today")}
                    {/if}
                </span>
            </div>
        {/if}
    </div>

    <!-- 2. 今日收口 4 格（习惯 / 待办 / 履约或专注 / 闪卡） -->
    <div class="ov-stats">
        <button
            type="button"
            class="ov-card ov-card--btn"
            class:is-done={habitsClear}
            on:click={(ev) => jumpToWidgetTab("habits", ht("习惯养成", "Habits"), ev)}
            title={habitsDetail
                ? `${habitsDetail}\n${ht("点击跳转到「习惯养成」", "Click to jump to Habits")}`
                : ht("点击跳转到「习惯养成」打卡", "Click to jump to Habits")}
        >
            <div class="ov-card-val">
                <span class="ov-num" class:is-green={habitsClear}>
                    {loading && !loadedOnce ? "…" : (habitsTotal > 0 ? `${habitsDone}/${habitsTotal}` : "—")}
                </span>
            </div>
            <span class="ov-label">{habitsClear ? ht("习惯 ✓", "Habits ✓") : ht("习惯", "Habits")}</span>
            <span class="ov-bar-track" aria-hidden="true">
                <span class="ov-bar-fill" class:is-green={habitsClear} style={`width:${habitsPct}%;`}></span>
            </span>
        </button>

        <button
            type="button"
            class="ov-card ov-card--btn"
            class:is-done={todosClear && loadedOnce}
            on:click={(ev) => jumpToWidgetTab("today-todos", ht("今日任务", "Today Tasks"), ev, true)}
            title={todayTodosTotal > 0
                ? ht(`今日待办完成 ${todayTodosDone}/${todayTodosTotal} · 全库未完 ${pendingTodos} 项（点击跳转今日任务）`, `Today ${todayTodosDone}/${todayTodosTotal} · ${pendingTodos} open total`)
                : ht(`全库未完待办 ${pendingTodos} 项（点击跳转今日任务）`, `${pendingTodos} open todos`)}
        >
            <div class="ov-card-val">
                <span class="ov-num" class:is-green={todosClear && loadedOnce}>
                    {#if loading && !loadedOnce}
                        …
                    {:else if todayTodosTotal > 0}
                        {todayTodosDone}/{todayTodosTotal}
                    {:else}
                        {pendingTodos}
                    {/if}
                </span>
            </div>
            <span class="ov-label">
                {#if todayTodosTotal > 0}
                    {todosClear ? ht("待办 ✓", "Tasks ✓") : ht("待办", "Tasks")}
                {:else}
                    {pendingTodos === 0 && loadedOnce ? ht("待办 ✓", "Clear ✓") : ht("待办", "Open")}
                {/if}
            </span>
            <span class="ov-bar-track" aria-hidden="true">
                <span class="ov-bar-fill" class:is-green={todosClear && loadedOnce} style={`width:${todosPct}%;`}></span>
            </span>
        </button>

        <button
            type="button"
            class="ov-card ov-card--btn"
            class:is-done={timeGood}
            on:click={(ev) => {
                const usePomo = elapsedPlannedHours === 0 && actualHours === 0 && totalPlannedHours === 0 && pomoCount > 0;
                jumpToWidgetTab(usePomo ? "pomodoro" : "timeblock", usePomo ? ht("番茄专注", "Pomodoro") : ht("时间规划", "Time Planner"), ev);
            }}
            title={totalPlannedHours > 0
                ? ht(
                    `总量完成 ${completionPct}%（按类封顶 ${formatDurationHours(completedHours)} / 规划 ${formatDurationHours(totalPlannedHours)}）` +
                    (elapsedPlannedHours > 0 ? ` · 按点履约 ${adherencePct}%` : "") +
                    (pomoCount > 0 ? ` · 🍅 ${pomoCount}个(${pomoMinutes}m)` : "") +
                    ` · 点击跳转时间规划`,
                    `Quota done ${completionPct}% (${formatDurationHours(completedHours)}/${formatDurationHours(totalPlannedHours)})` +
                    (elapsedPlannedHours > 0 ? ` · On-time ${adherencePct}%` : "")
                )
                : actualHours > 0
                    ? ht(`今日执行 ${formatDurationHours(actualHours)}${pomoCount > 0 ? ` · 🍅 ${pomoCount}个(${pomoMinutes}m)` : ""} · 点击跳转时间规划`, `Executed ${formatDurationHours(actualHours)}`)
                    : pomoCount > 0
                        ? ht(`今日专注 ${pomoCount} 个番茄（${pomoMinutes} 分钟）· 点击跳转番茄专注`, `${pomoCount} Pomodoros (${pomoMinutes}m)`)
                        : ht("点击跳转到「时间规划」记录今日投入", "Click to jump to Time Planner")}
        >
            <div class="ov-card-val">
                <span class="ov-num" class:is-green={timeGood} class:accent={totalPlannedHours > 0 && !timeGood}>
                    {#if loading && !loadedOnce}
                        …
                    {:else if totalPlannedHours > 0}
                        {completionPct}%
                    {:else if actualHours > 0}
                        {formatDurationHours(actualHours)}
                    {:else if pomoCount > 0}
                        {pomoCount}🍅
                    {:else}
                        —
                    {/if}
                </span>
            </div>
            <span class="ov-label">
                {#if totalPlannedHours > 0}
                    {ht("完成", "Done")}
                {:else if actualHours > 0}
                    {ht("执行", "Done")}
                {:else if pomoCount > 0}
                    {ht(`专注 ${pomoMinutes}m`, `${pomoMinutes}m`)}
                {:else}
                    {ht("专注", "Focus")}
                {/if}
            </span>
            <span class="ov-bar-track" aria-hidden="true">
                <span class="ov-bar-fill" class:is-green={timeGood} style={`width:${timePct}%;`}></span>
            </span>
        </button>

        <button
            type="button"
            class="ov-card ov-card--btn"
            class:is-done={cardsClear}
            disabled={dueCards <= 0}
            on:click={(ev) => {
                if (dueCards <= 0) return;
                handleGlanceClick(ev, () => openFloatingFlashcardReview(app), () => openNativeFlashcardReview(app));
            }}
            title={dueCards > 0
                ? isGlanceDefaultForZone($homeClickOpenMode)
                    ? ht(`点击悬浮开刷闪卡（待复习 ${dueCards} / 总计 ${totalCards}）· ⌥+点击打开原生页签`, `Study ${dueCards} due flashcards floating · Alt+Click native tab`)
                    : ht(`点击打开原生复习页签（待复习 ${dueCards} / 总计 ${totalCards}）· ⌥+点击悬浮开刷`, `Study ${dueCards} due flashcards in tab · Alt+Click floating`)
                : ht("今日闪卡已清零", "All flashcards done")}
        >
            <div class="ov-card-val">
                <span class="ov-num" class:accent={dueCards > 0} class:is-green={cardsClear}>
                    {loading && !loadedOnce ? "…" : dueCards}
                </span>
            </div>
            <span class="ov-label">
                {dueCards > 0 ? ht("闪卡 ▸", "Cards ▸") : ht("闪卡 ✓", "Cards ✓")}
            </span>
            <span class="ov-bar-track" aria-hidden="true">
                <span
                    class="ov-bar-fill"
                    class:is-green={cardsClear}
                    style={`width:${dueCards === 0 ? 100 : (totalCards > 0 ? Math.max(12, Math.round(((totalCards - dueCards) / totalCards) * 100)) : 20)}%;`}
                ></span>
            </span>
        </button>
    </div>
</div>

<style>
    .ov-wrap {
        height: 151px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
    }

    /* ─── 1. 此刻聚焦条 ─── */
    .ov-now-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        height: 30px;
        padding: 0 10px;
        border-radius: 8px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        box-sizing: border-box;
        min-width: 0;
        flex-shrink: 0;
    }

    .ov-now-bar.is-live {
        border-color: var(--deck-border-tint, var(--home-glass-border-strong));
        background: linear-gradient(90deg, var(--deck-chip-bg, var(--home-glass-strong)) 0%, var(--home-glass-soft) 68%);
    }

    .ov-now-main {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        flex: 1;
        overflow: hidden;
    }

    .ov-now-dot {
        width: 7px;
        height: 7px;
        border-radius: 999px;
        flex-shrink: 0;
    }

    .ov-now-dot.is-pulse {
        box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 18%, rgba(255, 255, 255, 0.25));
    }

    .ov-now-tag {
        padding: 1px 5px;
        border-radius: 4px;
        background: var(--home-glass-strong);
        color: var(--deck-chip-text, var(--home-text-hero));
        font-size: 10px;
        font-weight: 700;
        flex-shrink: 0;
    }

    .ov-now-range {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 600;
        color: var(--home-text-sub);
        flex-shrink: 0;
    }

    .ov-now-cat {
        font-size: 12px;
        font-weight: 700;
        color: var(--home-text-hero);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .ov-now-idle-ico {
        font-size: 12px;
        flex-shrink: 0;
    }

    .ov-now-idle-txt {
        font-size: 11.5px;
        color: var(--home-text-sub);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .ov-now-right {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
    }

    .ov-now-rem {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        font-weight: 600;
        color: var(--home-text-sub);
        white-space: nowrap;
    }

    .ov-now-link {
        height: 21px;
        max-width: 150px;
        padding: 0 8px;
        border-radius: 6px;
        border: 1px solid var(--deck-border-tint, var(--home-glass-border-strong));
        background: var(--home-glass-strong);
        color: var(--deck-chip-text, var(--home-text-hero));
        font-size: 11px;
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease;
    }

    .ov-now-link:hover {
        border-color: var(--deck-accent, var(--index-accent-primary));
        background: var(--home-glass-hover);
    }

    /* ─── 2. 今日收口 4 格 ─── */
    .ov-stats {
        flex: 1;
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 8px;
        min-height: 0;
    }

    @container (max-width: 440px) {
        .ov-stats {
            grid-template-columns: repeat(2, minmax(0, 1fr));
        }
    }

    .ov-card {
        position: relative;
        overflow: hidden;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 3px;
        padding: 7px 6px 9px;
        border-radius: var(--home-bento-radius-card);
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        text-align: center;
        min-width: 0;
    }

    .ov-card.is-done {
        border-color: color-mix(in srgb, #10B981 36%, var(--home-glass-border));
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

    .ov-card-val {
        display: inline-flex;
        align-items: baseline;
        justify-content: center;
    }

    .ov-num {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 18px;
        font-weight: 700;
        line-height: 1.15;
        color: var(--home-text-hero);
        font-variant-numeric: tabular-nums;
    }

    .ov-num.accent {
        color: var(--deck-chip-text, var(--index-accent-primary));
    }

    .ov-num.is-green {
        color: #059669;
    }

    :global(html[data-theme-mode="dark"]) .ov-num.is-green,
    :global(.theme-dark) .ov-num.is-green {
        color: #34D399;
    }

    .ov-label {
        font-size: 10.5px;
        font-weight: 600;
        color: var(--home-text-sub);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 100%;
    }

    .ov-bar-track {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        height: 2.5px;
        background: var(--home-glass-divider);
    }

    .ov-bar-fill {
        display: block;
        height: 100%;
        background: var(--deck-accent, var(--home-season-sakura));
        border-radius: 0 2px 2px 0;
        transition: width 0.25s ease;
    }

    .ov-bar-fill.is-green {
        background: #10B981;
    }
</style>
