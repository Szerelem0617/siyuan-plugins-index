<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { showMessage } from "siyuan";
    import HomeModalShell from "../HomeModalShell.svelte";
    import { ht, notifyHomeDataChanged, openNativeEmojiPicker } from "../home-ui";
    import { decodeDocIcon } from "../home-queries";
    import {
        computeHabitStreak,
        ensureTodayDailyNoteId,
        fetchHabitHistory,
        formatDayStamp,
        saveDailyHabitCounts,
        type DailyHabitRecord,
        type HabitDefinition
    } from "../home-habits";
    import { homeWidgetPrefsStore } from "../home-widget-prefs";

    export let badgeText = "";

    type HabitStage = "seed" | "growing" | "mastery";

    interface HabitDayDot {
        dayKey: string;
        done: boolean;
        partial: boolean;
        isToday: boolean;
        isFuture: boolean;
    }

    interface HabitFormation {
        /** 0..66 习惯强度分（达标 +1，漏打 -1，当日未结束不提前扣分） */
        strength: number;
        stage: HabitStage;
        /** 当前阶段内进度百分比 0..100（7天冰蓝 -> 21天青绿 -> 66天暖金） */
        stagePct: number;
        doneDays: number;
        totalDays: number;
        decaying: boolean;
        weekDots: HabitDayDot[];
    }

    let habits: HabitDefinition[] = homeWidgetPrefsStore.getHabits();
    let history = new Map<string, DailyHabitRecord>();
    let savingIds = new Set<string>();

    let confirmingDeleteId: string | null = null;
    let confirmTimer: ReturnType<typeof setTimeout> | null = null;

    let addModalOpen = false;
    let formLabel = "";
    let formIcon = "💧";
    let formTarget = 1;
    let formError = "";

    function emitChange(): void {
        homeWidgetPrefsStore.setHabits(habits);
    }

    async function loadHistory(): Promise<void> {
        history = await fetchHabitHistory(90);
    }

    function parseDayStamp(stamp: string): Date | null {
        if (!/^\d{8}$/.test(stamp)) return null;
        const y = Number(stamp.slice(0, 4));
        const m = Number(stamp.slice(4, 6));
        const d = Number(stamp.slice(6, 8));
        return new Date(y, m - 1, d);
    }

    /**
     * 计算习惯养成强度（0..66）、三阶色段（冰蓝 0→7 / 青绿 7→21 / 暖金 21→66）与近 7 天点阵：
     * - 从习惯创建日（或最早打卡日）起算，绝不拿空白历史日拉低新习惯；
     * - 达标 +1，漏打 -1（最低 0），当日未完成不提前扣分。
     */
    function computeFormation(item: HabitDefinition, hist: Map<string, DailyHabitRecord>): HabitFormation {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const todayStamp = formatDayStamp(today);

        let earliestStamp = item.createdAt && /^\d{8}$/.test(item.createdAt) ? item.createdAt : "";
        for (const [dayKey, rec] of hist.entries()) {
            if ((rec.counts[item.id] || 0) > 0) {
                if (!earliestStamp || dayKey < earliestStamp) earliestStamp = dayKey;
            }
        }
        if (!earliestStamp || earliestStamp > todayStamp) earliestStamp = todayStamp;

        const minStart = new Date(today);
        minStart.setDate(minStart.getDate() - 89);
        const parsedStart = parseDayStamp(earliestStamp) ?? today;
        const startDate = parsedStart < minStart ? minStart : parsedStart;

        let strength = 0;
        let doneDays = 0;
        let totalDays = 0;
        let missedYesterday = false;

        const cursor = new Date(startDate);
        while (cursor <= today) {
            const stamp = formatDayStamp(cursor);
            const isToday = stamp === todayStamp;
            const done = (hist.get(stamp)?.counts[item.id] || 0) >= item.target;
            totalDays += 1;
            if (done) {
                doneDays += 1;
                strength = Math.min(66, strength + 1);
                if (!isToday) missedYesterday = false;
            } else if (!isToday) {
                strength = Math.max(0, strength - 1);
                missedYesterday = true;
            }
            cursor.setDate(cursor.getDate() + 1);
        }

        // 若习惯创建不足 7 天，最左侧从第 1 天起算（右侧未来天淡灰）；满 7 天后切换为近 7 天滑动窗口
        const windowStart = new Date(today);
        windowStart.setDate(windowStart.getDate() - 6);
        const stripStart = startDate > windowStart ? new Date(startDate) : windowStart;

        const weekDots: HabitDayDot[] = [];
        for (let i = 0; i < 7; i++) {
            const d = new Date(stripStart);
            d.setDate(d.getDate() + i);
            const dk = formatDayStamp(d);
            const isFuture = dk > todayStamp;
            const c = isFuture ? 0 : (hist.get(dk)?.counts[item.id] || 0);
            weekDots.push({
                dayKey: dk,
                done: !isFuture && c >= item.target,
                partial: !isFuture && c > 0 && c < item.target,
                isToday: dk === todayStamp,
                isFuture
            });
        }

        const todayDone = (hist.get(todayStamp)?.counts[item.id] || 0) >= item.target;
        let stage: HabitStage = "seed";
        let stagePct = 0;
        if (strength >= 21) {
            stage = "mastery";
            stagePct = Math.min(100, Math.round(((strength - 21) / 45) * 100));
            if (strength === 21) stagePct = 8;
        } else if (strength >= 7) {
            stage = "growing";
            stagePct = Math.min(100, Math.round(((strength - 7) / 14) * 100));
            if (strength === 7) stagePct = 10;
        } else {
            stage = "seed";
            stagePct = Math.min(100, Math.round((strength / 7) * 100));
        }

        return {
            strength,
            stage,
            stagePct,
            doneDays,
            totalDays,
            decaying: missedYesterday && !todayDone && strength > 0,
            weekDots
        };
    }

    async function stepHabit(item: HabitDefinition, delta: 1 | -1): Promise<void> {
        if (savingIds.has(item.id)) return;
        savingIds = new Set(savingIds).add(item.id);

        try {
            const todayKey = formatDayStamp(new Date());
            const existingRec = history.get(todayKey);
            const curCount = existingRec?.counts[item.id] || 0;

            let nextCount: number;
            if (delta === -1) {
                nextCount = Math.max(0, curCount - 1);
            } else if (item.target === 1) {
                nextCount = curCount >= 1 ? 0 : 1;
            } else {
                nextCount = curCount >= item.target ? 0 : curCount + 1;
            }

            const docId = await ensureTodayDailyNoteId(existingRec?.docId);
            if (!docId) {
                showMessage("无法定位或创建今日日记，请先打开至少一个笔记本", 3000, "error");
                return;
            }

            const nextCounts: Record<string, number> = { ...(existingRec?.counts || {}) };
            if (nextCount > 0) {
                nextCounts[item.id] = nextCount;
            } else {
                delete nextCounts[item.id];
            }

            const nextHistory = new Map(history);
            nextHistory.set(todayKey, { dayKey: todayKey, docId, counts: nextCounts });
            history = nextHistory;

            const ok = await saveDailyHabitCounts(docId, nextCounts);
            if (!ok) {
                showMessage("写入今日日记习惯属性失败", 2600, "error");
                await loadHistory();
            } else {
                notifyHomeDataChanged("habit");
            }
        } finally {
            const nextSaving = new Set(savingIds);
            nextSaving.delete(item.id);
            savingIds = nextSaving;
        }
    }

    $: todayKey = formatDayStamp(new Date());
    $: habitViews = habits.map(h => {
        const count = history.get(todayKey)?.counts[h.id] || 0;
        const done = count >= h.target;
        const pct = Math.min(100, Math.round((count / h.target) * 100));
        const streak = computeHabitStreak(h, history);
        const formation = computeFormation(h, history);
        return { item: h, count, done, pct, streak, formation };
    });
    $: doneTotal = habitViews.filter(v => v.done).length;
    $: badgeText = habits.length > 0 ? `${doneTotal}/${habits.length}` : "";

    export function openAddModal(): void {
        formLabel = "";
        formIcon = "💧";
        formTarget = 1;
        formError = "";
        addModalOpen = true;
    }

    function requestDeleteHabit(item: HabitDefinition, ev: MouseEvent): void {
        ev.stopPropagation();
        if (confirmingDeleteId === item.id) {
            if (confirmTimer) { clearTimeout(confirmTimer); confirmTimer = null; }
            confirmingDeleteId = null;
            habits = habits.filter(h => h.id !== item.id);
            emitChange();
            return;
        }
        confirmingDeleteId = item.id;
        if (confirmTimer) clearTimeout(confirmTimer);
        confirmTimer = setTimeout(() => {
            confirmTimer = null;
            confirmingDeleteId = null;
        }, 2400);
    }

    function saveNewHabit(): void {
        const label = formLabel.trim();
        if (!label) {
            formError = ht("请输入习惯名称", "Please enter a habit name");
            return;
        }
        const target = Math.max(1, Math.min(99, Number(formTarget) || 1));
        habits = [
            ...habits,
            {
                id: `hb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
                label,
                icon: formIcon.trim() || "💧",
                target,
                createdAt: formatDayStamp(new Date())
            }
        ];
        emitChange();
        addModalOpen = false;
    }

    function pickHabitIcon(ev: MouseEvent): void {
        openNativeEmojiPicker(ev, (raw) => {
            formIcon = raw ? decodeDocIcon(raw).text : "💧";
        }, true);
    }

    function habitTooltip(v: { item: HabitDefinition; streak: number; formation: HabitFormation }): string {
        const f = v.formation;
        const rate = f.totalDays > 0 ? Math.round((f.doneDays / f.totalDays) * 100) : 0;
        const stageName = f.stage === "mastery"
            ? ht("巩固期", "Mastery")
            : f.stage === "growing"
                ? ht("养成期", "Forming")
                : ht("起步期", "Starting");
        const hint = v.item.target > 1
            ? ht("左键 +1 · 右键 -1", "Left +1 · Right -1")
            : ht("点击切换今日完成", "Click to toggle today");
        return `${stageName} · ${ht(`累计 ${f.doneDays}/${f.totalDays} 天（${rate}%）`, `${f.doneDays}/${f.totalDays}d (${rate}%)`)}${v.streak >= 1 ? ` · ${ht(`连击 ${v.streak} 天`, `${v.streak}d streak`)}` : ""}\n${hint}`;
    }

    export async function refresh(): Promise<void> {
        await loadHistory();
    }

    onMount(() => {
        const unsub = homeWidgetPrefsStore.subscribe(() => {
            habits = homeWidgetPrefsStore.getHabits();
        });
        void homeWidgetPrefsStore.init().then(() => {
            habits = homeWidgetPrefsStore.getHabits();
        });
        void loadHistory();
        return unsub;
    });

    onDestroy(() => {
        if (confirmTimer) clearTimeout(confirmTimer);
    });
</script>

<div class="hb-grid">
    {#each habitViews as view (view.item.id)}
        <div class="hb-slot">
            <button
                type="button"
                class="hb-card stage-{view.formation.stage}"
                class:done={view.done}
                class:is-mastered={view.formation.strength >= 66}
                disabled={savingIds.has(view.item.id)}
                on:click={() => void stepHabit(view.item, 1)}
                on:contextmenu|preventDefault={() => void stepHabit(view.item, -1)}
                title={habitTooltip(view)}
            >
                <span class="hb-progress-fill" style={`width:${view.pct}%;`}></span>
                <span class="hb-main-row">
                    <span class="hb-icon">{view.item.icon || "💧"}</span>
                    <span class="hb-name">{view.item.label}</span>
                    <span class="hb-status">
                        {#if view.item.target > 1}
                            {view.count}/{view.item.target}
                        {:else}
                            {view.done ? "✓" : "○"}
                        {/if}
                    </span>
                    {#if view.streak >= 1}
                        <span class="hb-streak">🔥{view.streak}</span>
                    {/if}
                </span>
                <!-- 近 7 天连击点阵 -->
                <span class="hb-week-dots" aria-hidden="true">
                    {#each view.formation.weekDots as d (d.dayKey)}
                        <span
                            class="hb-wdot"
                            class:is-done={d.done}
                            class:is-partial={d.partial}
                            class:is-today={d.isToday}
                            class:is-future={d.isFuture}
                        ></span>
                    {/each}
                </span>
                <!-- 底部三阶养成进度条：冰蓝(0→7) → 青绿(7→21) → 暖金(21→66) -->
                <span class="hb-form-track" aria-hidden="true">
                    <span
                        class="hb-form-fill stage-{view.formation.stage}"
                        class:is-decaying={view.formation.decaying}
                        style={`width:${view.formation.stagePct}%;`}
                    ></span>
                </span>
            </button>
            <button
                type="button"
                class="hb-del-btn"
                class:is-confirm={confirmingDeleteId === view.item.id}
                on:click={(ev) => requestDeleteHabit(view.item, ev)}
                title={confirmingDeleteId === view.item.id ? ht("再次点击确认删除", "Click again to delete") : ht("删除习惯", "Delete habit")}
                aria-label={`删除 ${view.item.label}`}
            >
                {confirmingDeleteId === view.item.id ? ht("删?", "Del?") : "×"}
            </button>
        </div>
    {/each}

    <button
        type="button"
        class="hb-add-card"
        on:click={openAddModal}
        title={ht("添加每日习惯或计数器", "Add daily habit")}
    >
        <span class="hb-add-plus">+</span>
        <span>{ht("添加习惯", "Add")}</span>
    </button>
</div>

{#if addModalOpen}
    <HomeModalShell
        title={ht("添加每日习惯", "Add Habit")}
        compact
        on:close={() => { addModalOpen = false; }}
    >
        <div class="index-home-field-row">
            <div class="index-home-field">
                <span class="index-home-label">{ht("图标", "Icon")}</span>
                <button
                    type="button"
                    class="index-icon-pick-btn"
                    on:click={pickHabitIcon}
                    title={ht("选择图标", "Pick icon")}
                    aria-label={ht("选择图标", "Pick icon")}
                >
                    {formIcon || "💧"}
                </button>
            </div>
            <div class="index-home-field grow">
                <label class="index-home-label" for="hb-label">{ht("习惯名称", "Habit name")}</label>
                <input id="hb-label" type="text" class="index-glass-input" placeholder={ht("如 喝水 / 阅读 / 运动", "e.g. Water / Reading")} bind:value={formLabel} />
            </div>
        </div>

        <div class="index-home-field">
            <label class="index-home-label" for="hb-target">{ht("每日目标次数（1 为单次打卡，>1 为计次器）", "Daily target (1 = check-in, >1 = counter)")}</label>
            <input id="hb-target" type="number" class="index-glass-input" min="1" max="99" bind:value={formTarget} />
        </div>

        {#if formError}
            <div class="index-form-error">{formError}</div>
        {/if}

        <div class="index-home-modal-footer">
            <div></div>
            <div class="index-home-actions">
                <button type="button" class="index-pill-btn" on:click={() => { addModalOpen = false; }}>{ht("取消", "Cancel")}</button>
                <button type="button" class="index-pill-btn primary" on:click={saveNewHabit}>{ht("添加", "Add")}</button>
            </div>
        </div>
    </HomeModalShell>
{/if}

<style>
    .hb-grid {
        display: flex;
        flex-wrap: wrap;
        align-content: flex-start;
        align-items: stretch;
        gap: 8px;
        max-height: 176px;
        overflow-y: auto;
        scrollbar-width: none;
    }

    .hb-grid::-webkit-scrollbar {
        display: none;
    }

    .hb-slot {
        position: relative;
        display: inline-flex;
    }

    .hb-card {
        position: relative;
        overflow: hidden;
        display: inline-flex;
        flex-direction: column;
        justify-content: center;
        gap: 6px;
        min-height: 50px;
        min-width: 112px;
        padding: 7px 14px 10px;
        border-radius: 10px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        color: var(--home-text-hero);
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        transition: border-color 0.16s ease, transform 0.14s ease, box-shadow 0.18s ease, background 0.16s ease;
    }

    .hb-card:hover:not(:disabled) {
        border-color: var(--home-glass-border-hover);
        box-shadow: var(--home-glass-specular), var(--home-glass-shadow-hover);
        transform: translateY(-1px);
    }

    .hb-card:disabled {
        cursor: wait;
        opacity: 0.75;
    }

    /* 克制清透的完成态：摒弃脏绿铺底，改用与当前养成阶段呼应的极轻冰透光感 */
    .hb-card.done {
        border-color: color-mix(in srgb, #60a5fa 44%, var(--home-glass-border));
        background: linear-gradient(155deg, rgba(255, 255, 255, 0.86) 0%, rgba(239, 246, 255, 0.72) 100%);
    }

    .hb-card.done.stage-growing {
        border-color: color-mix(in srgb, #2dd4bf 46%, var(--home-glass-border));
        background: linear-gradient(155deg, rgba(255, 255, 255, 0.88) 0%, rgba(240, 253, 250, 0.72) 100%);
    }

    .hb-card.done.stage-mastery {
        border-color: color-mix(in srgb, #f59e0b 48%, var(--home-glass-border));
        background: linear-gradient(155deg, rgba(255, 255, 255, 0.90) 0%, rgba(255, 251, 235, 0.76) 100%);
    }

    :global(html[data-theme-mode="dark"]) .hb-card.done,
    :global(.theme-dark) .hb-card.done {
        background: linear-gradient(155deg, rgba(30, 52, 84, 0.72) 0%, rgba(22, 38, 66, 0.56) 100%);
    }

    :global(html[data-theme-mode="dark"]) .hb-card.done.stage-growing,
    :global(.theme-dark) .hb-card.done.stage-growing {
        background: linear-gradient(155deg, rgba(20, 58, 62, 0.62) 0%, rgba(16, 40, 48, 0.52) 100%);
    }

    :global(html[data-theme-mode="dark"]) .hb-card.done.stage-mastery,
    :global(.theme-dark) .hb-card.done.stage-mastery {
        background: linear-gradient(155deg, rgba(66, 48, 22, 0.58) 0%, rgba(42, 32, 18, 0.48) 100%);
    }

    .hb-card.is-mastered {
        box-shadow: var(--home-glass-specular), 0 0 0 1px rgba(245, 158, 11, 0.24), 0 4px 14px rgba(245, 158, 11, 0.14);
    }

    /* 计次器半途填充（仅未满时微弱显色，完成后交给清透卡面） */
    .hb-progress-fill {
        position: absolute;
        inset: 0 auto 3px 0;
        background: color-mix(in srgb, var(--deck-accent, var(--index-accent-primary)) 11%, transparent);
        pointer-events: none;
        transition: width 0.24s ease, opacity 0.2s ease;
    }

    .hb-card.done .hb-progress-fill {
        opacity: 0;
    }

    .hb-main-row {
        position: relative;
        z-index: 1;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        line-height: 1.15;
    }

    .hb-status {
        font-size: 11px;
        font-variant-numeric: tabular-nums;
        color: var(--home-text-sub);
    }

    .hb-card.done .hb-status {
        color: #2563eb;
        font-weight: 700;
    }

    .hb-card.done.stage-growing .hb-status {
        color: #0d9488;
    }

    .hb-card.done.stage-mastery .hb-status {
        color: #d97706;
    }

    .hb-streak {
        font-size: 10px;
        font-weight: 700;
        color: #d97706;
        font-variant-numeric: tabular-nums;
    }

    /* 近 7 天连击点阵 */
    .hb-week-dots {
        position: relative;
        z-index: 1;
        display: inline-flex;
        align-items: center;
        gap: 3.5px;
    }

    .hb-wdot {
        width: 11px;
        height: 3.5px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--home-text-sub) 22%, transparent);
    }

    .hb-wdot.is-future {
        background: color-mix(in srgb, var(--home-text-sub) 10%, transparent);
    }

    .hb-wdot.is-partial {
        background: color-mix(in srgb, #60a5fa 55%, transparent);
    }

    .hb-card.stage-seed .hb-wdot.is-done {
        background: #3b82f6;
    }

    .hb-card.stage-growing .hb-wdot.is-done {
        background: #14b8a6;
    }

    .hb-card.stage-mastery .hb-wdot.is-done {
        background: #f59e0b;
    }

    .hb-wdot.is-today:not(.is-done) {
        background: color-mix(in srgb, var(--home-text-sub) 36%, transparent);
    }

    /* 底部三阶养成进度条：冰蓝(0→7) → 青绿(7→21) → 暖金(21→66) */
    .hb-form-track {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        height: 3px;
        background: color-mix(in srgb, var(--home-text-sub) 10%, transparent);
        pointer-events: none;
        z-index: 2;
    }

    .hb-form-fill {
        display: block;
        height: 100%;
        border-radius: 0 2px 2px 0;
        transition: width 260ms ease, opacity 200ms ease;
    }

    .hb-form-fill.stage-seed {
        background: linear-gradient(90deg, #93c5fd 0%, #3b82f6 100%);
    }

    .hb-form-fill.stage-growing {
        background: linear-gradient(90deg, #5eead4 0%, #0d9488 100%);
    }

    .hb-form-fill.stage-mastery {
        background: linear-gradient(90deg, #fcd34d 0%, #d97706 100%);
    }

    .hb-form-fill.is-decaying {
        opacity: 0.44;
    }

    .hb-del-btn {
        position: absolute;
        top: -5px;
        right: -5px;
        min-width: 18px;
        height: 18px;
        padding: 0 4px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--home-text-sub);
        font-size: 11px;
        font-weight: 600;
        line-height: 1;
        cursor: pointer;
        opacity: 0;
        transition: opacity 0.14s ease, color 0.14s ease, border-color 0.14s ease, background 0.14s ease;
    }

    .hb-slot:hover .hb-del-btn,
    .hb-del-btn:focus-visible,
    .hb-del-btn.is-confirm {
        opacity: 1;
    }

    .hb-del-btn:hover {
        color: #ef4444;
        border-color: rgba(239, 68, 68, 0.45);
    }

    .hb-del-btn.is-confirm {
        background: #ef4444;
        border-color: #ef4444;
        color: #ffffff;
        font-size: 9.5px;
    }

    .hb-add-card {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        min-height: 50px;
        padding: 0 14px;
        border-radius: 10px;
        border: 1px dashed var(--home-glass-border-strong);
        background: transparent;
        color: var(--home-text-sub);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        opacity: 0.78;
        transition: opacity 0.14s ease, border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
    }

    .hb-add-card:hover {
        opacity: 1;
        background: var(--home-glass-soft);
        border-color: var(--deck-accent, var(--index-accent-primary));
        color: var(--deck-chip-text, var(--home-text-hero));
    }

    .hb-add-plus {
        font-size: 14px;
        line-height: 1;
        font-weight: 500;
    }
</style>
