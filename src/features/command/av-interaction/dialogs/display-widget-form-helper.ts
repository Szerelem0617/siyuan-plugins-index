/**
 * display-widget-form-helper.ts
 * 为 index.enableDisplayWidget 提供动态参数显隐规则与单标签 Schema 字段选择器
 */

import { getUnifiedSupertagList } from "../../../unified-attributes/core/supertag-entity";
import { parseSupertags } from "../../../unified-attributes/core/supertag-diff";
import {
    getPhysicalAttrKey,
    getSupertagSchema,
    parsePhysicalAttrKey
} from "../../../unified-attributes/core/supertag-schema";

export interface SchemaFieldDropdownOption {
    value: string;
    label: string;
    tag: string;
    fieldType: string;
}

export interface DisplayWidgetSchemaCatalog {
    tagOptions: Array<{ value: string; label: string }>;
    fieldsByTag: Record<string, SchemaFieldDropdownOption[]>;
}

const VISIBLE_KEYS_BY_WIDGET_TYPE: Record<string, Set<string>> = {
    attr_pill: new Set(["widgetType", "attr"]),
    checkbox: new Set(["widgetType", "attr", "doneValue", "undoneValue"]),
    quick_attrs: new Set(["widgetType", "attr"]),
    progress_checklist: new Set(["widgetType", "targetTag", "attr", "doneValue"])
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
        if (widgetType === "quick_attrs") return "点击右侧「选字段」添加属性（可多选逗号分隔）";
        if (widgetType === "progress_checklist") return "选择目标标签中判定完成的状态属性";
        return "点击右侧「选字段」选择所属 Supertag 的属性";
    }
    if (paramKey === "targetTag") return "选择要汇总的 Supertag（如 task）";
    return fallback;
}

export function detectDefaultScopeTag(
    catalog: DisplayWidgetSchemaCatalog,
    values: Record<string, any>
): string {
    const rawAttr = String(values?.attr || "").split(/[,，]/)[0]?.trim() || "";
    if (rawAttr) {
        const parsed = parsePhysicalAttrKey(rawAttr);
        if (parsed.tag && catalog.fieldsByTag[parsed.tag]) {
            return parsed.tag;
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
                for (const raw of tags) {
                    const clean = raw.replace(/^#+/, "").trim().toLowerCase().split(/[\.\/]/)[0];
                    if (clean && catalog.fieldsByTag[clean]) return clean;
                }
            }
        }
    }

    return catalog.tagOptions[0]?.value || "";
}

export async function loadDisplayWidgetSchemaCatalog(): Promise<DisplayWidgetSchemaCatalog> {
    const tags = await getUnifiedSupertagList();
    const tagOptions: Array<{ value: string; label: string }> = [];
    const fieldsByTag: Record<string, SchemaFieldDropdownOption[]> = {};

    const cleanTagNames = Array.from(new Set(
        tags
            .filter(t => t.enabled || t.hasDataSchema || t.isBuiltin)
            .map(t => (t.typeName || "").replace(/^#+/, "").trim().toLowerCase())
            .filter(Boolean)
    ));

    await Promise.all(cleanTagNames.map(async (tagName) => {
        tagOptions.push({ value: tagName, label: `#${tagName}` });
        try {
            const schema = await getSupertagSchema(tagName);
            fieldsByTag[tagName] = schema.map(f => ({
                value: getPhysicalAttrKey(tagName, f.slug),
                label: `${f.label || f.slug} (${f.type})`,
                tag: tagName,
                fieldType: f.type
            }));
        } catch (err) {
            console.warn(`[DisplayWidgetForm] 加载 #${tagName} Schema 失败:`, err);
            fieldsByTag[tagName] = [];
        }
    }));

    tagOptions.sort((a, b) => a.value.localeCompare(b.value));

    return { tagOptions, fieldsByTag };
}

export function getEffectiveScopeTag(
    values: Record<string, any>,
    selectedScopeTag: string
): string {
    const widgetType = String(values?.widgetType || "");
    if (widgetType === "progress_checklist") {
        return String(values?.targetTag || "").replace(/^#+/, "").trim().toLowerCase();
    }
    return selectedScopeTag.replace(/^#+/, "").trim().toLowerCase();
}

export function getFieldPickerOptions(
    catalog: DisplayWidgetSchemaCatalog | null,
    values: Record<string, any>,
    selectedScopeTag: string
): Array<{ value: string; label: string }> {
    if (!catalog) return [];
    const scopeTag = getEffectiveScopeTag(values, selectedScopeTag);
    if (!scopeTag) return [];
    return catalog.fieldsByTag[scopeTag] || [];
}
