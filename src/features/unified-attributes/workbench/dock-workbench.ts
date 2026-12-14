/**
 * dock-workbench.ts
 *
 * 注册并管理 IndexOS 左侧边栏工作台 Dock 面板（命令快捷复制/插入/执行 + Supertag 快速打标/打开视图）
 */

import type { Plugin } from "siyuan";
import IndexOSLeftDock from "./IndexOSLeftDock.svelte";
import { settings } from "../../../core/settings";

export const WORKBENCH_DOCK_TYPE = "indexos_workbench_right_top_dock";

let workbenchSvelteInstance: any = null;
let workbenchContainerEl: HTMLElement | null = null;
let isWorkbenchDockRegistered = false;

function attachPreserveEditorFocus(el: HTMLElement) {
    if (el.dataset.indexosFocusGuard === "1") return;
    el.dataset.indexosFocusGuard = "1";
    el.addEventListener("mousedown", (e: MouseEvent) => {
        const target = e.target as HTMLElement | null;
        if (!target) return;
        if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
        if (!target.closest("button") && target.closest('[draggable="true"]')) return;
        e.preventDefault();
    }, true);
}

function mountWorkbenchSvelte(container: HTMLElement) {
    if (workbenchSvelteInstance) {
        workbenchSvelteInstance.$destroy();
        workbenchSvelteInstance = null;
    }
    container.innerHTML = `<div id="indexos-dock-workbench-root" style="height: 100%; width: 100%; display: flex; flex-direction: column; overflow: hidden;"></div>`;
    const root = container.querySelector("#indexos-dock-workbench-root") as HTMLElement | null;
    if (root) {
        attachPreserveEditorFocus(root);
        workbenchSvelteInstance = new IndexOSLeftDock({ target: root });
    }
}

export function updateWorkbenchDockDom(plugin: Plugin) {
    try {
        const isDev = !!settings.get("devMode");
        const dockType = plugin.name + WORKBENCH_DOCK_TYPE;
        const dockButtons = document.querySelectorAll(`[data-type="${dockType}"], [data-type="${WORKBENCH_DOCK_TYPE}"], [data-type*="indexos_workbench_right_top_dock"]`);
        dockButtons.forEach((btn: any) => {
            if (!isDev) {
                btn.style.display = "none";
                btn.classList.add("fn__none");
                return;
            }
            btn.style.display = "";
            btn.classList.remove("fn__none");
            btn.setAttribute("aria-label", "命令与超级标签");
            btn.setAttribute("title", "命令与超级标签");
            btn.setAttribute("data-title", "命令与超级标签");
            attachPreserveEditorFocus(btn);
            const useEl = btn.querySelector("use");
            if (useEl) {
                useEl.setAttribute("xlink:href", "#iconPlay");
                useEl.setAttribute("href", "#iconPlay");
            }
        });

        const dockHeaderTitles = document.querySelectorAll(`.layout-tab-bar .item[data-type="${dockType}"], .layout-tab-bar .item[data-type*="indexos_workbench_right_top_dock"]`);
        dockHeaderTitles.forEach((item: any) => {
            if (!isDev) {
                item.style.display = "none";
                item.classList.add("fn__none");
                return;
            }
            item.style.display = "";
            item.classList.remove("fn__none");
            const titleEl = item.querySelector(".item__text");
            if (titleEl) titleEl.textContent = "命令与超级标签";
            const useEl = item.querySelector("use");
            if (useEl) {
                useEl.setAttribute("xlink:href", "#iconPlay");
                useEl.setAttribute("href", "#iconPlay");
            }
        });
    } catch (_) { }
}

export function destroyDockWorkbench(plugin: Plugin) {
    if (workbenchSvelteInstance) {
        workbenchSvelteInstance.$destroy();
        workbenchSvelteInstance = null;
    }
    updateWorkbenchDockDom(plugin);
}

export function initDockWorkbench(plugin: Plugin) {
    if (!settings.get("devMode")) return;
    if (isWorkbenchDockRegistered) {
        if (workbenchContainerEl && !workbenchSvelteInstance) {
            mountWorkbenchSvelte(workbenchContainerEl);
        }
        updateWorkbenchDockDom(plugin);
        return;
    }
    isWorkbenchDockRegistered = true;

    plugin.addDock({
        config: {
            position: "RightTop",
            size: { width: 290, height: 0 },
            icon: "iconPlay",
            title: "命令与超级标签",
            index: 3
        },
        data: {},
        type: WORKBENCH_DOCK_TYPE,
        init() {
            const container = (this as any).element as HTMLElement | null;
            if (!container) return;
            workbenchContainerEl = container;
            mountWorkbenchSvelte(container);
            updateWorkbenchDockDom(plugin);
        },
        destroy() {
            if (workbenchSvelteInstance) {
                workbenchSvelteInstance.$destroy();
                workbenchSvelteInstance = null;
            }
            workbenchContainerEl = null;
        }
    });

    updateWorkbenchDockDom(plugin);
}
