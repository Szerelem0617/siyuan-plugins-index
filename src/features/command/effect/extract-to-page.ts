/**
 * extract-to-page.ts
 * 块页面化并原位嵌入 (index.extractToPage)
 *
 * 将任意块（或标题及其下辖内容）提取为当前文档下的子页面，
 * 并在原位置保留指向该块 ID 的 SQL 嵌入块，维持原文档视觉不变。
 */

import { post } from "../../../shared/api-client/request";
import type { CommandContext, DispatchResult } from "../dispatcher";
import {
    resolveTargetId,
    resolveEntityMetadata,
    dispatchSuccess,
    dispatchFailure
} from "../utils/command-helpers";

async function resolveCleanBlockTitle(blockId: string): Promise<string> {
    const res = await post("/api/query/sql", {
        stmt: `SELECT content, markdown FROM blocks WHERE id = '${blockId}' LIMIT 1`
    });
    const rows = Array.isArray(res) ? res : (res?.data || []);
    const rawMd = String(rows[0]?.markdown ?? "");
    const rawContent = String(rows[0]?.content ?? "");

    let title = rawContent;
    if (rawMd) {
        const strippedMd = rawMd
            .replace(/\[[^\]]*\]\(siyuan:\/\/plugins\/[^)]+\)/g, "")
            .replace(/siyuan:\/\/plugins\/\S+/g, "")
            .trim();
        const luteGlobal = (window as any).Lute;
        const activeLute = (window as any).activeProtyleInstance?.lute || (window as any).siyuan?.ws?.protyle?.lute;
        const lute = activeLute || (luteGlobal?.New ? luteGlobal.New() : null);
        if (lute?.Md2BlockDOM && luteGlobal?.BlockDOM2Content) {
            title = String(luteGlobal.BlockDOM2Content(lute.Md2BlockDOM(strippedMd)) || "").trim();
        } else {
            title = strippedMd.replace(/^#{1,6}\s+/, "").trim();
        }
    } else {
        title = rawContent.replace(/siyuan:\/\/plugins\/\S+/g, "").trim();
    }

    return title.replace(/[\\/]/g, "／").replace(/\s+/g, " ").trim() || "未命名页面";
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

function findPrevSiblingIdInDom(blockId: string, blockEl?: HTMLElement | null): { foundInDom: boolean; prevId: string } {
    if (typeof document === "undefined") return { foundInDom: false, prevId: "" };
    const el = (blockEl?.getAttribute?.("data-node-id") === blockId ? blockEl : null)
        || (document.querySelector(`.protyle:not(.fn__none) .protyle-wysiwyg [data-node-id="${blockId}"]`) as HTMLElement | null);
    if (!el) return { foundInDom: false, prevId: "" };

    let prev = el.previousElementSibling as HTMLElement | null;
    while (prev) {
        const id = prev.getAttribute("data-node-id");
        if (id) return { foundInDom: true, prevId: id };
        prev = prev.previousElementSibling as HTMLElement | null;
    }
    return { foundInDom: true, prevId: "" };
}

async function findPrevSiblingId(blockId: string, parentId: string, blockEl?: HTMLElement | null): Promise<string> {
    const domResult = findPrevSiblingIdInDom(blockId, blockEl);
    if (domResult.foundInDom) {
        return domResult.prevId;
    }
    const res = await post("/api/query/sql", {
        stmt: `SELECT id FROM blocks WHERE parent_id = '${parentId}' AND id != '${parentId}' AND sort < (SELECT sort FROM blocks WHERE id = '${blockId}' LIMIT 1) ORDER BY sort DESC LIMIT 1`
    });
    const rows = Array.isArray(res) ? res : (res?.data || []);
    return String(rows[0]?.id || "");
}

async function waitForEmbedReady(
    sourceId: string,
    origRootId: string,
    maxRetries = 15
): Promise<boolean> {
    const stmt = `select * from blocks where id='${sourceId}'`;
    for (let i = 0; i < maxRetries; i++) {
        try {
            const res = await post("/api/search/searchEmbedBlock", {
                embedBlockID: "",
                stmt,
                headingMode: 0,
                excludeIDs: [origRootId],
                breadcrumb: false
            });
            const blocks = res?.blocks || res?.data?.blocks || [];
            if (Array.isArray(blocks) && blocks.length > 0) {
                return true;
            }
        } catch (_) {}
        await new Promise(r => setTimeout(r, 80));
    }
    return false;
}

export async function triggerExtractToPage(
    resolvedParams: Record<string, unknown>,
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx = context || { blockEl: null as any, protyleEl: null, vars: {} };
    const sourceId = resolveTargetId(resolvedParams, ctx);
    if (!sourceId) {
        return dispatchFailure("[ExtractToPage] 缺失必要的源块 ID (id)");
    }

    try {
        const sourceMeta = await resolveEntityMetadata(sourceId, ctx.blockEl);
        if (!sourceMeta) {
            return dispatchFailure(`[ExtractToPage] 未在数据库中找到源块: ${sourceId}`);
        }
        if (sourceMeta.isDoc) {
            return dispatchFailure("[ExtractToPage] 目标已是文档页面，仅支持对正文块或标题块执行页面化");
        }

        // 1. 快照原位置锚点（优先从实时 DOM 取前一个同级块 ID），以及标题块下辖子块列表
        const prevSiblingId = await findPrevSiblingId(sourceId, sourceMeta.parentId, ctx.blockEl);
        const blockIdsToMove = [sourceId];
        if (sourceMeta.type === "h") {
            const headingRes = await post("/api/block/getHeadingChildrenIDs", { id: sourceId });
            const childIds: string[] = Array.isArray(headingRes)
                ? headingRes
                : (Array.isArray(headingRes?.data) ? headingRes.data : []);
            for (const cid of childIds) {
                if (cid && cid !== sourceId) blockIdsToMove.push(cid);
            }
        }

        // 2. 解析子页面标题（优先显式参数，否则从块文本净化提取）
        const explicitTitle = String(resolvedParams?.title ?? "").replace(/[\\/]/g, "／").trim();
        const docTitle = explicitTitle || await resolveCleanBlockTitle(sourceId);

        // 3. 在当前所属文档下创建子页面
        const hpathRes = await post("/api/filetree/getHPathByID", { id: sourceMeta.rootId });
        const parentHPath = typeof hpathRes === "string" ? hpathRes : (hpathRes?.data || "");
        const childHPath = parentHPath && parentHPath !== "/" ? `${parentHPath}/${docTitle}` : `/${docTitle}`;

        const docRes = await post("/api/filetree/createDocWithMd", {
            notebook: sourceMeta.box,
            path: childHPath,
            parentID: sourceMeta.rootId,
            markdown: "\u200B"
        });
        const newDocId = typeof docRes === "string" ? docRes : (docRes?.data || docRes?.id || "");
        if (!newDocId) {
            return dispatchFailure("[ExtractToPage] 创建子页面失败");
        }

        const emptyPlaceholderId = await findEmptyPlaceholderBlockId(newDocId);

        // 4. 先将原块（及标题下辖块）按原顺序迁入新页面，并清理默认空行
        await post("/api/block/moveBlock", { id: blockIdsToMove[0], parentID: newDocId });
        let prevId = blockIdsToMove[0];
        for (let i = 1; i < blockIdsToMove.length; i++) {
            await post("/api/block/moveBlock", {
                id: blockIdsToMove[i],
                parentID: newDocId,
                previousID: prevId
            });
            prevId = blockIdsToMove[i];
        }

        if (emptyPlaceholderId) {
            await post("/api/block/deleteBlock", { id: emptyPlaceholderId });
        }

        // 5. 确认 /api/search/searchEmbedBlock 已就绪后，再在原位置插入 SQL 嵌入块
        await waitForEmbedReady(sourceId, sourceMeta.rootId);
        const embedMarkdown = `{{select * from blocks where id='${sourceId}'}}`;
        if (prevSiblingId) {
            await post("/api/block/insertBlock", {
                dataType: "markdown",
                data: embedMarkdown,
                previousID: prevSiblingId
            });
        } else {
            await post("/api/block/prependBlock", {
                dataType: "markdown",
                data: embedMarkdown,
                parentID: sourceMeta.parentId
            });
        }

        return dispatchSuccess(`Extracted ${sourceId} to page ${newDocId}`, {
            value: newDocId,
            id: newDocId,
            outputs: {
                createdblock: newDocId,
                id: newDocId
            }
        });
    } catch (err: any) {
        console.error("[ExtractToPage] 页面化失败:", err);
        return dispatchFailure("[ExtractToPage] 页面化失败", err);
    }
}
