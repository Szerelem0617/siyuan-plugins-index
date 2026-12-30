<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import type { App } from "siyuan";
    import HomeModalShell from "../HomeModalShell.svelte";
    import { searchWorkspaceDocuments, type WorkspaceDocSummary } from "../home-queries";
    import { openJumpBlock, parseSiYuanBlockId } from "../home-actions";
    import { glanceDoc, handleGlanceClick } from "../home-glance";
    import { homeClickOpenMode, ht, isGlanceDefaultForZone, isZhLocale } from "../home-ui";
    import {
        TIMEPLAN_HOURS_COUNT,
        TIMEPLAN_SLOTS_COUNT,
        TIMEPLAN_START_HOUR,
        addDays,
        cloneCategories,
        computeDayAdherence,
        formatDateKey,
        formatDurationHours,
        getISOWeekKey,
        getMondayKey,
        parseDateKey,
        timePlanStore,
        type TimePlanBrushCode,
        type TimePlanCatCode,
        type TimePlanCategory,
        type TimePlanTrack
    } from "../home-timeplan";

    type ViewMode = "day" | "week";
    type ActiveBrushMode = TimePlanBrushCode | "="; // "=" = 履约刷（滑过执行轨自动按上方计划上色）

    export let app: App;

    const DAY_NAMES = isZhLocale()
        ? ["一", "二", "三", "四", "五", "六", "日"]
        : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const DAY_HOURS = Array.from({ length: TIMEPLAN_HOURS_COUNT }, (_, i) => TIMEPLAN_START_HOUR + i);
    const WEEK_HOUR_LABELS = [6, 9, 12, 15, 18, 21];

    const nowInit = new Date();
    const todayKey = formatDateKey(nowInit);
    const thisWeekMonday = getMondayKey(todayKey);

    let view: ViewMode = "day";
    let activeBrush: ActiveBrushMode = "d";
    let lastColorBrush: TimePlanCatCode = "d";
    let selectedDateKey = todayKey;
    let weekStartKey = thisWeekMonday;
    let planUnlocked = false;
    let storeRev = 0;

    // 涂色状态：唯一机制 —— 容器原生 Pointer Capture，且单次拖拽锁定起始轨道（绝不串涂到另一轨）
    let paintMode: ActiveBrushMode = "d";
    let paintTrack: TimePlanTrack = "actual";
    let nowMinutes = nowInit.getHours() * 60 + nowInit.getMinutes();
    let clockTimer: ReturnType<typeof setInterval> | null = null;

    // 本周分类配置弹窗态
    let configModalOpen = false;
    let draftCategories: TimePlanCategory[] = [];
    let searchingCatCode: TimePlanCatCode | null = null;
    let searchQuery = "";
    let searchResults: WorkspaceDocSummary[] = [];
    let searchTimer: ReturnType<typeof setTimeout> | null = null;

    function formatSlotTime(slotIdx: number): string {
        const mins = TIMEPLAN_START_HOUR * 60 + slotIdx * 30;
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    }

    function formatSlotRange(slotIdx: number): string {
        return `${formatSlotTime(slotIdx)}–${formatSlotTime(slotIdx + 1)}`;
    }

    function formatWeekRange(mondayKey: string): string {
        const s = parseDateKey(mondayKey);
        const e = parseDateKey(addDays(mondayKey, 6));
        return `${s.getMonth() + 1}/${s.getDate()} – ${e.getMonth() + 1}/${e.getDate()}`;
    }

    function setView(next: ViewMode): void {
        if (view === next) return;
        view = next;
        if (view === "week") {
            // 本周规划仅允许查看当前周及未来周；并退出仅执行态可用的履约刷
            const candidate = getMondayKey(selectedDateKey);
            weekStartKey = candidate < thisWeekMonday ? thisWeekMonday : candidate;
            if (activeBrush === "=") activeBrush = lastColorBrush;
        } else {
            // 今日执行仅允许查看今日及过往日期，且计划轨默认重新锁定
            if (selectedDateKey > todayKey) selectedDateKey = todayKey;
            planUnlocked = false;
        }
    }

    function selectBrush(code: ActiveBrushMode): void {
        activeBrush = code;
        if (code !== "." && code !== "=") {
            lastColorBrush = code;
        }
    }

    function isSlotReached(dateKey: string, slotIdx: number): boolean {
        if (dateKey < todayKey) return true;
        if (dateKey > todayKey) return false;
        const slotStartMin = TIMEPLAN_START_HOUR * 60 + slotIdx * 30;
        return slotStartMin <= nowMinutes;
    }

    function jumpToCategoryTarget(cat: TimePlanCategory | undefined, ev?: MouseEvent): void {
        if (!cat?.targetId) return;
        ev?.stopPropagation();
        const targetId = cat.targetId;
        const title = cat.targetTitle || cat.label;
        if (ev) {
            handleGlanceClick(ev, () => glanceDoc(app, targetId, title), () => openJumpBlock(app, { id: targetId }));
        } else {
            openJumpBlock(app, { id: targetId });
        }
    }

    function applySlotPaint(dateKey: string, slotIdx: number, track: TimePlanTrack, code: TimePlanBrushCode): void {
        if (timePlanStore.setSlot(dateKey, slotIdx, track, code, todayKey)) {
            storeRev += 1;
        }
    }

    function applyFollowPlanBrush(dateKey: string, slotIdx: number): void {
        if (!isSlotReached(dateKey, slotIdx)) return;
        const planCode = timePlanStore.getDayRecord(dateKey).plan[slotIdx] as TimePlanBrushCode;
        if (planCode === ".") return;
        applySlotPaint(dateKey, slotIdx, "actual", planCode);
    }

    function handleDayPointerDown(ev: PointerEvent): void {
        if (ev.button !== 0) return;
        const slotEl = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-tb-slot]");
        if (!slotEl) return;
        const track = slotEl.dataset.tbTrack as TimePlanTrack;
        // 执行视图中，计划轨默认锁定（解锁后才可改）；履约刷仅作用于执行轨
        if (track === "plan" && (!planUnlocked || activeBrush === "=")) return;
        const idx = Number(slotEl.dataset.tbSlot);
        ev.preventDefault();
        (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
        paintTrack = track;

        if (activeBrush === "=") {
            paintMode = "=";
            applyFollowPlanBrush(selectedDateKey, idx);
            return;
        }

        const rec = timePlanStore.getDayRecord(selectedDateKey);
        const cur = rec[track][idx] as TimePlanBrushCode;
        paintMode = cur === activeBrush ? "." : activeBrush;
        applySlotPaint(selectedDateKey, idx, paintTrack, paintMode);
    }

    function handleDayPointerMove(ev: PointerEvent): void {
        if (!(ev.currentTarget as HTMLElement).hasPointerCapture(ev.pointerId)) return;
        const hit = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
        const slotEl = hit?.closest<HTMLElement>("[data-tb-slot]");
        if (!slotEl || slotEl.dataset.tbTrack !== paintTrack) return;
        const idx = Number(slotEl.dataset.tbSlot);
        if (paintMode === "=") {
            applyFollowPlanBrush(selectedDateKey, idx);
        } else {
            applySlotPaint(selectedDateKey, idx, paintTrack, paintMode);
        }
    }

    function handleWeekPointerDown(ev: PointerEvent): void {
        if (ev.button !== 0) return;
        const cellEl = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-tb-slot]");
        if (!cellEl) return;
        const dateKey = cellEl.dataset.tbDate!;
        const slotIdx = Number(cellEl.dataset.tbSlot);
        ev.preventDefault();
        (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
        const brush: TimePlanBrushCode = activeBrush === "=" ? lastColorBrush : activeBrush;
        const cur = timePlanStore.getDayRecord(dateKey).plan[slotIdx] as TimePlanBrushCode;
        paintMode = cur === brush ? "." : brush;
        applySlotPaint(dateKey, slotIdx, "plan", paintMode);
    }

    function handleWeekPointerMove(ev: PointerEvent): void {
        if (!(ev.currentTarget as HTMLElement).hasPointerCapture(ev.pointerId)) return;
        const hit = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
        const cellEl = hit?.closest<HTMLElement>("[data-tb-slot]");
        if (!cellEl || paintMode === "=") return;
        applySlotPaint(cellEl.dataset.tbDate!, Number(cellEl.dataset.tbSlot), "plan", paintMode);
    }

    function shiftDay(delta: number): void {
        const next = addDays(selectedDateKey, delta);
        if (next > todayKey) return;
        selectedDateKey = next;
        planUnlocked = false;
    }

    function shiftWeek(delta: number): void {
        const next = addDays(weekStartKey, delta * 7);
        if (next < thisWeekMonday) return;
        weekStartKey = next;
    }

    function jumpToToday(): void {
        if (view === "day") {
            selectedDateKey = todayKey;
            planUnlocked = false;
        } else {
            weekStartKey = thisWeekMonday;
        }
    }

    function openDayFromWeek(dateKey: string): void {
        if (dateKey > todayKey) return;
        selectedDateKey = dateKey;
        planUnlocked = false;
        view = "day";
    }

    // ─── 本周专属分类与思源页面绑定弹窗 ───
    function openConfigModal(): void {
        draftCategories = cloneCategories(categories);
        searchingCatCode = null;
        searchQuery = "";
        searchResults = [];
        configModalOpen = true;
    }

    function startBindSearch(code: TimePlanCatCode): void {
        searchingCatCode = code;
        searchQuery = "";
        searchResults = [];
        void runDocSearch("");
    }

    async function runDocSearch(q: string): Promise<void> {
        searchResults = await searchWorkspaceDocuments(q, 6);
    }

    function handleSearchInput(ev: Event): void {
        const val = (ev.currentTarget as HTMLInputElement).value;
        searchQuery = val;
        if (searchTimer) clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            void runDocSearch(val);
        }, 160);
    }

    function bindTargetToDraft(code: TimePlanCatCode, targetId: string, targetTitle: string): void {
        draftCategories = draftCategories.map(c =>
            c.code === code ? { ...c, targetId, targetTitle } : c
        );
        searchingCatCode = null;
        searchQuery = "";
        searchResults = [];
    }

    function tryBindRawBlockId(code: TimePlanCatCode): void {
        const parsed = parseSiYuanBlockId(searchQuery);
        if (!parsed) return;
        bindTargetToDraft(code, parsed, parsed);
    }

    function unbindDraftTarget(code: TimePlanCatCode): void {
        draftCategories = draftCategories.map(c => {
            if (c.code !== code) return c;
            const { targetId: _id, targetTitle: _title, ...rest } = c;
            return rest;
        });
    }

    function saveCategoryConfig(): void {
        timePlanStore.setWeekCategories(activeMondayKey, draftCategories, todayKey);
        configModalOpen = false;
        storeRev += 1;
    }

    // ─── 派生视图态（随 storeRev 与当前周自动切换） ───
    $: activeMondayKey = view === "week" ? weekStartKey : getMondayKey(selectedDateKey);
    $: activeWeekKey = getISOWeekKey(activeMondayKey);
    $: categories = (storeRev, timePlanStore.resolveWeekCategories(activeWeekKey, activeMondayKey));
    $: catMap = new Map(categories.map(c => [c.code, c]));

    $: currentHourValue = Math.floor(nowMinutes / 60);

    function buildTrackHourGroups(slots: string) {
        return Array.from({ length: TIMEPLAN_HOURS_COUNT }, (_, hIdx) => {
            const s0 = hIdx * 2;
            const s1 = s0 + 1;
            const c0 = slots[s0] as TimePlanBrushCode;
            const c1 = slots[s1] as TimePlanBrushCode;
            const halves = [
                { slotIdx: s0, code: c0 },
                { slotIdx: s1, code: c1 }
            ];
            const sameFill = c0 !== "." && c0 === c1;
            const isCurrentHour = selectedDateKey === todayKey && DAY_HOURS[hIdx] === currentHourValue;
            return { hIdx, halves, sameFill, isCurrentHour };
        });
    }

    $: dayRecord = (storeRev, timePlanStore.getDayRecord(selectedDateKey));
    $: dayPlanGroups = buildTrackHourGroups(dayRecord.plan);
    $: dayActualGroups = buildTrackHourGroups(dayRecord.actual);

    $: dayStats = computeDayAdherence(dayRecord, selectedDateKey, todayKey, nowMinutes);
    $: canGoNextDay = selectedDateKey < todayKey;
    $: canGoPrevWeek = weekStartKey > thisWeekMonday;

    // 底部统计优先展示「执行」分布；若当日仅画了「计划」尚未记录执行，则友好展示「计划」分布
    $: summaryTrack = (dayStats.actualHours > 0 ? "actual" : "plan") as TimePlanTrack;
    $: daySummarySegments = (() => {
        const src = dayRecord[summaryTrack];
        const counts: Record<string, number> = {};
        let total = 0;
        for (let i = 0; i < TIMEPLAN_SLOTS_COUNT; i++) {
            const ch = src[i] as TimePlanBrushCode;
            if (ch !== ".") {
                counts[ch] = (counts[ch] || 0) + 1;
                total += 1;
            }
        }
        return categories
            .filter(cat => (counts[cat.code] || 0) > 0)
            .map(cat => ({
                ...cat,
                hours: counts[cat.code] * 0.5,
                pct: total > 0 ? (counts[cat.code] / total) * 100 : 0
            }));
    })();

    $: selectedDateLabel = (() => {
        const d = parseDateKey(selectedDateKey);
        const wd = DAY_NAMES[(d.getDay() + 6) % 7];
        return isZhLocale()
            ? `${d.getMonth() + 1}/${d.getDate()} 周${wd}`
            : `${d.getMonth() + 1}/${d.getDate()} ${wd}`;
    })();

    // 周视图纯粹服务于「周计划（plan）」，零执行干扰
    $: weekDays = (storeRev, Array.from({ length: 7 }, (_, i) => {
        const key = addDays(weekStartKey, i);
        const d = parseDateKey(key);
        const rec = timePlanStore.getDayRecord(key);
        let planSlots = 0;
        const hourGroups = Array.from({ length: TIMEPLAN_HOURS_COUNT }, (_, hIdx) => {
            const s0 = hIdx * 2;
            const s1 = s0 + 1;
            const c0 = rec.plan[s0] as TimePlanBrushCode;
            const c1 = rec.plan[s1] as TimePlanBrushCode;
            if (c0 !== ".") planSlots += 1;
            if (c1 !== ".") planSlots += 1;
            return {
                hIdx,
                sameFill: c0 !== "." && c0 === c1,
                halves: [
                    { slotIdx: s0, code: c0 },
                    { slotIdx: s1, code: c1 }
                ]
            };
        });
        return {
            key,
            dayName: DAY_NAMES[i],
            dayNum: d.getDate(),
            isToday: key === todayKey,
            isFuture: key > todayKey,
            planHours: planSlots * 0.5,
            hourGroups
        };
    }));

    $: weekTotalPlanHours = weekDays.reduce((acc, d) => acc + d.planHours, 0);
    $: weekSummarySegments = (() => {
        const counts: Record<string, number> = {};
        for (const day of weekDays) {
            for (const grp of day.hourGroups) {
                for (const half of grp.halves) {
                    if (half.code !== ".") {
                        counts[half.code] = (counts[half.code] || 0) + 1;
                    }
                }
            }
        }
        return categories
            .filter(cat => (counts[cat.code] || 0) > 0)
            .map(cat => ({
                ...cat,
                hours: counts[cat.code] * 0.5
            }));
    })();
    $: weekRangeLabel = formatWeekRange(weekStartKey);

    $: todayNowPct = (() => {
        const startMin = TIMEPLAN_START_HOUR * 60;
        const spanMin = TIMEPLAN_HOURS_COUNT * 60;
        if (nowMinutes < startMin || nowMinutes > startMin + spanMin) return -1;
        return ((nowMinutes - startMin) / spanMin) * 100;
    })();
    $: nowPct = selectedDateKey === todayKey ? todayNowPct : -1;
    $: nowClockText = `${String(Math.floor(nowMinutes / 60)).padStart(2, "0")}:${String(nowMinutes % 60).padStart(2, "0")}`;

    function cellBgStyle(code: TimePlanBrushCode): string {
        if (code === ".") return "";
        const color = catMap.get(code)?.color;
        return color ? `background:${color};` : "";
    }

    function trackCellTooltip(slotIdx: number, track: TimePlanTrack, code: TimePlanBrushCode, dateKey?: string): string {
        const prefix = dateKey ? `${dateKey} ` : "";
        const range = `${prefix}${formatSlotRange(slotIdx)}`;
        const trackLabel = track === "plan" ? ht("计划", "Plan") : ht("执行", "Actual");
        if (code === ".") return `${trackLabel} · ${range}`;
        const cat = catMap.get(code);
        const linkHint = cat?.targetId ? ht(` · 双击跳转「${cat.targetTitle || cat.targetId}」`, " · Dbl-click to open") : "";
        return `${trackLabel} · ${range} · ${cat?.label || ""}${linkHint}`;
    }

    onMount(() => {
        void timePlanStore.init().then(() => {
            storeRev += 1;
        });
        clockTimer = setInterval(() => {
            const d = new Date();
            nowMinutes = d.getHours() * 60 + d.getMinutes();
        }, 60_000);
    });

    onDestroy(() => {
        if (clockTimer) clearInterval(clockTimer);
        if (searchTimer) clearTimeout(searchTimer);
    });
</script>

<div class="tb-wrap">
    <div class="tb-toolbar">
        <div class="tb-left">
            <div class="tb-mode" role="tablist">
                <button type="button" role="tab" class="tb-mode-btn" class:active={view === "week"} aria-selected={view === "week"} on:click={() => setView("week")}>
                    {ht("本周规划", "Plan")}
                </button>
                <button type="button" role="tab" class="tb-mode-btn" class:active={view === "day"} aria-selected={view === "day"} on:click={() => setView("day")}>
                    {ht("今日执行", "Today")}
                </button>
            </div>

            <div class="tb-nav">
                <button
                    type="button"
                    class="tb-nav-btn"
                    disabled={view === "week" && !canGoPrevWeek}
                    on:click={() => view === "day" ? shiftDay(-1) : shiftWeek(-1)}
                    aria-label={view === "day" ? ht("前一天", "Prev day") : ht("上一周", "Prev week")}
                    title={view === "week" && !canGoPrevWeek ? ht("规划仅支持当前周及未来周", "Planning starts from current week") : undefined}
                >‹</button>
                <span class="tb-date-lbl" title={activeWeekKey}>{view === "day" ? selectedDateLabel : weekRangeLabel}</span>
                <button
                    type="button"
                    class="tb-nav-btn"
                    disabled={view === "day" && !canGoNextDay}
                    on:click={() => view === "day" ? shiftDay(1) : shiftWeek(1)}
                    aria-label={view === "day" ? ht("后一天", "Next day") : ht("下一周", "Next week")}
                    title={view === "day" && !canGoNextDay ? ht("执行仅支持今日及过往日期", "Execution only covers today and past days") : undefined}
                >›</button>
                {#if (view === "day" && selectedDateKey !== todayKey) || (view === "week" && weekStartKey !== thisWeekMonday)}
                    <button type="button" class="tb-today-btn" on:click={jumpToToday}>
                        {view === "day" ? ht("今", "Now") : ht("本周", "Now")}
                    </button>
                {/if}
            </div>
        </div>

        <div class="tb-brushes" role="radiogroup" aria-label={ht("本周分类画笔", "Weekly categories")}>
            {#if view === "day"}
                <button
                    type="button"
                    class="tb-tool-btn is-match-brush"
                    class:active={activeBrush === "="}
                    on:click={() => selectBrush("=")}
                    title={ht("履约刷：在「执行」轨滑过已到点时段，自动按正上方「计划」对应颜色上色", "Follow-plan brush: sweep on Done track to copy Plan colors up to current time")}
                >
                    <span>✓</span><span class="tb-brush-txt">{ht("按计划", "Match")}</span>
                </button>
            {/if}
            {#each categories as cat (cat.code)}
                <div class="tb-brush-group" class:active={activeBrush === cat.code} style={`--brush-color:${cat.color};`}>
                    <button
                        type="button"
                        class="tb-brush-main"
                        on:click={() => selectBrush(cat.code)}
                        on:dblclick={(ev) => jumpToCategoryTarget(cat, ev)}
                        title={cat.targetId
                            ? `${cat.label}（${activeWeekKey} · 双击跳转：${cat.targetTitle || cat.targetId}）`
                            : `${cat.label}（${activeWeekKey}）`}
                    >
                        <span class="tb-dot"></span>
                        <span class="tb-brush-txt">{cat.label}</span>
                    </button>
                    {#if cat.targetId}
                        <button
                            type="button"
                            class="tb-brush-jump"
                            on:click={(ev) => jumpToCategoryTarget(cat, ev)}
                            title={`${ht("跳转", "Open")}「${cat.targetTitle || cat.targetId}」（${isGlanceDefaultForZone($homeClickOpenMode) ? ht("点击悬浮预览 · ⌥+点击开页签", "Click Glance · Alt+Click Tab") : ht("⌥+点击悬浮预览", "Alt+Click to Glance")}）`}
                            aria-label={`跳转到 ${cat.targetTitle || cat.label}`}
                        >
                            ↗
                        </button>
                    {/if}
                </div>
            {/each}
            <button
                type="button"
                class="tb-tool-btn"
                class:active={activeBrush === "."}
                on:click={() => selectBrush(".")}
                title={ht("擦除时间块", "Eraser")}
                aria-label={ht("擦除", "Eraser")}
            >
                ⌫
            </button>
            <button
                type="button"
                class="tb-tool-btn"
                on:click={openConfigModal}
                title={ht(`配置 ${activeWeekKey} 本周分类名称、颜色与绑定的思源文档`, `Configure ${activeWeekKey} categories & links`)}
                aria-label={ht("配置本周分类", "Configure weekly categories")}
            >
                ✎
            </button>
        </div>
    </div>

    <div class="tb-stage">
        {#if view === "day"}
            <div class="tb-day-view">
                <div class="tb-dual-board">
                    <div class="tb-track-labels">
                        <button
                            type="button"
                            class="tb-track-lock-btn"
                            class:is-unlocked={planUnlocked}
                            on:click={() => { planUnlocked = !planUnlocked; }}
                            title={planUnlocked
                                ? ht("规划轨已解锁（点击重新锁定，防止误改原计划）", "Plan unlocked — click to lock")
                                : ht("规划轨默认锁定（点击解锁以修改今日规划）", "Plan locked by default — click to unlock")}
                            aria-label={planUnlocked ? ht("锁定规划轨", "Lock plan track") : ht("解锁规划轨", "Unlock plan track")}
                        >
                            <span class="tb-lock-ico" aria-hidden="true">{planUnlocked ? "🔓" : "🔒"}</span>
                            <span>{ht("规划", "Plan")}</span>
                        </button>
                        <span class="tb-track-lbl is-actual">{ht("执行", "Done")}</span>
                        <span class="tb-track-lbl-spacer"></span>
                    </div>

                    <div
                        class="tb-tracks-shell"
                        role="grid"
                        aria-label={ht("单日双轨时间轴：上轨规划（默认锁定）、下轨执行（最小半格 30 分钟）", "Daily dual-track timeline: Plan & Actual")}
                        on:pointerdown={handleDayPointerDown}
                        on:pointermove={handleDayPointerMove}
                    >
                        {#if nowPct >= 0}
                            <div class="tb-now-marker" style={`left:${nowPct.toFixed(2)}%;`} aria-hidden="true">
                                <span class="tb-now-pill">{nowClockText}</span>
                                <span class="tb-now-caret"></span>
                                <span class="tb-now-beam"></span>
                            </div>
                        {/if}

                        <div class="tb-strip is-plan" class:is-locked={!planUnlocked || activeBrush === "="}>
                            {#each dayPlanGroups as grp (grp.hIdx)}
                                <div
                                    class="tb-hour-group"
                                    class:same-fill={grp.sameFill}
                                    class:is-current-hour={grp.isCurrentHour}
                                >
                                    {#each grp.halves as half, hPos (half.slotIdx)}
                                        <div
                                            class="tb-half"
                                            class:is-second={hPos === 1}
                                            class:is-filled={half.code !== "."}
                                            data-tb-track="plan"
                                            data-tb-slot={half.slotIdx}
                                            style={cellBgStyle(half.code)}
                                            title={trackCellTooltip(half.slotIdx, "plan", half.code)}
                                            on:dblclick={(ev) => { if (half.code !== ".") jumpToCategoryTarget(catMap.get(half.code), ev); }}
                                        ></div>
                                    {/each}
                                </div>
                            {/each}
                        </div>

                        <div class="tb-strip is-actual" class:is-match-target={activeBrush === "="}>
                            {#each dayActualGroups as grp (grp.hIdx)}
                                <div
                                    class="tb-hour-group"
                                    class:same-fill={grp.sameFill}
                                    class:is-current-hour={grp.isCurrentHour}
                                >
                                    {#each grp.halves as half, hPos (half.slotIdx)}
                                        <div
                                            class="tb-half"
                                            class:is-second={hPos === 1}
                                            class:is-filled={half.code !== "."}
                                            class:is-future-slot={activeBrush === "=" && !isSlotReached(selectedDateKey, half.slotIdx)}
                                            data-tb-track="actual"
                                            data-tb-slot={half.slotIdx}
                                            style={cellBgStyle(half.code)}
                                            title={trackCellTooltip(half.slotIdx, "actual", half.code)}
                                            on:dblclick={(ev) => { if (half.code !== ".") jumpToCategoryTarget(catMap.get(half.code), ev); }}
                                        ></div>
                                    {/each}
                                </div>
                            {/each}
                        </div>

                        <div class="tb-hour-axis" aria-hidden="true">
                            {#each DAY_HOURS as h}
                                <span class="tb-axis-tick" class:is-now={selectedDateKey === todayKey && h === currentHourValue}>
                                    {String(h).padStart(2, "0")}
                                </span>
                            {/each}
                        </div>
                    </div>
                </div>

                <div class="tb-summary">
                    {#if dayStats.actualHours > 0 || dayStats.totalPlannedHours > 0}
                        <div class="tb-summary-stats">
                            {#if summaryTrack === "plan"}
                                <span class="tb-sum-tag">{ht("规划", "Plan")}</span>
                            {/if}
                            {#each daySummarySegments as seg (seg.code)}
                                {#if seg.targetId}
                                    <button
                                        type="button"
                                        class="tb-stat-item is-link"
                                        on:click={(ev) => jumpToCategoryTarget(seg, ev)}
                                        title={`${ht("打开绑定目标：", "Open ")}${seg.targetTitle || seg.targetId}（${isGlanceDefaultForZone($homeClickOpenMode) ? ht("点击悬浮预览 · ⌥+点击开页签", "Click Glance · Alt+Click Tab") : ht("⌥+点击悬浮预览", "Alt+Click to Glance")}）`}
                                    >
                                        <span class="tb-stat-dot" style={`background:${seg.color};`}></span>
                                        <span>{seg.label} <strong>{formatDurationHours(seg.hours)}</strong> ↗</span>
                                    </button>
                                {:else}
                                    <span class="tb-stat-item">
                                        <span class="tb-stat-dot" style={`background:${seg.color};`}></span>
                                        <span>{seg.label} <strong>{formatDurationHours(seg.hours)}</strong></span>
                                    </span>
                                {/if}
                            {/each}

                            <span class="tb-stat-right">
                                {#if dayStats.elapsedPlannedHours > 0}
                                    <span
                                        class="tb-meta-pill"
                                        title={ht(
                                            `截至此刻已到点规划 ${formatDurationHours(dayStats.elapsedPlannedHours)}（全天 ${formatDurationHours(dayStats.totalPlannedHours)}）· 按计划 ${formatDurationHours(dayStats.matchedHours)} · 改类 ${formatDurationHours(dayStats.changedHours)} · 未执行 ${formatDurationHours(dayStats.droppedHours)} · 计划外 ${formatDurationHours(dayStats.addedHours)}`,
                                            `Elapsed plan ${formatDurationHours(dayStats.elapsedPlannedHours)} (day ${formatDurationHours(dayStats.totalPlannedHours)}) · Matched ${formatDurationHours(dayStats.matchedHours)} · Changed ${formatDurationHours(dayStats.changedHours)} · Skipped ${formatDurationHours(dayStats.droppedHours)} · Extra ${formatDurationHours(dayStats.addedHours)}`
                                        )}
                                    >
                                        {ht(`履约 ${dayStats.adherencePct}%`, `${dayStats.adherencePct}%`)}
                                    </span>
                                {/if}
                                <span class="tb-stat-total">
                                    {#if dayStats.actualHours > 0 && dayStats.totalPlannedHours > 0}
                                        <strong>{formatDurationHours(dayStats.actualHours)}</strong><span class="tb-total-sep">/{formatDurationHours(dayStats.totalPlannedHours)}</span>
                                    {:else if dayStats.actualHours > 0}
                                        {ht("执行", "Done")} <strong>{formatDurationHours(dayStats.actualHours)}</strong>
                                    {:else}
                                        {ht("规划", "Plan")} <strong>{formatDurationHours(dayStats.totalPlannedHours)}</strong>
                                    {/if}
                                </span>
                            </span>
                        </div>
                    {:else}
                        <div class="tb-empty-tip">
                            {ht("在「本周规划」排定排期；在「今日执行」用画笔或「✓ 按计划」刷记录执行（点左侧 🔒 可临时解锁改规划）", "Schedule in Plan tab; brush Done track with colors or '✓ Match' (click 🔒 to unlock plan)")}
                        </div>
                    {/if}
                </div>
            </div>
        {:else}
            <div class="tb-week-view">
                <div class="tb-week-head">
                    <span class="tb-week-lbl-col">{activeWeekKey.slice(5)}</span>
                    <div class="tb-week-hours-hdr" aria-hidden="true">
                        {#each WEEK_HOUR_LABELS as h}
                            <span>{String(h).padStart(2, "0")}:00</span>
                        {/each}
                    </div>
                    <span
                        class="tb-week-stat-col"
                        title={ht(`本周规划总时长 ${formatDurationHours(weekTotalPlanHours)}（仅支持当前周及未来周排期）`, `Total weekly plan: ${formatDurationHours(weekTotalPlanHours)}`)}
                    >
                        {weekTotalPlanHours > 0 ? formatDurationHours(weekTotalPlanHours) : ht("规划", "Plan")}
                    </span>
                </div>
                <div
                    class="tb-week-rows"
                    on:pointerdown={handleWeekPointerDown}
                    on:pointermove={handleWeekPointerMove}
                >
                    {#each weekDays as day (day.key)}
                        <div class="tb-week-row" class:is-today={day.isToday}>
                            <button
                                type="button"
                                class="tb-week-day-btn"
                                disabled={day.isFuture}
                                on:click={() => openDayFromWeek(day.key)}
                                title={day.isFuture
                                    ? ht("未来日期请在「本周规划」排期", "Future day — plan here")
                                    : ht(`切换到 ${day.key} 今日执行视图`, `Open ${day.key} in Today Execution`)}
                            >
                                <span>{day.dayName}</span>
                                <span class="tb-week-day-num">{day.dayNum}</span>
                            </button>
                            <div class="tb-week-cells">
                                {#if day.isToday && todayNowPct >= 0}
                                    <span class="tb-week-now-line" style={`left:${todayNowPct.toFixed(2)}%;`} aria-hidden="true"></span>
                                {/if}
                                {#each day.hourGroups as grp (grp.hIdx)}
                                    <div class="tb-week-hour" class:is-major={grp.hIdx % 3 === 0} class:same-fill={grp.sameFill}>
                                        {#each grp.halves as half, hPos (half.slotIdx)}
                                            <div
                                                class="tb-week-half"
                                                class:is-second={hPos === 1}
                                                data-tb-date={day.key}
                                                data-tb-slot={half.slotIdx}
                                                style={cellBgStyle(half.code)}
                                                title={trackCellTooltip(half.slotIdx, "plan", half.code, day.key)}
                                                on:dblclick={(ev) => { if (half.code !== ".") jumpToCategoryTarget(catMap.get(half.code), ev); }}
                                            ></div>
                                        {/each}
                                    </div>
                                {/each}
                            </div>
                            <span class="tb-week-sum">{day.planHours > 0 ? formatDurationHours(day.planHours) : "–"}</span>
                        </div>
                    {/each}
                </div>

                <div class="tb-summary is-week">
                    {#if weekSummarySegments.length > 0}
                        <div class="tb-summary-stats">
                            {#each weekSummarySegments as seg (seg.code)}
                                {#if seg.targetId}
                                    <button
                                        type="button"
                                        class="tb-stat-item is-link"
                                        on:click={(ev) => jumpToCategoryTarget(seg, ev)}
                                        title={`${ht("打开绑定目标：", "Open ")}${seg.targetTitle || seg.targetId}（${isGlanceDefaultForZone($homeClickOpenMode) ? ht("点击悬浮预览 · ⌥+点击开页签", "Click Glance · Alt+Click Tab") : ht("⌥+点击悬浮预览", "Alt+Click to Glance")}）`}
                                    >
                                        <span class="tb-stat-dot" style={`background:${seg.color};`}></span>
                                        <span>{seg.label} <strong>{formatDurationHours(seg.hours)}</strong> ↗</span>
                                    </button>
                                {:else}
                                    <span class="tb-stat-item">
                                        <span class="tb-stat-dot" style={`background:${seg.color};`}></span>
                                        <span>{seg.label} <strong>{formatDurationHours(seg.hours)}</strong></span>
                                    </span>
                                {/if}
                            {/each}
                            <span class="tb-stat-right">
                                <span class="tb-stat-total">
                                    {ht("本周规划", "Week Plan")} <strong>{formatDurationHours(weekTotalPlanHours)}</strong>
                                </span>
                            </span>
                        </div>
                    {:else}
                        <div class="tb-empty-tip">
                            {ht("点击或拖拽格子规划本周排期；点击左侧日期可跳转当日执行", "Click or drag slots to plan your week; click a day to view execution")}
                        </div>
                    {/if}
                </div>
            </div>
        {/if}
    </div>
</div>

{#if configModalOpen}
    <HomeModalShell
        title={ht(`配置 ${activeWeekKey}（${formatWeekRange(activeMondayKey)}）分类`, `Configure ${activeWeekKey} Categories`)}
        on:close={() => { configModalOpen = false; }}
    >
        <div class="tb-cfg-scope-note">
            {ht("修改仅作用于当前周，历史周的颜色含义与统计完全保留；未来新的一周会自动继承最近一周的配置。", "Changes only apply to this week; past weeks keep their original labels & links.")}
        </div>

        <div class="tb-cfg-list">
            {#each draftCategories as cat (cat.code)}
                <div class="tb-cfg-row">
                    <input
                        type="color"
                        class="tb-cfg-color"
                        bind:value={cat.color}
                        title={ht("自定义颜色", "Pick color")}
                    />
                    <input
                        type="text"
                        class="index-glass-input tb-cfg-label"
                        maxlength="14"
                        bind:value={cat.label}
                        placeholder={ht("分类名称", "Category label")}
                    />

                    {#if cat.targetId}
                        <div class="tb-cfg-bound">
                            <span class="tb-cfg-bound-name" title={`${cat.targetTitle} (${cat.targetId})`}>
                                📄 {cat.targetTitle || cat.targetId}
                            </span>
                            <button
                                type="button"
                                class="tb-cfg-clear"
                                on:click={() => unbindDraftTarget(cat.code)}
                                title={ht("取消绑定", "Unbind")}
                            >
                                ×
                            </button>
                        </div>
                    {:else}
                        <button
                            type="button"
                            class="tb-cfg-bind-btn"
                            on:click={() => startBindSearch(cat.code)}
                        >
                            {ht("🔗 绑定页面/块", "🔗 Link doc/block")}
                        </button>
                    {/if}
                </div>

                {#if searchingCatCode === cat.code}
                    <div class="tb-bind-picker">
                        <div class="tb-bind-input-row">
                            <input
                                type="text"
                                class="index-glass-input tb-bind-input"
                                placeholder={ht("搜索文档标题，或直接粘贴思源块 ID / siyuan:// 链接…", "Search doc title or paste SiYuan block ID…")}
                                value={searchQuery}
                                on:input={handleSearchInput}
                                on:keydown={(ev) => { if (ev.key === "Enter") { ev.preventDefault(); tryBindRawBlockId(cat.code); } }}
                            />
                            {#if parseSiYuanBlockId(searchQuery)}
                                <button
                                    type="button"
                                    class="index-pill-btn primary tb-bind-ok"
                                    on:click={() => tryBindRawBlockId(cat.code)}
                                >
                                    {ht("绑定块", "Bind ID")}
                                </button>
                            {/if}
                            <button
                                type="button"
                                class="tb-cfg-clear"
                                on:click={() => { searchingCatCode = null; }}
                                title={ht("关闭", "Close")}
                            >
                                ×
                            </button>
                        </div>
                        {#if searchResults.length > 0}
                            <div class="tb-bind-results">
                                {#each searchResults as doc (doc.id)}
                                    <button
                                        type="button"
                                        class="tb-bind-option"
                                        on:click={() => bindTargetToDraft(cat.code, doc.id, doc.title)}
                                    >
                                        <span class="tb-bind-opt-title">{doc.title}</span>
                                        <span class="tb-bind-opt-meta">{doc.notebookName}{doc.hpath}</span>
                                    </button>
                                {/each}
                            </div>
                        {/if}
                    </div>
                {/if}
            {/each}
        </div>

        <div class="index-home-modal-footer end">
            <button type="button" class="index-pill-btn" on:click={() => { configModalOpen = false; }}>{ht("取消", "Cancel")}</button>
            <button type="button" class="index-pill-btn primary" on:click={saveCategoryConfig}>{ht("保存本周配置", "Save Week")}</button>
        </div>
    </HomeModalShell>
{/if}

<style>
    .tb-wrap {
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 0;
        user-select: none;
    }

    .tb-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        height: 28px;
        min-width: 0;
    }

    .tb-left {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        flex-shrink: 0;
    }

    .tb-mode {
        display: inline-flex;
        gap: 2px;
        padding: 2px;
        border-radius: 7px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
    }

    .tb-mode-btn {
        height: 22px;
        padding: 0 7px;
        border: none;
        border-radius: 5px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
    }

    .tb-mode-btn.active {
        background: var(--home-glass-strong);
        color: var(--deck-chip-text, var(--home-text-hero));
    }

    .tb-nav {
        display: inline-flex;
        align-items: center;
        gap: 3px;
    }

    .tb-nav-btn {
        width: 20px;
        height: 20px;
        padding: 0;
        border: 1px solid var(--home-glass-border);
        border-radius: 5px;
        background: var(--home-glass-soft);
        color: var(--home-text-hero);
        font-size: 12px;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
    }

    .tb-nav-btn:hover:not(:disabled) {
        background: var(--home-glass-strong);
        border-color: var(--deck-accent, var(--index-accent-primary));
    }

    .tb-nav-btn:disabled {
        opacity: 0.34;
        cursor: default;
    }

    .tb-date-lbl {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 700;
        color: var(--home-text-hero);
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
    }

    .tb-today-btn {
        height: 20px;
        padding: 0 5px;
        border: 1px solid var(--home-glass-border);
        border-radius: 5px;
        background: var(--home-glass-soft);
        color: var(--deck-chip-text, var(--index-accent-primary));
        font-size: 10px;
        font-weight: 600;
        cursor: pointer;
    }

    .tb-brushes {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        min-width: 0;
        overflow-x: auto;
        scrollbar-width: none;
    }

    .tb-brushes::-webkit-scrollbar {
        display: none;
    }

    .tb-brush-group {
        display: inline-flex;
        align-items: center;
        height: 22px;
        border-radius: 5px;
        border: 1px solid transparent;
        background: var(--home-glass-soft);
        flex-shrink: 0;
        transition: border-color 0.14s ease, background 0.14s ease;
    }

    .tb-brush-group.active {
        background: var(--home-glass-strong);
        border-color: var(--brush-color, var(--home-glass-border-strong));
        box-shadow: 0 1px 3px rgba(15, 36, 59, 0.08);
    }

    .tb-brush-main {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 100%;
        padding: 0 6px;
        border: none;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 10.5px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
    }

    .tb-brush-group.active .tb-brush-main {
        color: var(--home-text-hero);
    }

    .tb-brush-jump {
        height: 100%;
        padding: 0 5px 0 2px;
        border: none;
        border-left: 1px solid var(--home-glass-divider);
        background: transparent;
        color: var(--home-text-sub);
        font-size: 10px;
        cursor: pointer;
        line-height: 1;
    }

    .tb-brush-jump:hover {
        color: var(--deck-chip-text, var(--index-accent-primary));
    }

    .tb-dot {
        width: 7px;
        height: 7px;
        border-radius: 999px;
        background: var(--brush-color);
        flex-shrink: 0;
    }

    .tb-tool-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 3px;
        height: 22px;
        padding: 0 6px;
        border-radius: 5px;
        border: 1px solid transparent;
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 10.5px;
        font-weight: 600;
        cursor: pointer;
        flex-shrink: 0;
        white-space: nowrap;
        transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
    }

    .tb-tool-btn:hover,
    .tb-tool-btn.active {
        background: var(--home-glass-strong);
        border-color: var(--home-glass-border-strong);
        color: var(--home-text-hero);
    }

    .tb-tool-btn.is-match-brush.active {
        border-color: #10B981;
        background: rgba(16, 185, 129, 0.14);
        color: #059669;
    }

    :global(html[data-theme-mode="dark"]) .tb-tool-btn.is-match-brush.active,
    :global(.theme-dark) .tb-tool-btn.is-match-brush.active {
        color: #34D399;
    }

    @container (max-width: 600px) {
        .tb-brush-txt {
            display: none;
        }
        .tb-brush-main {
            padding: 0 5px;
        }
    }

    .tb-stage {
        height: 113px;
        display: flex;
        flex-direction: column;
        min-width: 0;
    }

    /* ─── 单日双轨视图（上计划 / 下执行 + 贯穿双轨的当前时间指针 + 底部共享小时刻度） ─── */
    .tb-day-view {
        flex: 1;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 6px;
        min-height: 0;
    }

    .tb-dual-board {
        display: flex;
        align-items: stretch;
        gap: 6px;
        min-width: 0;
    }

    .tb-track-labels {
        width: 44px;
        flex-shrink: 0;
        padding-top: 15px;
        display: flex;
        flex-direction: column;
        gap: 3px;
    }

    .tb-track-lock-btn {
        height: 24px;
        padding: 0 4px;
        border-radius: 5px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 10px;
        font-weight: 700;
        display: inline-flex;
        align-items: center;
        justify-content: flex-end;
        gap: 2px;
        cursor: pointer;
        white-space: nowrap;
        transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
    }

    .tb-track-lock-btn:hover {
        background: var(--home-glass-soft);
        border-color: var(--home-glass-border);
        color: var(--home-text-hero);
    }

    .tb-track-lock-btn.is-unlocked {
        border-color: var(--deck-border-tint, var(--home-glass-border-strong));
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--home-text-hero));
    }

    .tb-lock-ico {
        font-size: 9px;
        line-height: 1;
    }

    .tb-track-lbl {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        padding-right: 4px;
        font-size: 10px;
        font-weight: 700;
        letter-spacing: 0.02em;
        white-space: nowrap;
    }

    .tb-track-lbl.is-actual {
        height: 26px;
        color: var(--home-text-hero);
    }

    .tb-track-lbl-spacer {
        height: 13px;
    }

    .tb-tracks-shell {
        position: relative;
        flex: 1;
        min-width: 0;
        padding-top: 15px;
        display: flex;
        flex-direction: column;
        gap: 3px;
        touch-action: none;
    }

    .tb-now-marker {
        position: absolute;
        top: 0;
        bottom: 14px;
        transform: translateX(-50%);
        display: flex;
        flex-direction: column;
        align-items: center;
        pointer-events: none;
        z-index: 4;
    }

    .tb-now-pill {
        height: 13px;
        padding: 0 5px;
        border-radius: 999px;
        background: #DC2626;
        color: #FFFFFF;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 8.5px;
        font-weight: 800;
        line-height: 13px;
        letter-spacing: 0.02em;
        box-shadow: 0 1px 6px rgba(220, 38, 38, 0.45);
        white-space: nowrap;
    }

    .tb-now-caret {
        width: 0;
        height: 0;
        border-left: 3px solid transparent;
        border-right: 3px solid transparent;
        border-top: 3.5px solid #DC2626;
    }

    .tb-now-beam {
        flex: 1;
        width: 2px;
        border-radius: 999px;
        background: #DC2626;
        box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.65), 0 0 9px rgba(220, 38, 38, 0.58);
    }

    .tb-strip {
        display: grid;
        grid-template-columns: repeat(18, minmax(0, 1fr));
        gap: 2.5px;
        padding: 2.5px;
        border-radius: 7px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        box-sizing: border-box;
    }

    .tb-strip.is-plan {
        height: 24px;
        border-style: dashed;
        transition: border-color 0.16s ease, opacity 0.16s ease;
    }

    .tb-strip.is-plan.is-locked .tb-half {
        cursor: default;
    }

    .tb-strip.is-plan.is-locked .tb-half:hover {
        filter: none;
    }

    .tb-strip.is-actual {
        height: 26px;
        transition: border-color 0.16s ease, box-shadow 0.16s ease;
    }

    .tb-strip.is-actual.is-match-target {
        border-color: rgba(16, 185, 129, 0.65);
        box-shadow: 0 0 0 1.5px rgba(16, 185, 129, 0.18);
    }

    .tb-half.is-future-slot {
        cursor: not-allowed;
    }

    .tb-hour-group {
        position: relative;
        display: grid;
        grid-template-columns: 1fr 1fr;
        border-radius: 4px;
        overflow: hidden;
        background: rgba(148, 163, 184, 0.16);
        box-sizing: border-box;
        transition: box-shadow 0.2s ease;
    }

    .tb-hour-group.is-current-hour {
        box-shadow: 0 0 0 1.25px rgba(220, 38, 38, 0.45);
    }

    .tb-half {
        height: 100%;
        box-sizing: border-box;
        cursor: crosshair;
        transition: opacity 0.1s ease, filter 0.1s ease;
    }

    /* 上轨计划保持柔和蓝图通透感，与下轨 100% 饱满执行实色自然区分层次 */
    .tb-strip.is-plan .tb-half.is-filled {
        opacity: 0.72;
    }

    .tb-half.is-second {
        border-left: 1px solid rgba(255, 255, 255, 0.22);
    }

    /* 左右半格涂成同一颜色时消除中缝白线，呈现顺滑完整的 1 小时色块 */
    .tb-hour-group.same-fill .tb-half.is-second,
    .tb-week-hour.same-fill .tb-week-half.is-second {
        border-left: none;
    }

    .tb-half:hover {
        filter: brightness(1.06);
    }

    .tb-hour-axis {
        display: grid;
        grid-template-columns: repeat(18, minmax(0, 1fr));
        gap: 2.5px;
        padding: 0 3px;
        height: 13px;
        align-items: center;
    }

    .tb-axis-tick {
        text-align: center;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 9px;
        font-weight: 600;
        color: var(--home-text-sub);
        opacity: 0.74;
        line-height: 1;
    }

    .tb-axis-tick.is-now {
        color: #DC2626;
        font-weight: 800;
        opacity: 1;
    }

    @container (max-width: 440px) {
        .tb-track-labels {
            width: 38px;
        }
        .tb-track-lock-btn,
        .tb-track-lbl {
            font-size: 9px;
        }
        .tb-axis-tick {
            font-size: 8px;
        }
    }

    .tb-summary {
        display: flex;
        align-items: center;
        padding: 0 9px;
        height: 26px;
        border-radius: 7px;
        border: 1px solid var(--home-glass-divider);
        background: var(--home-glass-soft);
        box-sizing: border-box;
        min-width: 0;
    }

    .tb-summary.is-week {
        height: 22px;
        padding: 0 8px;
        border-radius: 6px;
    }

    .tb-summary.is-week .tb-summary-stats {
        font-size: 10.5px;
        gap: 7px;
    }

    .tb-summary.is-week .tb-empty-tip {
        font-size: 10.5px;
    }

    .tb-summary-stats {
        flex: 1;
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 11px;
        color: var(--home-text-sub);
        min-width: 0;
        overflow-x: auto;
        scrollbar-width: none;
    }

    .tb-summary-stats::-webkit-scrollbar {
        display: none;
    }

    .tb-sum-tag {
        font-size: 10px;
        font-weight: 700;
        padding: 1px 5px;
        border-radius: 4px;
        background: var(--home-glass-strong);
        color: var(--home-text-sub);
        flex-shrink: 0;
    }

    .tb-stat-item {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        white-space: nowrap;
        border: none;
        padding: 0;
        background: transparent;
        color: inherit;
        font: inherit;
        flex-shrink: 0;
    }

    .tb-stat-item.is-link {
        cursor: pointer;
        border-radius: 4px;
        padding: 0 3px;
        transition: background 0.14s ease, color 0.14s ease;
    }

    .tb-stat-item.is-link:hover {
        background: var(--home-glass-strong);
        color: var(--home-text-hero);
    }

    .tb-stat-dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
    }

    .tb-stat-item strong,
    .tb-stat-total strong {
        color: var(--home-text-hero);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }

    .tb-total-sep {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        color: var(--home-text-sub);
        opacity: 0.85;
    }

    .tb-stat-right {
        margin-left: auto;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
    }

    .tb-meta-pill {
        padding: 1px 6px;
        border-radius: 999px;
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--index-accent-badge-text));
        font-size: 10px;
        font-weight: 700;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
    }

    .tb-stat-total {
        white-space: nowrap;
    }

    .tb-empty-tip {
        flex: 1;
        font-size: 11px;
        color: var(--home-text-sub);
        text-align: center;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    /* ─── 本周视图 ─── */
    .tb-week-view {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-height: 0;
    }

    .tb-week-head {
        display: flex;
        align-items: center;
        gap: 6px;
        height: 11px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 9px;
        color: var(--home-text-sub);
        opacity: 0.82;
    }

    .tb-week-lbl-col {
        width: 36px;
        flex-shrink: 0;
        font-weight: 700;
        padding-left: 3px;
    }

    .tb-week-hours-hdr {
        flex: 1;
        display: grid;
        grid-template-columns: repeat(6, minmax(0, 1fr));
    }

    .tb-week-stat-col {
        width: 28px;
        flex-shrink: 0;
        text-align: right;
        font-weight: 700;
        color: var(--deck-chip-text, var(--home-text-hero));
    }

    .tb-week-rows {
        flex: 1;
        display: grid;
        grid-template-rows: repeat(7, minmax(0, 1fr));
        gap: 2px;
        min-height: 0;
        touch-action: none;
    }

    .tb-week-row {
        display: flex;
        align-items: stretch;
        gap: 6px;
        min-height: 0;
        padding: 1px 3px;
        border-radius: 5px;
        transition: background 0.14s ease;
    }

    .tb-week-row.is-today {
        background: color-mix(in srgb, var(--deck-accent, var(--home-season-maple)) 11%, transparent);
        box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--deck-accent, var(--home-season-maple)) 46%, transparent);
    }

    .tb-week-day-btn {
        width: 36px;
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 4px;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 10px;
        font-weight: 600;
        cursor: pointer;
    }

    .tb-week-day-btn:hover:not(:disabled) {
        background: var(--home-glass-soft);
        color: var(--home-text-hero);
    }

    .tb-week-day-btn:disabled {
        cursor: default;
        opacity: 0.78;
    }

    .tb-week-row.is-today .tb-week-day-btn {
        background: var(--deck-accent, var(--home-season-maple));
        color: #FFFFFF;
        font-weight: 800;
        box-shadow: 0 1px 4px color-mix(in srgb, var(--deck-accent, var(--home-season-maple)) 38%, transparent);
    }

    .tb-week-row.is-today .tb-week-day-btn:hover {
        filter: brightness(1.06);
        background: var(--deck-accent, var(--home-season-maple));
        color: #FFFFFF;
    }

    .tb-week-row.is-today .tb-week-day-num {
        opacity: 0.96;
    }

    .tb-week-day-num {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 9.5px;
        opacity: 0.8;
    }

    .tb-week-cells {
        position: relative;
        flex: 1;
        display: grid;
        grid-template-columns: repeat(18, minmax(0, 1fr));
        gap: 2px;
        min-width: 0;
    }

    .tb-week-now-line {
        position: absolute;
        top: -1px;
        bottom: -1px;
        width: 2px;
        transform: translateX(-50%);
        border-radius: 999px;
        background: #DC2626;
        box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.7), 0 0 6px rgba(220, 38, 38, 0.55);
        pointer-events: none;
        z-index: 3;
    }

    .tb-week-hour {
        display: grid;
        grid-template-columns: 1fr 1fr;
        border-radius: 2.5px;
        overflow: hidden;
        background: rgba(148, 163, 184, 0.16);
        box-sizing: border-box;
    }

    .tb-week-hour.is-major {
        box-shadow: inset 1px 0 0 rgba(148, 163, 184, 0.24);
    }

    .tb-week-half {
        height: 100%;
        box-sizing: border-box;
        cursor: crosshair;
        transition: opacity 0.1s ease;
    }

    .tb-week-half:hover {
        opacity: 0.8;
    }

    .tb-week-sum {
        width: 28px;
        flex-shrink: 0;
        text-align: right;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 9.5px;
        font-weight: 600;
        color: var(--home-text-sub);
        display: inline-flex;
        align-items: center;
        justify-content: flex-end;
    }

    .tb-week-row.is-today .tb-week-sum {
        color: var(--home-text-hero);
    }

    /* ─── 本周分类与绑定弹窗 ─── */
    .tb-cfg-scope-note {
        padding: 7px 10px;
        border-radius: 7px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
        font-size: 11.5px;
        color: var(--home-text-sub);
        line-height: 1.45;
    }

    .tb-cfg-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .tb-cfg-row {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .tb-cfg-color {
        width: 26px;
        height: 26px;
        padding: 1px;
        border-radius: 6px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        cursor: pointer;
        flex-shrink: 0;
    }

    .tb-cfg-label {
        width: 116px;
        flex-shrink: 0;
        height: 28px;
        padding: 0 8px;
        font-size: 12px;
    }

    .tb-cfg-bound {
        flex: 1;
        min-width: 0;
        display: inline-flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        height: 28px;
        padding: 0 8px;
        border-radius: 7px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        font-size: 11.5px;
        color: var(--home-text-hero);
    }

    .tb-cfg-bound-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .tb-cfg-bind-btn {
        flex: 1;
        height: 28px;
        padding: 0 10px;
        border-radius: 7px;
        border: 1px dashed var(--home-glass-border-strong);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11.5px;
        font-weight: 600;
        text-align: left;
        cursor: pointer;
    }

    .tb-cfg-bind-btn:hover {
        border-style: solid;
        border-color: var(--index-accent-primary);
        color: var(--index-accent-primary);
        background: var(--home-glass-strong);
    }

    .tb-cfg-clear {
        width: 20px;
        height: 20px;
        padding: 0;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 14px;
        cursor: pointer;
        flex-shrink: 0;
    }

    .tb-cfg-clear:hover {
        color: var(--index-status-error);
        background: rgba(220, 38, 38, 0.12);
    }

    .tb-bind-picker {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px;
        border-radius: 8px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
    }

    .tb-bind-input-row {
        display: flex;
        align-items: center;
        gap: 6px;
    }

    .tb-bind-input {
        flex: 1;
        min-width: 0;
        height: 28px;
        padding: 0 8px;
        font-size: 12px;
    }

    .tb-bind-ok {
        height: 26px;
        padding: 0 10px;
        font-size: 11px;
    }

    .tb-bind-results {
        display: flex;
        flex-direction: column;
        gap: 3px;
        max-height: 150px;
        overflow-y: auto;
    }

    .tb-bind-option {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 5px 8px;
        border-radius: 6px;
        border: 1px solid transparent;
        background: var(--home-glass-strong);
        color: var(--home-text-hero);
        font-size: 11.5px;
        text-align: left;
        cursor: pointer;
    }

    .tb-bind-option:hover {
        border-color: var(--index-accent-primary);
    }

    .tb-bind-opt-title {
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .tb-bind-opt-meta {
        font-size: 10.5px;
        color: var(--home-text-sub);
        max-width: 45%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex-shrink: 0;
    }
</style>
