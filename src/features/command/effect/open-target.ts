/**
 * open-target.ts
 * 多态 "打开目标" 命令执行器 (index.openTarget)
 *
 * 功能：
 * 1. 系统视图分流：
 *    - target === 'graph' ➔ 唤起全局关系图 (globalCommand('graphView'))
 *    - target === 'inbox' ➔ 唤起收集箱 (globalCommand('inbox'))
 * 2. 实体导航分流：
 *    - 页面 ID / 块 ID ➔ 根据 position ('tab' | 'right' | 'bottom') 在普通页签或分屏中打开，并支持高亮/聚焦。
 */

import { openTab, globalCommand } from "siyuan";
import { plugin } from "../../../shared/utils";
import type { CommandContext, DispatchResult } from "../dispatcher";
import { resolveTargetId, dispatchSuccess, dispatchFailure } from "../utils/command-helpers";

export async function handleOpenTargetCommand(
    params: Record<string, unknown>,
    context?: CommandContext
): Promise<DispatchResult> {
    const rawTarget = String(params?.target ?? params?.id ?? "").trim();

    // 1. 系统全局视图分流
    if (rawTarget.toLowerCase() === "graph" || rawTarget.toLowerCase() === "graphview") {
        try {
            (globalCommand as any)("graphView", plugin?.app);
            return dispatchSuccess("Opened graphView");
        } catch (e: any) {
            return dispatchFailure("打开关系图失败", e);
        }
    }

    if (rawTarget.toLowerCase() === "inbox") {
        try {
            (globalCommand as any)("inbox", plugin?.app);
            return dispatchSuccess("Opened inbox");
        } catch (e: any) {
            return dispatchFailure("打开收集箱失败", e);
        }
    }

    // 2. 普通块 / 页面实体导航
    const targetId = resolveTargetId(params, context);
    if (!targetId) {
        return dispatchFailure("[OpenTarget] 未能从参数或上下文获取有效的目标 ID");
    }

    const shouldHl = params.highlight !== false && params.highlight !== "false" && params.highlight !== 0;
    const rawPos = String(params.position || "tab").toLowerCase();
    const position: "right" | "bottom" | undefined = (rawPos === "right" || rawPos === "bottom") ? rawPos : undefined;

    try {
        openTab({
            app: plugin.app,
            doc: {
                id: targetId,
                action: shouldHl ? ["cb-get-focus", "cb-get-hl"] : ["cb-get-focus"]
            },
            position
        });
        return dispatchSuccess(`Opened target ${targetId}`, { id: targetId });
    } catch (err: any) {
        console.error("[Command:OpenTarget] 唤起 openTab 失败:", err);
        return dispatchFailure(`[OpenTarget] 打开目标失败 (${targetId})`, err);
    }
}
