/**
 * widget-popover.ts
 *
 * 第二种展示形态：点击胶囊/进度徽标后弹出的微型聚合工作台浮层
 * 支持实时勾选状态、快捷修改条目属性（如优先级）、点击跳转到原块。
 */

import { openTab } from "siyuan";
import { plugin } from "../../../shared/utils";
import {
    resolveWidgetItems,
    toggleWidgetItemStatus,
    updateWidgetItemAttr,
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

export async function openWidgetChecklistPopover(
    anchorEl: HTMLElement,
    config: DisplayWidgetConfig,
    hostId: string,
    hostEl: HTMLElement,
    onMutated?: () => void
): Promise<void> {
    closeWidgetChecklistPopover();

    const rect = anchorEl.getBoundingClientRect();
    const popover = document.createElement("div");
    popover.className = "indexos-widget-popover";
    const left = Math.min(rect.left, window.innerWidth - 330);
    const top = Math.min(rect.bottom + 6, window.innerHeight - 280);
    popover.style.cssText = `
        position: fixed;
        z-index: 9999;
        left: ${Math.max(10, left)}px;
        top: ${Math.max(10, top)}px;
        width: 315px;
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
    popover.innerHTML = `<div style="padding: 14px; text-align: center; color: var(--indexos-text-muted);">正在加载列表...</div>`;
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

    const items = await resolveWidgetItems(config, hostId, hostEl);
    if (!popover.isConnected) return;

    const renderList = (rows: WidgetRowItem[]) => {
        const total = rows.length;
        const done = rows.filter(r => r.isDone).length;
        const percent = total > 0 ? Math.round((done / total) * 100) : 0;

        popover.innerHTML = "";

        // Header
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

        // List
        const listEl = document.createElement("div");
        listEl.style.cssText = "flex: 1; overflow-y: auto; padding: 6px; display: flex; flex-direction: column; gap: 4px;";

        if (rows.length === 0) {
            listEl.innerHTML = `<div style="padding: 18px 8px; text-align: center; color: var(--indexos-text-muted); font-size: 11.5px;">暂无关联条目</div>`;
            popover.appendChild(listEl);
            return;
        }

        // 未完成排前面，已完成排后面
        const sorted = [...rows].sort((a, b) => Number(a.isDone) - Number(b.isDone));

        for (const item of sorted) {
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
                renderList(rows);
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
                    renderList(rows);
                });
                rowEl.appendChild(prioBtn);
            }

            listEl.appendChild(rowEl);
        }

        popover.appendChild(listEl);
    };

    renderList(items);
}
