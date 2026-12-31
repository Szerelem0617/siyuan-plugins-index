/**
 * deck/deck-types.ts
 * 主页四大可分可合 Bento Deck 的统一类型、5 色视觉识别、任意跨组混搭协议与思源原生块落点横线追踪器：
 * - 四大原生 Deck：快速跳转 (蓝) / 今日焦点 (青) / 可视看板 (靛紫) / 知识回顾 (琥珀金)
 * - 跨组自由拖合：任意页签可跨 Deck 拖入合并；一旦卡片包含非同组内容自动切换为第 5 种「云雾灰 (mixed)」外观，且 `+` 弹窗自动开放全部可选项。
 * - 思源原生块拖拽横线：拖出卡片外时直接复用思源 Protyle 的 `.dragover__top` / `.dragover__bottom` 横线指示，松手精准插入到目标块上方或下方。
 */

import { parseSiYuanTimestamp } from "../home-queries";

export type DeckId =
    | "quick-jump"
    | "today-focus"
    | "visual-board"
    | "knowledge-review";

export type DeckVisualTone = DeckId | "mixed";

export type DeckTabKind =
    | "recent"
    | "bookmarks-tags"
    | "supertags"
    | "databases"
    | "bookmark"
    | "tag"
    | "supertag"
    | "habits"
    | "today-todos"
    | "timeblock"
    | "scratchpad"
    | "today-overview"
    | "heatmap"
    | "time-progress"
    | "knowledge-hub"
    | "flashcards"
    | "random"
    | "excerpts"
    | "weekly-review";

export type BuiltinDeckTabKind = Exclude<DeckTabKind, "bookmark" | "tag" | "supertag">;

export interface DeckTabItem {
    id: string;
    kind: DeckTabKind;
    label: string;
    value?: string;
}

export interface DeckPersistedConfig {
    tabs?: Array<DeckTabItem | string>;
    limit?: number;
}

export interface BuiltinTabMeta {
    tab: DeckTabItem;
    nameEn: string;
    desc: string;
    descEn: string;
    devOnly?: boolean;
}

export const DEFAULT_HERO_WIDGET_CONTENT = JSON.stringify({
    shortcuts: [
        {
            id: "sc-default-daily-note",
            kind: "cmd",
            label: "今日笔记",
            target: "index.openDailyNote",
            icon: "📅"
        }
    ]
});

export interface DeckDefinition {
    id: DeckId;
    name: string;
    nameEn: string;
    desc: string;
    descEn: string;
    defaultTabs: readonly DeckTabItem[];
    nativeKinds: ReadonlySet<DeckTabKind>;
    builtinOptions: readonly BuiltinDeckTabKind[];
}

export interface ExternalProtyleDropTarget {
    targetBlockId: string;
    position: "before" | "after";
}

export interface ActiveDeckTabDrag {
    sourceBlockId: string;
    sourceDeckId: DeckId;
    sourceTabCount: number;
    sourceProtyleEl: HTMLElement | null;
    tab: DeckTabItem;
    spawnOnly?: boolean;
    droppedInTarget: boolean;
    externalDrop: ExternalProtyleDropTarget | null;
    clearCardHover?: () => void;
    removeTabFromSource: () => Promise<void>;
}

const ALL_VALID_KINDS = new Set<DeckTabKind>([
    "recent",
    "bookmarks-tags",
    "supertags",
    "databases",
    "bookmark",
    "tag",
    "supertag",
    "habits",
    "today-todos",
    "timeblock",
    "scratchpad",
    "today-overview",
    "heatmap",
    "time-progress",
    "knowledge-hub",
    "flashcards",
    "random",
    "excerpts",
    "weekly-review"
]);

export const BUILTIN_TABS: Record<Exclude<DeckTabKind, "bookmark" | "tag" | "supertag">, BuiltinTabMeta> = {
    recent: {
        tab: { id: "recent", kind: "recent", label: "最近编辑" },
        nameEn: "Recent",
        desc: "按更新时间排序的常用文档",
        descEn: "Recently updated documents"
    },
    "bookmarks-tags": {
        tab: { id: "bookmarks-tags", kind: "bookmarks-tags", label: "标签书签" },
        nameEn: "Tags & Bookmarks",
        desc: "思源书签与 #标签# 二合一浏览，支持下钻与拖拽固定页签",
        descEn: "Browse bookmarks & #tags#, drill down or drag to pin"
    },
    supertags: {
        tab: { id: "supertags", kind: "supertags", label: "超级标签" },
        nameEn: "Supertags",
        desc: "按超级标签浏览结构化实体，支持状态与子标签筛选（需开发者模式）",
        descEn: "Browse Supertag entities with status & subtag filters (Dev Mode)"
    },
    databases: {
        tab: { id: "databases", kind: "databases", label: "数据库" },
        nameEn: "Databases",
        desc: "全库思源属性视图（AV）条目统计与一键直达",
        descEn: "SiYuan Attribute View databases & row stats"
    },
    habits: {
        tab: { id: "habits", kind: "habits", label: "习惯养成" },
        nameEn: "Habits",
        desc: "每日打卡与计次，写入今日日记并统计连击",
        descEn: "Daily check-ins & counters saved to daily note"
    },
    "today-todos": {
        tab: { id: "today-todos", kind: "today-todos", label: "今日任务" },
        nameEn: "Today Tasks",
        desc: "今日日记、今日新建与全库未完成待办统一推进",
        descEn: "Daily note, today tasks & all open todos in one place"
    },
    timeblock: {
        tab: { id: "timeblock", kind: "timeblock", label: "今日执行" },
        nameEn: "Today Execution",
        desc: "单日双轨执行记录（上轨只读规划、下轨涂色执行），点击规划直达周规划",
        descEn: "Daily dual-track execution with read-only plan track & quick jump to weekly planner"
    },
    scratchpad: {
        tab: { id: "scratchpad", kind: "scratchpad", label: "随手便签" },
        nameEn: "Scratchpad",
        desc: "最多 5 页极简活页便签，自动保存并支持一键存日记或转为思源正式文档",
        descEn: "Up to 5 auto-saved scratchpad notes — copy, append to daily note, or promote to doc"
    },
    "today-overview": {
        tab: { id: "today-overview", kind: "today-overview", label: "今日速览" },
        nameEn: "Today Overview",
        desc: "此刻时段聚焦、今日习惯/待办/履约/闪卡收口进度与今日焦点文档",
        descEn: "Current time slot, daily closure progress & top edited docs today"
    },
    heatmap: {
        tab: { id: "heatmap", kind: "heatmap", label: "创作月历" },
        nameEn: "Activity Calendar",
        desc: "按月查看写作热力并点击任意日期直达当日日记与文档",
        descEn: "Monthly activity calendar — click any day to jump to docs"
    },
    "time-progress": {
        tab: { id: "time-progress", kind: "time-progress", label: "时光进度" },
        nameEn: "Time Progress",
        desc: "日/周/月/年/人生周期与自定义里程碑节点进度条",
        descEn: "Cycle bars & custom milestone progress bars"
    },
    "knowledge-hub": {
        tab: { id: "knowledge-hub", kind: "knowledge-hub", label: "热点枢纽" },
        nameEn: "Knowledge Hubs",
        desc: "近期高频活跃文档与全库反链枢纽直达（沉睡笔记的反面）",
        descEn: "Most active recent notes & top backlink hubs"
    },
    flashcards: {
        tab: { id: "flashcards", kind: "flashcards", label: "闪卡复习" },
        nameEn: "Flashcards",
        desc: "思源原生闪卡复习总览与一键开刷",
        descEn: "SiYuan native flashcard review summary"
    },
    random: {
        tab: { id: "random", kind: "random", label: "旧记重温" },
        nameEn: "Revisit",
        desc: "每批 8 篇（随机 / 往年 / 沉睡），点击悬浮渐进标注、加书签/标签或清理",
        descEn: "Batch of 8 (Random / On This Day / Dormant) — Glance & progressive summarize"
    },
    excerpts: {
        tab: { id: "excerpts", kind: "excerpts", label: "摘录回味" },
        nameEn: "Excerpts",
        desc: "Readwise 式单条慢品摘录，聚焦行内标记、代码、键盘等重点并顺手记感悟",
        descEn: "Readwise-style excerpt reader for marks, code, kbd & highlights with quick reflections"
    },
    "weekly-review": {
        tab: { id: "weekly-review", kind: "weekly-review", label: "每周回顾" },
        nameEn: "Weekly Ritual",
        desc: "每周复盘（KPT/高光骨架、双周环比、上周焦点验收）与本周时间规划一体化卡片",
        descEn: "Weekly review & time planner in one ritual card with auto-focus day"
    }
};

export const DECK_DEFINITIONS: Record<DeckId, DeckDefinition> = {
    "quick-jump": {
        id: "quick-jump",
        name: "快速跳转",
        nameEn: "Quick Jump",
        desc: "最近编辑、标签书签、超级标签与数据库直达",
        descEn: "Recent docs, tags & bookmarks, supertags & AV databases",
        defaultTabs: [BUILTIN_TABS.recent.tab],
        // `+` 弹窗严格只推本组 4 项；同时兼容热点枢纽与旧记重温拖入不变灰
        nativeKinds: new Set<DeckTabKind>([
            "recent",
            "bookmarks-tags",
            "supertags",
            "databases",
            "bookmark",
            "tag",
            "supertag",
            "knowledge-hub",
            "random"
        ]),
        builtinOptions: ["recent", "bookmarks-tags", "supertags", "databases"]
    },
    "today-focus": {
        id: "today-focus",
        name: "今日焦点",
        nameEn: "Today Focus",
        desc: "习惯养成、今日任务、时间规划与随手便签，聚焦当下行动",
        descEn: "Habits, today tasks, time planner & scratchpad for daily execution",
        defaultTabs: [BUILTIN_TABS.scratchpad.tab],
        // 兼容待复习与今日速览拖入不变灰
        nativeKinds: new Set<DeckTabKind>([
            "habits",
            "today-todos",
            "timeblock",
            "scratchpad",
            "flashcards",
            "today-overview"
        ]),
        builtinOptions: ["habits", "today-todos", "timeblock", "scratchpad"]
    },
    "visual-board": {
        id: "visual-board",
        name: "可视看板",
        nameEn: "Visual Board",
        desc: "今日速览、创作月历、时光进度与热点枢纽，洞察知识库态势",
        descEn: "Daily overview, activity calendar, time progress & knowledge hubs",
        defaultTabs: [BUILTIN_TABS["today-overview"].tab],
        // `+` 弹窗严格只推本组 4 项；同时兼容数据库拖入不变灰
        nativeKinds: new Set<DeckTabKind>([
            "today-overview",
            "heatmap",
            "time-progress",
            "knowledge-hub",
            "databases"
        ]),
        builtinOptions: ["today-overview", "heatmap", "time-progress", "knowledge-hub"]
    },
    "knowledge-review": {
        id: "knowledge-review",
        name: "知识回顾",
        nameEn: "Knowledge Review",
        desc: "旧记重温、摘录回味、闪卡复习与每周回顾",
        descEn: "Revisit curation, excerpts, flashcards & weekly review",
        defaultTabs: [BUILTIN_TABS.random.tab],
        nativeKinds: new Set<DeckTabKind>([
            "random",
            "excerpts",
            "flashcards",
            "weekly-review"
        ]),
        builtinOptions: ["random", "excerpts", "flashcards", "weekly-review"]
    }
};

export const DECK_ORDER: readonly DeckId[] = [
    "quick-jump",
    "today-focus",
    "visual-board",
    "knowledge-review"
];

/** 数学象限顺序（II 左上红 / I 右上黄 / III 左下蓝 / IV 右下粉） */
export const QUADRANT_DECK_ORDER: readonly DeckId[] = [
    "today-focus",
    "quick-jump",
    "knowledge-review",
    "visual-board"
];

const ACTIVE_TAB_STORAGE_KEY = "index-home-deck-tabs-v1";
const ACTIVE_TAB_MAX_ENTRIES = 64;

function readActiveTabMap(): Record<string, string> {
    if (typeof localStorage === "undefined") return {};
    try {
        const raw = localStorage.getItem(ACTIVE_TAB_STORAGE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? parsed as Record<string, string> : {};
    } catch {
        return {};
    }
}

function writeActiveTabMap(map: Record<string, string>): void {
    if (typeof localStorage === "undefined") return;
    try {
        const keys = Object.keys(map);
        if (keys.length > ACTIVE_TAB_MAX_ENTRIES) {
            for (const oldKey of keys.slice(0, keys.length - ACTIVE_TAB_MAX_ENTRIES)) {
                delete map[oldKey];
            }
        }
        localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, JSON.stringify(map));
    } catch {
        // ignore quota errors
    }
}

const pendingRebuiltActiveTabs = new Map<DeckId, string>();

/** 标准排版重建块前暂存各 Deck 当前激活页签，新块挂载瞬间消费一次并绑定到新 blockId */
export function stageRebuiltDeckActiveTabs(map: ReadonlyMap<DeckId, string>): void {
    pendingRebuiltActiveTabs.clear();
    for (const [deckId, tabId] of map) {
        if (tabId) pendingRebuiltActiveTabs.set(deckId, tabId);
    }
}

export function clearRebuiltDeckActiveTabs(): void {
    pendingRebuiltActiveTabs.clear();
}

export function loadRememberedActiveTab(blockId: string, deckId?: DeckId): string {
    if (blockId) {
        const map = readActiveTabMap();
        if (typeof map[blockId] === "string" && map[blockId]) return map[blockId];
    }
    if (deckId && pendingRebuiltActiveTabs.has(deckId)) {
        const staged = pendingRebuiltActiveTabs.get(deckId)!;
        pendingRebuiltActiveTabs.delete(deckId);
        if (blockId) saveRememberedActiveTab(blockId, staged);
        return staged;
    }
    return "";
}

export function saveRememberedActiveTab(blockId: string, tabId: string): void {
    if (!blockId || !tabId) return;
    const map = readActiveTabMap();
    if (map[blockId] === tabId) return;
    delete map[blockId];
    map[blockId] = tabId;
    writeActiveTabMap(map);
}

export function removeRememberedActiveTab(blockId: string): void {
    if (!blockId) return;
    const map = readActiveTabMap();
    if (!(blockId in map)) return;
    delete map[blockId];
    writeActiveTabMap(map);
}

/** 根据卡片当前包含的所有页签实时推导外观主题色：全属同组显对应色，跨组混搭显第 5 种云雾灰 (mixed) */
export function resolveDeckTone(deckId: DeckId, tabs: readonly DeckTabItem[]): DeckVisualTone {
    if (tabs.length === 0) return deckId;
    if (tabs.every(t => DECK_DEFINITIONS[deckId].nativeKinds.has(t.kind))) {
        return deckId;
    }
    for (const candidate of DECK_ORDER) {
        if (tabs.every(t => DECK_DEFINITIONS[candidate].nativeKinds.has(t.kind))) {
            return candidate;
        }
    }
    return "mixed";
}

/** 单个页签拖出拆成独立卡片时，优先按主归属组（builtinOptions）恢复其原生 Deck 颜色 */
export function getNativeDeckForTab(kind: DeckTabKind, preferredDeckId: DeckId): DeckId {
    if (kind === "bookmark" || kind === "tag" || kind === "supertag") {
        return "quick-jump";
    }
    for (const id of DECK_ORDER) {
        if (DECK_DEFINITIONS[id].builtinOptions.includes(kind)) {
            return id;
        }
    }
    return preferredDeckId;
}

export function getBuiltinOptionsForDeck(deckId: DeckId): BuiltinTabMeta[] {
    const def = DECK_DEFINITIONS[deckId];
    const list: BuiltinTabMeta[] = [];
    for (const kind of def.builtinOptions) {
        const meta = BUILTIN_TABS[kind as keyof typeof BUILTIN_TABS];
        if (!meta) continue;
        list.push(meta);
    }
    return list;
}

/** 混搭灰色卡片点击 `+` 时，按 4 大 Deck 分组列出全部可选页签 */
export function getAllGroupedBuiltinOptions(): Array<{ deckId: DeckId; groupName: string; groupNameEn: string; items: BuiltinTabMeta[] }> {
    const seen = new Set<string>();
    return DECK_ORDER.map((id) => {
        const def = DECK_DEFINITIONS[id];
        const items = getBuiltinOptionsForDeck(id).filter(m => {
            if (seen.has(m.tab.id)) return false;
            seen.add(m.tab.id);
            return true;
        });
        return {
            deckId: id,
            groupName: def.name,
            groupNameEn: def.nameEn,
            items
        };
    }).filter(g => g.items.length > 0);
}

export interface MountedDeckHandle {
    blockId: string;
    deckId: DeckId;
    isVisible: () => boolean;
    getTabs: () => readonly DeckTabItem[];
    removeTab: (tabId: string) => Promise<void>;
}

export interface OtherCardTabStatus {
    sourceDeckId: DeckId;
    canMove: boolean;
}

const mountedDecks = new Set<MountedDeckHandle>();

export function registerMountedDeck(handle: MountedDeckHandle): () => void {
    mountedDecks.add(handle);
    return () => mountedDecks.delete(handle);
}

export function findOtherMountedDecksWithTab(selfBlockId: string, tabId: string): MountedDeckHandle[] {
    const out: MountedDeckHandle[] = [];
    for (const h of mountedDecks) {
        if (h.blockId === selfBlockId || !h.isVisible()) continue;
        if (h.getTabs().some(t => t.id === tabId)) {
            out.push(h);
        }
    }
    return out;
}

/** 扫描主页其他可见卡片上已挂载的页签，供卡片 `+` 弹窗执行「全局单例 + 一键移入本卡」 */
export function collectOtherDecksTabStatus(
    selfBlockId: string,
    isHomeLocked: boolean
): Map<string, OtherCardTabStatus> {
    const map = new Map<string, OtherCardTabStatus>();
    for (const h of mountedDecks) {
        if (h.blockId === selfBlockId || !h.isVisible()) continue;
        const list = h.getTabs();
        const movableFromSource = !isHomeLocked || list.length > 1;
        for (const tab of list) {
            const prev = map.get(tab.id);
            if (!prev) {
                map.set(tab.id, { sourceDeckId: h.deckId, canMove: movableFromSource });
            } else if (!movableFromSource) {
                prev.canMove = false;
            }
        }
    }
    return map;
}

export function normalizeDeckTab(raw: DeckTabItem | string): DeckTabItem | null {
    if (typeof raw === "string") {
        const meta = BUILTIN_TABS[raw as keyof typeof BUILTIN_TABS];
        return meta ? { ...meta.tab } : null;
    }
    if (!raw || typeof raw !== "object" || !raw.id || !raw.kind) return null;
    if (!ALL_VALID_KINDS.has(raw.kind)) return null;
    const builtin = BUILTIN_TABS[raw.kind as keyof typeof BUILTIN_TABS];
    const label = builtin ? builtin.tab.label : String(raw.label || raw.value || raw.id);
    return {
        id: String(raw.id),
        kind: raw.kind,
        label,
        ...(raw.value ? { value: String(raw.value) } : {})
    };
}

export function parseDeckConfig(
    deckId: DeckId,
    raw: string
): { tabs: DeckTabItem[]; limit: number } {
    const def = DECK_DEFINITIONS[deckId];
    let tabs: DeckTabItem[] = def.defaultTabs.map(t => ({ ...t }));
    let limit = 16;

    try {
        const parsed = JSON.parse(raw || "{}") as DeckPersistedConfig;
        if (parsed && typeof parsed === "object") {
            if (Array.isArray(parsed.tabs)) {
                const seen = new Set<string>();
                const cleaned: DeckTabItem[] = [];
                for (const entry of parsed.tabs) {
                    const norm = normalizeDeckTab(entry);
                    if (norm && !seen.has(norm.id)) {
                        seen.add(norm.id);
                        cleaned.push(norm);
                    }
                }
                if (cleaned.length > 0) tabs = cleaned;
            }
            if (typeof parsed.limit === "number" && parsed.limit >= 4 && parsed.limit <= 30) {
                limit = parsed.limit;
            }
        }
    } catch {
        // malformed JSON keeps deck defaults
    }

    return { tabs, limit };
}

export function getTabSvgSymbol(tab: DeckTabItem): string | null {
    if (tab.kind === "databases") return "#iconDatabase";
    return null;
}

export function getTabIcon(tab: DeckTabItem): string {
    switch (tab.kind) {
        case "recent": return "⏱";
        case "bookmarks-tags": return "🏷️";
        case "supertags": return "✦";
        case "databases": return "🗃";
        case "bookmark": return "🔖";
        case "tag": return "🏷️";
        case "supertag": return "✦";
        case "habits": return "💧";
        case "today-todos": return "📅";
        case "timeblock": return "🧱";
        case "scratchpad": return "📝";
        case "today-overview": return "📊";
        case "heatmap": return "🗓";
        case "time-progress": return "⏳";
        case "knowledge-hub": return "🔥";
        case "flashcards": return "🃏";
        case "random": return "🎲";
        case "excerpts": return "💬";
        case "weekly-review": return "📆";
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
