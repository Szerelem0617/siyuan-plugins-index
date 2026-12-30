<script context="module" lang="ts">
    import { showMessage } from "siyuan";
    import { ht, notifyHomeDataChanged } from "../home-ui";
    import {
        ensureTodayDailyNoteId,
        fetchTodayPomodoroRecord,
        saveDailyPomodoroRecord
    } from "../home-habits";

    type PomoMode = "focus" | "break";

    interface PomoSnapshot {
        mode: PomoMode;
        totalSeconds: number;
        remainingSeconds: number;
        running: boolean;
        completedToday: number;
        minutesToday: number;
    }

    const FOCUS_MINUTES = 25;
    const BREAK_MINUTES = 5;

    // 模块级单例计时器：切换页签或离开主页去写笔记时，正在进行的番茄专注绝不断线
    let gMode: PomoMode = "focus";
    let gTotalSeconds = FOCUS_MINUTES * 60;
    let gRemainingSeconds = gTotalSeconds;
    let gRunning = false;
    let gEndAtMs = 0;
    let gTimer: ReturnType<typeof setInterval> | null = null;
    let gTodayDocId = "";
    let gCompletedToday = 0;
    let gMinutesToday = 0;
    let gLoadedDateKey = "";

    const listeners = new Set<(snap: PomoSnapshot) => void>();

    function currentDayKey(): string {
        const d = new Date();
        return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    }

    function getSnapshot(): PomoSnapshot {
        return {
            mode: gMode,
            totalSeconds: gTotalSeconds,
            remainingSeconds: gRemainingSeconds,
            running: gRunning,
            completedToday: gCompletedToday,
            minutesToday: gMinutesToday
        };
    }

    function broadcast(): void {
        const snap = getSnapshot();
        for (const fn of listeners) fn(snap);
    }

    function clearGlobalTimer(): void {
        if (gTimer) {
            clearInterval(gTimer);
            gTimer = null;
        }
    }

    async function loadDailyRecordIfNeeded(): Promise<void> {
        const key = currentDayKey();
        if (gLoadedDateKey === key) return;
        const rec = await fetchTodayPomodoroRecord();
        gTodayDocId = rec.docId;
        gCompletedToday = rec.count;
        gMinutesToday = rec.minutes;
        gLoadedDateKey = key;
        broadcast();
    }

    async function persistDailyRecord(nextCount: number, nextMinutes: number): Promise<void> {
        const docId = await ensureTodayDailyNoteId(gTodayDocId || undefined);
        if (!docId) {
            showMessage(ht("无法定位或创建今日日记，本次番茄记录未保存", "Failed to locate today's daily note"), 3000, "error");
            return;
        }
        gTodayDocId = docId;
        const ok = await saveDailyPomodoroRecord(docId, nextCount, nextMinutes);
        if (!ok) {
            showMessage(ht("写入今日日记番茄属性失败", "Failed to save Pomodoro record to daily note"), 2800, "error");
        } else {
            notifyHomeDataChanged("pomodoro");
        }
    }

    function switchGlobalMode(next: PomoMode): void {
        clearGlobalTimer();
        gRunning = false;
        gMode = next;
        gTotalSeconds = (gMode === "focus" ? FOCUS_MINUTES : BREAK_MINUTES) * 60;
        gRemainingSeconds = gTotalSeconds;
        broadcast();
    }

    function finishGlobalSession(): void {
        clearGlobalTimer();
        gRunning = false;
        gRemainingSeconds = 0;
        if (gMode === "focus") {
            gCompletedToday += 1;
            gMinutesToday += FOCUS_MINUTES;
            gLoadedDateKey = currentDayKey();
            void persistDailyRecord(gCompletedToday, gMinutesToday);
            showMessage(
                ht(`🍅 专注完成！今日已完成 ${gCompletedToday} 个番茄（${gMinutesToday} 分钟），休息 5 分钟吧`, `🍅 Focus complete! ${gCompletedToday} done today (${gMinutesToday}m) — take a 5m break`),
                4200
            );
            switchGlobalMode("break");
        } else {
            showMessage(ht("休息结束，准备开始下一轮专注", "Break over — ready for next focus session"), 3200);
            switchGlobalMode("focus");
        }
    }

    function toggleGlobalRun(): void {
        if (gRunning) {
            clearGlobalTimer();
            gRunning = false;
            broadcast();
            return;
        }
        if (gRemainingSeconds <= 0) {
            gRemainingSeconds = gTotalSeconds;
        }
        gEndAtMs = Date.now() + gRemainingSeconds * 1000;
        gRunning = true;
        broadcast();
        gTimer = setInterval(() => {
            const left = Math.max(0, Math.ceil((gEndAtMs - Date.now()) / 1000));
            if (left !== gRemainingSeconds) {
                gRemainingSeconds = left;
                broadcast();
            }
            if (left <= 0) {
                finishGlobalSession();
            }
        }, 250);
    }

    function resetGlobalTimer(): void {
        clearGlobalTimer();
        gRunning = false;
        gTotalSeconds = (gMode === "focus" ? FOCUS_MINUTES : BREAK_MINUTES) * 60;
        gRemainingSeconds = gTotalSeconds;
        broadcast();
    }
</script>

<script lang="ts">
    import { onMount } from "svelte";

    const RING_R = 46;
    const RING_C = 2 * Math.PI * RING_R;

    let snap: PomoSnapshot = getSnapshot();

    $: mode = snap.mode;
    $: totalSeconds = snap.totalSeconds;
    $: remainingSeconds = snap.remainingSeconds;
    $: running = snap.running;
    $: completedToday = snap.completedToday;
    $: minutesToday = snap.minutesToday;
    $: progress = totalSeconds > 0 ? Math.max(0, Math.min(1, 1 - remainingSeconds / totalSeconds)) : 0;
    $: dashOffset = RING_C * (1 - progress);
    $: timeText = `${String(Math.floor(remainingSeconds / 60)).padStart(2, "0")}:${String(remainingSeconds % 60).padStart(2, "0")}`;

    function toggleRun(): void { toggleGlobalRun(); }
    function resetTimer(): void { resetGlobalTimer(); }
    function switchMode(next: PomoMode): void { switchGlobalMode(next); }

    onMount(() => {
        const handler = (next: PomoSnapshot) => { snap = next; };
        listeners.add(handler);
        snap = getSnapshot();
        void loadDailyRecordIfNeeded();
        return () => {
            listeners.delete(handler);
        };
    });
</script>

<div class="pomo-wrap">
    <div class="pomo-dial" class:is-break={mode === "break"} class:is-running={running}>
        <svg viewBox="0 0 112 112" class="pomo-svg" aria-hidden="true">
            <circle cx="56" cy="56" r={RING_R} class="pomo-track" />
            <circle
                cx="56"
                cy="56"
                r={RING_R}
                class="pomo-arc"
                stroke-dasharray={RING_C}
                stroke-dashoffset={dashOffset}
            />
        </svg>
        <div class="pomo-center">
            <div class="pomo-time">{timeText}</div>
            <div class="pomo-mode-label">
                {mode === "focus" ? ht("专注中", "Focus") : ht("短休息", "Break")}
            </div>
        </div>
    </div>

    <div class="pomo-controls">
        <div class="pomo-mode-row">
            <button
                type="button"
                class="pomo-pill"
                class:active={mode === "focus"}
                on:click={() => switchMode("focus")}
            >
                🍅 {ht("专注 25m", "Focus 25m")}
            </button>
            <button
                type="button"
                class="pomo-pill"
                class:active={mode === "break"}
                on:click={() => switchMode("break")}
            >
                ☕ {ht("休息 5m", "Break 5m")}
            </button>
        </div>

        <div class="pomo-actions">
            <button
                type="button"
                class="pomo-primary-btn"
                class:is-running={running}
                on:click={toggleRun}
            >
                {running ? ht("暂停", "Pause") : remainingSeconds < totalSeconds ? ht("继续", "Resume") : ht("开始专注", "Start")}
            </button>
            <button
                type="button"
                class="pomo-reset-btn"
                on:click={resetTimer}
                title={ht("重置计时", "Reset timer")}
            >
                {ht("重置", "Reset")}
            </button>
        </div>

        <div class="pomo-footer">
            <span>{ht("今日完成", "Done today")}</span>
            <span class="pomo-count">
                {#if completedToday > 0}
                    {"🍅".repeat(Math.min(completedToday, 5))}{completedToday > 5 ? ` ×${completedToday}` : ` ${completedToday}`}{#if minutesToday > 0} · {minutesToday}m{/if}
                {:else}
                    0
                {/if}
            </span>
        </div>
    </div>
</div>

<style>
    .pomo-wrap {
        flex: 1;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 20px;
        flex-wrap: nowrap;
        padding: 6px 4px;
    }

    .pomo-dial {
        position: relative;
        width: 112px;
        height: 112px;
        flex-shrink: 0;
    }

    @container (max-width: 440px) {
        .pomo-wrap {
            gap: 12px;
        }
        .pomo-dial {
            width: 92px;
            height: 92px;
        }
    }

    .pomo-svg {
        width: 100%;
        height: 100%;
        transform: rotate(-90deg);
    }

    .pomo-track {
        fill: none;
        stroke: var(--home-glass-divider);
        stroke-width: 6;
    }

    .pomo-arc {
        fill: none;
        stroke: var(--deck-accent, var(--home-season-maple));
        stroke-width: 6;
        stroke-linecap: round;
        transition: stroke-dashoffset 0.25s linear, stroke 0.2s ease;
    }

    .pomo-dial.is-break .pomo-arc {
        stroke: var(--index-status-success);
    }

    .pomo-center {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 2px;
    }

    .pomo-time {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 21px;
        font-weight: 700;
        color: var(--home-text-hero);
        letter-spacing: -0.02em;
    }

    .pomo-mode-label {
        font-size: 10.5px;
        font-weight: 600;
        color: var(--home-text-sub);
    }

    .pomo-controls {
        display: flex;
        flex-direction: column;
        gap: 9px;
        min-width: 180px;
        flex: 1 1 180px;
        max-width: 260px;
    }

    .pomo-mode-row,
    .pomo-actions {
        display: flex;
        align-items: center;
        gap: 6px;
    }

    .pomo-pill {
        height: 26px;
        padding: 0 10px;
        border-radius: 7px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
    }

    .pomo-pill.active {
        border-color: var(--deck-accent, var(--home-season-maple));
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--home-text-hero));
    }

    .pomo-primary-btn {
        flex: 1;
        height: 30px;
        border-radius: 8px;
        border: 1px solid var(--deck-accent, var(--home-season-maple));
        background: var(--deck-accent, var(--home-season-maple));
        color: #fff;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        transition: filter 0.14s ease, opacity 0.14s ease;
    }

    .pomo-primary-btn:hover {
        filter: brightness(1.06);
    }

    .pomo-primary-btn.is-running {
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--home-text-hero));
    }

    .pomo-reset-btn {
        height: 30px;
        padding: 0 11px;
        border-radius: 8px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
    }

    .pomo-reset-btn:hover {
        border-color: var(--home-glass-border-strong);
        color: var(--home-text-hero);
    }

    .pomo-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        color: var(--home-text-sub);
        padding-top: 2px;
    }

    .pomo-count {
        font-weight: 700;
        color: var(--home-text-hero);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
</style>
