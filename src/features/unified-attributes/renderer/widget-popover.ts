/**
 * widget-popover.ts
 *
 * 第二种展示形态：点击胶囊/进度徽标后弹出的微型聚合与快捷编辑浮层
 * 支持：checklist（清单勾选）、grouped_list（按字段分组）、quick_attrs（快捷属性表单）、
 *       以及行内 select_pill / mselect_pills 下拉与 date_badge 日期选择器。
 */

import { openTab } from "siyuan";
import { plugin } from "../../../shared/utils";
import {
    resolveWidgetItems,
    toggleWidgetItemStatus,
    updateWidgetItemAttr,
    resolveFieldSchemaFromBlock,
    type DisplayWidgetConfig,
    type WidgetRowItem
} from "./display-widget";

let activePopoverEl: HTMLElement | null = null;
let cleanupListeners: (() => void) | null = null;

const PRIORITY_CYCLE = ["", "P0", "P1", "P2", "P3"];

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

function renderTaskRow(
    item: WidgetRowItem,
    rows: WidgetRowItem[],
    config: DisplayWidgetConfig,
    rerender: () => void,
    onMutated?: () => void
): HTMLElement {
    const rowEl = document.createElement("div");
    rowEl.style.cssText = `
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 5px 7px;
        border-radius: 6px;
        border: 1px solid var(--indexos-border-subtle, var(--b3-border-color));
        background: var(--indexos-bg-surface, var(--b3-theme-surface));
        opacity: ${item.isDone ? "0.6" : "1"};
    `;

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = item.isDone;
    checkbox.style.cssText = "cursor: pointer; flex-shrink: 0; accent-color: var(--indexos-accent-primary, #28517F);";
    checkbox.addEventListener("change", async () => {
        const nextDone = checkbox.checked;
        item.isDone = nextDone;
        await toggleWidgetItemStatus(item.id, config, nextDone);
        rerender();
        if (onMutated) onMutated();
    });
    rowEl.appendChild(checkbox);

    const titleBtn = document.createElement("button");
    titleBtn.type = "button";
    titleBtn.textContent = item.title || "(无标题)";
    titleBtn.title = "点击跳转到该块";
    titleBtn.style.cssText = `
        flex: 1;
        min-width: 0;
        appearance: none;
        border: none;
        background: transparent;
        text-align: left;
        padding: 0;
        font-size: 11.5px;
        color: var(--indexos-text-main);
        text-decoration: ${item.isDone ? "line-through" : "none"};
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        cursor: pointer;
    `;
    titleBtn.addEventListener("click", () => {
        closeWidgetChecklistPopover();
        openTab({
            app: plugin.app,
            doc: { id: item.id, action: ["cb-get-focus", "cb-get-hl"] }
        });
    });
    rowEl.appendChild(titleBtn);

    if (config.editableAttrs && config.editableAttrs.includes("custom-task-priority")) {
        const curP = item.attrs["custom-task-priority"] || "";
        const prioBtn = document.createElement("button");
        prioBtn.type = "button";
        prioBtn.textContent = curP || "P?";
        prioBtn.title = "点击切换优先级";
        prioBtn.style.cssText = `
            appearance: none;
            border: 1px solid var(--indexos-border-light);
            background: ${curP ? "var(--indexos-accent-badge-bg)" : "transparent"};
            color: ${curP ? "var(--indexos-accent-badge-text)" : "var(--indexos-text-muted)"};
            border-radius: 4px;
            padding: 1px 5px;
            font-size: 10px;
            font-weight: 700;
            font-family: ui-monospace, monospace;
            cursor: pointer;
            flex-shrink: 0;
        `;
        prioBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            const idx = PRIORITY_CYCLE.indexOf(curP);
            const nextP = PRIORITY_CYCLE[(idx + 1) % PRIORITY_CYCLE.length];
            item.attrs["custom-task-priority"] = nextP;
            await updateWidgetItemAttr(item.id, "custom-task-priority", nextP);
            rerender();
        });
        rowEl.appendChild(prioBtn);
    }

    return rowEl;
}

export async function openWidgetChecklistPopover(
    anchorEl: HTMLElement,
    config: DisplayWidgetConfig,
    hostId: string,
    hostEl: HTMLElement,
    onMutated?: () => void
): Promise<void> {
    const popover = createPopoverShell(anchorEl, 315);

    if (config.popoverMode === "quick_attrs") {
        await renderQuickAttrsPopover(popover, config, hostId, hostEl, onMutated);
        return;
    }

    popover.innerHTML = `<div style="padding: 14px; text-align: center; color: var(--indexos-text-muted);">正在加载列表...</div>`;
    const items = await resolveWidgetItems(config, hostId, hostEl);
    if (!popover.isConnected) return;

    const renderList = (rows: WidgetRowItem[]) => {
        const total = rows.length;
        const done = rows.filter(r => r.isDone).length;
        const percent = total > 0 ? Math.round((done / total) * 100) : 0;

        popover.innerHTML = "";

        const header = document.createElement("div");
        header.style.cssText = `
            padding: 8px 10px;
            background: var(--indexos-bg-base, var(--b3-theme-surface));
            border-bottom: 1px solid var(--indexos-border-light, var(--b3-border-color));
            display: flex;
            flex-direction: column;
            gap: 6px;
        `;
        header.innerHTML = `
            <div style="display: flex; align-items: center; justify-content: space-between;">
                <span style="font-weight: 700; color: var(--indexos-text-main);">${config.title || "任务汇总"}</span>
                <span style="font-family: ui-monospace, monospace; font-size: 11px; font-weight: 700; color: var(--indexos-accent-primary, #28517F);">
                    ${done}/${total} · ${percent}%
                </span>
            </div>
            <div style="height: 4px; border-radius: 999px; background: var(--indexos-border-light, rgba(161,196,230,0.35)); overflow: hidden;">
                <div style="height: 100%; width: ${percent}%; background: var(--indexos-accent-primary, #28517F); transition: width 0.2s ease;"></div>
            </div>
        `;
        popover.appendChild(header);

        const listEl = document.createElement("div");
        listEl.style.cssText = "flex: 1; overflow-y: auto; padding: 6px; display: flex; flex-direction: column; gap: 4px;";

        if (rows.length === 0) {
            listEl.innerHTML = `<div style="padding: 18px 8px; text-align: center; color: var(--indexos-text-muted); font-size: 11.5px;">暂无关联条目</div>`;
            popover.appendChild(listEl);
            return;
        }

        if (config.popoverMode === "grouped_list") {
            const groupKey = config.groupByAttr || config.editableAttrs?.[0] || config.statusAttr;
            const groups = new Map<string, WidgetRowItem[]>();
            for (const r of rows) {
                const gVal = (groupKey === config.statusAttr ? r.status : r.attrs[groupKey]) || "未分组";
                if (!groups.has(gVal)) groups.set(gVal, []);
                groups.get(gVal)!.push(r);
            }
            for (const [gName, gRows] of groups.entries()) {
                const gHeader = document.createElement("div");
                gHeader.style.cssText = "font-size: 10.5px; font-weight: 700; color: var(--indexos-text-muted); padding: 4px 4px 2px; display: flex; justify-content: space-between;";
                gHeader.innerHTML = `<span>${gName}</span><span>${gRows.length}</span>`;
                listEl.appendChild(gHeader);
                for (const item of gRows) {
                    listEl.appendChild(renderTaskRow(item, rows, config, () => renderList(rows), onMutated));
                }
            }
        } else {
            const sorted = [...rows].sort((a, b) => Number(a.isDone) - Number(b.isDone));
            for (const item of sorted) {
                listEl.appendChild(renderTaskRow(item, rows, config, () => renderList(rows), onMutated));
            }
        }

        popover.appendChild(listEl);
    };

    renderList(items);
}

async function renderQuickAttrsPopover(
    popover: HTMLElement,
    config: DisplayWidgetConfig,
    hostId: string,
    hostEl: HTMLElement,
    onMutated?: () => void
) {
    const attrsToEdit = (config.editableAttrs && config.editableAttrs.length > 0)
        ? config.editableAttrs
        : [config.statusAttr].filter(Boolean);

    popover.innerHTML = `
        <div style="padding: 8px 10px; background: var(--indexos-bg-base); border-bottom: 1px solid var(--indexos-border-light); font-weight: 700;">
            ${config.title || "快捷属性"}
        </div>
    `;
    const body = document.createElement("div");
    body.style.cssText = "padding: 8px 10px; display: flex; flex-direction: column; gap: 8px; overflow-y: auto;";

    for (const rawKey of attrsToEdit) {
        const attrKey = rawKey.startsWith("custom-") ? rawKey : `custom-${rawKey}`;
        const schema = await resolveFieldSchemaFromBlock(hostEl, attrKey);
        const curVal = hostEl.getAttribute(attrKey) || "";

        const fieldWrap = document.createElement("div");
        fieldWrap.style.cssText = "display: flex; flex-direction: column; gap: 4px;";
        const label = document.createElement("div");
        label.textContent = schema?.name || attrKey.replace(/^custom-/, "");
        label.style.cssText = "font-size: 11px; font-weight: 600; color: var(--indexos-text-muted);";
        fieldWrap.appendChild(label);

        if (schema && (schema.type === "select" || schema.type === "mSelect") && schema.options?.length) {
            const flow = document.createElement("div");
            flow.style.cssText = "display: flex; flex-wrap: wrap; gap: 4px;";
            const isMulti = schema.type === "mSelect";
            let selectedSet = new Set(isMulti ? curVal.split(/[,;\s]+/).filter(Boolean) : (curVal ? [curVal] : []));

            for (const opt of schema.options) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.textContent = opt.name;
                const applyStyle = () => {
                    const active = selectedSet.has(opt.name);
                    btn.style.cssText = `
                        appearance: none; cursor: pointer; font-size: 11px; padding: 2px 8px; border-radius: 999px;
                        border: 1px solid ${active ? "var(--indexos-accent-primary)" : "var(--indexos-border-light)"};
                        background: ${active ? "var(--indexos-accent-badge-bg)" : "var(--indexos-bg-surface)"};
                        color: ${active ? "var(--indexos-accent-badge-text)" : "var(--indexos-text-main)"};
                        font-weight: ${active ? "700" : "500"};
                    `;
                };
                applyStyle();
                btn.addEventListener("click", async () => {
                    if (isMulti) {
                        if (selectedSet.has(opt.name)) selectedSet.delete(opt.name);
                        else selectedSet.add(opt.name);
                    } else {
                        selectedSet = selectedSet.has(opt.name) ? new Set() : new Set([opt.name]);
                        flow.querySelectorAll("button").forEach(b => {
                            if (b !== btn) (b as any).__refreshStyle?.();
                        });
                    }
                    const nextVal = Array.from(selectedSet).join(", ");
                    await updateWidgetItemAttr(hostId, attrKey, nextVal);
                    applyStyle();
                    if (onMutated) onMutated();
                });
                (btn as any).__refreshStyle = applyStyle;
                flow.appendChild(btn);
            }
            fieldWrap.appendChild(flow);
        } else {
            const isDate = schema?.type === "date" || attrKey.endsWith("due") || attrKey.endsWith("-at") || attrKey.endsWith("date");
            const input = document.createElement("input");
            input.type = isDate ? "date" : "text";
            input.value = curVal;
            input.style.cssText = "font-size: 11.5px; padding: 4px 7px; border-radius: 5px; border: 1px solid var(--indexos-border-light); background: var(--indexos-bg-surface); color: var(--indexos-text-main);";
            input.addEventListener("change", async () => {
                await updateWidgetItemAttr(hostId, attrKey, input.value.trim());
                if (onMutated) onMutated();
            });
            fieldWrap.appendChild(input);
        }
        body.appendChild(fieldWrap);
    }

    popover.appendChild(body);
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
