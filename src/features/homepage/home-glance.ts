/**
 * home-glance.ts
 * Zen Glance 轻量预览浮窗单例控制器：
 * 在主页之上居中弹出文档（live Protyle）或网页（<webview>）预览，
 * 不占用思源页签栏；Esc / 点击遮罩即关，点击「↗ 转为页签」一键升格为正式页签。
 */

import type { App } from "siyuan";
import HomeGlanceModal, { type GlanceTarget } from "./HomeGlanceModal.svelte";
import { normalizeExternalUrl } from "./home-actions";
import { getLiveHomeGlobalSettings, isGlanceDefaultForZone, notifyHomeDataChanged, type HomeClickZone } from "./home-ui";
import { fetchDocModStamp } from "./home-utils";
import { supportsInAppWebview } from "./web-tab";

let activeMount: { instance: HomeGlanceModal; host: HTMLElement; onClose?: () => void } | null = null;

function allocateGlanceZIndex(): number {
    const sy = (window as unknown as { siyuan?: { zIndex?: number } }).siyuan;
    if (sy && typeof sy.zIndex === "number") {
        // 必须高于主页舞台 .index-home-overlay (2000)，同时回写 siyuan.zIndex 让预览内弹出的思源菜单/浮窗始终盖在预览之上
        sy.zIndex = Math.max(sy.zIndex + 1, 2100);
        return sy.zIndex;
    }
    return 2100;
}

export function isHomeGlanceOpen(): boolean {
    return activeMount !== null;
}

export function closeHomeGlance(): void {
    if (!activeMount) return;
    const current = activeMount;
    activeMount = null;
    try {
        current.instance.$destroy();
    } finally {
        current.host.remove();
        current.onClose?.();
    }
}

export function openHomeGlance(target: GlanceTarget, onClose?: () => void): void {
    if (typeof document === "undefined") return;

    if (target.kind === "url") {
        const cleanUrl = normalizeExternalUrl(target.url);
        if (!cleanUrl) return;
        if (!supportsInAppWebview()) {
            window.open(cleanUrl, "_blank", "noopener,noreferrer");
            return;
        }
        target = { ...target, url: cleanUrl };
    } else if (!target.blockId) {
        return;
    }

    closeHomeGlance();

    const host = document.createElement("div");
    document.body.appendChild(host);
    const zIndex = allocateGlanceZIndex();

    try {
        const instance = new HomeGlanceModal({
            target: host,
            props: { target, zIndex }
        });
        instance.$on("close", () => closeHomeGlance());
        activeMount = { instance, host, onClose };
    } catch (err) {
        console.error("[Index:Glance] modal mount failed", err);
        host.remove();
    }
}

/**
 * 根据全局 `clickOpenMode`、点击区域 `zone` 与本次是否按住 Option/Alt 键，判断是否走悬浮预览/悬浮复习。
 * - `smart`（默认）：快速跳转栏与快捷方式单击开页签、其余栏位单击走悬浮；⌥+点击反向切换；
 * - `glance`：全部单击走悬浮，⌥+点击走页签；
 * - `tab`：全部单击走页签，⌥+点击走悬浮。
 */
export function shouldUseGlance(altKey: boolean, zone: HomeClickZone = "other"): boolean {
    const preferGlance = isGlanceDefaultForZone(getLiveHomeGlobalSettings().clickOpenMode, zone);
    return preferGlance ? !altKey : altKey;
}

export function handleGlanceClick(
    ev: MouseEvent,
    onGlance: () => void,
    onNormal: () => void,
    zone: HomeClickZone = "other"
): void {
    if (ev.altKey) {
        ev.preventDefault();
        ev.stopPropagation();
    }
    if (shouldUseGlance(ev.altKey, zone)) {
        onGlance();
        return;
    }
    onNormal();
}

export function glanceDoc(app: App, blockId: string, title?: string, isDoc = true, onClose?: () => void): void {
    if (!blockId) return;
    openHomeGlance({ kind: "doc", app, blockId, title, isDoc }, onClose);
}

/** 打开文档/块悬浮预览，并在关闭后检测文档是否发生改动（改动则自动广播 `doc` 刷新事件） */
export function glanceDocTrackEdit(
    app: App,
    blockId: string,
    rootId: string,
    title?: string,
    onModified?: () => void
): void {
    if (!blockId || !rootId) return;
    const beforePromise = fetchDocModStamp(rootId);
    openHomeGlance(
        { kind: "doc", app, blockId, title, isDoc: blockId === rootId },
        () => {
            void (async () => {
                const before = await beforePromise;
                await new Promise(resolve => setTimeout(resolve, 160));
                const after = await fetchDocModStamp(rootId);
                if (before && after && after !== before) {
                    notifyHomeDataChanged("doc");
                    onModified?.();
                }
            })();
        }
    );
}

export function glanceBlock(app: App, item: { id: string; rootId?: string; type?: string; title?: string }): void {
    if (!item?.id) return;
    const isDoc = item.type === "d" || !item.rootId || item.id === item.rootId;
    openHomeGlance({ kind: "doc", app, blockId: item.id, title: item.title, isDoc });
}

export function glanceUrl(app: App, url: string, title?: string): void {
    if (!url) return;
    openHomeGlance({ kind: "url", app, url, title });
}

