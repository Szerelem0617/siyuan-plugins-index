/**
 * home-habits.ts
 *
 * 日记自定义属性驱动的习惯打卡读写层（SQL-First）：
 * - 习惯定义（id/label/icon/target）由组件配置保存；
 * - 每日打卡记录以 JSON 挂在当日 Daily Note 文档的 `custom-ix-habits` 属性上；
 * - 历史记录、7 天点阵与连续天数（streak）均由思源 `attributes` 表实时聚合计算。
 */

import { fetchSyncPost } from "siyuan";
import { fetchOpenNotebooks } from "./home-queries";
import { getLiveHomeGlobalSettings } from "./home-ui";
import { formatDayStamp } from "./home-utils";

export { formatDayStamp };

export const HABIT_ATTR_NAME = "custom-ix-habits";
export const POMODORO_ATTR_NAME = "custom-ix-pomodoro";

export interface PomodoroSessionLog {
    at: string;
    minutes: number;
    blockId?: string;
    label?: string;
}

export interface DailyPomodoroRecord {
    docId: string;
    count: number;
    minutes: number;
    sessions: PomodoroSessionLog[];
}

export interface HabitDefinition {
    id: string;
    label: string;
    icon: string;
    target: number; // 1 = 单次勾选，>1 = 每日计次目标
    createdAt?: string; // YYYYMMDD，用于从创建日起计算养成强度与达标率
}

export interface DailyHabitRecord {
    dayKey: string; // YYYYMMDD
    docId: string;
    counts: Record<string, number>;
}

export function getOffsetDayStamp(offsetDays: number, base = new Date()): string {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offsetDays);
    return formatDayStamp(d);
}

function parseHabitsJson(raw: string): Record<string, number> {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return {};
        const out: Record<string, number> = {};
        for (const [k, v] of Object.entries(parsed)) {
            const n = Number(v);
            if (Number.isFinite(n) && n > 0) out[k] = Math.floor(n);
        }
        return out;
    } catch {
        return {};
    }
}

/**
 * 查询最近 `lookbackDays` 天（默认 90 天）内所有 Daily Note 及其 `custom-ix-habits` 属性。
 */
export async function fetchHabitHistory(lookbackDays = 90): Promise<Map<string, DailyHabitRecord>> {
    const today = new Date();
    const startKey = getOffsetDayStamp(-(lookbackDays - 1), today);
    const endKey = formatDayStamp(today);

    const stmt = `
        SELECT d.block_id AS doc_id,
               substr(d.name, 18, 8) AS day_key,
               COALESCE(h.value, '') AS habits_json
        FROM attributes d
        LEFT JOIN attributes h
          ON h.block_id = d.block_id AND h.name = '${HABIT_ATTR_NAME}'
        WHERE d.name >= 'custom-dailynote-${startKey}'
          AND d.name <= 'custom-dailynote-${endKey}'
        ORDER BY day_key DESC
    `;

    const res = await fetchSyncPost("/api/query/sql", { stmt });
    const rows: Array<{ doc_id?: string; day_key?: string; habits_json?: string }> =
        res?.code === 0 && Array.isArray(res?.data) ? res.data : [];

    const map = new Map<string, DailyHabitRecord>();
    for (const row of rows) {
        const dayKey = String(row.day_key || "");
        const docId = String(row.doc_id || "");
        if (!/^\d{8}$/.test(dayKey) || !docId) continue;

        const counts = parseHabitsJson(String(row.habits_json || ""));
        const existing = map.get(dayKey);
        if (!existing) {
            map.set(dayKey, { dayKey, docId, counts });
        } else {
            // 同一天若多本笔记本均有日记，合并计次并优先定位已有习惯记录的日记
            if (Object.keys(counts).length > 0 && Object.keys(existing.counts).length === 0) {
                existing.docId = docId;
            }
            for (const [k, v] of Object.entries(counts)) {
                existing.counts[k] = Math.max(existing.counts[k] || 0, v);
            }
        }
    }
    return map;
}

/**
 * 确保当日 Daily Note 存在，并返回其文档 ID（优先复用已有今日日记）。
 */
export async function ensureTodayDailyNoteId(existingTodayDocId?: string): Promise<string | null> {
    if (existingTodayDocId) return existingTodayDocId;

    const todayStamp = formatDayStamp(new Date());
    const sqlRes = await fetchSyncPost("/api/query/sql", {
        stmt: `SELECT block_id FROM attributes WHERE name = 'custom-dailynote-${todayStamp}' LIMIT 1`
    });
    const foundId = sqlRes?.code === 0 && Array.isArray(sqlRes?.data) && sqlRes.data[0]?.block_id
        ? String(sqlRes.data[0].block_id)
        : "";
    if (foundId) return foundId;

    const notebooks = await fetchOpenNotebooks();
    if (notebooks.length === 0) return null;
    const preferredNbId = getLiveHomeGlobalSettings().dailyNotebookId;
    const targetNb = (preferredNbId && notebooks.find(n => n.id === preferredNbId)) || notebooks[0];
    const dailyRes = await fetchSyncPost("/api/filetree/createDailyNote", {
        notebook: targetNb.id
    });
    if (dailyRes?.code !== 0 || !dailyRes?.data?.id) return null;
    return String(dailyRes.data.id);
}

/**
 * 将当日打卡映射写回目标日记文档的 `custom-ix-habits` 属性。
 */
export async function saveDailyHabitCounts(
    docId: string,
    counts: Record<string, number>
): Promise<boolean> {
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(counts)) {
        if (Number.isFinite(v) && v > 0) clean[k] = Math.floor(v);
    }
    const serialized = Object.keys(clean).length > 0 ? JSON.stringify(clean) : "";
    const res = await fetchSyncPost("/api/attr/setBlockAttrs", {
        id: docId,
        attrs: { [HABIT_ATTR_NAME]: serialized }
    });
    return res?.code === 0;
}

/** 计算某个习惯截至今日的真实连续打卡天数（今日未达标时从昨日起算） */
export function computeHabitStreak(
    habit: HabitDefinition,
    history: Map<string, DailyHabitRecord>,
    now = new Date()
): number {
    const todayKey = formatDayStamp(now);
    const todayDone = (history.get(todayKey)?.counts[habit.id] || 0) >= habit.target;
    let streak = 0;
    let offset = todayDone ? 0 : -1;

    for (let i = 0; i < 90; i++) {
        const key = getOffsetDayStamp(offset - i, now);
        const count = history.get(key)?.counts[habit.id] || 0;
        if (count >= habit.target) {
            streak++;
        } else {
            break;
        }
    }
    return streak;
}

/** 读取当日 Daily Note 上的 `custom-ix-pomodoro` 原生属性 */
export async function fetchTodayPomodoroRecord(): Promise<DailyPomodoroRecord> {
    const todayStamp = formatDayStamp(new Date());
    const stmt = `
        SELECT d.block_id AS doc_id,
               COALESCE(p.value, '') AS pomo_json
        FROM attributes d
        LEFT JOIN attributes p
          ON p.block_id = d.block_id AND p.name = '${POMODORO_ATTR_NAME}'
        WHERE d.name = 'custom-dailynote-${todayStamp}'
        LIMIT 4
    `;
    const res = await fetchSyncPost("/api/query/sql", { stmt });
    const rows: Array<{ doc_id?: string; pomo_json?: string }> =
        res?.code === 0 && Array.isArray(res?.data) ? res.data : [];

    let docId = "";
    let count = 0;
    let minutes = 0;
    let sessions: PomodoroSessionLog[] = [];
    for (const row of rows) {
        const id = String(row.doc_id || "");
        if (!id) continue;
        if (!docId) docId = id;
        const raw = String(row.pomo_json || "").trim();
        if (!raw) continue;
        try {
            const parsed = JSON.parse(raw) as { count?: unknown; minutes?: unknown; sessions?: unknown };
            const c = Number(parsed?.count);
            const m = Number(parsed?.minutes);
            if (Number.isFinite(c) && c > count) {
                count = Math.floor(c);
                minutes = Number.isFinite(m) && m > 0 ? Math.floor(m) : 0;
                sessions = Array.isArray(parsed?.sessions)
                    ? parsed.sessions
                        .filter((s): s is PomodoroSessionLog => Boolean(s && typeof s === "object" && typeof (s as PomodoroSessionLog).at === "string"))
                        .map(s => ({
                            at: String(s.at),
                            minutes: Math.max(1, Math.floor(Number(s.minutes) || 25)),
                            ...(typeof s.blockId === "string" && s.blockId.trim() ? { blockId: s.blockId.trim() } : {}),
                            ...(typeof s.label === "string" && s.label.trim() ? { label: s.label.trim() } : {})
                        }))
                    : [];
                docId = id;
            }
        } catch {
            // ignore malformed JSON
        }
    }
    return { docId, count, minutes, sessions };
}

/** 将当日番茄专注累计与单次上下文记录（含 blockId / label）写回目标 Daily Note 的 `custom-ix-pomodoro` 属性 */
export async function saveDailyPomodoroRecord(
    docId: string,
    count: number,
    minutes: number,
    sessions: readonly PomodoroSessionLog[] = []
): Promise<boolean> {
    const cleanCount = Math.max(0, Math.floor(count));
    const cleanMinutes = Math.max(0, Math.floor(minutes));
    const payload = {
        count: cleanCount,
        minutes: cleanMinutes,
        ...(sessions.length > 0 ? { sessions } : {})
    };
    const serialized = cleanCount > 0 ? JSON.stringify(payload) : "";
    const res = await fetchSyncPost("/api/attr/setBlockAttrs", {
        id: docId,
        attrs: { [POMODORO_ATTR_NAME]: serialized }
    });
    return res?.code === 0;
}
