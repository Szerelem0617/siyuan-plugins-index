/**
 * dock-inspector.ts
 *
 * 注册并管理 IndexOS 右侧栏常驻属性检查器 Dock 面板
 */

import type { Plugin } from "siyuan";
import DockAttributeInspector from "./DockAttributeInspector.svelte";
import { activeBlockTracker } from "./active-block-tracker";
import { settings } from "../../../core/settings";

export const DOCK_TYPE = "indexos_inspector_right_bottom_dock";

let inspectorSvelteInstance: any = null;
let inspectorContainerEl: HTMLElement | null = null;
let isInspectorDockRegistered = false;

function attachPreserveEditorFocus(el: HTMLElement) {
    if (el.dataset.indexosFocusGuard === "1") return;
    el.dataset.indexosFocusGuard = "1";
    el.addEventListener("mousedown", (e: MouseEvent) => {
        const target = e.target as HTMLElement | null;
        if (!target) return;
        if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
        e.preventDefault();
    }, true);
}

function mountInspectorSvelte(container: HTMLElement) {
    if (inspectorSvelteInstance) {
        inspectorSvelteInstance.$destroy();
        inspectorSvelteInstance = null;
    }
    container.innerHTML = `<div id="indexos-dock-inspector-root" style="height: 100%; width: 100%; display: flex; flex-direction: column; overflow: hidden;"></div>`;
    const root = container.querySelector("#indexos-dock-inspector-root") as HTMLElement | null;
    if (root) {
        attachPreserveEditorFocus(root);
        inspectorSvelteInstance = new DockAttributeInspector({ target: root });
    }
}

export function updateDockDom(plugin: Plugin) {
    try {
        const isDev = !!settings.get("devMode");
        const dockType = plugin.name + DOCK_TYPE;
        const dockButtons = document.querySelectorAll(`[data-type="${dockType}"], [data-type="${DOCK_TYPE}"], [data-type*="indexos_inspector_right_bottom_dock"]`);
        dockButtons.forEach((btn: any) => {
            if (!isDev) {
                btn.style.display = "none";
                btn.classList.add("fn__none");
                return;
            }
            btn.style.display = "";
            btn.classList.remove("fn__none");
            btn.setAttribute("aria-label", "属性管理");
            btn.setAttribute("title", "属性管理");
            btn.setAttribute("data-title", "属性管理");
            attachPreserveEditorFocus(btn);
            const useEl = btn.querySelector("use");
            if (useEl) {
                useEl.setAttribute("xlink:href", "#iconAttr");
                useEl.setAttribute("href", "#iconAttr");
            }
        });

        const dockHeaderTitles = document.querySelectorAll(`.layout-tab-bar .item[data-type="${dockType}"], .layout-tab-bar .item[data-type*="indexos_inspector_right_bottom_dock"]`);
        dockHeaderTitles.forEach((item: any) => {
            if (!isDev) {
                item.style.display = "none";
                item.classList.add("fn__none");
                return;
            }
            item.style.display = "";
            item.classList.remove("fn__none");
            const titleEl = item.querySelector(".item__text");
            if (titleEl) titleEl.textContent = "属性管理";
            const useEl = item.querySelector("use");
            if (useEl) {
                useEl.setAttribute("xlink:href", "#iconAttr");
                useEl.setAttribute("href", "#iconAttr");
            }
        });
    } catch (_) {}
}

export function destroyDockInspector(plugin: Plugin) {
    activeBlockTracker.destroy();
    activeBlockTracker.clearHighlight();
    if (inspectorSvelteInstance) {
        inspectorSvelteInstance.$destroy();
        inspectorSvelteInstance = null;
    }
    updateDockDom(plugin);
}

export function initDockInspector(plugin: Plugin) {
    if (!settings.get("devMode")) return;
    activeBlockTracker.init();
    if (isInspectorDockRegistered) {
        if (inspectorContainerEl && !inspectorSvelteInstance) {
            mountInspectorSvelte(inspectorContainerEl);
        }
        updateDockDom(plugin);
        return;
    }
    isInspectorDockRegistered = true;

    plugin.addDock({
        config: {
            position: "RightBottom",
            size: { width: 300, height: 0 },
            icon: "iconAttr",
            title: "属性管理",
            index: 3
        },
        data: {},
        type: DOCK_TYPE,
        init() {
            // this.element 为 Dock 的内容容器 DOM
            const container = (this as any).element as HTMLElement | null;
            if (!container) return;
            inspectorContainerEl = container;
            mountInspectorSvelte(container);
            updateDockDom(plugin);
        },
        destroy() {
            if (inspectorSvelteInstance) {
                inspectorSvelteInstance.$destroy();
                inspectorSvelteInstance = null;
            }
            inspectorContainerEl = null;
            activeBlockTracker.clearHighlight();
        }
    });

    updateDockDom(plugin);
}
