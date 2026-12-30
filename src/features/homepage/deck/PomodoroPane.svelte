<script lang="ts">
    import { onMount } from "svelte";
    import { ht } from "../home-ui";
    import {
        formatPomodoroClock,
        getPomodoroSnapshot,
        loadPomodoroDailyIfNeeded,
        resetPomodoroTimer,
        subscribePomodoro,
        switchPomodoroMode,
        togglePomodoroRun,
        type PomoMode,
        type PomoSnapshot
    } from "../home-pomodoro";

    const RING_R = 46;
    const RING_C = 2 * Math.PI * RING_R;

    let snap: PomoSnapshot = getPomodoroSnapshot();

    $: mode = snap.mode;
    $: totalSeconds = snap.totalSeconds;
    $: remainingSeconds = snap.remainingSeconds;
    $: running = snap.running;
    $: completedToday = snap.completedToday;
    $: minutesToday = snap.minutesToday;
    $: progress = totalSeconds > 0 ? Math.max(0, Math.min(1, 1 - remainingSeconds / totalSeconds)) : 0;
    $: dashOffset = RING_C * (1 - progress);
    $: timeText = formatPomodoroClock(remainingSeconds);

    function toggleRun(): void { togglePomodoroRun(); }
    function resetTimer(): void { resetPomodoroTimer(); }
    function switchMode(next: PomoMode): void { switchPomodoroMode(next); }

    onMount(() => {
        const unsub = subscribePomodoro((next) => { snap = next; });
        void loadPomodoroDailyIfNeeded();
        return unsub;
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
