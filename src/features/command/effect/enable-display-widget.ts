/**
 * enable-display-widget.ts
 * 为目标块或文档开启/关闭展示组件配置 (index.enableDisplayWidget，支持多组件数组 + 按 key Toggle，完全通用无硬编码)
 */

import { post } from "../../../shared/api-client/request";
import type { CommandContext, DispatchResult } from "../dispatcher";
import {
    resolveTargetId,
    resolveTargetElement,
    dispatchSuccess,
    dispatchFailure
} from "../utils/command-helpers";
import { SupertagRenderer } from "../../unified-attributes/renderer/SupertagRenderer";
import { parseSupertags } from "../../unified-attributes/core/supertag-diff";
import {
    getPhysicalAttrKey,
    getSupertagSchema,
    parsePhysicalAttrKey,
    type SupertagFieldSchema
} from "../../unified-attributes/core/supertag-schema";
import {
    computeWidgetKey,
    type DisplayWidgetConfig,
    type WidgetInlineMode,
    type WidgetPopoverMode,
    type WidgetSourceType
} from "../../unified-attributes/renderer/display-widget";

const WIDGET_PRESET_MAP: Record<string, {
    sourceType: WidgetSourceType;
    inlineMode: WidgetInlineMode;
    popoverMode: WidgetPopoverMode;
    defaultTitle: string;
}> = {
    attr_pill: { sourceType: "self_attr", inlineMode: "auto_pill", popoverMode: "none", defaultTitle: "" },
    checkbox: { sourceType: "self_attr", inlineMode: "checkbox", popoverMode: "none", defaultTitle: "" },
    quick_attrs: { sourceType: "self_attr", inlineMode: "select_pill", popoverMode: "quick_attrs", defaultTitle: "快捷属性" },
    progress_checklist: { sourceType: "scoped_items", inlineMode: "progress", popoverMode: "checklist", defaultTitle: "汇总" }
};

function parseRawWidgetArray(raw: string): DisplayWidgetConfig[] {
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : (parsed && typeof parsed === "object" ? [parsed] : []);
    } catch {
        return [];
    }
}

function mapSchemaTypeToInlineMode(fieldType?: SupertagFieldSchema["type"]): WidgetInlineMode {
    switch (fieldType) {
        case "mSelect":
            return "mselect_pills";
        case "date":
            return "date_badge";
        case "number":
            return "rating";
        case "checkbox":
            return "checkbox";
        case "select":
        default:
            return "select_pill";
    }
}

async function resolveAttrKey(rawAttr: string, candidateTags: string[]): Promise<string> {
    const clean = rawAttr.trim();
    if (!clean) return "";
    if (clean.startsWith("custom-")) return clean;

    for (const rawTag of candidateTags) {
        const tag = rawTag.replace(/^#+/, "").trim().toLowerCase().split(/[\.\/]/)[0];
        if (!tag) continue;
        const fields = await getSupertagSchema(tag);
        const matched = fields.find(f => f.slug.toLowerCase() === clean.toLowerCase());
        if (matched) {
            return getPhysicalAttrKey(tag, matched.slug);
        }
    }
    return `custom-${clean}`;
}

export async function triggerEnableDisplayWidget(
    resolvedParams: Record<string, unknown>,
    context: CommandContext
): Promise<DispatchResult> {
    const targetId = resolveTargetId({}, context);
    if (!targetId) {
        return dispatchFailure("[EnableDisplayWidget] 缺少有效的目标块或文档 ID");
    }

    const widgetType = String(resolvedParams.widgetType || "attr_pill").trim();
    const preset = WIDGET_PRESET_MAP[widgetType] || WIDGET_PRESET_MAP.attr_pill;

    const targetEl = resolveTargetElement(targetId, context);
    let rawWidgetStr = targetEl?.getAttribute("custom-index-widget") || "";
    let hostTagsStr = targetEl?.getAttribute("custom-supertags") || "";
    if (!targetEl) {
        try {
            const attrsRes = await post("/api/attr/getBlockAttrs", { id: targetId });
            const attrs = attrsRes?.data || attrsRes || {};
            rawWidgetStr = attrs["custom-index-widget"] || "";
            hostTagsStr = attrs["custom-supertags"] || "";
        } catch (_) {}
    }

    const cleanTargetTag = String(resolvedParams.targetTag || "")
        .replace(/^#+/, "")
        .trim()
        .toLowerCase()
        .split(/[\.\/]/)[0];
    const hostTags = parseSupertags(hostTagsStr);
    const candidateTags = cleanTargetTag ? [cleanTargetTag, ...hostTags] : hostTags;

    const rawAttrInput = String(resolvedParams.attr || resolvedParams.statusAttr || "").trim();
    const attrParts = rawAttrInput.split(/[,，]/).map(s => s.trim()).filter(Boolean);
    const resolvedAttrList = await Promise.all(attrParts.map(a => resolveAttrKey(a, candidateTags)));
    const primaryAttr = resolvedAttrList[0] || "";

    if (!primaryAttr) {
        return dispatchFailure("[EnableDisplayWidget] 请先选择或填写要绑定的属性 (attr)");
    }

    const widgetKey = computeWidgetKey(
        widgetType,
        preset.sourceType === "scoped_items" && cleanTargetTag ? `${cleanTargetTag}:${primaryAttr}` : primaryAttr
    );

    const currentList = parseRawWidgetArray(rawWidgetStr);
    const existingIdx = currentList.findIndex(w => w.key === widgetKey);

    const forceMode = String(resolvedParams._force || "").toLowerCase();
    const shouldDisable = forceMode === "disable" || (existingIdx >= 0 && forceMode !== "enable");

    let nextList: DisplayWidgetConfig[];
    if (shouldDisable) {
        nextList = existingIdx >= 0 ? currentList.filter((_, i) => i !== existingIdx) : currentList;
    } else {
        let resolvedInlineMode: WidgetInlineMode = preset.inlineMode;
        let resolvedTitle = String(resolvedParams.title || preset.defaultTitle || "");

        const parsedAttr = parsePhysicalAttrKey(primaryAttr);
        const schemaTag = cleanTargetTag || parsedAttr.tag || candidateTags[0]?.replace(/^#+/, "").toLowerCase() || "";
        if (widgetType === "attr_pill") {
            let fieldSchema: SupertagFieldSchema | undefined;
            if (schemaTag) {
                const fields = await getSupertagSchema(schemaTag);
                fieldSchema = fields.find(f => f.slug.toLowerCase() === parsedAttr.originalName.toLowerCase());
            }
            resolvedInlineMode = fieldSchema ? mapSchemaTypeToInlineMode(fieldSchema.type) : "auto_pill";
            if (!resolvedTitle) {
                resolvedTitle = fieldSchema?.label || parsedAttr.originalName;
            }
        } else if (preset.sourceType === "scoped_items" && !resolvedParams.title) {
            resolvedTitle = cleanTargetTag ? `#${cleanTargetTag} 汇总` : "条目汇总";
        }

        const doneValue = String(resolvedParams.doneValue || "completed").trim() || "completed";
        const undoneValue = String(resolvedParams.undoneValue ?? "pending").trim();

        const editableAttrs = widgetType === "quick_attrs" ? resolvedAttrList : undefined;

        const widgetConfig: DisplayWidgetConfig = {
            id: `widget_${targetId.slice(-6)}_${widgetKey.replace(/[^a-z0-9]/g, "")}`,
            key: widgetKey,
            title: resolvedTitle,
            targetTag: cleanTargetTag || undefined,
            sourceType: preset.sourceType,
            statusAttr: primaryAttr,
            doneValue,
            toggleValues: [undoneValue, doneValue],
            inlineMode: resolvedInlineMode,
            popoverMode: preset.popoverMode,
            editableAttrs,
            syncProgressAttr: resolvedParams.syncProgressAttr ? String(resolvedParams.syncProgressAttr) : undefined
        };

        nextList = existingIdx >= 0
            ? currentList.map((w, i) => (i === existingIdx ? widgetConfig : w))
            : [...currentList, widgetConfig];
    }

    const nextJsonStr = nextList.length > 0 ? JSON.stringify(nextList) : "";
    try {
        await post("/api/attr/setBlockAttrs", {
            id: targetId,
            attrs: { "custom-index-widget": nextJsonStr }
        });

        if (targetEl) {
            if (nextJsonStr) targetEl.setAttribute("custom-index-widget", nextJsonStr);
            else targetEl.removeAttribute("custom-index-widget");

            if (targetEl.classList.contains("protyle-title")) {
                const editorEl = (targetEl.closest(".protyle") as HTMLElement) || document.body;
                await SupertagRenderer.renderDocumentTags(targetId, editorEl);
            } else {
                SupertagRenderer.renderSingleBlockElement(targetEl);
            }
        }

        return dispatchSuccess(
            shouldDisable ? `已移除展示组件 (${widgetKey})` : `已启用展示组件 (${widgetKey})`,
            { id: targetId }
        );
    } catch (err: any) {
        return dispatchFailure(`[EnableDisplayWidget] 操作失败: ${err?.message || err}`, err);
    }
}
