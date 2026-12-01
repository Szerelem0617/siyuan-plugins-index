/**
 * duplicate-content.ts
 * 克隆内容命令 (index.duplicateContent) - 多态块/页面克隆执行器
 *
 * 1. 块级克隆：获取源块 Markdown 并在其下方插入新块；
 * 2. 页面级克隆：调用 /api/filetree/duplicateDoc 克隆整篇文档；
 * 3. 返回新生成实体的 id (createdblock)。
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
        const isDoc = await isDocEntity(targetId, ctx.blockEl);

        if (isDoc) {
            const dupRes = await post("/api/filetree/duplicateDoc", { id: targetId });
            const newDocId = dupRes?.data?.id || dupRes?.id || "";
            return dispatchSuccess(`Duplicated document (${targetId}) -> ${newDocId}`, {
                id: newDocId,
                createdblock: newDocId
            });
        }

        const kramdownRes = await post("/api/block/getBlockKramdown", { id: targetId });
        const markdown = kramdownRes?.data?.kramdown || kramdownRes?.kramdown || "";
        if (!markdown) {
            return dispatchFailure(`[DuplicateContent] 无法读取源块内容 (${targetId})`);
        }

        const insertRes = await post("/api/block/insertBlock", {
            dataType: "markdown",
            data: markdown,
            previousID: targetId
        });
        const newBlockId = extractCreatedBlockId(insertRes);

        return dispatchSuccess(`Duplicated block (${targetId}) -> ${newBlockId}`, {
            id: newBlockId,
            createdblock: newBlockId
        });
    } catch (err: any) {
        console.error(`[DuplicateContent] 克隆实体失败 (${targetId}):`, err);
        return dispatchFailure(`[DuplicateContent] 克隆实体失败 (${targetId})`, err);
    }
}
