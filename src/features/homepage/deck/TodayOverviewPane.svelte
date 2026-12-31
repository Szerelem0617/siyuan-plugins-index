<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { fetchSyncPost, showMessage, type App } from "siyuan";
    import HomeModalShell from "../HomeModalShell.svelte";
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
    import {
        OVERVIEW_METRIC_ORDER,
        homeWidgetPrefsStore,
        type OverviewMetricId
    } from "../home-widget-prefs";
    import { openJumpBlock, openRootDocument } from "../home-actions";
    import { glanceDoc, handleGlanceClick } from "../home-glance";
    import {
        formatPomodoroClock,
        getPomodoroSnapshot,
        subscribePomodoro,
        togglePomodoroRun,
        type PomoSnapshot
    } from "../home-pomodoro";
    import { homeClickOpenMode, ht, isGlanceDefaultForZone, onHomeDataChanged, requestFocusHomepageTab } from "../home-ui";
    import { escapeSql } from "../home-utils";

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

    const METRIC_META: Record<OverviewMetricId, { icon: string; name: string; nameEn: string; desc: string; descEn: string }> = {
        habits: { icon: "💧", name: "习惯养成", nameEn: "Habits", desc: "今日已完成习惯数 / 目标总数", descEn: "Daily habit check-ins" },
        todos: { icon: "📅", name: "今日待办", nameEn: "Tasks", desc: "今日任务完成进度或全库未完成数", descEn: "Today & open todo progress" },
        timeplan: { icon: "🧱", name: "时间完成", nameEn: "Time Plan", desc: "今日时间规划总量完成率与按点履约", descEn: "Timeplan quota completion & adherence" },
        pomodoro: { icon: "🍅", name: "番茄专注", nameEn: "Pomodoro", desc: "今日完成番茄个数与专注时长，点击直接启停", descEn: "Daily Pomodoros — click to start/pause" },
        flashcards: { icon: "🃏", name: "闪卡复习", nameEn: "Flashcards", desc: "今日待复习闪卡数量，点击直接开刷", descEn: "Due flashcards — click to study" },
        docs: { icon: "📝", name: "今日文档", nameEn: "Today Docs", desc: "今日编辑或更新过的文档篇数", descEn: "Docs edited today" }
    };

    let loading = true;
    let loadedOnce = false;

    let activeSpan: ActiveTimeSpan | null = null;
    let dailyNoteId = "";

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
    let pomoSnap: PomoSnapshot = getPomodoroSnapshot();

    let dueCards = 0;
    let totalCards = 0;
    let todayDocsCount = 0;

    let visibleMetrics: OverviewMetricId[] = homeWidgetPrefsStore.getOverview().metrics;
    let configModalOpen = false;

    export function openConfigModal(): void {
        configModalOpen = true;
    }

    function toggleMetric(id: OverviewMetricId): void {
        let next: OverviewMetricId[];
        if (visibleMetrics.includes(id)) {
            if (visibleMetrics.length <= 1) {
                showMessage(ht("至少保留 1 项展示指标", "Keep at least 1 metric card"), 1600, "info");
                return;
            }
            next = visibleMetrics.filter(x => x !== id);
        } else {
            next = OVERVIEW_METRIC_ORDER.filter(k => k === id || visibleMetrics.includes(k));
        }
        visibleMetrics = next;
        homeWidgetPrefsStore.setOverview({ metrics: next });
    }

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

    async function fetchTodayEditedDocsCount(todayStamp: string): Promise<number> {
        const excludeClause = excludeDocId ? `AND id != '${escapeSql(excludeDocId)}'` : "";
        const res = await fetchSyncPost("/api/query/sql", {
            stmt: `SELECT COUNT(DISTINCT id) AS cnt
                   FROM blocks
                   WHERE type = 'd'
                     AND updated >= '${escapeSql(todayStamp)}000000'
                     ${excludeClause}`
        });
        return res?.code === 0 && Array.isArray(res?.data) && res.data[0]
            ? Number(res.data[0].cnt) || 0
            : 0;
    }

    export async function refresh(): Promise<void> {
        loading = true;
        try {
            const now = new Date();
            const todayStamp = formatDayStamp(now);

            const [, , todayTaskData, allPending, habitHist, pomoRec, flashcards, docsCnt] = await Promise.all([
                timePlanStore.init(),
                homeWidgetPrefsStore.init(),
                fetchTodayTodos(40),
                fetchPendingTodos(40),
                fetchHabitHistory(1),
                fetchTodayPomodoroRecord(),
                fetchFlashcardOverview(),
                fetchTodayEditedDocsCount(todayStamp)
            ]);

            visibleMetrics = homeWidgetPrefsStore.getOverview().metrics;
            computeTimePlanSnapshot();

            dailyNoteId = todayTaskData.dailyNoteIds[0] || "";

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

            const todayAll = [...todayTaskData.dailyNoteTasks, ...todayTaskData.createdTodayTasks];
            todayTodosTotal = todayAll.length;
            todayTodosDone = todayAll.filter(t => t.checked).length;
            pendingTodos = allPending.length;

            pomoCount = pomoRec.count;
            pomoMinutes = pomoRec.minutes;
            dueCards = flashcards.totalDue;
            totalCards = flashcards.totalCards;
            todayDocsCount = docsCnt;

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

    $: gridCols = visibleMetrics.length <= 4 ? Math.max(1, visibleMetrics.length) : 3;
    $: habitsPct = habitsTotal > 0 ? Math.min(100, Math.round((habitsDone / habitsTotal) * 100)) : 0;
    $: habitsClear = habitsTotal > 0 && habitsDone >= habitsTotal;
    $: todosPct = todayTodosTotal > 0 ? Math.min(100, Math.round((todayTodosDone / todayTodosTotal) * 100)) : (pendingTodos === 0 ? 100 : 0);
    $: todosClear = todayTodosTotal > 0 ? todayTodosDone >= todayTodosTotal : pendingTodos === 0;
    $: timePct = totalPlannedHours > 0 ? Math.min(100, completionPct) : (actualHours > 0 ? 100 : 0);
    $: timeGood = totalPlannedHours > 0 ? completionPct >= 80 : false;
    $: livePomoCount = Math.max(pomoCount, pomoSnap.completedToday);
    $: livePomoMinutes = Math.max(pomoMinutes, pomoSnap.minutesToday);
    $: pomoPct = pomoSnap.running
        ? Math.round((1 - pomoSnap.remainingSeconds / Math.max(1, pomoSnap.totalSeconds)) * 100)
        : Math.min(100, livePomoCount * 25);
    $: cardsClear = totalCards > 0 && dueCards === 0;

    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    let clockTimer: ReturnType<typeof setInterval> | null = null;

    onMount(() => {
        void refresh();
        const unsubData = onHomeDataChanged((scope, detail) => {
            if (scope === "todo" && detail?.optimistic && typeof detail.todoChecked === "boolean") {
                const delta = detail.todoChecked ? 1 : -1;
                if (detail.fromPending) {
                    todayTodosTotal = Math.max(0, todayTodosTotal + delta);
                }
                todayTodosDone = Math.max(0, Math.min(todayTodosTotal, todayTodosDone + delta));
                pendingTodos = Math.max(0, pendingTodos - delta);
                return;
            }
            if (syncTimer) clearTimeout(syncTimer);
            syncTimer = setTimeout(() => {
                syncTimer = null;
                void refresh();
            }, 260);
        });
        const unsubPrefs = homeWidgetPrefsStore.subscribe(() => {
            visibleMetrics = homeWidgetPrefsStore.getOverview().metrics;
            if (loadedOnce) void refresh();
        });
        const unsubPomo = subscribePomodoro((next) => { pomoSnap = next; });
        clockTimer = setInterval(() => {
            if (loadedOnce) computeTimePlanSnapshot();
        }, 60_000);
        return () => {
            unsubData();
            unsubPrefs();
            unsubPomo();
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
    <!-- 1. 此刻聚焦条 -->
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
                <button
                    type="button"
                    class="ov-cfg-btn"
                    on:click={openConfigModal}
                    title={ht("自定义今日速览展示的指标卡", "Choose overview metric cards")}
                    aria-label={ht("自定义今日速览指标", "Configure overview cards")}
                >
                    ✎
                </button>
            </div>
        {:else}
            <div class="ov-now-main">
                <span class="ov-now-idle-ico" aria-hidden="true">
                    {livePomoCount > 0 ? "🍅" : "✦"}
                </span>
                <span class="ov-now-idle-txt">
                    {#if livePomoCount > 0}
                        {ht(`今日已专注 ${livePomoCount} 个番茄（${livePomoMinutes}m）`, `${livePomoCount} Pomodoros today (${livePomoMinutes}m)`)}
                    {:else}
                        {ht("今日暂无排期", "No blocks planned today")}
                    {/if}
                </span>
            </div>
            <div class="ov-now-right">
                <button
                    type="button"
                    class="ov-cfg-btn"
                    on:click={openConfigModal}
                    title={ht("自定义今日速览展示的指标卡", "Choose overview metric cards")}
                    aria-label={ht("自定义今日速览指标", "Configure overview cards")}
                >
                    ✎
                </button>
            </div>
        {/if}
    </div>

    <!-- 2. 可自定义今日指标卡（支持 1–6 项自由组合） -->
    <div class="ov-stats" style={`--ov-cols:${gridCols};`} class:is-compact={visibleMetrics.length > 4}>
        {#each visibleMetrics as metric (metric)}
            {#if metric === "habits"}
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
            {:else if metric === "todos"}
                <button
                    type="button"
                    class="ov-card ov-card--btn"
                    class:is-done={todosClear && loadedOnce}
                    on:click={(ev) => jumpToWidgetTab("today-todos", ht("今日任务", "Today Tasks"), ev, true)}
                    title={todayTodosTotal > 0
                        ? ht(`今日任务已完成 ${todayTodosDone}/${todayTodosTotal} · 全库待办 ${pendingTodos} 项 · 点击跳转`, `Today ${todayTodosDone}/${todayTodosTotal} · ${pendingTodos} open`)
                        : ht(`全库未完成待办 ${pendingTodos} 项 · 点击跳转`, `${pendingTodos} open todos`)}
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
            {:else if metric === "timeplan"}
                <button
                    type="button"
                    class="ov-card ov-card--btn"
                    class:is-done={timeGood}
                    on:click={(ev) => jumpToWidgetTab("timeblock", ht("时间规划", "Time Planner"), ev)}
                    title={totalPlannedHours > 0
                        ? ht(
                            `总量完成 ${completionPct}%（按类封顶 ${formatDurationHours(completedHours)} / 规划 ${formatDurationHours(totalPlannedHours)}）` +
                            (elapsedPlannedHours > 0 ? ` · 按点履约 ${adherencePct}%` : "") +
                            ` · 点击跳转时间规划`,
                            `Quota done ${completionPct}% (${formatDurationHours(completedHours)}/${formatDurationHours(totalPlannedHours)})`
                        )
                        : actualHours > 0
                            ? ht(`今日执行 ${formatDurationHours(actualHours)} · 点击跳转时间规划`, `Executed ${formatDurationHours(actualHours)}`)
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
                            {:else}
                                —
                            {/if}
                        </span>
                    </div>
                    <span class="ov-label">
                        {totalPlannedHours > 0 ? ht("完成", "Done") : actualHours > 0 ? ht("执行", "Logged") : ht("规划", "Plan")}
                    </span>
                    <span class="ov-bar-track" aria-hidden="true">
                        <span class="ov-bar-fill" class:is-green={timeGood} style={`width:${timePct}%;`}></span>
                    </span>
                </button>
            {:else if metric === "pomodoro"}
                <button
                    type="button"
                    class="ov-card ov-card--btn"
                    class:is-done={livePomoCount >= 4 && !pomoSnap.running}
                    on:click={() => togglePomodoroRun()}
                    title={pomoSnap.running
                        ? ht(`专注进行中 ${formatPomodoroClock(pomoSnap.remainingSeconds)} · 点击暂停`, `Running ${formatPomodoroClock(pomoSnap.remainingSeconds)} · Click to pause`)
                        : ht(`今日完成 ${livePomoCount} 个番茄（${livePomoMinutes} 分钟）· 点击直接开始 25m 专注`, `${livePomoCount} Pomodoros (${livePomoMinutes}m) · Click to start 25m`)}
                >
                    <div class="ov-card-val">
                        <span class="ov-num" class:accent={pomoSnap.running} class:is-green={livePomoCount >= 4 && !pomoSnap.running}>
                            {#if pomoSnap.running}
                                {formatPomodoroClock(pomoSnap.remainingSeconds)}
                            {:else if loading && !loadedOnce}
                                …
                            {:else}
                                {livePomoCount}🍅
                            {/if}
                        </span>
                    </div>
                    <span class="ov-label">
                        {#if pomoSnap.running}
                            {pomoSnap.mode === "break" ? ht("休息中", "Break") : ht("专注中", "Focusing")}
                        {:else if livePomoMinutes > 0}
                            {ht(`番茄 ${livePomoMinutes}m`, `${livePomoMinutes}m`)}
                        {:else}
                            {ht("番茄 ▶", "Focus ▶")}
                        {/if}
                    </span>
                    <span class="ov-bar-track" aria-hidden="true">
                        <span class="ov-bar-fill" class:is-green={livePomoCount >= 4 && !pomoSnap.running} style={`width:${pomoPct}%;`}></span>
                    </span>
                </button>
            {:else if metric === "flashcards"}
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
            {:else if metric === "docs"}
                <button
                    type="button"
                    class="ov-card ov-card--btn"
                    class:is-done={todayDocsCount >= 3}
                    on:click={(ev) => jumpToWidgetTab("recent", ht("最近编辑", "Recent"), ev)}
                    title={ht(`今日已更新 ${todayDocsCount} 篇文档 · 点击跳转最近编辑`, `${todayDocsCount} docs updated today · Jump to Recent`)}
                >
                    <div class="ov-card-val">
                        <span class="ov-num" class:is-green={todayDocsCount >= 3}>
                            {loading && !loadedOnce ? "…" : todayDocsCount}
                        </span>
                    </div>
                    <span class="ov-label">{ht("今日文档", "Docs")}</span>
                    <span class="ov-bar-track" aria-hidden="true">
                        <span class="ov-bar-fill" class:is-green={todayDocsCount >= 3} style={`width:${Math.min(100, todayDocsCount * 25)}%;`}></span>
                    </span>
                </button>
            {/if}
        {/each}
    </div>
</div>

{#if configModalOpen}
    <HomeModalShell
        title={ht("自定义今日速览指标", "Configure Today Overview")}
        subtitle={ht("勾选即刻生效（支持 1–6 项，自动适配排布）", "Changes apply immediately (1–6 cards)")}
        compact={true}
        on:close={() => { configModalOpen = false; }}
    >
        <div class="ov-cfg-list">
            {#each OVERVIEW_METRIC_ORDER as id (id)}
                {@const meta = METRIC_META[id]}
                {@const picked = visibleMetrics.includes(id)}
                <button
                    type="button"
                    class="ov-cfg-item"
                    class:active={picked}
                    on:click={() => toggleMetric(id)}
                >
                    <span class="ov-cfg-ico">{meta.icon}</span>
                    <span class="ov-cfg-text">
                        <span class="ov-cfg-name">{ht(meta.name, meta.nameEn)}</span>
                        <span class="ov-cfg-desc">{ht(meta.desc, meta.descEn)}</span>
                    </span>
                    <span class="ov-cfg-check">{picked ? "✓" : ""}</span>
                </button>
            {/each}
        </div>
        <div class="ov-cfg-footer">
            <button type="button" class="ov-cfg-done-btn" on:click={() => { configModalOpen = false; }}>
                {ht("完成", "Done")}
            </button>
        </div>
    </HomeModalShell>
{/if}

<style>
    .ov-wrap {
        flex: 1;
        min-height: 140px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
    }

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

    .ov-cfg-btn {
        width: 21px;
        height: 21px;
        padding: 0;
        border: 1px solid transparent;
        border-radius: 5px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 11px;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        opacity: 0.68;
        flex-shrink: 0;
        transition: opacity 0.14s ease, background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
    }

    .ov-cfg-btn:hover {
        opacity: 1;
        background: var(--home-glass-strong);
        border-color: var(--home-glass-border);
        color: var(--home-text-hero);
    }

    .ov-stats {
        flex: 1;
        display: grid;
        grid-template-columns: repeat(var(--ov-cols, 4), minmax(0, 1fr));
        gap: 7px;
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
        padding: 6px 6px 8px;
        border-radius: var(--home-bento-radius-card);
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        text-align: center;
        min-width: 0;
    }

    .ov-stats.is-compact .ov-card {
        padding: 4px 5px 6px;
        gap: 1px;
    }

    .ov-stats.is-compact .ov-num {
        font-size: 15px;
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

    /* 自定义指标弹窗 */
    .ov-cfg-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }

    .ov-cfg-item {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 10px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        text-align: left;
        cursor: pointer;
        transition: border-color 130ms ease, background 130ms ease;
    }

    .ov-cfg-item:hover {
        background: var(--home-glass-strong);
    }

    .ov-cfg-item.active {
        border-color: var(--index-accent-primary);
        background: var(--home-glass-strong);
    }

    .ov-cfg-ico {
        font-size: 16px;
        line-height: 1;
        flex-shrink: 0;
    }

    .ov-cfg-text {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 1px;
    }

    .ov-cfg-name {
        font-size: 12.5px;
        font-weight: 700;
        color: var(--home-text-hero);
    }

    .ov-cfg-desc {
        font-size: 11px;
        color: var(--home-text-sub);
    }

    .ov-cfg-check {
        width: 18px;
        height: 18px;
        border-radius: 5px;
        border: 1px solid var(--home-glass-border-strong);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 11px;
        font-weight: 700;
        color: #ffffff;
        flex-shrink: 0;
    }

    .ov-cfg-item.active .ov-cfg-check {
        background: var(--index-accent-primary);
        border-color: var(--index-accent-primary);
    }

    .ov-cfg-footer {
        display: flex;
        justify-content: flex-end;
        margin-top: 12px;
    }

    .ov-cfg-done-btn {
        height: 28px;
        padding: 0 14px;
        border: 1px solid var(--index-accent-primary);
        border-radius: 7px;
        background: var(--index-accent-primary);
        color: #ffffff;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition: opacity 130ms ease;
    }

    .ov-cfg-done-btn:hover {
        opacity: 0.9;
    }
</style>
