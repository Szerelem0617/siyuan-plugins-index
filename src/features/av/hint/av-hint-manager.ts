import { runtimeStore } from "../../unified-attributes/store/runtime-store";

let headerObserver: MutationObserver | null = null;
let unsubRuntimeStore: (() => void) | null = null;
let scanTimer: ReturnType<typeof setTimeout> | null = null;

function isSpecialColName(txt: string): boolean {
    return (
        txt === "icon" || txt === "图标" ||
        txt === "title-img" || txt === "title_img" || txt === "titleimg" || txt === "文档图" || txt === "标题图" ||
        txt === "template" || txt === "模板"
    );
}

/**
 * 扫描所有可见 AV 表头：
 * 1. 为通用特殊列 (icon / title-img / template) 挂载底部蓝线指示；
 * 2. 为配置了强继承 / 弱继承的列挂载 data-indexos-inherit 属性（纯 CSS 伪元素渲染徽标，零 DOM 节点插入，彻底杜绝 MutationObserver 死循环与 CPU 飙升）。
 */
export function scanAvIndicators() {
    const avContainers = document.querySelectorAll('.av[data-av-id], [data-type="NodeAttributeView"][data-av-id]');
    avContainers.forEach(avContainer => {
        const avId = avContainer.getAttribute("data-av-id") || "";
        const inheritMap = new Map<string, "weak" | "strong">();
        if (avId) {
            const cfg = runtimeStore.getAvConfig(avId);
            for (const rule of cfg.inheritanceRules || []) {
                if (rule.colId && (rule.mode === "weak" || rule.mode === "strong")) {
                    inheritMap.set(rule.colId, rule.mode);
                }
            }
        }

        const headerCells = avContainer.querySelectorAll(".av__row--header .av__cell");
        headerCells.forEach(cell => {
            const textEl = cell.querySelector(".av__celltext");
            const txt = (textEl?.textContent || cell.textContent || "").trim().toLowerCase();

            // 1. 通用特殊列底部蓝线
            const wantIndicator = isSpecialColName(txt);
            const hasIndicator = cell.classList.contains("indexos-header-indicator");
            if (wantIndicator && !hasIndicator) {
                cell.classList.add("indexos-header-indicator");
            } else if (!wantIndicator && hasIndicator) {
                cell.classList.remove("indexos-header-indicator");
            }

            // 2. 强继承 / 弱继承表头徽标（仅在值变化时写属性，零冗余写 DOM）
            const colId = cell.getAttribute("data-col-id") || cell.getAttribute("data-field-id") || "";
            const wantMode = (colId && inheritMap.get(colId)) || "";
            const curMode = cell.getAttribute("data-indexos-inherit") || "";
            if (wantMode !== curMode) {
                if (wantMode) {
                    cell.setAttribute("data-indexos-inherit", wantMode);
                    cell.setAttribute(
                        "data-indexos-inherit-tip",
                        wantMode === "strong" ? "强继承：子项强制同步父级值" : "弱继承：子项为空时自动继承父级值"
                    );
                } else {
                    cell.removeAttribute("data-indexos-inherit");
                    cell.removeAttribute("data-indexos-inherit-tip");
                }
            }
        });
    });
}

function scheduleScanAvIndicators() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
        scanTimer = null;
        scanAvIndicators();
    }, 120);
}

function isRelevantAvMutation(mutations: MutationRecord[]): boolean {
    for (const m of mutations) {
        const target = m.target as HTMLElement | null;
        if (target?.closest?.(".av, [data-type='NodeAttributeView']")) {
            return true;
        }
        for (const node of Array.from(m.addedNodes)) {
            if (node instanceof HTMLElement) {
                if (
                    node.classList.contains("av") ||
                    node.classList.contains("av__row--header") ||
                    node.getAttribute("data-type") === "NodeAttributeView" ||
                    node.querySelector?.(".av__row--header")
                ) {
                    return true;
                }
            }
        }
    }
    return false;
}

export function initAvHeaderIndicators() {
    scanAvIndicators();

    if (!unsubRuntimeStore) {
        unsubRuntimeStore = runtimeStore.subscribe(() => {
            scheduleScanAvIndicators();
        });
    }

    if (!headerObserver) {
        headerObserver = new MutationObserver((mutations) => {
            if (isRelevantAvMutation(mutations)) {
                scheduleScanAvIndicators();
            }
        });
        // 仅监听 childList（绝不监听 attributes），配合纯属性/CSS 渲染从根源杜绝观察器回环
        headerObserver.observe(document.body, { childList: true, subtree: true });
    }
}

export function destroyAvHeaderIndicators() {
    if (scanTimer) {
        clearTimeout(scanTimer);
        scanTimer = null;
    }
    if (unsubRuntimeStore) {
        unsubRuntimeStore();
        unsubRuntimeStore = null;
    }
    if (headerObserver) {
        headerObserver.disconnect();
        headerObserver = null;
    }
    document.querySelectorAll(".indexos-header-indicator").forEach(el => el.classList.remove("indexos-header-indicator"));
    document.querySelectorAll("[data-indexos-inherit]").forEach(el => {
        el.removeAttribute("data-indexos-inherit");
        el.removeAttribute("data-indexos-inherit-tip");
    });
}
