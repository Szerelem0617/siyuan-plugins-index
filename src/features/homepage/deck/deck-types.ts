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
    | "pomodoro"
    | "today-overview"
    | "heatmap"
    | "time-progress"
    | "knowledge-hub"
    | "flashcards"
    | "random"
    | "excerpts"
    | "daily-question";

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
    "pomodoro",
    "today-overview",
    "heatmap",
    "time-progress",
    "knowledge-hub",
    "flashcards",
    "random",
    "excerpts",
    "daily-question"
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
        tab: { id: "timeblock", kind: "timeblock", label: "时间规划" },
        nameEn: "Time Planner",
        desc: "按小时涂格规划单日与本周排期，可自定义分类并绑定思源页面",
        descEn: "Hourly day & week time planner with linked SiYuan docs"
    },
    pomodoro: {
        tab: { id: "pomodoro", kind: "pomodoro", label: "番茄专注" },
        nameEn: "Pomodoro",
        desc: "极简专注计时器与今日番茄计数",
        descEn: "Minimal focus timer with daily session counter"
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
    "daily-question": {
        tab: { id: "daily-question", kind: "daily-question", label: "启发一问" },
        nameEn: "Thought Prompt",
        desc: "精选 48 道启发式思考问题，随时换题、回车直接写入今日日记",
        descEn: "48 thought-provoking prompts — shuffle anytime, Enter saves to daily note"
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
        desc: "习惯养成、今日任务、时间规划与番茄专注，聚焦当下行动",
        descEn: "Habits, today tasks, time planner & Pomodoro focus",
        defaultTabs: [BUILTIN_TABS.habits.tab],
        // `+` 弹窗严格只推本组 4 项；同时兼容待复习与今日速览拖入不变灰
        nativeKinds: new Set<DeckTabKind>([
            "habits",
            "today-todos",
            "timeblock",
            "pomodoro",
            "flashcards",
            "today-overview"
        ]),
        builtinOptions: ["habits", "today-todos", "timeblock", "pomodoro"]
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
        desc: "启发一问、旧记重温、摘录回味与闪卡复习",
        descEn: "Thought prompts, revisit curation, excerpts & flashcards",
        defaultTabs: [BUILTIN_TABS["daily-question"].tab],
        nativeKinds: new Set<DeckTabKind>([
            "daily-question",
            "random",
            "excerpts",
            "flashcards"
        ]),
        builtinOptions: ["daily-question", "random", "excerpts", "flashcards"]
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

let currentTabDrag: ActiveDeckTabDrag | null = null;
let externalDragListenersBound = false;

type ExternalDropSide = "before" | "after" | "left" | "right";

const OUTER_DROP_EDGE_PX = 14;

let dragLineEl: HTMLDivElement | null = null;

function hideExternalDragVisuals(): void {
    if (dragLineEl) {
        dragLineEl.remove();
        dragLineEl = null;
    }
}

function renderExternalDropOverlay(targetEl: HTMLElement, side: ExternalDropSide): void {
    if (typeof document === "undefined" || !document.body) return;

    // 挂载在 document.body 的视口级晶金落位线（免疫主题 ::after 覆盖与 overflow 裁剪）
    if (!dragLineEl) {
        const line = document.createElement("div");
        line.className = "index-home-drop-line";
        document.body.appendChild(line);
        dragLineEl = line;
    }
    const r = targetEl.getBoundingClientRect();
    const isHorizontal = side === "before" || side === "after";
    dragLineEl.classList.toggle("is-horizontal", isHorizontal);
    dragLineEl.classList.toggle("is-vertical", !isHorizontal);
    if (side === "before") {
        dragLineEl.style.left = `${Math.round(r.left + 8)}px`;
        dragLineEl.style.top = `${Math.round(r.top - 7)}px`;
        dragLineEl.style.width = `${Math.max(24, Math.round(r.width - 16))}px`;
        dragLineEl.style.height = "2.5px";
    } else if (side === "after") {
        dragLineEl.style.left = `${Math.round(r.left + 8)}px`;
        dragLineEl.style.top = `${Math.round(r.bottom + 4)}px`;
        dragLineEl.style.width = `${Math.max(24, Math.round(r.width - 16))}px`;
        dragLineEl.style.height = "2.5px";
    } else if (side === "left") {
        dragLineEl.style.left = `${Math.round(r.left - 9)}px`;
        dragLineEl.style.top = `${Math.round(r.top + 8)}px`;
        dragLineEl.style.width = "2.5px";
        dragLineEl.style.height = `${Math.max(24, Math.round(r.height - 16))}px`;
    } else {
        dragLineEl.style.left = `${Math.round(r.right + 6)}px`;
        dragLineEl.style.top = `${Math.round(r.top + 8)}px`;
        dragLineEl.style.width = "2.5px";
        dragLineEl.style.height = `${Math.max(24, Math.round(r.height - 16))}px`;
    }
}

export function getActiveDeckTabDrag(): ActiveDeckTabDrag | null {
    return currentTabDrag;
}

export function clearExternalProtyleDropIndicator(): void {
    hideExternalDragVisuals();
    if (currentTabDrag) {
        currentTabDrag.externalDrop = null;
    }
}

function isInCardInternalZone(hitEl: HTMLElement | null, clientX: number, clientY: number): boolean {
    const hitPanel = hitEl?.closest<HTMLElement>(".focus-panel");
    if (!hitPanel) return false;
    // 光标落在页签栏内时始终交由卡片内部处理（排序 / 金色预览占位 / 芯片固定）
    if (hitEl?.closest(".tabs-bar-wrap")) return true;
    const pr = hitPanel.getBoundingClientRect();
    return (
        clientY >= pr.top + OUTER_DROP_EDGE_PX &&
        clientY <= pr.bottom - OUTER_DROP_EDGE_PX &&
        clientX >= pr.left + OUTER_DROP_EDGE_PX &&
        clientX <= pr.right - OUTER_DROP_EDGE_PX
    );
}

function resolveActiveProtyleForDrag(
    drag: ActiveDeckTabDrag,
    hitEl: HTMLElement | null
): HTMLElement | null {
    // 1. 优先使用光标当前所在的可见主 Protyle（排除文档标题等嵌套 FragmentEditor）
    const hitProtyle = hitEl?.closest<HTMLElement>(".protyle:not(.protyle-lite-fragment)");
    if (hitProtyle && hitProtyle.getBoundingClientRect().height > 0) {
        return hitProtyle;
    }
    // 2. 其次直接使用发起拖拽的源卡片所属 Protyle（免疫多标签/隐藏主页副本干扰，也支持普通文档）
    if (drag.sourceProtyleEl && drag.sourceProtyleEl.isConnected && drag.sourceProtyleEl.getBoundingClientRect().height > 0) {
        return drag.sourceProtyleEl;
    }
    // 3. 兜底查找可见的主页 Protyle（过滤 0 高度隐藏节点）
    const candidates = Array.from(document.querySelectorAll<HTMLElement>('.protyle[data-index-home="true"]'));
    return candidates.find(el => el.getBoundingClientRect().height > 0) || null;
}

function resolveClosestChildInVerticalContainer(
    container: HTMLElement,
    clientY: number
): { el: HTMLElement; blockId: string; side: "before" | "after" } | null {
    const children = Array.from(container.querySelectorAll<HTMLElement>(":scope > [data-node-id]"));
    let best: { el: HTMLElement; blockId: string; side: "before" | "after"; dist: number } | null = null;
    for (const blk of children) {
        const id = blk.getAttribute("data-node-id") || "";
        if (!id) continue;
        const rect = blk.getBoundingClientRect();
        if (rect.height <= 0) continue;
        const mid = rect.top + rect.height * 0.5;
        const dist = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : Math.abs(clientY - mid);
        if (!best || dist < best.dist) {
            best = { el: blk, blockId: id, side: clientY < mid ? "before" : "after", dist };
        }
    }
    return best ? { el: best.el, blockId: best.blockId, side: best.side } : null;
}

function resolveProtyleDropTarget(
    wysiwyg: HTMLElement,
    clientX: number,
    clientY: number,
    hitEl: HTMLElement | null
): { el: HTMLElement; blockId: string; side: ExternalDropSide } | null {
    // 1. 直接命中某个非超级块内容块（含多栏超级块内的单列卡片或纵排子卡）
    const directBlock = hitEl?.closest<HTMLElement>('[data-node-id]:not(.protyle-wysiwyg)');
    if (directBlock && wysiwyg.contains(directBlock)) {
        const blockType = directBlock.getAttribute("data-type");
        const blockId = directBlock.getAttribute("data-node-id") || "";

        if (blockType !== "NodeSuperBlock" && blockId) {
            const parentSb = directBlock.parentElement?.classList.contains("sb") ? directBlock.parentElement : null;
            const isDirectColChild = parentSb?.getAttribute("data-sb-layout") === "col";
            const rect = directBlock.getBoundingClientRect();

            if (isDirectColChild && parentSb) {
                const colEdge = Math.min(48, rect.width * 0.25);
                if (clientX < rect.left + colEdge) {
                    return { el: directBlock, blockId, side: "left" };
                }
                if (clientX > rect.right - colEdge) {
                    return { el: directBlock, blockId, side: "right" };
                }
                const parentId = parentSb.getAttribute("data-node-id") || "";
                if (parentId) {
                    return {
                        el: parentSb,
                        blockId: parentId,
                        side: clientY < rect.top + rect.height * 0.5 ? "before" : "after"
                    };
                }
            }

            return {
                el: directBlock,
                blockId,
                side: clientY < rect.top + rect.height * 0.5 ? "before" : "after"
            };
        }

        // 2. 光标落在超级块间隙（例如 .sb__resize 分栏缝隙或纵排卡片缝隙）
        if (blockType === "NodeSuperBlock" && blockId) {
            const layout = directBlock.getAttribute("data-sb-layout");
            const sbRect = directBlock.getBoundingClientRect();
            if (layout === "row") {
                return resolveClosestChildInVerticalContainer(directBlock, clientY);
            }
            if (layout === "col") {
                if (clientY < sbRect.top + OUTER_DROP_EDGE_PX) {
                    return { el: directBlock, blockId, side: "before" };
                }
                if (clientY > sbRect.bottom - OUTER_DROP_EDGE_PX) {
                    return { el: directBlock, blockId, side: "after" };
                }
                const cols = Array.from(directBlock.querySelectorAll<HTMLElement>(":scope > [data-node-id]"));
                let bestCol: { el: HTMLElement; id: string; side: "left" | "right"; dist: number } | null = null;
                for (const col of cols) {
                    const cid = col.getAttribute("data-node-id") || "";
                    if (!cid) continue;
                    const cr = col.getBoundingClientRect();
                    if (cr.width <= 0) continue;
                    const midX = cr.left + cr.width * 0.5;
                    const dist = clientX < cr.left ? cr.left - clientX : clientX > cr.right ? clientX - cr.right : Math.abs(clientX - midX);
                    if (!bestCol || dist < bestCol.dist) {
                        bestCol = { el: col, id: cid, side: clientX < midX ? "left" : "right", dist };
                    }
                }
                if (bestCol) {
                    return { el: bestCol.el, blockId: bestCol.id, side: bestCol.side };
                }
            }
        }
    }

    // 3. 光标落在卡片外空白画布或两侧留白：吸附最近的顶层块（若位于横排超级块左右外侧则吸附为新增左右栏）
    const topHit = resolveClosestChildInVerticalContainer(wysiwyg, clientY);
    if (topHit && topHit.el.getAttribute("data-type") === "NodeSuperBlock" && topHit.el.getAttribute("data-sb-layout") === "col") {
        const sbRect = topHit.el.getBoundingClientRect();
        if (clientY >= sbRect.top + OUTER_DROP_EDGE_PX && clientY <= sbRect.bottom - OUTER_DROP_EDGE_PX) {
            const cols = Array.from(topHit.el.querySelectorAll<HTMLElement>(":scope > [data-node-id]"));
            if (cols.length > 0 && clientX < sbRect.left) {
                const firstId = cols[0].getAttribute("data-node-id") || "";
                if (firstId) return { el: cols[0], blockId: firstId, side: "left" };
            }
            if (cols.length > 0 && clientX > sbRect.right) {
                const last = cols[cols.length - 1];
                const lastId = last.getAttribute("data-node-id") || "";
                if (lastId) return { el: last, blockId: lastId, side: "right" };
            }
        }
    }
    return topHit;
}

function handleDocumentDragOverCapture(ev: DragEvent): void {
    const drag = currentTabDrag;
    if (!drag) return;

    const hitEl = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null) || (ev.target as HTMLElement | null);
    const activeProtyle = resolveActiveProtyleForDrag(drag, hitEl);
    // 必须严格取直属正文编辑区 `:scope > .protyle-content > .protyle-wysiwyg`：
    // 思源 v3.9 的 .protyle-top > .protyle-title 内嵌了 DocumentTitleEditor，其内部也带有 .protyle-wysiwyg，
    // 且主页下 .protyle-top 为 display:none；若用 querySelector(".protyle-wysiwyg") 会误命中被隐藏的 1 行标题编辑器！
    const activeWysiwyg =
        activeProtyle?.querySelector<HTMLElement>(":scope > .protyle-content > .protyle-wysiwyg") || null;

    if (!activeProtyle || !activeWysiwyg) {
        clearExternalProtyleDropIndicator();
        return;
    }

    // 卡片内部区域（合并/排序/金色页签预览）：放行给卡片自身的 Svelte 事件处理器
    if (isInCardInternalZone(hitEl, ev.clientX, ev.clientY)) {
        clearExternalProtyleDropIndicator();
        return;
    }

    // 锁定态不允许向文档拆分/搬迁块
    const isLocked =
        activeProtyle.getAttribute("data-index-home-locked") === "true" ||
        activeWysiwyg.getAttribute("contenteditable") === "false";
    if (isLocked) {
        clearExternalProtyleDropIndicator();
        return;
    }

    const hit = resolveProtyleDropTarget(activeWysiwyg, ev.clientX, ev.clientY, hitEl);
    if (!hit) {
        clearExternalProtyleDropIndicator();
        return;
    }

    // 单页签卡片拖动到自身边缘无意义，直接忽略
    if (!drag.spawnOnly && drag.sourceTabCount <= 1 && hit.blockId === drag.sourceBlockId) {
        clearExternalProtyleDropIndicator();
        return;
    }

    drag.clearCardHover?.();
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.dataTransfer) {
        ev.dataTransfer.dropEffect = drag.spawnOnly ? "copy" : "move";
    }

    renderExternalDropOverlay(hit.el, hit.side);

    drag.externalDrop = {
        targetBlockId: hit.blockId,
        position: hit.side === "before" || hit.side === "left" ? "before" : "after"
    };
}

function handleDocumentDropCapture(ev: DragEvent): void {
    const drag = currentTabDrag;
    if (!drag || !drag.externalDrop) return;
    ev.preventDefault();
    ev.stopPropagation();
}

function bindExternalDragListeners(): void {
    if (externalDragListenersBound || typeof document === "undefined") return;
    externalDragListenersBound = true;
    // 必须使用 capture=true：思源 customBlockRender.ts 在 .custom-block__content 上对 dragover/drop 调用了 stopPropagation()
    document.addEventListener("dragover", handleDocumentDragOverCapture, true);
    document.addEventListener("drop", handleDocumentDropCapture, true);
}

function unbindExternalDragListeners(): void {
    if (!externalDragListenersBound || typeof document === "undefined") return;
    externalDragListenersBound = false;
    document.removeEventListener("dragover", handleDocumentDragOverCapture, true);
    document.removeEventListener("drop", handleDocumentDropCapture, true);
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
        case "pomodoro": return "🍅";
        case "today-overview": return "📊";
        case "heatmap": return "🗓";
        case "time-progress": return "⏳";
        case "knowledge-hub": return "🔥";
        case "flashcards": return "🃏";
        case "random": return "🎲";
        case "excerpts": return "💬";
        case "daily-question": return "🪞";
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
