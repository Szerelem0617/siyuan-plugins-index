/**
 * enable-display-widget.ts
 * 为目标块或文档写入并激活展示组件配置 (index.enableDisplayWidget)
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

export async function triggerEnableDisplayWidget(
    resolvedParams: Record<string, unknown>,
    context: CommandContext
): Promise<DispatchResult> {
    const targetId = resolveTargetId(resolvedParams, context);
    if (!targetId) {
        return dispatchFailure("[EnableDisplayWidget] 缺少有效的目标块或文档 ID");
    }

    const action = String(resolvedParams.action || "enable").trim().toLowerCase();
    if (action === "disable" || action === "remove") {
        try {
            await post("/api/attr/setBlockAttrs", {
                id: targetId,
                attrs: { "custom-index-widget": "" }
            });
            const targetEl = resolveTargetElement(targetId, context);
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

    const doneValues = String(resolvedParams.doneValues || "completed,done,true,1")
        .split(/[,，]/)
        .map(s => s.trim())
        .filter(Boolean);
    const editableAttrs = String(resolvedParams.editableAttrs || "")
        .split(/[,，]/)
        .map(s => s.trim())
        .filter(Boolean);

    const sourceType = String(resolvedParams.sourceType || (resolvedParams.sql ? "sql" : "project_tasks"));
    const widgetConfig = {
        id: `widget_${targetId.slice(-6)}`,
        title: String(resolvedParams.title || "汇总视图"),
        sourceType,
        sql: resolvedParams.sql ? String(resolvedParams.sql) : undefined,
        statusAttr: String(resolvedParams.statusAttr || "custom-task"),
        doneValues,
        toggleValues: ["pending", "completed"],
        inlineMode: String(resolvedParams.inlineMode || "progress"),
        popoverMode: String(resolvedParams.popoverMode || "checklist"),
        editableAttrs,
        syncProgressAttr: resolvedParams.syncProgressAttr
            ? String(resolvedParams.syncProgressAttr)
            : (sourceType === "project_tasks" ? "custom-project-progress" : undefined)
    };

    const jsonStr = JSON.stringify(widgetConfig);
    try {
        await post("/api/attr/setBlockAttrs", {
            id: targetId,
            attrs: { "custom-index-widget": jsonStr }
        });

        const targetEl = resolveTargetElement(targetId, context);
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
