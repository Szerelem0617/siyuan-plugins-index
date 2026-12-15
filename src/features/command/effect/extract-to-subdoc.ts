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
import { readLiveBlockKramdown, findExistingMocBlock } from "../../insert-moc/shared/moc-common";
import { autoUpdateIndex } from "../../insert-moc/index/action";
import type { CommandContext, DispatchResult } from "../dispatcher";
import {
    resolveTargetId,
    resolveEntityMetadata,
    dispatchSuccess,
    dispatchFailure
} from "../utils/command-helpers";

type ExtractLinkMode = "none" | "ref" | "link" | "embed";

function buildReplacementMarkdown(linkMode: ExtractLinkMode, docId: string, titleMd: string, plainTitle: string): string {
    switch (linkMode) {
        case "ref": {
            const safeAnchor = plainTitle.replace(/'/g, "&apos;");
            return `((${docId} '${safeAnchor}'))`;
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

async function flushSqliteIndex(): Promise<void> {
    await post("/api/sqlite/flushTransaction", {});
}

interface InsertAnchor {
    previousID?: string;
    nextID?: string;
    parentID?: string;
}

/**
 * 在移动普通块前，先解析其原位锚点，确保先 moveBlock + flushSqliteIndex 后再插入替换块（避免嵌入块闪现“未找到内容”）
 */
async function resolveInsertAnchor(
    blockId: string,
    blockType: string,
    parentId: string,
    rootDocId: string,
    excludeIds?: Set<string>
): Promise<InsertAnchor> {
    const containerId = parentId || rootDocId;
    const children = await post("/api/block/getChildBlocks", { id: containerId });
    if (Array.isArray(children) && children.length > 0) {
        const idx = children.findIndex((c: any) => c.id === blockId);
        if (idx > 0) return { previousID: children[idx - 1].id };
        if (idx === 0) {
            const nextStable = children.slice(1).find((c: any) => !excludeIds?.has(c.id));
            if (nextStable) return { nextID: nextStable.id };
        }
    }
    // 若为列表中唯一一项，移走后空列表会被内核自动删除，需上溯一层取列表本身的锚点
    if (blockType === "i" && containerId !== rootDocId) {
        const parentSql = await client.sql({ stmt: `SELECT type, parent_id FROM blocks WHERE id = '${containerId}' LIMIT 1` });
        const grandParentId = parentSql.data?.[0]?.parent_id || rootDocId;
        const parentType = parentSql.data?.[0]?.type || "";
        return resolveInsertAnchor(containerId, parentType, grandParentId, rootDocId);
    }
    return { parentID: containerId };
}

async function extractSingleHeading(
    headingId: string,
    sourceParentId: string,
    sourceRootDocId: string,
    destNotebookId: string,
    destParentDocId: string | null,
    linkMode: ExtractLinkMode,
    recursive: boolean,
    listDocTree = true
): Promise<{ id: string; path: string }> {
    const rawKram = await readLiveBlockKramdown(headingId);
    const headingMd = normalizeInlineMd(rawKram.replace(/^#+\s+/, "")) || "未命名文档";

    const rawChildIds = await post("/api/block/getHeadingChildrenIDs", { id: headingId });
    const childIds: string[] = Array.isArray(rawChildIds) ? rawChildIds.filter(Boolean) : [];

    const { id: newDocId, path: newDocPath, plainTitle } = await createSubdocWithTitle(
        destNotebookId,
        destParentDocId,
        headingMd,
        listDocTree
    );

    // 全模式统一无损搬运：将原标题块与下方子块一并移入新子文档，保留块 ID、反链、Supertag、AV 绑定与闪卡
    const anchor = linkMode !== "none"
        ? await resolveInsertAnchor(
            headingId,
            "h",
            sourceParentId,
            sourceRootDocId,
            new Set([headingId, ...childIds])
        )
        : null;

    // 若标题位于超级块/引述块等非文档容器内且移出后容器将变空，先插占位块保活容器，防止内核自动删除空列导致多栏布局坍塌
    let tempAnchorId = "";
    if (linkMode !== "none" && anchor?.parentID && anchor.parentID !== sourceRootDocId) {
        const tempRes = await client.insertBlock({
            previousID: headingId,
            dataType: "markdown",
            data: "\u200B"
        });
        tempAnchorId = tempRes?.data?.[0]?.doOperations?.[0]?.id || "";
    }

    await moveBlocksIntoDoc(newDocId, [headingId, ...childIds]);

    if (linkMode !== "none" && anchor) {
        // 嵌入块依赖 SQLite 实时检索，插入前强制落盘索引，避免先闪现“未找到内容”再刷新
        if (linkMode === "embed") {
            await flushSqliteIndex();
        }
        const replacement = buildReplacementMarkdown(linkMode, newDocId, headingMd, plainTitle);
        if (tempAnchorId) {
            await client.updateBlock({ id: tempAnchorId, dataType: "markdown", data: replacement });
        } else {
            await client.insertBlock({ ...anchor, dataType: "markdown", data: replacement });
        }
    }

    if (recursive && childIds.length > 0) {
        await extractHeadingsInDoc(
            newDocId,
            destNotebookId,
            newDocId,
            linkMode,
            true,
            headingId
        );
    }

    return { id: newDocId, path: newDocPath };
}

function parseHeadingLevel(subType?: string): number {
    const m = String(subType || "").match(/^h([1-6])$/i);
    return m ? parseInt(m[1], 10) : 7;
}

const HEADING_CONTAINER_TYPES = new Set(["s", "b", "callout"]);

interface ScannedHeading {
    id: string;
    subType: string;
    parentId: string;
}

/**
 * 深度遍历页面及其布局容器（超级块/引述块/Callout），按视觉顺序收集所有标题块及其真实父容器 ID
 */
async function collectHeadingsInDoc(
    containerId: string,
    skipHeadingId?: string,
    out: ScannedHeading[] = []
): Promise<ScannedHeading[]> {
    const children = await post("/api/block/getChildBlocks", { id: containerId });
    if (!Array.isArray(children) || children.length === 0) return out;

    for (const c of children) {
        if (!c?.id) continue;
        if (c.type === "h" && c.id !== skipHeadingId) {
            out.push({ id: c.id, subType: c.subType || "", parentId: containerId });
        } else if (HEADING_CONTAINER_TYPES.has(c.type)) {
            await collectHeadingsInDoc(c.id, skipHeadingId, out);
        }
    }
    return out;
}

async function extractHeadingsInDoc(
    sourceDocId: string,
    destNotebookId: string,
    destParentDocId: string | null,
    linkMode: ExtractLinkMode,
    recursive: boolean,
    skipHeadingId?: string
): Promise<Array<{ id: string; path: string }>> {
    const headings = await collectHeadingsInDoc(sourceDocId, skipHeadingId);
    if (headings.length === 0) return [];

    let minLevel = 7;
    for (const h of headings) {
        const lvl = parseHeadingLevel(h.subType);
        if (lvl < minLevel) minLevel = lvl;
    }
    const topHeadings = headings.filter(h => parseHeadingLevel(h.subType) === minLevel);
    if (topHeadings.length === 0) return [];

    const created: Array<{ id: string; path: string }> = [];
    for (let i = 0; i < topHeadings.length; i++) {
        const h = topHeadings[i];
        const isLast = i === topHeadings.length - 1;
        const res = await extractSingleHeading(
            h.id,
            h.parentId,
            sourceDocId,
            destNotebookId,
            destParentDocId,
            linkMode,
            recursive,
            isLast || (i + 1) % 5 === 0
        );
        created.push(res);
    }

    const paths = created.map(c => c.path).filter(Boolean);
    if (paths.length > 1) {
        await post("/api/filetree/changeSort", { notebook: destNotebookId, paths }).catch(() => {});
    }

    return created;
}

async function resolveDestinationParent(
    rawParent: string,
    fallbackNotebookId: string,
    fallbackDocId: string,
    fallbackDocPath: string
): Promise<{ notebookId: string; parentDocId: string | null; parentDocPath: string }> {
    const trimmed = rawParent.trim();
    if (!trimmed || trimmed.includes("{{") || trimmed === fallbackDocId) {
        return { notebookId: fallbackNotebookId, parentDocId: fallbackDocId, parentDocPath: fallbackDocPath };
    }
    const meta = await resolveEntityMetadata(trimmed);
    if (meta) {
        const targetDocId = meta.isDoc ? meta.id : meta.rootId;
        const info = await client.getBlockInfo({ id: targetDocId });
        return {
            notebookId: meta.box,
            parentDocId: targetDocId,
            parentDocPath: info?.data?.path || ""
        };
    }
    // 非块/文档 ID 时按笔记本根目录处理
    return { notebookId: trimmed, parentDocId: null, parentDocPath: "" };
}

async function refreshDestDirectoryIfPresent(
    destNotebookId: string,
    destParentDocId: string | null,
    destParentDocPath: string,
    lockedDocId: string
): Promise<void> {
    if (!destParentDocId || !destParentDocPath) return;
    const run = async () => {
        const existingIndex = await findExistingMocBlock(destParentDocId, "custom-index-create");
        if (existingIndex) {
            await autoUpdateIndex(destNotebookId, destParentDocPath, destParentDocId, existingIndex);
        }
    };
    if (destParentDocId === lockedDocId) {
        await run();
    } else {
        await withDocWriteLock(destParentDocId, run);
    }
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
        const dest = await resolveDestinationParent(
            String(resolvedParams?.parent ?? ""),
            notebookId,
            rootDocId,
            docPath
        );

        return await withDocWriteLock(rootDocId, async () => {
            if (isDoc) {
                const created = await extractHeadingsInDoc(targetId, dest.notebookId, dest.parentDocId, linkMode, recursive);
                if (created.length === 0) {
                    showMessage("当前页面没有可提取的标题块", 3000, "info");
                    return dispatchSuccess("No headings to extract");
                }
                await refreshDestDirectoryIfPresent(dest.notebookId, dest.parentDocId, dest.parentDocPath, rootDocId);
                showMessage(`✅ 已将 ${created.length} 个标题章节提取为子文档`, 3000);
                return dispatchSuccess(`Extracted ${created.length} headings to subdocs`, {
                    id: created[0].id,
                    value: created[0].id,
                    outputs: { id: created[0].id, createdblock: created[0].id }
                });
            }

            // 检查目标块类型与父容器（标题 vs 普通块）
            const sqlRes = await client.sql({ stmt: `SELECT type, parent_id FROM blocks WHERE id = '${targetId}' LIMIT 1` });
            const blockType = sqlRes.data?.[0]?.type || ctx.blockEl?.getAttribute("data-type") || "";
            const parentId = sqlRes.data?.[0]?.parent_id || rootDocId;
            const isHeading = blockType === "h" || blockType === "NodeHeading";

            if (isHeading) {
                const res = await extractSingleHeading(targetId, parentId, rootDocId, dest.notebookId, dest.parentDocId, linkMode, recursive, true);
                await refreshDestDirectoryIfPresent(dest.notebookId, dest.parentDocId, dest.parentDocPath, rootDocId);
                showMessage("✅ 已将该标题章节提取为子文档", 3000);
                return dispatchSuccess(`Extracted heading to subdoc ${res.id}`, {
                    id: res.id,
                    value: res.id,
                    outputs: { id: res.id, createdblock: res.id }
                });
            }

            // 普通内容块提取：先取首行纯文本长度判断是否截断，避免直接 slice 原始 Markdown 把链接/引用语法拦腰截断
            const rawKram = await readLiveBlockKramdown(targetId);
            const firstLine = normalizeInlineMd(rawKram.split("\n")[0] || "").replace(/^(?:[*+-]|\d+\.|>)\s+/, "");
            const plainFirstLine = inlineMdToPlainText(firstLine);
            const titleMd = plainFirstLine.length > 40
                ? plainFirstLine.slice(0, 40).trim()
                : (firstLine || "未命名文档");

            const anchor = linkMode !== "none"
                ? await resolveInsertAnchor(targetId, blockType, parentId, rootDocId)
                : null;

            const { id: newDocId, plainTitle } = await createSubdocWithTitle(dest.notebookId, dest.parentDocId, titleMd, true);
            await moveBlocksIntoDoc(newDocId, [targetId]);

            if (linkMode !== "none" && anchor) {
                if (linkMode === "embed") {
                    await flushSqliteIndex();
                }
                const replacement = buildReplacementMarkdown(linkMode, newDocId, titleMd, plainTitle);
                await client.insertBlock({ ...anchor, dataType: "markdown", data: replacement });
            }

            await refreshDestDirectoryIfPresent(dest.notebookId, dest.parentDocId, dest.parentDocPath, rootDocId);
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
