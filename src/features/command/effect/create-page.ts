/**
 * create-page.ts
 * 新建页面命令 (index.createPage) - 正交文档创建执行器
 *
 * 仅负责在文档树指定父页面或笔记本根目录下创建新页面，
 * 并输出新建页面的 docId (id / createdblock) 供复合命令后续编排。
 */

import { showMessage } from "siyuan";
import { post } from "../../../shared/api-client/request";
import type { CommandContext, DispatchResult } from "../dispatcher";
import { formatDate } from "../utils/template-engine";
import {
    resolveTargetId,
    resolveEntityMetadata,
    dispatchSuccess,
    dispatchFailure
} from "../utils/command-helpers";

export async function triggerCreatePage(
    resolvedParams: Record<string, unknown>,
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx = context || { blockEl: null as any, protyleEl: null, vars: {} };
    const parentRaw = String(resolvedParams?.parent ?? resolvedParams?.id ?? "").trim();
    const anchorId = parentRaw || resolveTargetId(resolvedParams, ctx);

    if (!anchorId) {
        return dispatchFailure("[CreatePage] 无法确定目标父页面或笔记本 ID");
    }

    const rawTitle = String(resolvedParams?.title ?? resolvedParams?.data ?? "")
        .replace(/\u200B/g, "")
        .replace(/[\r\n]+/g, " ")
        .replace(/[\\/]/g, "／")
        .trim();
    const docTitle = rawTitle || `新页面-${formatDate(new Date())}`;

    try {
        if (ctx.txBatcher?.hasPending()) {
            await ctx.txBatcher.flush();
        }

        const newDocId = (window as any).Lute?.NewNodeID?.();
        if (!newDocId) {
            return dispatchFailure("[CreatePage] Lute.NewNodeID 不可用，无法生成文档 ID");
        }

        const meta = await resolveEntityMetadata(anchorId, ctx.blockEl);
        let notebookBox = meta ? meta.box : anchorId;
        const parentDocId = meta ? (meta.isDoc ? meta.id : meta.rootId) : null;

        if (!notebookBox) {
            const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
            notebookBox = activeProtyle?.notebookId || "";
        }
        if (!notebookBox) {
            return dispatchFailure(`[CreatePage] 无法获取目标笔记本 ID (${anchorId})`);
        }

        const payload = {
            notebook: notebookBox,
            parentID: parentDocId,
            id: newDocId,
            title: {
                format: "plain",
                text: docTitle
            },
            markdown: "\u200B"
        };

        const docRes = await post("/api/filetree/createDocByParent", payload);
        const createdId = typeof docRes === "string" ? docRes : (docRes?.id || docRes?.data?.id || "");
        if (!createdId) {
            return dispatchFailure("[CreatePage] 创建页面失败，内核未返回文档 ID");
        }

        return dispatchSuccess(`Created page ${createdId}`, {
            value: createdId,
            id: createdId,
            outputs: {
                createdblock: createdId,
                id: createdId
            }
        });
    } catch (error: any) {
        console.error("💥 [CreatePage] 创建页面失败:", error);
        showMessage(`❌ 新建页面失败: ${error?.message || error}`, 5000, "error");
        return dispatchFailure(`[CreatePage] 创建页面失败 (${anchorId})`, error);
    }
}
