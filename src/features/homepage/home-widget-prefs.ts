/**
 * home-widget-prefs.ts
 *
 * 主页用户级长期组件配置（同步私有存储 `index-home-prefs.json`，与单张 Deck 卡片彻底解耦）：
 * - 习惯养成列表定义（`habits`）
 * - 时光进度周期开关、人生进度参数与自定义里程碑节点（`timeProgress`）
 *
 * 删除/关闭/重排任意 Deck 卡片或页签均不会丢失这些配置，并随思源原生同步跨设备生效。
 */

import { PersistGate } from "../command/store/persist-gate";
import type { HabitDefinition } from "./home-habits";

export const HOME_WIDGET_PREFS_STORAGE = "index-home-prefs.json";

export type ExcerptStyleKind =
    | "mark"
    | "u"
    | "text"
    | "inline-memo"
    | "code"
    | "kbd"
    | "block-color"
    | "quote";

export const EXCERPT_STYLE_ORDER: readonly ExcerptStyleKind[] = [
    "mark",
    "u",
    "text",
    "inline-memo",
    "code",
    "kbd",
    "block-color",
    "quote"
];

const EXCERPT_STYLE_SET = new Set<string>(EXCERPT_STYLE_ORDER);

export interface ExcerptsPrefs {
    styles: ExcerptStyleKind[];
}

export type OverviewMetricId =
    | "habits"
    | "todos"
    | "timeplan"
    | "pomodoro"
    | "flashcards"
    | "docs";

export const OVERVIEW_METRIC_ORDER: readonly OverviewMetricId[] = [
    "habits",
    "todos",
    "timeplan",
    "pomodoro",
    "flashcards",
    "docs"
];

const OVERVIEW_METRIC_SET = new Set<string>(OVERVIEW_METRIC_ORDER);

export interface OverviewPrefs {
    metrics: OverviewMetricId[];
}

export interface TimeMilestoneItem {
    id: string;
    title: string;
    startDate: string;
    targetDate: string;
    icon?: string;
}

export interface TimeProgressPrefs {
    showDay: boolean;
    showWeek: boolean;
    showMonth: boolean;
    showYear: boolean;
    showLife: boolean;
    birthYear: number;
    lifeExpectancy: number;
    milestones: TimeMilestoneItem[];
}

export interface HomeWidgetPrefsStorage {
    version: 1;
    habits: HabitDefinition[];
    timeProgress: TimeProgressPrefs;
    excerpts: ExcerptsPrefs;
    overview: OverviewPrefs;
}

const DEFAULT_HABITS: readonly HabitDefinition[] = [
    { id: "hb-water", label: "喝水", icon: "💧", target: 8 },
    { id: "hb-read", label: "阅读", icon: "📖", target: 1 },
    { id: "hb-move", label: "运动", icon: "🏃", target: 1 }
];

const DEFAULT_TIME_PROGRESS: TimeProgressPrefs = {
    showDay: true,
    showWeek: true,
    showMonth: true,
    showYear: true,
    showLife: false,
    birthYear: 1998,
    lifeExpectancy: 85,
    milestones: []
};

function cloneDefaultHabits(): HabitDefinition[] {
    return DEFAULT_HABITS.map(h => ({ ...h }));
}

function cloneDefaultTimeProgress(): TimeProgressPrefs {
    return { ...DEFAULT_TIME_PROGRESS, milestones: [] };
}

function cloneDefaultExcerpts(): ExcerptsPrefs {
    return { styles: ["mark"] };
}

function cloneDefaultOverview(): OverviewPrefs {
    return { metrics: ["habits", "todos", "timeplan", "flashcards"] };
}

function sanitizeOverview(raw?: unknown): OverviewPrefs {
    if (!raw || typeof raw !== "object") return cloneDefaultOverview();
    const list = (raw as Partial<OverviewPrefs>).metrics;
    if (!Array.isArray(list)) return cloneDefaultOverview();
    const picked = new Set<OverviewMetricId>();
    for (const item of list) {
        if (typeof item === "string" && OVERVIEW_METRIC_SET.has(item)) {
            picked.add(item as OverviewMetricId);
        }
    }
    const ordered = OVERVIEW_METRIC_ORDER.filter(k => picked.has(k));
    return ordered.length > 0 ? { metrics: ordered } : cloneDefaultOverview();
}

function sanitizeExcerpts(raw?: unknown): ExcerptsPrefs {
    if (!raw || typeof raw !== "object") return cloneDefaultExcerpts();
    const list = (raw as Partial<ExcerptsPrefs>).styles;
    if (!Array.isArray(list)) return cloneDefaultExcerpts();
    const picked = new Set<ExcerptStyleKind>();
    for (const item of list) {
        if (typeof item === "string" && EXCERPT_STYLE_SET.has(item)) {
            picked.add(item as ExcerptStyleKind);
        }
    }
    const ordered = EXCERPT_STYLE_ORDER.filter(k => picked.has(k));
    return ordered.length > 0 ? { styles: ordered } : cloneDefaultExcerpts();
}

function sanitizeHabits(raw?: unknown): HabitDefinition[] {
    if (!Array.isArray(raw)) return cloneDefaultHabits();
    return raw
        .filter((h): h is HabitDefinition => Boolean(h && typeof h === "object" && (h as HabitDefinition).id && (h as HabitDefinition).label))
        .map(h => ({
            id: String(h.id),
            label: String(h.label),
            icon: String(h.icon || "💧"),
            target: Math.max(1, Math.min(99, Number(h.target) || 1)),
            ...(typeof h.createdAt === "string" && /^\d{8}$/.test(h.createdAt) ? { createdAt: h.createdAt } : {})
        }));
}

function sanitizeTimeProgress(raw?: unknown): TimeProgressPrefs {
    if (!raw || typeof raw !== "object") return cloneDefaultTimeProgress();
    const r = raw as Partial<TimeProgressPrefs>;
    const birthYear = typeof r.birthYear === "number" && r.birthYear >= 1920 && r.birthYear <= 2030
        ? Math.floor(r.birthYear)
        : DEFAULT_TIME_PROGRESS.birthYear;
    const lifeExpectancy = typeof r.lifeExpectancy === "number" && r.lifeExpectancy >= 40 && r.lifeExpectancy <= 120
        ? Math.floor(r.lifeExpectancy)
        : DEFAULT_TIME_PROGRESS.lifeExpectancy;
    const milestones: TimeMilestoneItem[] = Array.isArray(r.milestones)
        ? r.milestones
            .filter((m): m is TimeMilestoneItem => Boolean(m && typeof m === "object" && m.id && m.title && m.targetDate))
            .map(m => ({
                id: String(m.id),
                title: String(m.title),
                startDate: String(m.startDate || m.targetDate),
                targetDate: String(m.targetDate),
                ...(m.icon ? { icon: String(m.icon) } : {})
            }))
        : [];
    const showDay = typeof r.showDay === "boolean" ? r.showDay : true;
    const showWeek = typeof r.showWeek === "boolean" ? r.showWeek : true;
    const showMonth = typeof r.showMonth === "boolean" ? r.showMonth : true;
    const showYear = typeof r.showYear === "boolean" ? r.showYear : true;
    const showLife = typeof r.showLife === "boolean" ? r.showLife : false;

    return {
        showDay: showDay || showWeek || showMonth || showYear || showLife ? showDay : true,
        showWeek,
        showMonth,
        showYear,
        showLife,
        birthYear,
        lifeExpectancy,
        milestones
    };
}

class HomeWidgetPrefsStore {
    private gate = new PersistGate<HomeWidgetPrefsStorage>(HOME_WIDGET_PREFS_STORAGE, 180);
    private data: HomeWidgetPrefsStorage = {
        version: 1,
        habits: cloneDefaultHabits(),
        timeProgress: cloneDefaultTimeProgress(),
        excerpts: cloneDefaultExcerpts(),
        overview: cloneDefaultOverview()
    };
    private loaded = false;
    private loadPromise: Promise<void> | null = null;
    private listeners = new Set<() => void>();

    public async init(): Promise<HomeWidgetPrefsStorage> {
        if (this.loaded) return this.data;
        if (!this.loadPromise) {
            this.loadPromise = this.loadInternal();
        }
        await this.loadPromise;
        return this.data;
    }

    private async loadInternal(): Promise<void> {
        const raw = await this.gate.load();
        if (raw && raw.version === 1) {
            this.data = {
                version: 1,
                habits: sanitizeHabits(raw.habits),
                timeProgress: sanitizeTimeProgress(raw.timeProgress),
                excerpts: sanitizeExcerpts(raw.excerpts),
                overview: sanitizeOverview(raw.overview)
            };
        }
        this.loaded = true;
        this.notify();
    }

    public subscribe(fn: () => void): () => void {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    private notify(): void {
        for (const fn of this.listeners) fn();
    }

    public getHabits(): HabitDefinition[] {
        return this.data.habits.map(h => ({ ...h }));
    }

    public setHabits(next: HabitDefinition[]): void {
        this.data = {
            ...this.data,
            habits: sanitizeHabits(next)
        };
        this.gate.scheduleSave(() => this.data);
        this.notify();
    }

    public getTimeProgress(): TimeProgressPrefs {
        return {
            ...this.data.timeProgress,
            milestones: this.data.timeProgress.milestones.map(m => ({ ...m }))
        };
    }

    public setTimeProgress(next: TimeProgressPrefs): void {
        this.data = {
            ...this.data,
            timeProgress: sanitizeTimeProgress(next)
        };
        this.gate.scheduleSave(() => this.data);
        this.notify();
    }

    public getExcerpts(): ExcerptsPrefs {
        return { styles: [...this.data.excerpts.styles] };
    }

    public setExcerpts(next: ExcerptsPrefs): void {
        this.data = {
            ...this.data,
            excerpts: sanitizeExcerpts(next)
        };
        this.gate.scheduleSave(() => this.data);
        this.notify();
    }

    public getOverview(): OverviewPrefs {
        return { metrics: [...this.data.overview.metrics] };
    }

    public setOverview(next: OverviewPrefs): void {
        this.data = {
            ...this.data,
            overview: sanitizeOverview(next)
        };
        this.gate.scheduleSave(() => this.data);
        this.notify();
    }

    public flush(): void {
        if (this.gate.hasPending()) {
            void this.gate.flush();
        }
    }
}

export const homeWidgetPrefsStore = new HomeWidgetPrefsStore();
