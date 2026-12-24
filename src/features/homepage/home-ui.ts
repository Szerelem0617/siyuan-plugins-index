/**
 * home-ui.ts
 * 主页组件共享 UI 工具：Portal 挂载、弹窗 ESC 拦截与中英双语轻量助手。
 */

export type SearchEnterAction = "search" | "none";
export type UrlOpenMode = "external" | "tab";
export type ShortcutUrlOpenMode = "inherit" | UrlOpenMode;
export type ShortcutKind = "doc" | "url" | "cmd";
export type SubtitleMode = "greeting" | "quote" | "custom";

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

export interface HeroSearchRuntimeConfig {
    shortcuts: HomeShortcut[];
    enterAction: SearchEnterAction;
    dailyNotebookId: string;
    urlOpenMode: UrlOpenMode;
}

let liveHeroSearchConfig: HeroSearchRuntimeConfig = {
    shortcuts: [],
    enterAction: "search",
    dailyNotebookId: "",
    urlOpenMode: "external"
};

export function setLiveHeroSearchConfig(next: HeroSearchRuntimeConfig): void {
    liveHeroSearchConfig = { ...next, shortcuts: [...next.shortcuts] };
}

export function getLiveHeroSearchConfig(): HeroSearchRuntimeConfig {
    return liveHeroSearchConfig;
}

export function parseHeroSearchConfigFromKramdown(kramdown?: string): HeroSearchRuntimeConfig | null {
    if (!kramdown) return null;
    const match = kramdown.match(/;;;[^/\n]+\/home-hero\r?\n([\s\S]*?)\r?\n;;;/);
    if (!match?.[1]) return null;
    try {
        const p = JSON.parse(match[1].trim());
        if (!p || typeof p !== "object") return null;
        return {
            shortcuts: Array.isArray(p.shortcuts) ? p.shortcuts.filter((s: any) => s && s.id && s.target && s.label) : [],
            enterAction: p.enterAction === "none" ? "none" : "search",
            dailyNotebookId: typeof p.dailyNotebookId === "string" ? p.dailyNotebookId : "",
            urlOpenMode: p.urlOpenMode === "tab" ? "tab" : "external"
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
