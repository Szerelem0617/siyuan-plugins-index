/**
 * home-pomodoro.ts
 *
 * 全局番茄专注单例引擎：
 * - 独立于主页卡片生命周期，切到任意笔记/网页/分屏时持续计时；
 * - 供主页「番茄专注」卡片与全局磁吸灵动岛共享同一份状态；
 * - 专注结束时自动写入今日日记原生属性 `custom-ix-pomodoro` 并播放轻柔 Web Audio 提示音。
 */

import { showMessage } from "siyuan";
import { ht, notifyHomeDataChanged } from "./home-ui";
import {
    ensureTodayDailyNoteId,
    fetchTodayPomodoroRecord,
    saveDailyPomodoroRecord,
    type PomodoroSessionLog
} from "./home-habits";

export type PomoMode = "focus" | "break";

export interface PomoFocusContext {
    blockId?: string;
    label?: string;
}

export interface PomoSnapshot {
    mode: PomoMode;
    totalSeconds: number;
    remainingSeconds: number;
    running: boolean;
    /** 为 true 时在全局显示悬浮灵动岛（静息默认隐藏） */
    islandVisible: boolean;
    focusBlockId: string;
    focusLabel: string;
    completedToday: number;
    minutesToday: number;
}

export const POMO_FOCUS_MINUTES = 25;
export const POMO_BREAK_MINUTES = 5;

let gMode: PomoMode = "focus";
let gTotalSeconds = POMO_FOCUS_MINUTES * 60;
let gRemainingSeconds = gTotalSeconds;
let gRunning = false;
let gIslandEngaged = false;
let gFocusBlockId = "";
let gFocusLabel = "";
let gEndAtMs = 0;
let gTimer: ReturnType<typeof setInterval> | null = null;
let gTodayDocId = "";
let gCompletedToday = 0;
let gMinutesToday = 0;
let gSessionsToday: PomodoroSessionLog[] = [];
let gLoadedDateKey = "";

const listeners = new Set<(snap: PomoSnapshot) => void>();

function currentDayKey(): string {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function formatPomodoroClock(seconds: number): string {
    const safe = Math.max(0, Math.floor(seconds));
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function getPomodoroSnapshot(): PomoSnapshot {
    return {
        mode: gMode,
        totalSeconds: gTotalSeconds,
        remainingSeconds: gRemainingSeconds,
        running: gRunning,
        islandVisible: gRunning || gIslandEngaged,
        focusBlockId: gFocusBlockId,
        focusLabel: gFocusLabel,
        completedToday: gCompletedToday,
        minutesToday: gMinutesToday
    };
}

function broadcast(): void {
    const snap = getPomodoroSnapshot();
    for (const fn of listeners) fn(snap);
}

export function subscribePomodoro(fn: (snap: PomoSnapshot) => void): () => void {
    listeners.add(fn);
    fn(getPomodoroSnapshot());
    return () => {
        listeners.delete(fn);
    };
}

function clearGlobalTimer(): void {
    if (gTimer) {
        clearInterval(gTimer);
        gTimer = null;
    }
}

/** 轻柔双音/单音合成提示音（零外部音频依赖，Web Audio 不可用时静默跳过） */
function playPomodoroChime(kind: "focus-done" | "break-done"): void {
    if (typeof window === "undefined" || typeof window.AudioContext !== "function") return;
    try {
        const ctx = new window.AudioContext();
        const now = ctx.currentTime;
        const notes = kind === "focus-done"
            ? [{ freq: 523.25, delay: 0, dur: 0.48, gain: 0.075 }, { freq: 659.25, delay: 0.14, dur: 0.62, gain: 0.08 }]
            : [{ freq: 587.33, delay: 0, dur: 0.5, gain: 0.07 }];

        for (const n of notes) {
            const osc = ctx.createOscillator();
            const amp = ctx.createGain();
            osc.type = "sine";
            osc.frequency.setValueAtTime(n.freq, now + n.delay);
            amp.gain.setValueAtTime(0.0001, now + n.delay);
            amp.gain.linearRampToValueAtTime(n.gain, now + n.delay + 0.02);
            amp.gain.exponentialRampToValueAtTime(0.0001, now + n.delay + n.dur);
            osc.connect(amp);
            amp.connect(ctx.destination);
            osc.start(now + n.delay);
            osc.stop(now + n.delay + n.dur + 0.02);
        }
        setTimeout(() => { void ctx.close(); }, 1200);
    } catch {
        // AudioContext blocked or unavailable
    }
}

export async function loadPomodoroDailyIfNeeded(): Promise<void> {
    const key = currentDayKey();
    if (gLoadedDateKey === key) return;
    const rec = await fetchTodayPomodoroRecord();
    gTodayDocId = rec.docId;
    gCompletedToday = rec.count;
    gMinutesToday = rec.minutes;
    gSessionsToday = rec.sessions;
    gLoadedDateKey = key;
    broadcast();
}

async function persistDailyRecord(
    nextCount: number,
    nextMinutes: number,
    nextSessions: readonly PomodoroSessionLog[]
): Promise<void> {
    const docId = await ensureTodayDailyNoteId(gTodayDocId || undefined);
    if (!docId) {
        showMessage(ht("无法定位或创建今日日记，本次番茄记录未保存", "Failed to locate today's daily note"), 3000, "error");
        return;
    }
    gTodayDocId = docId;
    const ok = await saveDailyPomodoroRecord(docId, nextCount, nextMinutes, nextSessions);
    if (!ok) {
        showMessage(ht("写入今日日记番茄属性失败", "Failed to save Pomodoro record to daily note"), 2800, "error");
    } else {
        notifyHomeDataChanged("pomodoro");
    }
}

export function switchPomodoroMode(next: PomoMode, keepIsland = false): void {
    clearGlobalTimer();
    gRunning = false;
    gMode = next;
    gTotalSeconds = (gMode === "focus" ? POMO_FOCUS_MINUTES : POMO_BREAK_MINUTES) * 60;
    gRemainingSeconds = gTotalSeconds;
    gIslandEngaged = keepIsland;
    broadcast();
}

function finishGlobalSession(): void {
    clearGlobalTimer();
    gRunning = false;
    gRemainingSeconds = 0;
    if (gMode === "focus") {
        const now = new Date();
        const at = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
        const key = currentDayKey();
        if (gLoadedDateKey !== key) {
            gCompletedToday = 0;
            gMinutesToday = 0;
            gSessionsToday = [];
            gLoadedDateKey = key;
        }
        gCompletedToday += 1;
        gMinutesToday += POMO_FOCUS_MINUTES;
        gSessionsToday = [
            ...gSessionsToday,
            {
                at,
                minutes: POMO_FOCUS_MINUTES,
                ...(gFocusBlockId ? { blockId: gFocusBlockId } : {}),
                ...(gFocusLabel ? { label: gFocusLabel } : {})
            }
        ];
        void persistDailyRecord(gCompletedToday, gMinutesToday, gSessionsToday);
        playPomodoroChime("focus-done");
        showMessage(
            ht(
                `🍅 专注完成！今日已完成 ${gCompletedToday} 个番茄（${gMinutesToday} 分钟），休息 5 分钟吧`,
                `🍅 Focus complete! ${gCompletedToday} done today (${gMinutesToday}m) — take a 5m break`
            ),
            4200
        );
        // 保持灵动岛可见，方便在任意页面一键点击开始 5 分钟休息
        switchPomodoroMode("break", true);
    } else {
        playPomodoroChime("break-done");
        showMessage(ht("休息结束，准备开始下一轮专注", "Break over — ready for next focus session"), 3200);
        switchPomodoroMode("focus", false);
    }
}

export function togglePomodoroRun(): void {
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
    gIslandEngaged = true;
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

export function resetPomodoroTimer(): void {
    clearGlobalTimer();
    gRunning = false;
    gIslandEngaged = false;
    gFocusBlockId = "";
    gFocusLabel = "";
    gTotalSeconds = (gMode === "focus" ? POMO_FOCUS_MINUTES : POMO_BREAK_MINUTES) * 60;
    gRemainingSeconds = gTotalSeconds;
    broadcast();
}

/** 从具体任务块或速览卡片一键启动 25 分钟番茄专注（携带块 ID 与标题上下文） */
export function startPomodoroFocus(context?: PomoFocusContext): void {
    const cleanBlockId = (context?.blockId || "").trim();
    const cleanLabel = (context?.label || "").trim();
    gFocusBlockId = cleanBlockId;
    gFocusLabel = cleanLabel;
    if (gMode !== "focus") {
        clearGlobalTimer();
        gRunning = false;
        gMode = "focus";
        gTotalSeconds = POMO_FOCUS_MINUTES * 60;
        gRemainingSeconds = gTotalSeconds;
    }
    if (!gRunning) {
        togglePomodoroRun();
    } else {
        broadcast();
    }
}
