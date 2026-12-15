/**
 * extract-to-subdoc.ts
 * 多态命令：提取内容为子文档 (index.extractToSubdoc)
 *
 * - 对标题块 (NodeHeading)：提取该标题及下方管辖块为新子文档
 * - 对页面 (NodeDocument)：按最高级标题批量拆分为子文档（支持 recursive 递归拆树）并同步目录
 * - 对普通块：将整块无损移入新子文档，原位按 linkMode 处理
 */

import { showMessage } from "siyuan";
import { post } from "../../../shared/api-client/request";
import { client, withDocWriteLock } from "../../../shared/api-client";
import {
    inlineMdToPlainText,
    normalizeInlineMd,
    setDocTitleRich
} from "../../../shared/utils/doc-title-utils";
import { getOutermostList } from "../../../shared/utils/dom-utils";
import { readLiveBlockKramdown, findExistingMocBlock } from "../../insert-moc/shared/moc-common";
import { autoUpdateIndex, buildDocsFromListFast } from "../../insert-moc/index/action";
import type { CommandContext, DispatchResult } from "../dispatcher";
import {
    resolveTargetId,
    dispatchSuccess,
    dispatchFailure
} from "../utils/command-helpers";

type ExtractLinkMode = "none" | "ref" | "link" | "embed";

function buildReplacementMarkdown(linkMode: ExtractLinkMode, docId: string, titleMd: string, plainTitle: string): string {
    switch (linkMode) {
        case "ref": {
            const safeAnchor = plainTitle.replace(/"/g, "&quot;");
            return `((${docId} "${safeAnchor}"))`;
        }
        case "link":
            return `[${titleMd || plainTitle}](siyuan://blocks/${docId})`;
        case "embed":
            return `{{select * from blocks where id = '${docId}'}}`;
        default:
            return "";
    }
}

async function createSubdocWithTitle(
    notebookId: string,
    parentDocId: string | null,
    titleMd: string,
    listDocTree = true
): Promise<{ id: string; path: string; plainTitle: string }> {
    const newDocId = (window as any).Lute?.NewNodeID?.();
    if (!newDocId) {
        throw new Error("Lute.NewNodeID 不可用");
    }
    const cleanMd = normalizeInlineMd(titleMd) || "未命名文档";
    const plainTitle = inlineMdToPlainText(cleanMd).replace(/[\\/]/g, "／").trim() || "未命名文档";

    const docRes = await post("/api/filetree/createDocByParent", {
        notebook: notebookId,
        parentID: parentDocId === notebookId ? null : parentDocId,
        id: newDocId,
        title: { format: "plain", text: plainTitle },
        markdown: "\u200B",
        listDocTree
    });
    const createdId = typeof docRes === "string" ? docRes : (docRes?.id || docRes?.data?.id || "");
    if (!createdId) {
        throw new Error("createDocByParent 未返回文档 ID");
    }
    if (cleanMd !== plainTitle) {
        await setDocTitleRich(createdId, cleanMd);
    }
    const createdPath = docRes?.document?.path || "";
    return { id: createdId, path: createdPath, plainTitle };
}

async function moveBlocksIntoDoc(docId: string, blockIds: string[]): Promise<number> {
    if (blockIds.length === 0) return 0;

    let initialEmptyId: string | null = null;
    try {
        const initChildren = await post("/api/block/getChildBlocks", { id: docId });
        if (Array.isArray(initChildren) && initChildren.length === 1 && initChildren[0].type === "p") {
            const content = String(initChildren[0].content || "").replace(/\u200B/g, "").trim();
            if (!content) initialEmptyId = initChildren[0].id;
        }
    } catch (_) {}

    let prevId: string | null = null;
    let moved = 0;
    for (const bid of blockIds) {
        if (!bid) continue;
        if (prevId) {
            await post("/api/block/moveBlock", { id: bid, previousID: prevId });
        } else {
            await post("/api/block/moveBlock", { id: bid, parentID: docId });
        }
        prevId = bid;
        moved++;
    }

    if (moved > 0 && initialEmptyId) {
        await post("/api/block/deleteBlock", { id: initialEmptyId }).catch(() => {});
    }
    return moved;
}

async function extractSingleHeading(
    headingId: string,
    notebookId: string,
    parentDocId: string,
    linkMode: ExtractLinkMode,
    recursive: boolean,
    listDocTree = true
): Promise<{ id: string; path: string }> {
    const rawKram = await readLiveBlockKramdown(headingId);
    const headingMd = normalizeInlineMd(rawKram.replace(/^#+\s+/, "")) || "未命名文档";

    const rawChildIds = await post("/api/block/getHeadingChildrenIDs", { id: headingId });
    const childIds: string[] = Array.isArray(rawChildIds) ? rawChildIds.filter(Boolean) : [];

    const { id: newDocId, path: newDocPath, plainTitle } = await createSubdocWithTitle(
        notebookId,
        parentDocId,
        headingMd,
        listDocTree
    );

    const movedCount = await moveBlocksIntoDoc(newDocId, childIds);

    // 最后一步处理原标题位（确保中途异常不丢数据）
    if (linkMode === "none") {
        await post("/api/block/deleteBlock", { id: headingId });
    } else {
        const replacement = buildReplacementMarkdown(linkMode, newDocId, headingMd, plainTitle);
        await client.updateBlock({ id: headingId, dataType: "markdown", data: replacement });
    }

    if (recursive && movedCount > 0) {
        await extractHeadingsInDoc(newDocId, notebookId, linkMode, true);
    }

    return { id: newDocId, path: newDocPath };
}

function parseHeadingLevel(subType?: string): number {
    const m = String(subType || "").match(/^h([1-6])$/i);
    return m ? parseInt(m[1], 10) : 7;
}

async function extractHeadingsInDoc(
    docId: string,
    notebookId: string,
    linkMode: ExtractLinkMode,
    recursive: boolean
): Promise<Array<{ id: string; path: string }>> {
    const children = await post("/api/block/getChildBlocks", { id: docId });
    if (!Array.isArray(children) || children.length === 0) return [];

    const headings = children.filter((c: any) => c.type === "h");
    if (headings.length === 0) return [];

    let minLevel = 7;
    for (const h of headings) {
        const lvl = parseHeadingLevel(h.subType);
        if (lvl < minLevel) minLevel = lvl;
    }
    const topHeadings = headings.filter((h: any) => parseHeadingLevel(h.subType) === minLevel);
    if (topHeadings.length === 0) return [];

    const created: Array<{ id: string; path: string }> = [];
    for (let i = 0; i < topHeadings.length; i++) {
        const h = topHeadings[i];
        const isLast = i === topHeadings.length - 1;
        const res = await extractSingleHeading(h.id, notebookId, docId, linkMode, recursive, isLast || (i + 1) % 5 === 0);
        created.push(res);
    }

    const paths = created.map(c => c.path).filter(Boolean);
    if (paths.length > 1) {
        await post("/api/filetree/changeSort", { notebook: notebookId, paths }).catch(() => {});
    }

    return created;
}

export async function triggerExtractToSubdoc(
    resolvedParams: Record<string, any>,
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx = context || { blockEl: null as any, protyleEl: null, vars: {} };
    const targetId = resolveTargetId(resolvedParams, ctx);
    if (!targetId) {
        return dispatchFailure("[ExtractToSubdoc] 缺失目标块或页面 ID");
    }

    const rawMode = String(resolvedParams?.linkMode || "none").trim();
    const linkMode: ExtractLinkMode = (["none", "ref", "link", "embed"].includes(rawMode) ? rawMode : "none") as ExtractLinkMode;
    const recursive = resolvedParams?.recursive === true || resolvedParams?.recursive === "true";

    try {
        const blockInfo = await client.getBlockInfo({ id: targetId });
        if (!blockInfo?.data) {
            return dispatchFailure(`[ExtractToSubdoc] 找不到目标块信息 (${targetId})`);
        }
        const { box: notebookId, rootID: rootDocId, path: docPath } = blockInfo.data;
        const isDoc = targetId === rootDocId;

        if (!isDoc) {
            const preSql = await client.sql({ stmt: `SELECT type FROM blocks WHERE id = '${targetId}' LIMIT 1` });
            const preType = preSql.data?.[0]?.type || ctx.blockEl?.getAttribute("data-type") || "";
            const isList = preType === "l" || preType === "NodeList" || preType === "i" || preType === "NodeListItem";
            if (isList) {
                let listId = targetId;
                const el = ctx.blockEl;
                if (el && el !== document.body) {
                    const listEl = el.getAttribute("data-type") === "NodeList"
                        ? getOutermostList(el)
                        : getOutermostList(el.closest('[data-type="NodeList"]') as HTMLElement);
                    const foundId = listEl?.getAttribute("data-node-id");
                    if (foundId) listId = foundId;
                }
                // buildDocsFromListFast 内部已持有 withDocWriteLock(rootDocId)，不可嵌套重入
                const { createdCount } = await buildDocsFromListFast(listId);
                showMessage(`✅ 已从列表构建 ${createdCount} 篇子文档并转为双向目录`, 3000);
                return dispatchSuccess(`Built ${createdCount} subdocs from list (${listId})`, { id: listId });
            }
        }

        return await withDocWriteLock(rootDocId, async () => {
            if (isDoc) {
                const created = await extractHeadingsInDoc(targetId, notebookId, linkMode, recursive);
                if (created.length === 0) {
                    showMessage("当前页面没有可提取的标题块", 3000, "info");
                    return dispatchSuccess("No headings to extract");
                }
                const existingIndex = await findExistingMocBlock(targetId, "custom-index-create");
                if (existingIndex) {
                    await autoUpdateIndex(notebookId, docPath, targetId, existingIndex);
                }
                showMessage(`✅ 已将 ${created.length} 个标题章节提取为子文档`, 3000);
                return dispatchSuccess(`Extracted ${created.length} headings to subdocs`, {
                    id: created[0].id,
                    value: created[0].id,
                    outputs: { id: created[0].id, createdblock: created[0].id }
                });
            }

            // 检查目标块类型（标题 vs 普通块）
            const sqlRes = await client.sql({ stmt: `SELECT type FROM blocks WHERE id = '${targetId}' LIMIT 1` });
            const blockType = sqlRes.data?.[0]?.type || ctx.blockEl?.getAttribute("data-type") || "";
            const isHeading = blockType === "h" || blockType === "NodeHeading";

            if (isHeading) {
                const res = await extractSingleHeading(targetId, notebookId, rootDocId, linkMode, recursive, true);
                const existingIndex = await findExistingMocBlock(rootDocId, "custom-index-create");
                if (existingIndex) {
                    await autoUpdateIndex(notebookId, docPath, rootDocId, existingIndex);
                }
                showMessage("✅ 已将该标题章节提取为子文档", 3000);
                return dispatchSuccess(`Extracted heading to subdoc ${res.id}`, {
                    id: res.id,
                    value: res.id,
                    outputs: { id: res.id, createdblock: res.id }
                });
            }

            // 普通内容块提取：取首行作为子文档标题，整块无损移入新子文档
            const rawKram = await readLiveBlockKramdown(targetId);
            const firstLine = normalizeInlineMd(rawKram.split("\n")[0] || "").replace(/^(?:[*+-]|\d+\.|>)\s+/, "");
            const titleMd = firstLine.length > 40 ? firstLine.slice(0, 40) : (firstLine || "未命名文档");

            const { id: newDocId, plainTitle } = await createSubdocWithTitle(notebookId, rootDocId, titleMd, true);

            if (linkMode !== "none") {
                const replacement = buildReplacementMarkdown(linkMode, newDocId, titleMd, plainTitle);
                await client.insertBlock({ previousID: targetId, dataType: "markdown", data: replacement });
            }
            await moveBlocksIntoDoc(newDocId, [targetId]);

            const existingIndex = await findExistingMocBlock(rootDocId, "custom-index-create");
            if (existingIndex) {
                await autoUpdateIndex(notebookId, docPath, rootDocId, existingIndex);
            }
            showMessage("✅ 已将内容块提取为子文档", 3000);
            return dispatchSuccess(`Extracted block to subdoc ${newDocId}`, {
                id: newDocId,
                value: newDocId,
                outputs: { id: newDocId, createdblock: newDocId }
            });
        });
    } catch (err: any) {
        console.error("[ExtractToSubdoc] 提取失败:", err);
        showMessage(`❌ 提取为子文档失败: ${err?.message || err}`, 4000, "error");
        return dispatchFailure("[ExtractToSubdoc] 提取为子文档失败", err);
    }
}
