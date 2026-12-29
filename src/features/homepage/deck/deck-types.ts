/**
 * deck/deck-types.ts
 * 主页四大可分可合 Bento Deck 的统一类型、5 色视觉识别、任意跨组混搭协议与思源原生块落点横线追踪器：
 * - 四大原生 Deck：快速跳转 (蓝) / 今日焦点 (青) / 可视看板 (靛紫) / 知识回顾 (琥珀金)
 * - 跨组自由拖合：任意页签可跨 Deck 拖入合并；一旦卡片包含非同组内容自动切换为第 5 种「云雾灰 (mixed)」外观，且 `+` 弹窗自动开放全部可选项。
 * - 思源原生块拖拽横线：拖出卡片外时直接复用思源 Protyle 的 `.dragover__top` / `.dragover__bottom` 横线指示，松手精准插入到目标块上方或下方。
 */

import { isDevInitSysEnabled } from "../../command/registration";
import type { HabitDefinition } from "../home-habits";
import { parseSiYuanTimestamp } from "../home-queries";

export type DeckId =
    | "quick-jump"
    | "today-focus"
    | "visual-board"
    | "knowledge-review";

export type DeckVisualTone = DeckId | "mixed";

export type DeckTabKind =
    | "recent"
    | "bookmarks"
    | "tags"
    | "supertags"
    | "bookmark"
    | "tag"
    | "supertag"
    | "todos"
    | "habits"
    | "today-todos"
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
    nativeKinds: ReadonlySet<DeckTabKind>;
    builtinOptions: readonly DeckTabKind[];
}

export interface ExternalProtyleDropTarget {
    targetBlockId: string;
    position: "before" | "after";
}

export interface ActiveDeckTabDrag {
    sourceBlockId: string;
    sourceDeckId: DeckId;
    tab: DeckTabItem;
    tabSetting?: unknown;
    spawnOnly?: boolean;
    droppedInTarget: boolean;
    handledEvent?: DragEvent | null;
    externalDrop: ExternalProtyleDropTarget | null;
    removeTabFromSource: () => Promise<void>;
}

const ALL_VALID_KINDS = new Set<DeckTabKind>([
    "recent",
    "bookmarks",
    "tags",
    "supertags",
    "bookmark",
    "tag",
    "supertag",
    "todos",
    "habits",
    "today-todos",
    "today-overview",
    "heatmap",
    "time-progress",
    "milestones",
    "flashcards",
    "random",
    "onthisday"
]);

export const BUILTIN_TABS: Record<Exclude<DeckTabKind, "bookmark" | "tag" | "supertag">, BuiltinTabMeta> = {
    recent: {
        tab: { id: "recent", kind: "recent", label: "最近编辑" },
        nameEn: "Recent",
        desc: "按更新时间排序的常用文档",
        descEn: "Recently updated documents"
    },
    bookmarks: {
        tab: { id: "bookmarks", kind: "bookmarks", label: "书签" },
        nameEn: "Bookmarks",
        desc: "两步浏览全部书签 · 可拖出单项成页签",
        descEn: "Browse all bookmarks · drag any item out"
    },
    tags: {
        tab: { id: "tags", kind: "tags", label: "标签" },
        nameEn: "Tags",
        desc: "两步浏览全部标签 · 可拖出单项成页签",
        descEn: "Browse all tags · drag any item out"
    },
    supertags: {
        tab: { id: "supertags", kind: "supertags", label: "Supertag" },
        nameEn: "Supertags",
        desc: "两步浏览全部 Supertag · 可拖出单项成页签",
        descEn: "Browse all supertags · drag any item out",
        devOnly: true
    },
    todos: {
        tab: { id: "todos", kind: "todos", label: "未完成待办" },
        nameEn: "Open Todos",
        desc: "聚合全库未勾选任务列表",
        descEn: "Unchecked tasks across workspace"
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
        desc: "今日日记与今日新建待办聚合，支持行内速建",
        descEn: "Daily note & today tasks with inline quick-add"
    },
    "today-overview": {
        tab: { id: "today-overview", kind: "today-overview", label: "今日速览" },
        nameEn: "Today Overview",
        desc: "今日更新、未完待办、待复习与本周七天节律",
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
        desc: "最近编辑、书签、标签、Supertag 与未完成待办直达，支持拖拽拆合",
        descEn: "Recent docs, bookmarks, tags, supertags & open todos — drag to split or merge",
        defaultTabs: [BUILTIN_TABS.recent.tab],
        nativeKinds: new Set<DeckTabKind>([
            "recent",
            "bookmarks",
            "tags",
            "supertags",
            "bookmark",
            "tag",
            "supertag",
            "todos"
        ]),
        builtinOptions: ["recent", "bookmarks", "tags", "supertags", "todos"]
    },
    "today-focus": {
        id: "today-focus",
        name: "今日焦点",
        nameEn: "Today Focus",
        desc: "习惯养成、今日任务与今日速览，聚焦当下推进",
        descEn: "Habits, today's tasks & daily overview",
        defaultTabs: [BUILTIN_TABS.habits.tab],
        nativeKinds: new Set<DeckTabKind>([
            "habits",
            "today-todos",
            "today-overview"
        ]),
        builtinOptions: ["habits", "today-todos", "today-overview"]
    },
    "visual-board": {
        id: "visual-board",
        name: "可视看板",
        nameEn: "Visual Board",
        desc: "创作热力图、时光进度、里程碑倒计时与今日速览",
        descEn: "Activity heatmap, time progress, milestones & daily overview",
        defaultTabs: [BUILTIN_TABS.heatmap.tab],
        nativeKinds: new Set<DeckTabKind>([
            "heatmap",
            "time-progress",
            "milestones",
            "today-overview"
        ]),
        builtinOptions: ["heatmap", "time-progress", "milestones", "today-overview"]
    },
    "knowledge-review": {
        id: "knowledge-review",
        name: "知识回顾",
        nameEn: "Knowledge Review",
        desc: "思源闪卡待复习、随机漫步旧笔记与往年今日回溯",
        descEn: "SiYuan flashcards, random note rediscovery & On This Day",
        defaultTabs: [BUILTIN_TABS.flashcards.tab],
        nativeKinds: new Set<DeckTabKind>([
            "flashcards",
            "random",
            "onthisday"
        ]),
        builtinOptions: ["flashcards", "random", "onthisday"]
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

/** 单个页签拖出拆成独立卡片时，解析其应归属的原生 Deck 身份 */
export function getNativeDeckForTab(kind: DeckTabKind, preferredDeckId: DeckId): DeckId {
    if (DECK_DEFINITIONS[preferredDeckId].nativeKinds.has(kind)) {
        return preferredDeckId;
    }
    for (const id of DECK_ORDER) {
        if (DECK_DEFINITIONS[id].nativeKinds.has(kind)) {
            return id;
        }
    }
    return preferredDeckId;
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

let currentTabDrag: ActiveDeckTabDrag | null = null;
let highlightedBlockEl: HTMLElement | null = null;
let externalDragListenersBound = false;

export function getActiveDeckTabDrag(): ActiveDeckTabDrag | null {
    return currentTabDrag;
}

export function clearExternalProtyleDropIndicator(): void {
    if (highlightedBlockEl) {
        highlightedBlockEl.classList.remove("dragover__top", "dragover__bottom");
        highlightedBlockEl = null;
    }
    if (currentTabDrag) {
        currentTabDrag.externalDrop = null;
    }
}

function resolveProtyleBlockAtPoint(clientX: number, clientY: number): { el: HTMLElement; blockId: string; position: "before" | "after" } | null {
    const homeWysiwyg = document.querySelector<HTMLElement>('.protyle[data-index-home="true"]:not(.fn__none) .protyle-wysiwyg');
    if (!homeWysiwyg) return null;

    // 若光标正落在某个 Deck 卡片内部（且不在其上下 12px 外边缘），交由卡片本身接管合并/排序，不画外部横线
    const hitEl = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    const hitPanel = hitEl?.closest<HTMLElement>(".focus-panel");
    if (hitPanel) {
        const pr = hitPanel.getBoundingClientRect();
        if (clientY >= pr.top + 12 && clientY <= pr.bottom - 12) {
            return null;
        }
    }

    // 优先命中光标所在块（含超级块分栏中的子块）
    const directBlock = hitEl?.closest<HTMLElement>('[data-node-id]:not(.protyle-wysiwyg)');
    if (directBlock && homeWysiwyg.contains(directBlock) && directBlock.getAttribute("data-type") !== "NodeSuperBlock") {
        const id = directBlock.getAttribute("data-node-id") || "";
        if (id) {
            const rect = directBlock.getBoundingClientRect();
            return {
                el: directBlock,
                blockId: id,
                position: clientY < rect.top + rect.height * 0.5 ? "before" : "after"
            };
        }
    }

    // 光标落在卡片间隙或空白湖面区域：吸附最近的主页块并高亮上/下原生横线
    const topBlocks = Array.from(homeWysiwyg.querySelectorAll<HTMLElement>(":scope > [data-node-id]"));
    let best: { el: HTMLElement; blockId: string; position: "before" | "after"; dist: number } | null = null;
    for (const blk of topBlocks) {
        const id = blk.getAttribute("data-node-id") || "";
        if (!id) continue;
        const rect = blk.getBoundingClientRect();
        if (rect.height <= 0) continue;
        const mid = rect.top + rect.height * 0.5;
        const dist = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : Math.abs(clientY - mid);
        if (!best || dist < best.dist) {
            best = {
                el: blk,
                blockId: id,
                position: clientY < mid ? "before" : "after",
                dist
            };
        }
    }
    return best ? { el: best.el, blockId: best.blockId, position: best.position } : null;
}

function handleDocumentDragOver(ev: DragEvent): void {
    const drag = currentTabDrag;
    if (!drag) return;
    // 若本次事件已被某个 Deck 卡片内部接管（合并/排序），则不画外部块横线
    // 注意：不能用 ev.defaultPrevented 判断，因为思源 Protyle 的 editorElement 也会对未知 dragover 调 preventDefault()
    if (drag.handledEvent === ev) {
        clearExternalProtyleDropIndicator();
        return;
    }

    const hit = resolveProtyleBlockAtPoint(ev.clientX, ev.clientY);
    if (!hit) {
        clearExternalProtyleDropIndicator();
        return;
    }

    // 单页签卡片拖动到自己上下边缘不产生无意义的原地拆分
    if (!drag.spawnOnly && hit.blockId === drag.sourceBlockId) {
        // 仅允许在多页签卡片上拆到自己上下方
        const srcEl = hit.el.querySelector(".focus-tab");
        if (srcEl && hit.el.querySelectorAll(".focus-tab").length <= 1) {
            clearExternalProtyleDropIndicator();
            return;
        }
    }

    ev.preventDefault();
    if (ev.dataTransfer) {
        ev.dataTransfer.dropEffect = drag.spawnOnly ? "copy" : "move";
    }

    if (highlightedBlockEl && highlightedBlockEl !== hit.el) {
        highlightedBlockEl.classList.remove("dragover__top", "dragover__bottom");
    }
    highlightedBlockEl = hit.el;
    hit.el.classList.toggle("dragover__top", hit.position === "before");
    hit.el.classList.toggle("dragover__bottom", hit.position === "after");
    drag.externalDrop = { targetBlockId: hit.blockId, position: hit.position };
}

function handleDocumentDrop(ev: DragEvent): void {
    const drag = currentTabDrag;
    if (!drag || ev.defaultPrevented || !drag.externalDrop) return;
    ev.preventDefault();
}

function bindExternalDragListeners(): void {
    if (externalDragListenersBound || typeof document === "undefined") return;
    externalDragListenersBound = true;
    document.addEventListener("dragover", handleDocumentDragOver, false);
    document.addEventListener("drop", handleDocumentDrop, false);
}

function unbindExternalDragListeners(): void {
    if (!externalDragListenersBound || typeof document === "undefined") return;
    externalDragListenersBound = false;
    document.removeEventListener("dragover", handleDocumentDragOver, false);
    document.removeEventListener("drop", handleDocumentDrop, false);
}

export function setActiveDeckTabDrag(next: ActiveDeckTabDrag | null): void {
    clearExternalProtyleDropIndicator();
    currentTabDrag = next;
    if (next) {
        bindExternalDragListeners();
    } else {
        unbindExternalDragListeners();
    }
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
                    const norm = normalizeDeckTab(entry);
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
        // malformed JSON keeps deck defaults
    }

    return { tabs, activeTabId, limit, tabSettings };
}

export function getTabIcon(tab: DeckTabItem): string {
    switch (tab.kind) {
        case "recent": return "⏱";
        case "bookmarks":
        case "bookmark": return "🔖";
        case "tags":
        case "tag": return "🏷️";
        case "supertags":
        case "supertag": return "✦";
        case "todos": return "☑";
        case "habits": return "💧";
        case "today-todos": return "📅";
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
