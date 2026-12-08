/**
 * move-content.ts
 * 将内容移动到命令 (index.moveContent) - 多态块/页面位置迁移执行器
 *
 * 遵循 SOP 规范：
 * 1. 严格使用调度器解析好的 resolvedParams，不写多层 || 兜底；
 * 2. 纯粹执行多态移动业务逻辑；
 * 3. 移动操作原地迁移，不产生冗余出参。
 */

import { post } from "../../../shared/api-client/request";
import type { CommandContext, DispatchResult } from "../dispatcher";
import {
    resolveTargetId,
    normalizeListItemTarget,
    resolveEntityMetadata,
    dispatchSuccess,
    dispatchFailure
} from "../utils/command-helpers";

async function moveBlocksInOrder(
    blockIds: string[],
    firstPayload: Record<string, string>,
    targetParentId?: string
): Promise<void> {
    if (blockIds.length === 0) return;
    await post("/api/block/moveBlock", { id: blockIds[0], ...firstPayload });
    let prevId = blockIds[0];
    for (let i = 1; i < blockIds.length; i++) {
        const nextId = blockIds[i];
        await post("/api/block/moveBlock", targetParentId
            ? { id: nextId, parentID: targetParentId, previousID: prevId }
            : { id: nextId, previousID: prevId });
        prevId = nextId;
    }
}

async function findEmptyPlaceholderBlockId(docId: string): Promise<string | null> {
    const res = await post("/api/query/sql", {
        stmt: `SELECT id, type, content FROM blocks WHERE root_id = '${docId}' AND parent_id = '${docId}' AND type != 'd' LIMIT 2`
    });
    const rows = Array.isArray(res) ? res : (res?.data || []);
    if (rows.length !== 1) return null;
    const row = rows[0];
    const clean = String(row.content || "").replace(/\u200B/g, "").trim();
    return row.type === "p" && clean === "" ? row.id : null;
}

export async function triggerMoveContent(
    resolvedParams: Record<string, unknown>,
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx = context || { blockEl: null as any, protyleEl: null, vars: {} };
    const sourceId = normalizeListItemTarget(resolveTargetId(resolvedParams, ctx), ctx);
    const targetId = String(resolvedParams?.target ?? "").trim();
    const position = String(resolvedParams?.position || "bottom").toLowerCase().trim();
    const includeHeadingChildren =
        resolvedParams?.includeHeadingChildren === true ||
        String(resolvedParams?.includeHeadingChildren || "").toLowerCase().trim() === "true";

    if (!sourceId) {
        return dispatchFailure("[MoveContent] 缺失必要的源实体 ID (id)");
    }
    if (!targetId) {
        return dispatchFailure("[MoveContent] 缺失必要的目标位置 ID (target)");
    }

    try {
        if (ctx.txBatcher?.hasPending()) {
            await ctx.txBatcher.flush();
        }

        // 1. 查询源实体与目标实体的统一多态元数据
        const sourceMeta = await resolveEntityMetadata(sourceId, ctx.blockEl);
        if (!sourceMeta) {
            return dispatchFailure(`[MoveContent] 未在数据库中找到源实体: ${sourceId}`);
        }

        const targetMeta = await resolveEntityMetadata(targetId);

        // 2. 多态分流执行
        if (sourceMeta.isDoc) {
            if (targetMeta && targetMeta.isDoc) {
                // 目标为文档 ➔ 移动为目标文档的子文档
                await post("/api/filetree/moveDocs", {
                    fromPaths: [sourceMeta.path],
                    toPath: targetMeta.path,
                    toNotebook: targetMeta.box
                });
            } else {
                // 目标为笔记本根目录
                const targetNotebook = targetMeta?.box || targetId;
                await post("/api/filetree/moveDocs", {
                    fromPaths: [sourceMeta.path],
                    toPath: "/",
                    toNotebook: targetNotebook
                });
            }
        } else {
            const blockIdsToMove = [sourceId];
            if (includeHeadingChildren && sourceMeta.type === "h") {
                const headingRes = await post("/api/block/getHeadingChildrenIDs", { id: sourceId });
                const childIds: string[] = Array.isArray(headingRes)
                    ? headingRes
                    : (Array.isArray(headingRes?.data) ? headingRes.data : []);
                for (const cid of childIds) {
                    if (cid && cid !== sourceId) blockIdsToMove.push(cid);
                }
            }

            if (targetMeta && targetMeta.isDoc) {
                // 目标为文档
                if (position === "top") {
                    const emptyPlaceholderId = await findEmptyPlaceholderBlockId(targetId);
                    await moveBlocksInOrder(blockIdsToMove, { parentID: targetId }, targetId);
                    if (emptyPlaceholderId) {
                        await post("/api/block/deleteBlock", { id: emptyPlaceholderId });
                    }
                } else {
                    // 默认 bottom: 查出目标文档底部的最后一个直接子块
                    const lastChildRes = await post("/api/query/sql", {
                        stmt: `SELECT id FROM blocks WHERE root_id = '${targetId}' AND id != '${targetId}' AND parent_id = '${targetId}' ORDER BY sort DESC LIMIT 1`
                    });
                    const lastChildRows = Array.isArray(lastChildRes) ? lastChildRes : (lastChildRes?.data || []);
                    const lastBlockId = lastChildRows.length > 0 ? lastChildRows[0].id : null;

                    if (lastBlockId && lastBlockId !== sourceId) {
                        await moveBlocksInOrder(blockIdsToMove, { previousID: lastBlockId }, targetId);
                    } else {
                        await moveBlocksInOrder(blockIdsToMove, { parentID: targetId }, targetId);
                    }
                }
            } else {
                // 目标为普通块
                if (position === "inside") {
                    await moveBlocksInOrder(blockIdsToMove, { parentID: targetId }, targetId);
                } else {
                    // 默认 after: 移动到目标块同级正下方
                    await moveBlocksInOrder(blockIdsToMove, { previousID: targetId });
                }
            }
        }

        return dispatchSuccess(`${sourceId} -> ${targetId}`, {
            id: sourceId,
            targetId
        });
    } catch (err: any) {
        console.error(`[MoveContent] 移动失败:`, err);
        return dispatchFailure(`[MoveContent] 移动失败`, err);
    }
}
