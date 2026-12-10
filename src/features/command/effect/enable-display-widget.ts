/**
 * enable-display-widget.ts
 * 为目标块或文档开启/关闭展示组件配置 (index.enableDisplayWidget，支持多组件数组 + 按 key Toggle)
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
    progress_checklist: { sourceType: "project_tasks", inlineMode: "progress", popoverMode: "checklist", defaultTitle: "项目任务汇总" },
    progress_grouped: { sourceType: "project_tasks", inlineMode: "progress", popoverMode: "grouped_list", defaultTitle: "项目任务汇总" },
    checkbox: { sourceType: "self_attr", inlineMode: "checkbox", popoverMode: "none", defaultTitle: "任务状态" },
    select_pill: { sourceType: "self_attr", inlineMode: "select_pill", popoverMode: "none", defaultTitle: "属性" },
    mselect_pills: { sourceType: "self_attr", inlineMode: "mselect_pills", popoverMode: "none", defaultTitle: "标签" },
    date_badge: { sourceType: "self_attr", inlineMode: "date_badge", popoverMode: "none", defaultTitle: "日期" },
    rating: { sourceType: "self_attr", inlineMode: "rating", popoverMode: "none", defaultTitle: "评分" },
    count_checklist: { sourceType: "project_tasks", inlineMode: "count", popoverMode: "checklist", defaultTitle: "汇总" },
    sum_checklist: { sourceType: "project_tasks", inlineMode: "sum", popoverMode: "checklist", defaultTitle: "合计" },
    quick_attrs: { sourceType: "self_attr", inlineMode: "select_pill", popoverMode: "quick_attrs", defaultTitle: "快捷属性" }
};

const DEFAULT_DONE_VALUE = "completed";

function parseRawWidgetArray(raw: string): DisplayWidgetConfig[] {
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : (parsed && typeof parsed === "object" ? [parsed] : []);
    } catch {
        return [];
    }
}

export async function triggerEnableDisplayWidget(
    resolvedParams: Record<string, unknown>,
    context: CommandContext
): Promise<DispatchResult> {
    const targetId = resolveTargetId({}, context);
    if (!targetId) {
        return dispatchFailure("[EnableDisplayWidget] 缺少有效的目标块或文档 ID");
    }

    const widgetType = String(resolvedParams.widgetType || "progress_checklist").trim();
    const preset = WIDGET_PRESET_MAP[widgetType] || WIDGET_PRESET_MAP.progress_checklist;
    const attrStr = String(resolvedParams.attr || resolvedParams.statusAttr || "custom-task").trim();
    const widgetKey = computeWidgetKey(widgetType, attrStr);

    const targetEl = resolveTargetElement(targetId, context);
    let rawWidgetStr = targetEl?.getAttribute("custom-index-widget") || "";
    if (!rawWidgetStr && !targetEl) {
        try {
            const attrsRes = await post("/api/attr/getBlockAttrs", { id: targetId });
            const attrs = attrsRes?.data || attrsRes || {};
            rawWidgetStr = attrs["custom-index-widget"] || "";
        } catch (_) {}
    }

    const currentList = parseRawWidgetArray(rawWidgetStr);
    const existingIdx = currentList.findIndex(w =>
        w.key === widgetKey || (!w.key && `${w.inlineMode}:${String(w.statusAttr || "").toLowerCase()}` === `${preset.inlineMode}:${attrStr.toLowerCase()}`)
    );

    const forceMode = String(resolvedParams._force || "").toLowerCase();
    const shouldDisable = forceMode === "disable" || (existingIdx >= 0 && forceMode !== "enable");

    let nextList: DisplayWidgetConfig[];
    if (shouldDisable) {
        nextList = existingIdx >= 0 ? currentList.filter((_, i) => i !== existingIdx) : currentList;
    } else {
        const sourceType: WidgetSourceType = preset.sourceType;
        const extraAttrs = String(resolvedParams.extraAttr || resolvedParams.editableAttrs || "")
            .split(/[,，]/)
            .map(s => s.trim())
            .filter(Boolean);

        const widgetConfig: DisplayWidgetConfig = {
            id: `widget_${targetId.slice(-6)}_${widgetKey.replace(/[^a-z0-9]/g, "")}`,
            key: widgetKey,
            title: String(resolvedParams.title || preset.defaultTitle),
            sourceType,
            statusAttr: attrStr,
            doneValue: DEFAULT_DONE_VALUE,
            toggleValues: ["pending", "completed"],
            inlineMode: preset.inlineMode,
            popoverMode: preset.popoverMode,
            editableAttrs: extraAttrs,
            groupByAttr: extraAttrs[0] || undefined,
            syncProgressAttr: resolvedParams.syncProgressAttr
                ? String(resolvedParams.syncProgressAttr)
                : (sourceType === "project_tasks" && preset.inlineMode === "progress" ? "custom-project-progress" : undefined)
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
