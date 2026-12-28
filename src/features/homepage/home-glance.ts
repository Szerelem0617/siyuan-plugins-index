/**
 * home-glance.ts
 * Zen Glance 轻量预览浮窗单例控制器：
 * 在主页之上居中弹出文档（live Protyle）或网页（<webview>）预览，
 * 不占用思源页签栏；Esc / 点击遮罩即关，点击「↗ 转为页签」一键升格为正式页签。
 */

import type { App } from "siyuan";
import HomeGlanceModal, { type GlanceTarget } from "./HomeGlanceModal.svelte";
import { normalizeExternalUrl } from "./home-actions";
import { supportsInAppWebview } from "./web-tab";

let activeMount: { instance: HomeGlanceModal; host: HTMLElement } | null = null;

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
    }
}

export function openHomeGlance(target: GlanceTarget): void {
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
        activeMount = { instance, host };
    } catch (err) {
        console.error("[Index:Glance] modal mount failed", err);
        host.remove();
    }
}

export function handleGlanceClick(
    ev: MouseEvent,
    onGlance: () => void,
    onNormal: () => void,
    _source?: string
): void {
    if (ev.altKey) {
        ev.preventDefault();
        ev.stopPropagation();
        onGlance();
        return;
    }
    onNormal();
}

export function glanceDoc(app: App, blockId: string, title?: string, isDoc = true): void {
    if (!blockId) return;
    openHomeGlance({ kind: "doc", app, blockId, title, isDoc });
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

