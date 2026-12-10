/**
 * display-widget-form-helper.ts
 * 为 index.enableDisplayWidget 提供动态参数显隐规则与单标签 Schema 字段加载
 */

import { parseSupertags } from "../../../unified-attributes/core/supertag-diff";
import {
    getPhysicalAttrKey,
    getSupertagSchema,
    parsePhysicalAttrKey
} from "../../../unified-attributes/core/supertag-schema";

export interface SchemaFieldOption {
    value: string;
    label: string;
}

const VISIBLE_KEYS_BY_WIDGET_TYPE: Record<string, Set<string>> = {
    attr_pill: new Set(["widgetType", "attr"]),
    checkbox: new Set(["widgetType", "attr", "doneValue", "undoneValue"]),
    quick_attrs: new Set(["widgetType", "attr"]),
    progress_checklist: new Set(["widgetType", "attr", "doneValue"])
};

export function isDisplayWidgetParamVisible(
    commandId: string,
    paramKey: string,
    values: Record<string, any>
): boolean {
    if (commandId !== "index.enableDisplayWidget") return true;
    const widgetType = String(values?.widgetType || "attr_pill");
    const allowed = VISIBLE_KEYS_BY_WIDGET_TYPE[widgetType];
    return allowed ? allowed.has(paramKey) : true;
}

export function getDisplayWidgetParamPlaceholder(
    commandId: string,
    paramKey: string,
    values: Record<string, any>,
    fallback = ""
): string {
    if (commandId !== "index.enableDisplayWidget") return fallback;
    const widgetType = String(values?.widgetType || "attr_pill");
    if (paramKey === "attr") {
        if (widgetType === "quick_attrs") return "输入或选择逗号分隔的属性名（如 priority, due）";
        if (widgetType === "progress_checklist") {
            return "填写判定完成的状态属性（如 status 或 task.status）";
        }
        return "填写或选择当前标签的属性名（如 priority、due）";
    }
    return fallback;
}

export function detectContextSupertag(values?: Record<string, any>): string {
    const rawAttr = String(values?.attr || "").split(/[,，]/)[0]?.trim() || "";
    if (rawAttr) {
        const parsed = parsePhysicalAttrKey(rawAttr);
        if (parsed.tag) return parsed.tag;
        const dotIdx = rawAttr.indexOf(".");
        if (dotIdx > 0 && !rawAttr.startsWith("custom-")) {
            return rawAttr.slice(0, dotIdx).replace(/^#+/, "").trim().toLowerCase();
        }
    }

    if (typeof document !== "undefined") {
        const activeProtyle = document.querySelector(".protyle:not(.fn__none)");
        if (activeProtyle) {
            const sel = window.getSelection();
            const anchorEl = sel?.anchorNode instanceof HTMLElement
                ? sel.anchorNode
                : sel?.anchorNode?.parentElement;
            const focusBlock = anchorEl?.closest?.("[data-node-id]") as HTMLElement | null;
            const titleEl = activeProtyle.querySelector(".protyle-title[data-node-id]") as HTMLElement | null;
            const candidateEls = [focusBlock, titleEl].filter(Boolean) as HTMLElement[];
            for (const el of candidateEls) {
                const tags = parseSupertags(el.getAttribute("custom-supertags") || "");
                const first = tags[0]?.replace(/^#+/, "").trim().toLowerCase().split(/[\.\/]/)[0];
                if (first) return first;
            }
        }
    }

    return "";
}

export async function loadSingleTagFieldOptions(tagName: string): Promise<SchemaFieldOption[]> {
    const cleanTag = (tagName || "").replace(/^#+/, "").trim().toLowerCase().split(/[\.\/]/)[0];
    if (!cleanTag) return [];
    try {
        const schema = await getSupertagSchema(cleanTag);
        return schema.map(f => ({
            value: getPhysicalAttrKey(cleanTag, f.slug),
            label: `${f.label || f.slug} (${f.type})`
        }));
    } catch (err) {
        console.warn(`[DisplayWidgetForm] 加载 #${cleanTag} Schema 失败:`, err);
        return [];
    }
}
