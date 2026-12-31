/**
 * home-timeplan.ts
 *
 * 「时间规划」双层原生持久化与按周隔离引擎：
 * 1. 按 ISO 周（如 2026-W53）分桶存储在思源插件同步文件 `index-timeplan.json`（与主页文档解耦，不随主页删改丢失）；
 * 2. 每周拥有独立的 5 组分类定义与思源文档/块绑定；切到新周时惰性继承最近一周模板，一旦修改或涂格即快照隔离，绝不污染历史周；
 * 3. 显式区分计划轨（plan）与执行轨（actual）：周视图专注排期写 plan，单日双轨视图分别独立涂改 plan / actual；
 * 4. 当日及已有 Daily Note 的日期同步归档精简语义快照到对应日记的原生属性 `custom-ix-timeplan`。
 */

import { fetchSyncPost } from "siyuan";
import { PersistGate } from "../command/store/persist-gate";
import { ensureTodayDailyNoteId } from "./home-habits";
import { ht, notifyHomeDataChanged } from "./home-ui";

export const TIMEPLAN_STORAGE_KEY = "index-timeplan.json";
export const TIMEPLAN_DAILY_ATTR = "custom-ix-timeplan";
export const TIMEPLAN_START_HOUR = 6;
export const TIMEPLAN_HOURS_COUNT = 18; // 06:00 -> 24:00
export const TIMEPLAN_SLOTS_PER_HOUR = 2; // 每小时 2 个半小时槽（最小涂色粒度 0.5h）
export const TIMEPLAN_SLOTS_COUNT = TIMEPLAN_HOURS_COUNT * TIMEPLAN_SLOTS_PER_HOUR; // 36 槽
export const TIMEPLAN_EMPTY_SLOTS = ".".repeat(TIMEPLAN_SLOTS_COUNT);

export type TimePlanCatCode = "d" | "r" | "m" | "b" | "i";
export type TimePlanBrushCode = TimePlanCatCode | ".";
export type TimePlanTrack = "plan" | "actual";

export interface TimePlanCategory {
    code: TimePlanCatCode;
    label: string;
    color: string;
    targetId?: string;
    targetTitle?: string;
}

export interface DayTimePlanRecord {
    plan: string;
    actual: string;
}

export interface WeekTimePlanBucket {
    weekKey: string;
    mondayKey: string;
    categories: TimePlanCategory[];
    days: Record<string, DayTimePlanRecord>;
}

export interface TimePlanStorage {
    version: 1;
    weeks: Record<string, WeekTimePlanBucket>;
}

export interface AdherenceStats {
    totalPlannedHours: number;
    elapsedPlannedHours: number;
    actualHours: number;
    completedHours: number;
    completionPct: number;
    matchedHours: number;
    changedHours: number;
    droppedHours: number;
    addedHours: number;
    adherencePct: number;
}

export function getDefaultCategories(): TimePlanCategory[] {
    return [
        { code: "d", label: ht("本职工作", "Core Work"), color: "#10B981" },
        { code: "r", label: ht("学习阅读", "Study & Read"), color: "#3B82F6" },
        { code: "m", label: ht("创作输出", "Create & Build"), color: "#F59E0B" },
        { code: "b", label: ht("家庭活动", "Family"), color: "#8B5CF6" },
        { code: "i", label: ht("运动健身", "Exercise"), color: "#EF4444" }
    ];
}

import { formatDateKey } from "./home-utils";

export { formatDateKey };

export function parseDateKey(key: string): Date {
    const [y, m, d] = key.split("-").map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
}

export function addDays(key: string, delta: number): string {
    const d = parseDateKey(key);
    d.setDate(d.getDate() + delta);
    return formatDateKey(d);
}

export function getMondayKey(dateKey: string): string {
    const d = parseDateKey(dateKey);
    const offset = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - offset);
    return formatDateKey(d);
}

/** 计算 ISO 8601 周标识（例如 2026-W53） */
export function getISOWeekKey(dateKey: string): string {
    const d = parseDateKey(dateKey);
    const dayNum = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - dayNum + 3); // 定位到本周四，决定归属年份
    const isoYear = d.getFullYear();
    const jan4 = new Date(isoYear, 0, 4);
    const jan4Day = (jan4.getDay() + 6) % 7;
    const week1Thursday = new Date(isoYear, 0, 4 - jan4Day + 3);
    const weekNo = 1 + Math.round((d.getTime() - week1Thursday.getTime()) / (7 * 86_400_000));
    return `${isoYear}-W${String(weekNo).padStart(2, "0")}`;
}

export function normalizeSlots(raw: string | undefined): string {
    if (!raw) return TIMEPLAN_EMPTY_SLOTS;
    const clean = raw.slice(0, TIMEPLAN_SLOTS_COUNT);
    return clean.length < TIMEPLAN_SLOTS_COUNT
        ? clean + ".".repeat(TIMEPLAN_SLOTS_COUNT - clean.length)
        : clean;
}

export function formatDurationHours(hours: number): string {
    return Number.isInteger(hours) ? `${hours}h` : `${hours.toFixed(1)}h`;
}

export function cloneCategories(list: readonly TimePlanCategory[]): TimePlanCategory[] {
    return list.map(c => ({ ...c }));
}

function sanitizeCategories(raw: unknown): TimePlanCategory[] {
    const defaults = getDefaultCategories();
    const byCode = new Map<string, TimePlanCategory>();
    if (Array.isArray(raw)) {
        for (const item of raw) {
            if (item && typeof item === "object" && typeof (item as any).code === "string") {
                byCode.set((item as any).code, item as TimePlanCategory);
            }
        }
    }
    return defaults.map((def) => {
        const saved = byCode.get(def.code);
        const targetId = typeof saved?.targetId === "string" && saved.targetId.trim() ? saved.targetId.trim() : "";
        return {
            code: def.code,
            label: typeof saved?.label === "string" && saved.label.trim() ? saved.label.trim() : def.label,
            color: typeof saved?.color === "string" && /^#[0-9a-fA-F]{6}$/.test(saved.color) ? saved.color : def.color,
            ...(targetId ? { targetId, targetTitle: (saved?.targetTitle || "").trim() || targetId } : {})
        };
    });
}

/**
 * 计算单日履约统计（严格排除尚未到达的未来时间槽）：
 * - 未来日期：尚未开始，已到点计划恒为 0；
 * - 过往日期：全天 36 槽参与统计；
 * - 当日：仅统计已结束的半小时槽（slotEnd <= nowMinutes）以及已提前记录执行的槽。
 */
export function computeDayAdherence(
    rec: DayTimePlanRecord,
    dateKey: string,
    todayKey: string,
    nowMinutes: number
): AdherenceStats {
    const p = normalizeSlots(rec.plan);
    const a = normalizeSlots(rec.actual);
    let totalPlannedSlots = 0;
    let elapsedPlannedSlots = 0;
    let actualSlots = 0;
    let matchedSlots = 0;
    let droppedSlots = 0;
    let addedSlots = 0;
    let changedSlots = 0;
    const plannedByCat: Record<string, number> = {};
    const actualByCat: Record<string, number> = {};

    const isFutureDay = dateKey > todayKey;
    const isPastDay = dateKey < todayKey;
    const startMin = TIMEPLAN_START_HOUR * 60;

    for (let i = 0; i < TIMEPLAN_SLOTS_COUNT; i++) {
        const pc = p[i];
        const ac = a[i];
        if (pc !== ".") {
            totalPlannedSlots += 1;
            plannedByCat[pc] = (plannedByCat[pc] || 0) + 1;
        }
        if (ac !== ".") {
            actualSlots += 1;
            actualByCat[ac] = (actualByCat[ac] || 0) + 1;
        }

        if (isFutureDay) continue;
        const slotEndMin = startMin + (i + 1) * 30;
        const slotCounts = isPastDay || slotEndMin <= nowMinutes || ac !== ".";
        if (!slotCounts) continue;

        if (pc !== ".") elapsedPlannedSlots += 1;
        if (pc !== "." && ac === pc) {
            matchedSlots += 1;
        } else if (pc !== "." && ac === ".") {
            droppedSlots += 1;
        } else if (pc === "." && ac !== ".") {
            addedSlots += 1;
        } else if (pc !== "." && ac !== "." && pc !== ac) {
            changedSlots += 1;
        }
    }

    let completedSlots = 0;
    for (const [code, plannedCnt] of Object.entries(plannedByCat)) {
        completedSlots += Math.min(actualByCat[code] || 0, plannedCnt);
    }

    const completionPct = totalPlannedSlots > 0
        ? Math.round((completedSlots / totalPlannedSlots) * 100)
        : 0;
    const adherencePct = elapsedPlannedSlots > 0
        ? Math.round((matchedSlots / elapsedPlannedSlots) * 100)
        : 0;

    return {
        totalPlannedHours: totalPlannedSlots * 0.5,
        elapsedPlannedHours: elapsedPlannedSlots * 0.5,
        actualHours: actualSlots * 0.5,
        completedHours: completedSlots * 0.5,
        completionPct,
        matchedHours: matchedSlots * 0.5,
        changedHours: changedSlots * 0.5,
        droppedHours: droppedSlots * 0.5,
        addedHours: addedSlots * 0.5,
        adherencePct
    };
}

class TimePlanStore {
    private gate = new PersistGate<TimePlanStorage>(TIMEPLAN_STORAGE_KEY, 180);
    private data: TimePlanStorage = { version: 1, weeks: {} };
    private loaded = false;
    private loadPromise: Promise<void> | null = null;
    private dailySyncTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; todayKey: string }>();

    public async init(): Promise<TimePlanStorage> {
        if (this.loaded) return this.data;
        if (!this.loadPromise) {
            this.loadPromise = this.loadInternal();
        }
        await this.loadPromise;
        return this.data;
    }

    private async loadInternal(): Promise<void> {
        const raw = await this.gate.load();
        if (raw && raw.version === 1 && raw.weeks && typeof raw.weeks === "object") {
            const weeks: Record<string, WeekTimePlanBucket> = {};
            for (const [wk, bucket] of Object.entries(raw.weeks)) {
                if (!bucket || typeof bucket !== "object") continue;
                const days: Record<string, DayTimePlanRecord> = {};
                if (bucket.days && typeof bucket.days === "object") {
                    for (const [dk, rec] of Object.entries(bucket.days)) {
                        if (!/^\d{4}-\d{2}-\d{2}$/.test(dk) || !rec) continue;
                        const plan = normalizeSlots(rec.plan);
                        const actual = normalizeSlots(rec.actual);
                        if (plan !== TIMEPLAN_EMPTY_SLOTS || actual !== TIMEPLAN_EMPTY_SLOTS) {
                            days[dk] = { plan, actual };
                        }
                    }
                }
                weeks[wk] = {
                    weekKey: wk,
                    mondayKey: typeof bucket.mondayKey === "string" ? bucket.mondayKey : wk,
                    categories: sanitizeCategories(bucket.categories),
                    days
                };
            }
            this.data = { version: 1, weeks };
        }
        this.loaded = true;
    }

    public getSnapshot(): TimePlanStorage {
        return this.data;
    }

    /** 读取指定周的有效分类：本周已有快照则直返，否则惰性继承最近历史周（不写盘） */
    public resolveWeekCategories(weekKey: string, mondayKey: string): TimePlanCategory[] {
        const existing = this.data.weeks[weekKey];
        if (existing) return existing.categories;

        const allBuckets = Object.values(this.data.weeks);
        const earlier = allBuckets
            .filter(b => b.mondayKey < mondayKey)
            .sort((a, b) => b.mondayKey.localeCompare(a.mondayKey));
        if (earlier.length > 0) {
            return cloneCategories(earlier[0].categories);
        }
        const latest = allBuckets.sort((a, b) => b.mondayKey.localeCompare(a.mondayKey));
        if (latest.length > 0) {
            return cloneCategories(latest[0].categories);
        }
        return getDefaultCategories();
    }

    public getDayRecord(dateKey: string): DayTimePlanRecord {
        const weekKey = getISOWeekKey(dateKey);
        const rec = this.data.weeks[weekKey]?.days[dateKey];
        return rec
            ? { plan: normalizeSlots(rec.plan), actual: normalizeSlots(rec.actual) }
            : { plan: TIMEPLAN_EMPTY_SLOTS, actual: TIMEPLAN_EMPTY_SLOTS };
    }

    private ensureWeekBucket(dateOrMondayKey: string): WeekTimePlanBucket {
        const mondayKey = getMondayKey(dateOrMondayKey);
        const weekKey = getISOWeekKey(mondayKey);
        let bucket = this.data.weeks[weekKey];
        if (!bucket) {
            bucket = {
                weekKey,
                mondayKey,
                categories: this.resolveWeekCategories(weekKey, mondayKey),
                days: {}
            };
            this.data.weeks[weekKey] = bucket;
        }
        return bucket;
    }

    /** 显式涂改指定日期某条轨道（plan 计划轨 / actual 执行轨）的半小时槽（0..35，对应 06:00–24:00） */
    public setSlot(
        dateKey: string,
        slotIdx: number,
        track: TimePlanTrack,
        code: TimePlanBrushCode,
        todayKey: string
    ): boolean {
        if (slotIdx < 0 || slotIdx >= TIMEPLAN_SLOTS_COUNT) return false;
        const bucket = this.ensureWeekBucket(dateKey);
        const prev = bucket.days[dateKey] ?? { plan: TIMEPLAN_EMPTY_SLOTS, actual: TIMEPLAN_EMPTY_SLOTS };

        const nextPlan = track === "plan"
            ? prev.plan.slice(0, slotIdx) + code + prev.plan.slice(slotIdx + 1)
            : prev.plan;
        const nextActual = track === "actual"
            ? prev.actual.slice(0, slotIdx) + code + prev.actual.slice(slotIdx + 1)
            : prev.actual;

        if (nextActual === prev.actual && nextPlan === prev.plan) return false;

        if (nextActual === TIMEPLAN_EMPTY_SLOTS && nextPlan === TIMEPLAN_EMPTY_SLOTS) {
            delete bucket.days[dateKey];
        } else {
            bucket.days[dateKey] = { plan: nextPlan, actual: nextActual };
        }
        this.schedulePersist(dateKey, todayKey);
        return true;
    }

    /** 更新指定周的专属 5 组分类定义与思源文档绑定，不影响其他周 */
    public setWeekCategories(mondayKey: string, categories: TimePlanCategory[], todayKey: string): void {
        const bucket = this.ensureWeekBucket(mondayKey);
        bucket.categories = sanitizeCategories(categories);
        this.gate.scheduleSave(() => this.data);
        if (getISOWeekKey(todayKey) === bucket.weekKey && bucket.days[todayKey]) {
            this.scheduleDailyNoteArchive(todayKey, todayKey);
        }
        notifyHomeDataChanged("timeplan");
    }

    private schedulePersist(dateKey: string, todayKey: string): void {
        this.gate.scheduleSave(() => this.data);
        if (dateKey <= todayKey) {
            this.scheduleDailyNoteArchive(dateKey, todayKey);
        }
        notifyHomeDataChanged("timeplan");
    }

    /** 立即刷盘所有待写入的周排期与 Daily Note 归档（插件卸载/主页销毁时调用） */
    public flush(): void {
        if (this.gate.hasPending()) {
            void this.gate.flush();
        }
        for (const [dateKey, entry] of this.dailySyncTimers) {
            clearTimeout(entry.timer);
            void this.archiveDayToDailyNote(dateKey, entry.todayKey);
        }
        this.dailySyncTimers.clear();
    }

    /** 防抖归档当日语义快照到对应 Daily Note 原生属性 `custom-ix-timeplan` */
    private scheduleDailyNoteArchive(dateKey: string, todayKey: string): void {
        const prev = this.dailySyncTimers.get(dateKey);
        if (prev) clearTimeout(prev.timer);
        const timer = setTimeout(() => {
            this.dailySyncTimers.delete(dateKey);
            void this.archiveDayToDailyNote(dateKey, todayKey);
        }, 450);
        this.dailySyncTimers.set(dateKey, { timer, todayKey });
    }

    private async archiveDayToDailyNote(dateKey: string, todayKey: string): Promise<void> {
        const weekKey = getISOWeekKey(dateKey);
        const bucket = this.data.weeks[weekKey];
        const rec = bucket?.days[dateKey];
        const stamp = dateKey.replace(/-/g, "");

        let docId = "";
        if (dateKey === todayKey) {
            docId = (await ensureTodayDailyNoteId()) || "";
        } else {
            const sqlRes = await fetchSyncPost("/api/query/sql", {
                stmt: `SELECT block_id FROM attributes WHERE name = 'custom-dailynote-${stamp}' LIMIT 1`
            });
            docId = sqlRes?.code === 0 && Array.isArray(sqlRes?.data) && sqlRes.data[0]?.block_id
                ? String(sqlRes.data[0].block_id)
                : "";
        }
        if (!docId) return;

        if (!rec || (rec.plan === TIMEPLAN_EMPTY_SLOTS && rec.actual === TIMEPLAN_EMPTY_SLOTS)) {
            const clearRes = await fetchSyncPost("/api/attr/setBlockAttrs", {
                id: docId,
                attrs: { [TIMEPLAN_DAILY_ATTR]: "" }
            });
            if (clearRes?.code === 0) notifyHomeDataChanged("timeplan");
            return;
        }

        const usedCodes = new Set<string>();
        for (const ch of rec.plan + rec.actual) {
            if (ch !== ".") usedCodes.add(ch);
        }
        const labels: Record<string, string> = {};
        for (const cat of bucket.categories) {
            if (usedCodes.has(cat.code)) labels[cat.code] = cat.label;
        }

        const writeRes = await fetchSyncPost("/api/attr/setBlockAttrs", {
            id: docId,
            attrs: {
                [TIMEPLAN_DAILY_ATTR]: JSON.stringify({
                    week: weekKey,
                    plan: rec.plan,
                    actual: rec.actual,
                    labels
                })
            }
        });
        if (writeRes?.code === 0) notifyHomeDataChanged("timeplan");
    }
}

export const timePlanStore = new TimePlanStore();
