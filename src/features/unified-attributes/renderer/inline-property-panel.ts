/**
 * inline-property-panel.ts
 *
 * 页面级 Property Panel（挂载于 .protyle-title 下方）与块级悬浮 Property Popover 管理器
 */

import InlinePropertyEditor from "./InlinePropertyEditor.svelte";
import { parsePhysicalAttrKey } from "../core/supertag-schema";

interface MountedPanelRecord {
    docId: string;
    sig: string;
    instance: any;
    hostEl: HTMLElement;
}

const pagePanels = new WeakMap<HTMLElement, MountedPanelRecord>();

let activePopoverHost: HTMLElement | null = null;
let activePopoverInstance: any = null;
let outsideClickHandler: ((e: MouseEvent) => void) | null = null;
let escKeyHandler: ((e: KeyboardEvent) => void) | null = null;

/**
 * 在文档标题下方挂载或更新 Page Property Panel（仅当文档挂载了 Supertag 时显示）
 */
export function syncPagePropertyPanel(
    docId: string,
    titleEl: HTMLElement,
    tags: string[],
    onSaved?: (blockId: string, rawKey: string, val: string) => void
) {
    if (!titleEl || !docId) return;

    const existing = pagePanels.get(titleEl);

    if (tags.length === 0) {
        if (existing) {
            try { existing.instance.$destroy(); } catch {}
            existing.hostEl.remove();
            pagePanels.delete(titleEl);
        } else {
            titleEl.querySelector(".indexos-page-property-panel")?.remove();
        }
        return;
    }

    const sig = `${docId}|${tags.join(",")}`;
    if (existing && existing.sig === sig && titleEl.contains(existing.hostEl)) {
        return;
    }

    if (existing) {
        try { existing.instance.$destroy(); } catch {}
        existing.hostEl.remove();
        pagePanels.delete(titleEl);
    }

    titleEl.querySelectorAll(".indexos-page-property-panel").forEach(el => el.remove());

    const hostEl = document.createElement("div");
    hostEl.className = "indexos-page-property-panel";
    hostEl.setAttribute("contenteditable", "false");
    titleEl.appendChild(hostEl);

    const instance = new InlinePropertyEditor({
        target: hostEl,
        props: {
            blockId: docId,
            mode: "page",
            onSaved
        }
    });

    pagePanels.set(titleEl, { docId, sig, instance, hostEl });
}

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

export interface InlinePropPillData {
    rawKey: string;
    label: string;
    value: string;
}

const IGNORED_INLINE_ATTRS = new Set([
    "custom-supertags",
    "custom-task",
    "custom-index-task",
    "custom-task-status",
    "custom-index-buttons",
    "custom-index-av-vault",
    "custom-index-av-vault-av",
    "custom-supertag-tag",
    "custom-supertag-id",
    "custom-riff-decks"
]);

/**
 * 从块 DOM 属性中提取当前有值的受管属性，用于块右上角紧凑胶囊展示（最多 3 个）
 */
export function extractInlinePropertyPills(blockEl: HTMLElement, cleanTags: string[]): InlinePropPillData[] {
    if (!blockEl?.attributes || cleanTags.length === 0) return [];

    const tagSet = new Set(cleanTags.map(t => t.toLowerCase()));
    const pills: InlinePropPillData[] = [];

    for (let i = 0; i < blockEl.attributes.length; i++) {
        const attr = blockEl.attributes[i];
        const name = attr.name;
        const val = (attr.value || "").trim();
        if (!val || !name.startsWith("custom-") || IGNORED_INLINE_ATTRS.has(name)) continue;

        const parsed = parsePhysicalAttrKey(name);
        if (!parsed) continue;
        if (parsed.tagName && !tagSet.has(parsed.tagName.toLowerCase())) continue;
        if (!parsed.tagName) continue;

        pills.push({
            rawKey: name,
            label: parsed.propertyName,
            value: val
        });
        if (pills.length >= 3) break;
    }

    return pills;
}
