/**
 * deck/deck-types.ts
 * 主页四大可分可合 Bento Deck 的统一类型、身份准入矩阵、配置解析与跨卡片拖拽协议：
 * - 四大 Deck：快速跳转 (quick-jump) / 今日焦点 (today-focus) / 可视看板 (visual-board) / 知识回顾 (knowledge-review)
 * - 严格按身份准入：跨界页签可出现在多个符合其身份的 Deck 中，支持同 Deck 拆合与兼容 Deck 间自由互拖（并随页签搬运私有配置）。
 */

import { isDevInitSysEnabled } from "../../command/registration";
import type { HabitDefinition } from "../home-habits";
import { parseSiYuanTimestamp } from "../home-queries";

export type DeckId =
    | "quick-jump"
    | "today-focus"
    | "visual-board"
    | "knowledge-review";

export type DeckTabKind =
    | "recent"
    | "bookmarks"
    | "tags"
    | "bookmark"
    | "tag"
    | "supertag"
    | "spaces"
    | "today-todos"
    | "todos"
    | "habits"
    | "today-overview"
    | "heatmap"
    | "time-progress"
    | "milestones"
    | "flashcards"
    | "random"
    | "onthisday";

export interface DeckTabItem {
    id: string;
    kind: DeckTabKind;
    label: string;
    value?: string;
}

export interface HeatmapTabConfig {
    range?: "half" | "year";
}

export interface HabitsTabConfig {
    habits?: HabitDefinition[];
}

export interface TimeProgressTabConfig {
    showDay?: boolean;
    showWeek?: boolean;
    showMonth?: boolean;
    showYear?: boolean;
    showLife?: boolean;
    birthYear?: number;
    lifeExpectancy?: number;
}

export interface CountdownMilestone {
    id: string;
    title: string;
    date: string;
    icon?: string;
}

export interface MilestonesTabConfig {
    items?: CountdownMilestone[];
}

export interface DeckTabSettings {
    heatmap?: HeatmapTabConfig;
    habits?: HabitsTabConfig;
    "time-progress"?: TimeProgressTabConfig;
    milestones?: MilestonesTabConfig;
}

export interface DeckPersistedConfig {
    tabs?: Array<DeckTabItem | string>;
    activeTabId?: string;
    limit?: number;
    tabSettings?: DeckTabSettings;
}

export interface BuiltinTabMeta {
    tab: DeckTabItem;
    nameEn: string;
    desc: string;
    descEn: string;
    devOnly?: boolean;
}

export interface DeckDefinition {
    id: DeckId;
    name: string;
    nameEn: string;
    desc: string;
    descEn: string;
    defaultTabs: readonly DeckTabItem[];
    allowedKinds: ReadonlySet<DeckTabKind>;
    builtinOptions: readonly DeckTabKind[];
    supportsDynamicTabs: boolean;
}

export interface ActiveDeckTabDrag {
    sourceBlockId: string;
    sourceDeckId: DeckId;
    tab: DeckTabItem;
    tabSetting?: unknown;
    spawnOnly?: boolean;
    droppedInTarget: boolean;
    removeTabFromSource: () => Promise<void>;
}

export const BUILTIN_TABS: Record<Exclude<DeckTabKind, "bookmark" | "tag" | "supertag">, BuiltinTabMeta> = {
    recent: {
        tab: { id: "recent", kind: "recent", label: "最近编辑" },
        nameEn: "Recent",
        desc: "按更新时间排序的常用文档",
        descEn: "Recently updated documents"
    },
    "today-todos": {
        tab: { id: "today-todos", kind: "today-todos", label: "今日任务" },
        nameEn: "Today Tasks",
        desc: "今日日记与今日新建待办分开聚合",
        descEn: "Daily note & newly created today tasks"
    },
    todos: {
        tab: { id: "todos", kind: "todos", label: "未完成待办" },
        nameEn: "All Todos",
        desc: "聚合全库未勾选任务列表",
        descEn: "Unchecked tasks across workspace"
    },
    bookmarks: {
        tab: { id: "bookmarks", kind: "bookmarks", label: "书签" },
        nameEn: "Bookmarks",
        desc: "两步钻取 · 支持拖拽拆分为独立页签",
        descEn: "Drill-down bookmarks · drag to split"
    },
    tags: {
        tab: { id: "tags", kind: "tags", label: "标签" },
        nameEn: "Tags",
        desc: "两步钻取 · 支持拖拽拆分为独立页签",
        descEn: "Drill-down tags · drag to split"
    },
    spaces: {
        tab: { id: "spaces", kind: "spaces", label: "核心空间" },
        nameEn: "Spaces",
        desc: "聚合 #root 超级标签核心文档",
        descEn: "Aggregate #root supertag spaces",
        devOnly: true
    },
    habits: {
        tab: { id: "habits", kind: "habits", label: "每日打卡" },
        nameEn: "Daily Habits",
        desc: "写入今日日记属性，支持计次与连续统计",
        descEn: "Daily check-ins with SQL streak stats"
    },
    "today-overview": {
        tab: { id: "today-overview", kind: "today-overview", label: "今日速览" },
        nameEn: "Today Overview",
        desc: "今日更新、未完待办、待复习闪卡与本周节律一屏速览",
        descEn: "Today's edits, open todos, due cards & weekly rhythm"
    },
    heatmap: {
        tab: { id: "heatmap", kind: "heatmap", label: "创作热力图" },
        nameEn: "Heatmap",
        desc: "半年/全年块更新活跃网格与连续天数",
        descEn: "Half-year / annual block edit grid"
    },
    "time-progress": {
        tab: { id: "time-progress", kind: "time-progress", label: "时光进度" },
        nameEn: "Time Progress",
        desc: "今日、本周、本月、今年与人生进度条",
        descEn: "Day, week, month, year & life bars"
    },
    milestones: {
        tab: { id: "milestones", kind: "milestones", label: "里程碑" },
        nameEn: "Milestones",
        desc: "重要目标日期倒计时与天数提醒",
        descEn: "Target date countdown milestones"
    },
    flashcards: {
        tab: { id: "flashcards", kind: "flashcards", label: "待复习" },
        nameEn: "Flashcards",
        desc: "思源原生闪卡待复习总览与一键开刷",
        descEn: "SiYuan native flashcard due summary"
    },
    random: {
        tab: { id: "random", kind: "random", label: "随机漫步" },
        nameEn: "Random Walk",
        desc: "随机偶遇旧笔记，支持悬停一键制卡",
        descEn: "Rediscover old notes & quick-card"
    },
    onthisday: {
        tab: { id: "onthisday", kind: "onthisday", label: "往年今日" },
        nameEn: "On This Day",
        desc: "回看往年同一天写下的笔记",
        descEn: "Notes created on this date in past years"
    }
};

export const DECK_DEFINITIONS: Record<DeckId, DeckDefinition> = {
    "quick-jump": {
        id: "quick-jump",
        name: "快速跳转",
        nameEn: "Quick Jump",
        desc: "最近编辑、书签、标签、Supertag、核心空间与待办直达，支持拖拽拆合",
        descEn: "Recent docs, bookmarks, tags, supertags, spaces & tasks — drag to split or merge",
        defaultTabs: [BUILTIN_TABS.recent.tab],
        allowedKinds: new Set<DeckTabKind>([
            "recent",
            "bookmarks",
            "tags",
            "bookmark",
            "tag",
            "supertag",
            "spaces",
            "today-todos",
            "todos"
        ]),
        builtinOptions: ["recent", "today-todos", "todos", "bookmarks", "tags", "spaces"],
        supportsDynamicTabs: true
    },
    "today-focus": {
        id: "today-focus",
        name: "今日焦点",
        nameEn: "Today Focus",
        desc: "聚合每日打卡、今日任务、今日速览、待办与时间节点，聚焦当下推进",
        descEn: "Daily habits, today's tasks, overview, todos & milestones",
        defaultTabs: [BUILTIN_TABS.habits.tab],
        allowedKinds: new Set<DeckTabKind>([
            "habits",
            "today-todos",
            "today-overview",
            "todos",
            "flashcards",
            "time-progress",
            "milestones"
        ]),
        builtinOptions: ["habits", "today-todos", "today-overview", "todos", "flashcards", "time-progress", "milestones"],
        supportsDynamicTabs: false
    },
    "visual-board": {
        id: "visual-board",
        name: "可视看板",
        nameEn: "Visual Board",
        desc: "创作热力图、今日速览、时光进度、里程碑倒计时与每日打卡",
        descEn: "Activity heatmap, overview, time progress, milestones & habits",
        defaultTabs: [BUILTIN_TABS.heatmap.tab],
        allowedKinds: new Set<DeckTabKind>([
            "heatmap",
            "today-overview",
            "time-progress",
            "milestones",
            "habits"
        ]),
        builtinOptions: ["heatmap", "today-overview", "time-progress", "milestones", "habits"],
        supportsDynamicTabs: false
    },
    "knowledge-review": {
        id: "knowledge-review",
        name: "知识回顾",
        nameEn: "Knowledge Review",
        desc: "思源闪卡待复习、随机漫步旧笔记与往年今日回溯，可自由拆合页签",
        descEn: "SiYuan flashcards, random note rediscovery & On This Day",
        defaultTabs: [BUILTIN_TABS.flashcards.tab],
        allowedKinds: new Set<DeckTabKind>([
            "flashcards",
            "random",
            "onthisday"
        ]),
        builtinOptions: ["flashcards", "random", "onthisday"],
        supportsDynamicTabs: false
    }
};

export const DECK_ORDER: readonly DeckId[] = [
    "quick-jump",
    "today-focus",
    "visual-board",
    "knowledge-review"
];

export const SETTING_TAB_KINDS = new Set<keyof DeckTabSettings>([
    "heatmap",
    "habits",
    "time-progress",
    "milestones"
]);

export function canDeckAcceptTab(deckId: DeckId, kind: DeckTabKind): boolean {
    return DECK_DEFINITIONS[deckId].allowedKinds.has(kind);
}

export function getBuiltinOptionsForDeck(deckId: DeckId): BuiltinTabMeta[] {
    const devEnabled = isDevInitSysEnabled();
    const def = DECK_DEFINITIONS[deckId];
    const list: BuiltinTabMeta[] = [];
    for (const kind of def.builtinOptions) {
        const meta = BUILTIN_TABS[kind as keyof typeof BUILTIN_TABS];
        if (!meta) continue;
        if (meta.devOnly && !devEnabled) continue;
        list.push(meta);
    }
    return list;
}

let currentTabDrag: ActiveDeckTabDrag | null = null;

export function getActiveDeckTabDrag(): ActiveDeckTabDrag | null {
    return currentTabDrag;
}

export function setActiveDeckTabDrag(next: ActiveDeckTabDrag | null): void {
    currentTabDrag = next;
}

export function normalizeDeckTab(deckId: DeckId, raw: DeckTabItem | string): DeckTabItem | null {
    if (typeof raw === "string") {
        const meta = BUILTIN_TABS[raw as keyof typeof BUILTIN_TABS];
        if (!meta || !canDeckAcceptTab(deckId, meta.tab.kind)) return null;
        return { ...meta.tab };
    }
    if (!raw || typeof raw !== "object" || !raw.id || !raw.kind) return null;
    if (!canDeckAcceptTab(deckId, raw.kind)) return null;
    return {
        id: String(raw.id),
        kind: raw.kind,
        label: String(raw.label || raw.value || raw.id),
        ...(raw.value ? { value: String(raw.value) } : {})
    };
}

export function parseDeckConfig(
    deckId: DeckId,
    raw: string
): { tabs: DeckTabItem[]; activeTabId: string; limit: number; tabSettings: DeckTabSettings } {
    const def = DECK_DEFINITIONS[deckId];
    let tabs: DeckTabItem[] = def.defaultTabs.map(t => ({ ...t }));
    let activeTabId = tabs[0].id;
    let limit = 8;
    let tabSettings: DeckTabSettings = {};

    try {
        const parsed = JSON.parse(raw || "{}") as DeckPersistedConfig;
        if (parsed && typeof parsed === "object") {
            if (Array.isArray(parsed.tabs)) {
                const seen = new Set<string>();
                const cleaned: DeckTabItem[] = [];
                for (const entry of parsed.tabs) {
                    const norm = normalizeDeckTab(deckId, entry);
                    if (norm && !seen.has(norm.id)) {
                        seen.add(norm.id);
                        cleaned.push(norm);
                    }
                }
                if (cleaned.length > 0) tabs = cleaned;
            }
            if (parsed.activeTabId && tabs.some(t => t.id === parsed.activeTabId)) {
                activeTabId = parsed.activeTabId;
            } else {
                activeTabId = tabs[0].id;
            }
            if (typeof parsed.limit === "number" && parsed.limit >= 4 && parsed.limit <= 30) {
                limit = parsed.limit;
            }
            if (parsed.tabSettings && typeof parsed.tabSettings === "object") {
                tabSettings = { ...parsed.tabSettings };
            }
        }
    } catch {
        // malformed JSON falls back cleanly to deck defaults
    }

    return { tabs, activeTabId, limit, tabSettings };
}

export function getTabIcon(tab: DeckTabItem): string {
    switch (tab.kind) {
        case "recent": return "⏱";
        case "today-todos": return "📅";
        case "todos": return "☑";
        case "bookmarks":
        case "bookmark": return "🔖";
        case "tags":
        case "tag": return "🏷️";
        case "supertag": return "✦";
        case "spaces": return "◈";
        case "habits": return "💧";
        case "today-overview": return "📊";
        case "heatmap": return "❖";
        case "time-progress": return "⏳";
        case "milestones": return "🎯";
        case "flashcards": return "🃏";
        case "random": return "🎲";
        case "onthisday": return "🗓";
    }
}

export function makeSpecificTab(kind: "bookmark" | "tag" | "supertag", name: string): DeckTabItem {
    return {
        id: `${kind}:${name}`,
        kind,
        label: kind === "bookmark" ? name : `#${name}`,
        value: name
    };
}

export function getBlockTypeGlyph(type: string): string {
    switch (type) {
        case "d": return "📄";
        case "h": return "H";
        case "l":
        case "i": return "•";
        case "c": return "</>";
        case "t": return "⊞";
        default: return "¶";
    }
}

export function isFreshlyEdited(ts: string): boolean {
    const parsed = parseSiYuanTimestamp(ts);
    if (!Number.isFinite(parsed)) return false;
    const diffMs = Date.now() - parsed;
    return diffMs >= 0 && diffMs <= 30 * 60 * 1000;
}

export function statusTone(status: string): string {
    const s = status.trim();
    if (s === "活跃" || /active/i.test(s)) return "active";
    if (s === "规划" || /plan/i.test(s)) return "plan";
    if (s === "归档" || /archiv/i.test(s)) return "archived";
    return "neutral";
}
