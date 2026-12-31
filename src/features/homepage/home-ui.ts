/**
 * home-ui.ts
 * 主页组件共享 UI 工具：全局运行时配置、Portal 挂载、弹窗 ESC 拦截与中英双语轻量助手。
 */

import { openEmoji } from "siyuan";

export type HomeThemeStyle = "crystal" | "calm-blue" | "native";
export type HomeClickOpenMode = "smart" | "glance" | "tab";
export type HomeClickZone = "jump" | "other";
export type UrlOpenMode = "external" | "tab" | "split";
export type ShortcutUrlOpenMode = "inherit" | UrlOpenMode;
export type ShortcutKind = "doc" | "url" | "cmd";
export type HeroTitleMode = "brand" | "clock" | "custom";
export type SubtitleMode = "greeting" | "quote" | "custom";
export type OmniSearchEngine = "siyuan" | "baidu" | "google";

export interface HomeShortcut {
    id: string;
    kind: ShortcutKind;
    label: string;
    target: string;
    icon?: string;
    iconIsImage?: boolean;
    openMode?: ShortcutUrlOpenMode;
    cmdParams?: Record<string, unknown>;
}

export interface HomeGlobalSettings {
    themeStyle: HomeThemeStyle;
    clickOpenMode: HomeClickOpenMode;
    urlOpenMode: UrlOpenMode;
    dailyNotebookId: string;
}

export interface HeroSearchRuntimeConfig {
    shortcuts: HomeShortcut[];
    dailyNotebookId: string;
    urlOpenMode: UrlOpenMode;
    searchEngine: OmniSearchEngine;
}

let liveGlobalSettings: HomeGlobalSettings = {
    themeStyle: "crystal",
    clickOpenMode: "smart",
    urlOpenMode: "external",
    dailyNotebookId: ""
};

let liveHeroShortcuts: HomeShortcut[] = [];
let liveHeroSearchEngine: OmniSearchEngine = "siyuan";
let leaveHomepageHandler: ((options?: { splitRight?: boolean }) => void) | null = null;
let addHeroUrlShortcutHandler: ((url: string, label: string) => "added" | "exists") | null = null;

export type HomeDataChangeScope = "todo" | "habit" | "pomodoro" | "flashcard" | "doc" | "timeplan";
export interface HomeDataChangeDetail {
    optimistic?: boolean;
    todoChecked?: boolean;
    fromPending?: boolean;
}
const globalListeners = new Set<(settings: HomeGlobalSettings) => void>();
const dataChangeListeners = new Set<(scope: HomeDataChangeScope, detail?: HomeDataChangeDetail) => void>();
const homeEnterListeners = new Set<() => void>();
let lastHomeEnterMs = 0;
type FocusTabHandler = (kind: string) => boolean;
const focusTabHandlers = new Set<FocusTabHandler>();
type OpenWeeklyPlanHandler = () => { handled: boolean; preferred: boolean };
const openWeeklyPlanHandlers = new Set<OpenWeeklyPlanHandler>();
const weeklyReviewSubtabListeners = new Set<(subtab: "review" | "plan") => void>();
let pendingWeeklyReviewSubtab: "review" | "plan" | null = null;

export function notifyHomeDataChanged(scope: HomeDataChangeScope, detail?: HomeDataChangeDetail): void {
    for (const fn of dataChangeListeners) fn(scope, detail);
}

export function onHomeDataChanged(fn: (scope: HomeDataChangeScope, detail?: HomeDataChangeDetail) => void): () => void {
    dataChangeListeners.add(fn);
    return () => dataChangeListeners.delete(fn);
}

export function notifyHomeEntered(): void {
    const now = Date.now();
    if (now - lastHomeEnterMs < 600) return;
    lastHomeEnterMs = now;
    for (const fn of homeEnterListeners) fn();
}

export function onHomeEntered(fn: () => void): () => void {
    homeEnterListeners.add(fn);
    return () => homeEnterListeners.delete(fn);
}

export function registerFocusHomepageTabHandler(fn: FocusTabHandler): () => void {
    focusTabHandlers.add(fn);
    return () => focusTabHandlers.delete(fn);
}

export function requestFocusHomepageTab(kind: string): boolean {
    for (const fn of focusTabHandlers) {
        if (fn(kind)) return true;
    }
    return false;
}

export function registerOpenWeeklyPlanHandler(fn: OpenWeeklyPlanHandler): () => void {
    openWeeklyPlanHandlers.add(fn);
    return () => openWeeklyPlanHandlers.delete(fn);
}

export function onWeeklyReviewSubtabRequested(fn: (subtab: "review" | "plan") => void): () => void {
    weeklyReviewSubtabListeners.add(fn);
    return () => weeklyReviewSubtabListeners.delete(fn);
}

export function consumePendingWeeklyReviewSubtab(): "review" | "plan" | null {
    const val = pendingWeeklyReviewSubtab;
    pendingWeeklyReviewSubtab = null;
    return val;
}

/** 从「今日执行」一键跳转到「每周回顾 → 规划」（若主页尚未添加该页签则自动创建） */
export function requestOpenWeeklyPlan(): boolean {
    pendingWeeklyReviewSubtab = "plan";
    for (const fn of weeklyReviewSubtabListeners) fn("plan");
    if (requestFocusHomepageTab("weekly-review")) return true;
    // 优先交给「知识回顾」卡片自动创建页签，其次由任意可见卡片承接
    const handlers = Array.from(openWeeklyPlanHandlers);
    for (const fn of handlers) {
        const res = fn();
        if (res.preferred && res.handled) return true;
    }
    for (const fn of handlers) {
        const res = fn();
        if (res.handled) return true;
    }
    return false;
}

export function registerLeaveHomepageHandler(fn: ((options?: { splitRight?: boolean }) => void) | null): void {
    leaveHomepageHandler = fn;
}

export function notifyLeaveHomepage(options?: { splitRight?: boolean }): void {
    leaveHomepageHandler?.(options);
}

export function registerAddHeroUrlShortcutHandler(
    fn: ((url: string, label: string) => "added" | "exists") | null
): void {
    addHeroUrlShortcutHandler = fn;
}

export function addUrlShortcutToHomepage(url: string, label: string): "added" | "exists" | "unavailable" {
    if (!addHeroUrlShortcutHandler) return "unavailable";
    return addHeroUrlShortcutHandler(url, label);
}

export function setLiveHomeThemeStyle(style: HomeThemeStyle): void {
    setLiveHomeGlobalSettings({ ...liveGlobalSettings, themeStyle: style });
}

export function getLiveHomeThemeStyle(): HomeThemeStyle {
    return liveGlobalSettings.themeStyle;
}

export function setLiveHomeGlobalSettings(next: HomeGlobalSettings): void {
    liveGlobalSettings = { ...next };
    for (const fn of globalListeners) fn(liveGlobalSettings);
}

export function getLiveHomeGlobalSettings(): HomeGlobalSettings {
    return liveGlobalSettings;
}

export function subscribeHomeGlobalSettings(fn: (settings: HomeGlobalSettings) => void): () => void {
    globalListeners.add(fn);
    return () => globalListeners.delete(fn);
}

/** Svelte 可直接 `$homeClickOpenMode` 订阅的全局点击打开方式只读 Store */
export const homeClickOpenMode = {
    subscribe(run: (mode: HomeClickOpenMode) => void): () => void {
        let last = liveGlobalSettings.clickOpenMode;
        run(last);
        return subscribeHomeGlobalSettings((s) => {
            if (s.clickOpenMode === last) return;
            last = s.clickOpenMode;
            run(last);
        });
    }
};

export function parseHomeThemeStyle(raw: unknown): HomeThemeStyle {
    if (raw === "calm-blue" || raw === "native") return raw;
    return "crystal";
}

export function parseHomeClickOpenMode(raw: unknown): HomeClickOpenMode {
    if (raw === "glance" || raw === "tab") return raw;
    return "smart";
}

/** 判定某个区域在当前全局设置下，直接单击是否默认走悬浮窗（智能模式下：快速跳转栏走页签，其余栏位走悬浮） */
export function isGlanceDefaultForZone(
    mode: HomeClickOpenMode,
    zone: HomeClickZone = "other"
): boolean {
    if (mode === "glance") return true;
    if (mode === "tab") return false;
    return zone !== "jump";
}

/** 统一生成符合当前 `clickOpenMode` 与栏位的点击提示文案 */
export function clickOpenHint(
    mode: HomeClickOpenMode,
    zone: HomeClickZone = "other",
    glanceLabelZh = "点击悬浮预览",
    tabLabelZh = "点击开页签",
    glanceLabelEn = "Click to Glance",
    tabLabelEn = "Click to open tab"
): string {
    return isGlanceDefaultForZone(mode, zone)
        ? ht(`${glanceLabelZh} · ⌥+${tabLabelZh}`, `${glanceLabelEn} · Alt+${tabLabelEn}`)
        : ht(`${tabLabelZh} · ⌥+${glanceLabelZh}`, `${tabLabelEn} · Alt+${glanceLabelEn}`);
}

export function parseUrlOpenMode(raw: unknown): UrlOpenMode {
    if (raw === "tab" || raw === "split") return raw;
    return "external";
}

export function parseSearchEngine(raw: unknown): OmniSearchEngine {
    if (raw === "baidu" || raw === "google") return raw;
    return "siyuan";
}

export function resolveUrlOpenBehavior(
    shortcutMode: ShortcutUrlOpenMode | undefined,
    defaultMode: UrlOpenMode,
    altKey = false
): { openInTab: boolean; splitRight: boolean } {
    if (altKey) return { openInTab: true, splitRight: true };
    const effective: UrlOpenMode =
        shortcutMode && shortcutMode !== "inherit" ? shortcutMode : defaultMode;
    return {
        openInTab: effective !== "external",
        splitRight: effective === "split"
    };
}

export function setLiveHeroSearchConfig(next: { shortcuts: HomeShortcut[]; searchEngine: OmniSearchEngine }): void {
    liveHeroShortcuts = [...next.shortcuts];
    liveHeroSearchEngine = next.searchEngine;
}

export function getLiveHeroSearchConfig(): HeroSearchRuntimeConfig {
    return {
        shortcuts: liveHeroShortcuts,
        searchEngine: liveHeroSearchEngine,
        dailyNotebookId: liveGlobalSettings.dailyNotebookId,
        urlOpenMode: liveGlobalSettings.urlOpenMode
    };
}

export function parseHeroSearchConfigFromKramdown(
    kramdown?: string
): { shortcuts: HomeShortcut[]; searchEngine: OmniSearchEngine } | null {
    if (!kramdown) return null;
    const match = kramdown.match(/;;;[^/\n]+\/home-hero\r?\n([\s\S]*?)\r?\n;;;/);
    if (!match?.[1]) return null;
    try {
        const p = JSON.parse(match[1].trim());
        if (!p || typeof p !== "object") return null;
        return {
            shortcuts: Array.isArray(p.shortcuts) ? p.shortcuts.filter((s: any) => s && s.id && s.target && s.label) : [],
            searchEngine: parseSearchEngine(p.searchEngine)
        };
    } catch {
        return null;
    }
}

export function isZhLocale(): boolean {
    const lang = String((window as any)?.siyuan?.config?.lang || "zh_CN").toLowerCase();
    return lang.startsWith("zh");
}

export function ht(zh: string, en: string): string {
    return isZhLocale() ? zh : en;
}

export function portalToBody(node: HTMLElement) {
    node.setAttribute("data-index-home-theme", liveGlobalSettings.themeStyle);
    const siyuan = (window as any)?.siyuan;
    if (typeof siyuan?.zIndex === "number") {
        node.style.zIndex = String(++siyuan.zIndex);
    }
    document.body.appendChild(node);
    return {
        destroy() {
            node.remove();
        }
    };
}

export function onModalEscape(ev: KeyboardEvent, close: () => void): void {
    ev.stopPropagation();
    if (ev.key === "Escape") {
        ev.preventDefault();
        close();
    }
}

export function openNativeEmojiPicker(
    ev: MouseEvent,
    onPicked: (rawEmoji: string) => void,
    hideCustomIcon = false
): void {
    const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    openEmoji({
        position: { x: rect.left, y: rect.bottom + 6 },
        hideDynamicIcon: true,
        hideCustomIcon,
        selectedCB: onPicked
    });
}
