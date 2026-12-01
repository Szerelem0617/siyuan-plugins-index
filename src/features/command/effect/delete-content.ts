/**
 * delete-content.ts
 * 删除内容命令 (index.deleteContent) - 多态块/页面删除执行器
 *
 * 架构规范：
 * 1. 块级删除：调用 /api/block/deleteBlock { id } 物理删除块；
 * 2. 页面级删除：调用 /api/filetree/removeDocByID { id } 将文档安全移入回收站/删除；
 * 3. 前端 DOM (如有) 同步移除对应节点，支持前后台无头执行与复合命令链式衔接。
 */

import { post } from "../../../shared/api-client/request";
import type { CommandContext, DispatchResult } from "../dispatcher";
import {
    resolveTargetId,
    normalizeListItemTarget,
    resolveTargetElement,
    isDocEntity,
    dispatchSuccess,
    dispatchFailure
} from "../utils/command-helpers";

export async function triggerDeleteContent(
    resolvedParams: Record<string, unknown>,
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx = context || { blockEl: null as any, protyleEl: null, vars: {} };
    const targetId = normalizeListItemTarget(resolveTargetId(resolvedParams, ctx), ctx);

    if (!targetId) {
        return dispatchFailure("[DeleteContent] 缺失目标 ID");
    }

    try {
        // 1. 统一多态实体判定 (DOM <0.01ms 极速通道 + SQL 兜底)
        const isDoc = await isDocEntity(targetId, ctx.blockEl);

        // 2. 多态分流执行删除
        if (isDoc) {
            // ── 页面/文档删除 ─────────────────────────────────────────────
            await post("/api/filetree/removeDocByID", { id: targetId });
        } else {
            // ── 普通块删除 ───────────────────────────────────────────────
            await post("/api/block/deleteBlock", { id: targetId });
        }

        // 3. 前端 DOM 同步清除（如节点仍在界面上）
        const domEl = resolveTargetElement(targetId, ctx);
        if (domEl && !isDoc) {
            domEl.remove();
        }

        return dispatchSuccess(`Deleted ${isDoc ? "document" : "block"} (${targetId})`, {
            id: targetId
        });
    } catch (err: any) {
        console.error(`[DeleteContent] 删除实体失败 (${targetId}):`, err);
        return dispatchFailure(`[DeleteContent] 删除实体失败 (${targetId})`, err);
    }
}
