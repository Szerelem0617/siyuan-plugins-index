/**
 * focus/focus-types.ts
 * 最近编辑与展示板共享类型、内置页签常量、配置解析与跨卡片拖拽状态。
 */

import { parseSiYuanTimestamp } from "../home-queries";

export type FocusTabKind =
    | "recent"
    | "today-todos"
    | "todos"
    | "bookmarks"
    | "tags"
    | "bookmark"
    | "tag"
    | "supertag"
    | "spaces";

export interface FocusTabItem {
    id: string;
    kind: FocusTabKind;
    label: string;
    value?: string;
}

export interface ActiveTabDrag {
    sourceBlockId: string;
    tab: FocusTabItem;
    spawnOnly?: boolean;
    droppedInTarget: boolean;
    removeTabFromSource: () => Promise<void>;
}

interface FocusPersistedConfig {
    tabs?: Array<FocusTabItem | string>;
    activeTabId?: string;
    limit?: number;
}

const VALID_KINDS = new Set<FocusTabKind>([
    "recent",
    "today-todos",
    "todos",
    "bookmarks",
    "tags",
    "bookmark",
    "tag",
    "supertag",
    "spaces"
]);

export const DEFAULT_RECENT_TAB: FocusTabItem = { id: "recent", kind: "recent", label: "最近编辑" };
export const TODAY_TODOS_TAB: FocusTabItem = { id: "today-todos", kind: "today-todos", label: "今日任务" };
export const TODOS_TAB: FocusTabItem = { id: "todos", kind: "todos", label: "未完成待办" };
export const BOOKMARKS_TAB: FocusTabItem = { id: "bookmarks", kind: "bookmarks", label: "书签" };
export const TAGS_TAB: FocusTabItem = { id: "tags", kind: "tags", label: "标签" };
export const SPACES_TAB: FocusTabItem = { id: "spaces", kind: "spaces", label: "核心空间" };

let currentTabDrag: ActiveTabDrag | null = null;

export function getActiveTabDrag(): ActiveTabDrag | null {
    return currentTabDrag;
}

export function setActiveTabDrag(next: ActiveTabDrag | null): void {
    currentTabDrag = next;
}

export function normalizeTabEntry(raw: FocusTabItem | string): FocusTabItem | null {
    if (typeof raw === "string") {
        if (raw === "recent") return { ...DEFAULT_RECENT_TAB };
        if (raw === "today-todos") return { ...TODAY_TODOS_TAB };
        if (raw === "todos") return { ...TODOS_TAB };
        if (raw === "bookmarks") return { ...BOOKMARKS_TAB };
        if (raw === "tags") return { ...TAGS_TAB };
        if (raw === "spaces") return { ...SPACES_TAB };
        return null;
    }
    if (!raw || typeof raw !== "object" || !raw.id || !raw.kind) return null;
    if (!VALID_KINDS.has(raw.kind)) return null;
    return {
        id: String(raw.id),
        kind: raw.kind,
        label: String(raw.label || raw.value || raw.id),
        ...(raw.value ? { value: String(raw.value) } : {})
    };
}

export function parseFocusConfig(raw: string): { tabs: FocusTabItem[]; activeTabId: string; limit: number } {
    let tabs: FocusTabItem[] = [DEFAULT_RECENT_TAB];
    let activeTabId = "recent";
    let limit = 8;

    try {
        const parsed = JSON.parse(raw || "{}") as FocusPersistedConfig;
        if (parsed && typeof parsed === "object") {
            if (Array.isArray(parsed.tabs)) {
                const seen = new Set<string>();
                const cleaned: FocusTabItem[] = [];
                for (const entry of parsed.tabs) {
                    const norm = normalizeTabEntry(entry);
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
        }
    } catch {
        // malformed JSON keeps defaults
    }

    return { tabs, activeTabId, limit };
}

export function getTabIcon(tab: FocusTabItem): string {
    if (tab.kind === "recent") return "⏱";
    if (tab.kind === "today-todos") return "📅";
    if (tab.kind === "todos") return "☑";
    if (tab.kind === "bookmarks" || tab.kind === "bookmark") return "🔖";
    if (tab.kind === "tags" || tab.kind === "tag") return "🏷️";
    if (tab.kind === "supertag") return "✦";
    return "◈";
}

export function makeSpecificTab(kind: "bookmark" | "tag" | "supertag", name: string): FocusTabItem {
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
