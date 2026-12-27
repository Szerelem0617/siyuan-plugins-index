import { Client } from "@siyuan-community/siyuan-sdk";

export const client = new Client();

/**
 * 文档级串行写锁：思源 3.9+ 使用 WriteFileIfUnchanged 原子比对写 .sy 文件，
 * 同一文档并发发起两次写事务会触发 "source changed during operation" 运行时异常。
 * 所有顶层文档写入入口（自动更新、手动插目录/大纲、批量构建、提取子文档）统一经此锁串行化。
 */
const docWriteQueues = new Map<string, Promise<unknown>>();

export function withDocWriteLock<T>(docId: string, fn: () => Promise<T>): Promise<T> {
    if (!docId) return fn();
    const prev = docWriteQueues.get(docId) || Promise.resolve();
    const next = prev.catch(() => {}).then(() => fn());
    const cleanup = next.finally(() => {
        if (docWriteQueues.get(docId) === cleanup) {
            docWriteQueues.delete(docId);
        }
    });
    docWriteQueues.set(docId, cleanup);
    return next;
}

// 判定是否属于列表/导图类容器块（标准列表、思维导图、页签等）
const isListContainerType = (type?: string) => {
    return type === 'l' || type === 'mindmap' || type === 'tabs';
};

function mapDomTypeToSqlType(domType: string | null): string {
    switch (domType) {
        case "NodeList": return "l";
        case "NodeBlockquote": return "b";
        case "NodeSuperBlock": return "sb";
        default: return domType || "";
    }
}

export function findExistingBlockInDom(rootId: string, attrName: string): { id: string; type: string; parent_id: string } | null {
    if (typeof document === "undefined") return null;
    const protyles = Array.from(document.querySelectorAll(".protyle")) as HTMLElement[];
    for (const p of protyles) {
        const titleEl = p.querySelector(".protyle-title") as HTMLElement | null;
        if (titleEl?.getAttribute("data-node-id") !== rootId) continue;
        const found = p.querySelector(`.protyle-wysiwyg [${attrName}]`) as HTMLElement | null;
        if (found) {
            const id = found.getAttribute("data-node-id");
            if (!id) continue;
            const parentEl = found.parentElement?.closest("[data-node-id]") as HTMLElement | null;
            return {
                id,
                type: mapDomTypeToSqlType(found.getAttribute("data-type")),
                parent_id: parentEl?.getAttribute("data-node-id") || rootId
            };
        }
    }
    return null;
}

async function findInnerListChildId(containerId: string, excludeId?: string): Promise<string | null> {
    try {
        const res = await fetch("/api/block/getChildBlocks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: containerId })
        });
        const json = await res.json();
        if (json?.code === 0 && Array.isArray(json.data)) {
            const match = json.data.find((c: any) => isListContainerType(c.type) && (!excludeId || c.id !== excludeId));
            if (match?.id) return match.id;
            const anyMatch = json.data.find((c: any) => isListContainerType(c.type));
            if (anyMatch?.id) return anyMatch.id;
        }
    } catch (_) {}
    return null;
}

async function snapshotBlockAttrs(blockId: string): Promise<Record<string, string>> {
    const preserved: Record<string, string> = {};
    try {
        const attrRes = await client.getBlockAttrs({ id: blockId });
        if (attrRes?.data) {
            for (const [k, v] of Object.entries(attrRes.data as Record<string, string>)) {
                if (k === "id" || k === "updated" || k === "created" || k === "hash") continue;
                if (v !== undefined && v !== null && v !== "") {
                    preserved[k] = v;
                }
            }
        }
    } catch (e) {
        console.warn("[BlockService] Failed to fetch existing block attrs:", e);
    }
    return preserved;
}

export class BlockService {
    /**
     * 通用插入/更新数据逻辑，支持属性绑定和自动修复大纲结构
     * @param rootId 文档 ID
     * @param data Markdown 数据
     * @param attrName 识别用的属性名 (e.g. "custom-outline-create")
     * @param attrValue 属性值
     * @param type 类型 "index" | "outline" (用于特殊逻辑判断)
     * @param targetBlockId 可选：Slash 命令触发时的目标块 ID (用于替换)
     */
    static async insertOrUpdate(
        rootId: string,
        data: string,
        attrName: string,
        attrValue: any,
        type: "index" | "outline",
        targetBlockId?: string,
        existingBlockInfo?: { id: string, type: string, parent_id: string },
        insertOptions?: { position?: "inherit" | "top" | "bottom" | "after" | "before"; title?: string; anchorBlockId?: string }
    ) {
        const attrs = { [attrName]: JSON.stringify(attrValue) };

        try {
            // 1. Check for existing block
            let currentId: string;
            let currentType: string;
            let parentId: string;

            if (existingBlockInfo) {
                currentId = existingBlockInfo.id;
                currentType = existingBlockInfo.type;
                parentId = existingBlockInfo.parent_id;
            } else {
                // 优先查当前实时 DOM（0 延迟，防止刚插入后 SQLite 尚未索引导致重复插入多个目录/大纲）
                const domExisting = findExistingBlockInDom(rootId, attrName);
                if (domExisting) {
                    currentId = domExisting.id;
                    currentType = domExisting.type;
                    parentId = domExisting.parent_id;
                } else {
                    let rs = await client.sql({
                        stmt: `SELECT id, type, parent_id FROM blocks WHERE root_id = '${rootId}' AND ial like '%${attrName}%' order by updated desc limit 1`
                    });
                    if (rs.data[0]?.id != undefined) {
                        currentId = rs.data[0].id;
                        currentType = rs.data[0].type;
                        parentId = rs.data[0].parent_id;
                    }
                }
            }

            if (currentId == undefined) {
                // === Case: Insert New ===

                // Check for empty document (single empty P block)
                let emptyBlockId: string | undefined;
                if (!targetBlockId) {
                    let checkRs = await client.sql({
                        stmt: `SELECT id, type, content FROM blocks WHERE root_id = '${rootId}' AND parent_id = '${rootId}' ORDER BY sort ASC`
                    });
                    if (checkRs.data && checkRs.data.length === 1) {
                        const b = checkRs.data[0];
                        if (b.type === 'p' && (!b.content || b.content.trim() === '')) {
                            emptyBlockId = b.id;
                        }
                    }
                }

                // 若替换已有块（如普通列表原地转为目录/大纲），先快照保留其原有自定义属性（如 custom-index-linked-av）
                const preservedTargetAttrs = targetBlockId ? await snapshotBlockAttrs(targetBlockId) : {};

                let result;
                const pos = insertOptions?.position;
                const anchorId = insertOptions?.anchorBlockId;
                if (targetBlockId) {
                    result = await client.updateBlock({
                        data: data,
                        dataType: 'markdown',
                        id: targetBlockId
                    });
                } else if (pos === "bottom") {
                    result = await client.appendBlock({
                        data: data,
                        dataType: 'markdown',
                        parentID: rootId
                    });
                } else if (pos === "after" && anchorId && anchorId !== rootId) {
                    result = await client.insertBlock({
                        data: data,
                        dataType: 'markdown',
                        previousID: anchorId
                    });
                } else if (pos === "before" && anchorId && anchorId !== rootId) {
                    result = await client.insertBlock({
                        data: data,
                        dataType: 'markdown',
                        nextID: anchorId
                    });
                } else {
                    result = await client.prependBlock({
                        data: data,
                        dataType: 'markdown',
                        parentID: rootId
                    });
                }

                let opId = result.data[0].doOperations[0].id;
                let attrTargetId = opId;

                const customTitle = (insertOptions?.title || "").trim();
                if (customTitle) {
                    await client.insertBlock({
                        data: customTitle,
                        dataType: "markdown",
                        nextID: opId
                    });
                }

                // If the returned block is a wrapper (Blockquote for outline, Super Block for index with col>1),
                // find the inner List block immediately via getChildBlocks (zero SQLite lag)
                const innerId = await findInnerListChildId(opId);
                if (innerId) {
                    attrTargetId = innerId;
                }

                await client.setBlockAttrs({
                    attrs: { ...preservedTargetAttrs, ...attrs },
                    id: attrTargetId
                });

                if (emptyBlockId) {
                    await client.deleteBlock({ id: emptyBlockId });
                }

                return { success: true, id: attrTargetId, msg: "insert_success" };

            } else {
                // === Case: Update Existing ===
                let updateTargetId = currentId;

                // 1. 抓取现有块的所有属性快照，妥善保留思维导图/标签页/数据库绑定等自定义属性
                const preservedAttrs = await snapshotBlockAttrs(currentId);

                // 2. 如果当前块是嵌套在 Blockquote ('b') 或 Super Block ('sb') 内部的列表/导图块，则更新外层容器
                if (isListContainerType(currentType) && parentId && parentId !== rootId) {
                    const domParent = typeof document !== "undefined"
                        ? (document.querySelector(`[data-node-id="${parentId}"]`) as HTMLElement | null)
                        : null;
                    let parentType = domParent ? mapDomTypeToSqlType(domParent.getAttribute("data-type")) : "";
                    if (!parentType) {
                        const parentRs = await client.sql({ stmt: `SELECT id, type FROM blocks WHERE id = '${parentId}'` });
                        parentType = parentRs.data?.[0]?.type || "";
                    }
                    if (parentType === 'b' || parentType === 'sb') {
                        updateTargetId = parentId;
                    }
                }

                // 3. 执行块内容更新
                await client.updateBlock({
                    data: data,
                    dataType: 'markdown',
                    id: updateTargetId
                });

                // 4. 定位内部列表/导图块，将属性重新绑定（实时 getChildBlocks，零 SQLite 轮询延迟）
                let attrTargetId = updateTargetId;
                if (updateTargetId !== currentId || !isListContainerType(currentType)) {
                    const innerId = await findInnerListChildId(updateTargetId, currentId);
                    if (innerId) {
                        attrTargetId = innerId;
                    }
                }

                // 5. 将插件的新配置合并到保留属性快照中，全量写回
                preservedAttrs[attrName] = JSON.stringify(attrValue);
                await client.setBlockAttrs({
                    attrs: preservedAttrs,
                    id: attrTargetId
                });

                if (targetBlockId && targetBlockId !== updateTargetId) {
                    await client.deleteBlock({ id: targetBlockId });
                }

                return { success: true, id: attrTargetId, msg: "update_success" };
            }
        } catch (error) {
            console.error("[BlockService] insertOrUpdate error:", error);
            throw error;
        }
    }
}
