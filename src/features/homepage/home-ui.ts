/**
 * home-ui.ts
 * 主页组件共享 UI 工具：Portal 挂载、弹窗 ESC 拦截与中英双语轻量助手。
 */

export type SearchEnterAction = "daily" | "agent" | "none";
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
