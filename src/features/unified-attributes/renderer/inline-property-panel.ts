/**
 * inline-property-panel.ts
 *
 * 块/页面级悬浮 Property Popover 管理器（点击 Supertag 胶囊弹出）
 */

import InlinePropertyEditor from "./InlinePropertyEditor.svelte";

let activePopoverHost: HTMLElement | null = null;
let activePopoverInstance: any = null;
let outsideClickHandler: ((e: MouseEvent) => void) | null = null;
let escKeyHandler: ((e: KeyboardEvent) => void) | null = null;

/**
 * 关闭当前打开的块级属性悬浮面板
 */
export function closeBlockPropertyPopover() {
    if (outsideClickHandler) {
        document.removeEventListener("mousedown", outsideClickHandler, true);
        outsideClickHandler = null;
    }
    if (escKeyHandler) {
        document.removeEventListener("keydown", escKeyHandler, true);
        escKeyHandler = null;
    }
    if (activePopoverInstance) {
        try { activePopoverInstance.$destroy(); } catch {}
        activePopoverInstance = null;
    }
    if (activePopoverHost) {
        activePopoverHost.remove();
        activePopoverHost = null;
    }
}

/**
 * 在目标块下方弹出悬浮 Property Popover（不侵入块 DOM）
 */
export function openBlockPropertyPopover(
    blockId: string,
    anchorEl: HTMLElement,
    onSaved?: (blockId: string, rawKey: string, val: string) => void
) {
    closeBlockPropertyPopover();

    const rect = anchorEl.getBoundingClientRect();
    const hostEl = document.createElement("div");
    hostEl.className = "indexos-block-property-popover";

    const popWidth = 310;
    const left = Math.max(10, Math.min(rect.left, window.innerWidth - popWidth - 12));
    let top = rect.bottom + 6;
    if (top + 260 > window.innerHeight) {
        top = Math.max(12, rect.top - 240);
    }

    hostEl.style.cssText = `position: fixed; z-index: 9998; left: ${left}px; top: ${top}px;`;
    document.body.appendChild(hostEl);

    const instance = new InlinePropertyEditor({
        target: hostEl,
        props: {
            blockId,
            mode: "popover",
            onClose: closeBlockPropertyPopover,
            onSaved
        }
    });

    activePopoverHost = hostEl;
    activePopoverInstance = instance;

    outsideClickHandler = (e: MouseEvent) => {
        const target = e.target as Node | null;
        if (target && hostEl.contains(target)) return;
        const active = document.activeElement as HTMLElement | null;
        if (active && hostEl.contains(active)) {
            active.blur();
        }
        setTimeout(() => closeBlockPropertyPopover(), 30);
    };
    escKeyHandler = (e: KeyboardEvent) => {
        if (e.key === "Escape") closeBlockPropertyPopover();
    };

    setTimeout(() => {
        if (outsideClickHandler) document.addEventListener("mousedown", outsideClickHandler, true);
        if (escKeyHandler) document.addEventListener("keydown", escKeyHandler, true);
    }, 0);
}

export {};
