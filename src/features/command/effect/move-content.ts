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

export async function triggerMoveContent(
    resolvedParams: Record<string, unknown>,
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx = context || { blockEl: null as any, protyleEl: null, vars: {} };
    const sourceId = normalizeListItemTarget(resolveTargetId(resolvedParams, ctx), ctx);
    const targetId = String(resolvedParams?.target ?? "").trim();
    const position = String(resolvedParams?.position || "bottom").toLowerCase().trim();

    if (!sourceId) {
        return dispatchFailure("[MoveContent] 缺失必要的源实体 ID (id)");
    }
    if (!targetId) {
        return dispatchFailure("[MoveContent] 缺失必要的目标位置 ID (target)");
    }

    try {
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
            if (targetMeta && targetMeta.isDoc) {
                // 目标为文档
                if (position === "top") {
                    await post("/api/block/moveBlock", {
                        id: sourceId,
                        parentID: targetId
                    });
                } else {
                    // 默认 bottom: 查出目标文档底部的最后一个直接子块
                    const lastChildRes = await post("/api/query/sql", {
                        stmt: `SELECT id FROM blocks WHERE root_id = '${targetId}' AND id != '${targetId}' AND parent_id = '${targetId}' ORDER BY sort DESC LIMIT 1`
                    });
                    const lastChildRows = Array.isArray(lastChildRes) ? lastChildRes : (lastChildRes?.data || []);
                    const lastBlockId = lastChildRows.length > 0 ? lastChildRows[0].id : null;

                    if (lastBlockId && lastBlockId !== sourceId) {
                        await post("/api/block/moveBlock", {
                            id: sourceId,
                            previousID: lastBlockId
                        });
                    } else {
                        await post("/api/block/moveBlock", {
                            id: sourceId,
                            parentID: targetId
                        });
                    }
                }
            } else {
                // 目标为普通块
                if (position === "inside") {
                    await post("/api/block/moveBlock", {
                        id: sourceId,
                        parentID: targetId
                    });
                } else {
                    // 默认 after: 移动到目标块同级正下方
                    await post("/api/block/moveBlock", {
                        id: sourceId,
                        previousID: targetId
                    });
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
