/**
 * widget-popover.ts
 *
 * 行内标签徽章交互浮层（select_pill / mselect_pills 下拉、date_badge 日期选择器、number_pill 数值输入）
 */

import {
    updateWidgetItemAttr,
    resolveFieldSchemaFromBlock
} from "./display-widget";

let activePopoverEl: HTMLElement | null = null;
let cleanupListeners: (() => void) | null = null;

export function closeWidgetChecklistPopover() {
    if (cleanupListeners) {
        cleanupListeners();
        cleanupListeners = null;
    }
    if (activePopoverEl) {
        activePopoverEl.remove();
        activePopoverEl = null;
    }
}

function createPopoverShell(anchorEl: HTMLElement, width = 315): HTMLElement {
    closeWidgetChecklistPopover();

    const rect = anchorEl.getBoundingClientRect();
    const popover = document.createElement("div");
    popover.className = "indexos-widget-popover";
    const left = Math.min(rect.left, window.innerWidth - width - 16);
    const top = Math.min(rect.bottom + 6, window.innerHeight - 280);
    popover.style.cssText = `
        position: fixed;
        z-index: 9999;
        left: ${Math.max(10, left)}px;
        top: ${Math.max(10, top)}px;
        width: ${width}px;
        max-height: 360px;
        display: flex;
        flex-direction: column;
        background: var(--indexos-bg-card, var(--b3-theme-background));
        color: var(--indexos-text-main, var(--b3-theme-on-background));
        border: 1px solid var(--indexos-border-light, var(--b3-border-color));
        border-top: 3px solid var(--indexos-accent-primary, #28517F);
        border-radius: 8px;
        box-shadow: 0 10px 28px rgba(15, 36, 59, 0.18), 0 2px 6px rgba(15, 36, 59, 0.08);
        font-size: 12px;
        overflow: hidden;
    `;
    document.body.appendChild(popover);
    activePopoverEl = popover;

    const handleOutside = (e: MouseEvent) => {
        if (activePopoverEl && !activePopoverEl.contains(e.target as Node) && !anchorEl.contains(e.target as Node)) {
            closeWidgetChecklistPopover();
        }
    };
    const handleEsc = (e: KeyboardEvent) => {
        if (e.key === "Escape") closeWidgetChecklistPopover();
    };
    setTimeout(() => {
        document.addEventListener("mousedown", handleOutside);
        document.addEventListener("keydown", handleEsc);
    }, 0);
    cleanupListeners = () => {
        document.removeEventListener("mousedown", handleOutside);
        document.removeEventListener("keydown", handleEsc);
    };

    return popover;
}

/**
 * 行内单选/多选胶囊下拉选择器 (select_pill / mselect_pills)
 */
export async function openInlineSelectPopover(
    anchorEl: HTMLElement,
    blockId: string,
    blockEl: HTMLElement,
    attrKey: string,
    isMulti: boolean,
    onSaved: (nextVal: string) => void
): Promise<void> {
    const popover = createPopoverShell(anchorEl, 200);
    const schema = await resolveFieldSchemaFromBlock(blockEl, attrKey);
    const options = schema?.options || [];
    const curVal = blockEl.getAttribute(attrKey) || "";
    let selectedSet = new Set(isMulti ? curVal.split(/[,;\s]+/).filter(Boolean) : (curVal ? [curVal] : []));

    popover.innerHTML = "";
    const list = document.createElement("div");
    list.style.cssText = "padding: 5px; display: flex; flex-direction: column; gap: 3px; overflow-y: auto;";

    if (options.length === 0) {
        const input = document.createElement("input");
        input.type = "text";
        input.value = curVal;
        input.placeholder = "输入值后回车...";
        input.style.cssText = "font-size: 11.5px; padding: 4px 6px; border-radius: 5px; border: 1px solid var(--indexos-accent-primary); background: var(--indexos-bg-surface); color: var(--indexos-text-main); outline: none;";
        input.addEventListener("keydown", async (e) => {
            if (e.key === "Enter") {
                const nextVal = input.value.trim();
                await updateWidgetItemAttr(blockId, attrKey, nextVal);
                onSaved(nextVal);
                closeWidgetChecklistPopover();
            }
        });
        list.appendChild(input);
        popover.appendChild(list);
        setTimeout(() => input.focus(), 0);
        return;
    }

    for (const opt of options) {
        const itemBtn = document.createElement("button");
        itemBtn.type = "button";
        const renderItem = () => {
            const active = selectedSet.has(opt.name);
            itemBtn.style.cssText = `
                display: flex; align-items: center; justify-content: space-between; width: 100%;
                appearance: none; border: none; border-radius: 5px; padding: 5px 8px; cursor: pointer;
                font-size: 11.5px; text-align: left;
                background: ${active ? "var(--indexos-accent-badge-bg)" : "transparent"};
                color: ${active ? "var(--indexos-accent-badge-text)" : "var(--indexos-text-main)"};
                font-weight: ${active ? "700" : "500"};
            `;
            itemBtn.innerHTML = `<span>${opt.name}</span><span>${active ? "✓" : ""}</span>`;
        };
        renderItem();
        itemBtn.addEventListener("click", async () => {
            if (isMulti) {
                if (selectedSet.has(opt.name)) selectedSet.delete(opt.name);
                else selectedSet.add(opt.name);
                const nextVal = Array.from(selectedSet).join(", ");
                await updateWidgetItemAttr(blockId, attrKey, nextVal);
                renderItem();
                onSaved(nextVal);
            } else {
                const nextVal = selectedSet.has(opt.name) ? "" : opt.name;
                await updateWidgetItemAttr(blockId, attrKey, nextVal);
                onSaved(nextVal);
                closeWidgetChecklistPopover();
            }
        });
        list.appendChild(itemBtn);
    }

    popover.appendChild(list);
}

/**
 * 行内日期选择浮层 (date_badge)
 */
export function openInlineDatePopover(
    anchorEl: HTMLElement,
    blockId: string,
    blockEl: HTMLElement,
    attrKey: string,
    onSaved: (nextVal: string) => void
): void {
    const popover = createPopoverShell(anchorEl, 210);
    const curVal = blockEl.getAttribute(attrKey) || "";
    popover.innerHTML = "";
    const wrap = document.createElement("div");
    wrap.style.cssText = "padding: 8px; display: flex; align-items: center; gap: 6px;";

    const input = document.createElement("input");
    input.type = "date";
    input.value = curVal;
    input.style.cssText = "flex: 1; font-size: 11.5px; padding: 4px 6px; border-radius: 5px; border: 1px solid var(--indexos-border-light); background: var(--indexos-bg-surface); color: var(--indexos-text-main);";
    input.addEventListener("change", async () => {
        await updateWidgetItemAttr(blockId, attrKey, input.value);
        onSaved(input.value);
        closeWidgetChecklistPopover();
    });

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.textContent = "清空";
    clearBtn.style.cssText = "appearance: none; border: 1px solid var(--indexos-border-light); background: transparent; color: var(--indexos-text-muted); border-radius: 4px; padding: 4px 6px; font-size: 11px; cursor: pointer;";
    clearBtn.addEventListener("click", async () => {
        await updateWidgetItemAttr(blockId, attrKey, "");
        onSaved("");
        closeWidgetChecklistPopover();
    });

    wrap.appendChild(input);
    wrap.appendChild(clearBtn);
    popover.appendChild(wrap);
}

/**
 * 行内数值编辑浮层 (number_pill)
 */
export function openInlineNumberPopover(
    anchorEl: HTMLElement,
    blockId: string,
    blockEl: HTMLElement,
    attrKey: string,
    onSaved: (nextVal: string) => void
): void {
    const popover = createPopoverShell(anchorEl, 190);
    const curVal = blockEl.getAttribute(attrKey) || "";
    popover.innerHTML = "";
    const wrap = document.createElement("div");
    wrap.style.cssText = "padding: 8px; display: flex; align-items: center; gap: 6px;";

    const input = document.createElement("input");
    input.type = "number";
    input.value = curVal;
    input.placeholder = "输入数值...";
    input.style.cssText = "flex: 1; min-width: 0; font-size: 11.5px; padding: 4px 6px; border-radius: 5px; border: 1px solid var(--indexos-border-light); background: var(--indexos-bg-surface); color: var(--indexos-text-main);";
    const saveVal = async () => {
        const next = input.value.trim();
        await updateWidgetItemAttr(blockId, attrKey, next);
        onSaved(next);
        closeWidgetChecklistPopover();
    };
    input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") void saveVal();
    });

    const okBtn = document.createElement("button");
    okBtn.type = "button";
    okBtn.textContent = "确定";
    okBtn.style.cssText = "appearance: none; border: 1px solid var(--indexos-border-light); background: var(--indexos-accent-badge-bg); color: var(--indexos-accent-badge-text); border-radius: 4px; padding: 4px 7px; font-size: 11px; font-weight: 600; cursor: pointer;";
    okBtn.addEventListener("click", () => void saveVal());

    wrap.appendChild(input);
    wrap.appendChild(okBtn);
    popover.appendChild(wrap);
    setTimeout(() => input.focus(), 10);
}
