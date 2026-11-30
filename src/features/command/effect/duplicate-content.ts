/**
 * duplicate-content.ts
 * 克隆内容命令 (index.duplicateContent) - 多态块/页面克隆执行器
 *
 * 架构规范：
 * 1. 块级克隆：读取原块 Kramdown 内容（剥离旧块 ID，保留自定义属性），在原块正下方插入新克隆块；
 * 2. 页面级克隆：调用 /api/filetree/duplicateDoc 完整克隆文档；
 * 3. 返回新生成的块/文档 ID，支持复合命令链式衔接。
 */

import { post } from "../../../shared/api-client/request";
import type { CommandContext, DispatchResult } from "../dispatcher";
import { extractCreatedBlockId } from "../dispatcher/executors";
import {
    resolveTargetId,
    isDocEntity,
    dispatchSuccess,
    dispatchFailure
} from "../utils/command-helpers";

export async function triggerDuplicateContent(
    resolvedParams: Record<string, unknown>,
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx = context || { blockEl: null as any, protyleEl: null, vars: {} };
    const targetId = resolveTargetId(resolvedParams, ctx);

    if (!targetId) {
        return dispatchFailure("[DuplicateContent] 缺失目标 ID");
    }

    try {
        // 1. 统一多态实体判定 (DOM <0.01ms 极速通道 + SQL 兜底)
        const isDoc = await isDocEntity(targetId, ctx.blockEl);

        if (isDoc) {
            // ── 页面/文档克隆 ─────────────────────────────────────────────
            const res = await post("/api/filetree/duplicateDoc", { id: targetId });
            const data = res?.data || res;
            const newDocId = data?.id || "";

            return dispatchSuccess(`Duplicated document ${targetId} -> ${newDocId}`, {
                id: newDocId,
                value: newDocId,
                data
            });
        }

        // ── 普通块克隆 ───────────────────────────────────────────────────
        const kramRes = await post("/api/block/getBlockKramdown", { id: targetId });
        const rawKramdown = kramRes?.kramdown || kramRes?.data?.kramdown || "";
        if (!rawKramdown) {
            return dispatchFailure(`[DuplicateContent] 无法读取目标块内容: ${targetId}`);
        }

        // 剥离旧块 IAL 中的 id="..." 避免与新生成块发生 ID 冲突，保留其它自定义属性
        const cleanKramdown = rawKramdown.replace(/\bid="[^"]*"\s*/g, "").trim();

        const insertRes = await post("/api/block/insertBlock", {
            dataType: "markdown",
            data: cleanKramdown,
            previousID: targetId
        });

        const newBlockId = extractCreatedBlockId(insertRes);

        return dispatchSuccess(`Duplicated block ${targetId} -> ${newBlockId}`, {
            id: newBlockId,
            value: newBlockId,
            data: insertRes
        });
    } catch (err: any) {
        console.error(`[DuplicateContent] 克隆实体失败 (${targetId}):`, err);
        return dispatchFailure(`[DuplicateContent] 克隆实体失败 (${targetId})`, err);
    }
}
