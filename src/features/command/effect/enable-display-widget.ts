/**
 * enable-display-widget.ts
 * 为目标块或文档开启/关闭展示组件配置 (index.enableDisplayWidget，Toggle 模式)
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
import type { WidgetInlineMode, WidgetPopoverMode, WidgetSourceType } from "../../unified-attributes/renderer/display-widget";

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

const DEFAULT_DONE_VALUES = ["completed", "done", "true", "1"];

export async function triggerEnableDisplayWidget(
    resolvedParams: Record<string, unknown>,
    context: CommandContext
): Promise<DispatchResult> {
    const targetId = resolveTargetId(resolvedParams, context);
    if (!targetId) {
        return dispatchFailure("[EnableDisplayWidget] 缺少有效的目标块或文档 ID");
    }

    const targetEl = resolveTargetElement(targetId, context);
    let hasExistingWidget = Boolean(targetEl?.getAttribute("custom-index-widget"));
    if (!hasExistingWidget && !targetEl) {
        try {
            const attrsRes = await post("/api/attr/getBlockAttrs", { id: targetId });
            const attrs = attrsRes?.data || attrsRes || {};
            hasExistingWidget = Boolean(attrs["custom-index-widget"]);
        } catch (_) {}
    }

    const forceDisable = String(resolvedParams._force || "").toLowerCase() === "disable";
    const shouldDisable = forceDisable || (hasExistingWidget && String(resolvedParams._force || "") !== "enable");

    if (shouldDisable) {
        try {
            await post("/api/attr/setBlockAttrs", {
                id: targetId,
                attrs: { "custom-index-widget": "" }
            });
            if (targetEl) {
                targetEl.removeAttribute("custom-index-widget");
                if (targetEl.classList.contains("protyle-title")) {
                    const editorEl = (targetEl.closest(".protyle") as HTMLElement) || document.body;
                    await SupertagRenderer.renderDocumentTags(targetId, editorEl);
                } else {
                    SupertagRenderer.renderSingleBlockElement(targetEl);
                }
            }
            return dispatchSuccess(`已关闭 ${targetId} 的展示组件`, { id: targetId });
        } catch (err: any) {
            return dispatchFailure(`[EnableDisplayWidget] 关闭失败: ${err?.message || err}`, err);
        }
    }

    const widgetType = String(resolvedParams.widgetType || "progress_checklist").trim();
    const preset = WIDGET_PRESET_MAP[widgetType] || WIDGET_PRESET_MAP.progress_checklist;
    const sqlStr = resolvedParams.sql ? String(resolvedParams.sql).trim() : "";
    const sourceType: WidgetSourceType = sqlStr ? "sql" : preset.sourceType;
    const attrStr = String(resolvedParams.attr || resolvedParams.statusAttr || "custom-task").trim();
    const extraAttrs = String(resolvedParams.extraAttr || resolvedParams.editableAttrs || "")
        .split(/[,，]/)
        .map(s => s.trim())
        .filter(Boolean);

    const widgetConfig = {
        id: `widget_${targetId.slice(-6)}`,
        title: String(resolvedParams.title || preset.defaultTitle),
        sourceType,
        sql: sqlStr || undefined,
        statusAttr: attrStr,
        doneValues: DEFAULT_DONE_VALUES,
        toggleValues: ["pending", "completed"],
        inlineMode: preset.inlineMode,
        popoverMode: preset.popoverMode,
        editableAttrs: extraAttrs,
        groupByAttr: extraAttrs[0] || undefined,
        syncProgressAttr: resolvedParams.syncProgressAttr
            ? String(resolvedParams.syncProgressAttr)
            : (sourceType === "project_tasks" && preset.inlineMode === "progress" ? "custom-project-progress" : undefined)
    };

    const jsonStr = JSON.stringify(widgetConfig);
    try {
        await post("/api/attr/setBlockAttrs", {
            id: targetId,
            attrs: { "custom-index-widget": jsonStr }
        });

        if (targetEl) {
            targetEl.setAttribute("custom-index-widget", jsonStr);
            if (targetEl.classList.contains("protyle-title")) {
                const editorEl = (targetEl.closest(".protyle") as HTMLElement) || document.body;
                await SupertagRenderer.renderDocumentTags(targetId, editorEl);
            } else {
                SupertagRenderer.renderSingleBlockElement(targetEl);
            }
        }

        return dispatchSuccess(`已为 ${targetId} 启用展示组件`, { id: targetId });
    } catch (err: any) {
        return dispatchFailure(`[EnableDisplayWidget] 启用失败: ${err?.message || err}`, err);
    }
}
