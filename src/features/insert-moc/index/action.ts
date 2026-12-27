import { settings } from "../../../core/settings";
import { getDocid, i18n, confirmDialog } from "../../../shared/utils";
import { ATTR_LINKED_AV } from "../../../shared/constants";
import { createDatabaseWithBlocks, rebindAttributeViewRows } from "../../av/list/create-db";
import { suppressDirectIngest } from "../../av/list/direct-ingest";
import { getDocTitleInfo, setDocTitleRich, inlineMdToPlainText, normalizeInlineMd, parseIconBoundTitlesFromMarkdown } from "../../../shared/utils/doc-title-utils";
import { post } from "../../../shared/api-client/request";
import { BlockService, client, withDocWriteLock } from "../../../shared/api-client";
import { IndexQueue } from "../../../shared/utils/index-queue";
import { generateIndex, queuePopAll } from "./generator";
import {
    type MocCommandOptions,
    resolveManagedMocOptions,
    extractLinkedBlockId,
    normalizeMocMdForDiff,
    readLiveBlockKramdown,
    findExistingMocBlock,
    parseMocLocalSettings,
    needsMocConfigUpgrade
} from "../shared/moc-common";

export { type MocCommandOptions, resolveManagedMocOptions };

const EMPTY_INDEX_PLACEHOLDER = "> 📑 暂无子文档，新建子文档后目录将自动更新";

/**
 * 扫描目录列表 Markdown，识别用户新敲入的未绑定链接行，按缩进层级自动新建子文档（含行内富文本标题），
 * 并对包含新增项的父层级调用 /api/filetree/changeSort，保持文档树与目录中的插入位置一致。
 */
async function createDocsForNewIndexLines(
    existingMd: string,
    notebookId: string,
    rootDocId: string,
    options?: {
        chunkSize?: number;
        onChunk?: (createdSoFar: number, totalNew: number) => Promise<void> | void;
        onDocCreated?: (sourceListItemId: string, createdDocId: string) => void;
    }
): Promise<number> {
    if (!existingMd) return 0;
    const isNotebookRoot = rootDocId === notebookId;
    const baseParentId: string | null = isNotebookRoot ? null : rootDocId;
    const stack: Array<{ indent: number; docId: string | null }> = [];
    const orderedChildrenByParent = new Map<string, string[]>();
    const parentsWithNewDocs = new Set<string>();
    const knownPaths = new Map<string, string>();
    let createdCount = 0;

    // 预统计待新建文档总数，便于按 chunk 触发进度刷新
    const rawLines = existingMd.split("\n");
    let totalNew = 0;
    for (const rawLine of rawLines) {
        const cleanLine = rawLine.replace(/\{:[^}]+\}/g, "").replace(/^\s*>\s?/, "");
        const listMatch = cleanLine.match(/^(\s*)(?:[*+-]|\d+\.)\s+(.+)$/);
        if (!listMatch) continue;
        const body = normalizeInlineMd(listMatch[2]);
        if (!body) continue;
        if (!extractLinkedBlockId(body)) {
            totalNew++;
        }
    }
    const chunkSize = options?.chunkSize ?? 8;

    const pushChildOrder = (parentDocId: string | null, childId: string) => {
        const key = parentDocId || "__root__";
        if (!orderedChildrenByParent.has(key)) orderedChildrenByParent.set(key, []);
        orderedChildrenByParent.get(key)!.push(childId);
    };

    for (const rawLine of rawLines) {
        // Kramdown 列表项的 IAL 可能出现在 `- {: id="..."}` 开头或独立行上，先提取列表项 ID 再剥离
        const itemIdMatch = rawLine.match(/^\s*(?:>\s*)?(?:[*+-]|\d+\.)\s+\{:[^}]*\bid="([a-zA-Z0-9-]+)"/);
        const sourceListItemId = itemIdMatch ? itemIdMatch[1] : "";
        const cleanLine = rawLine.replace(/\{:[^}]+\}/g, "").replace(/^\s*>\s?/, "");
        const listMatch = cleanLine.match(/^(\s*)(?:[*+-]|\d+\.)\s+(.+)$/);
        if (!listMatch) continue;

        const indent = listMatch[1].replace(/\t/g, "    ").length;
        const body = normalizeInlineMd(listMatch[2]);
        if (!body) continue;

        while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
            stack.pop();
        }

        const parentDocId = stack.length > 0 ? stack[stack.length - 1].docId : baseParentId;

        const existingDocId = extractLinkedBlockId(body);
        if (existingDocId) {
            stack.push({ indent, docId: existingDocId });
            pushChildOrder(parentDocId, existingDocId);
            continue;
        }

        const newDocId = (window as any).Lute?.NewNodeID?.();
        if (!newDocId) continue;
        suppressDirectIngest(newDocId);

        const plainTitle = inlineMdToPlainText(body) || "Untitled";
        const safePlainTitle = plainTitle.replace(/[\\/]/g, "／").trim() || "Untitled";
        const nextCount = createdCount + 1;
        const isChunkBoundary = nextCount % chunkSize === 0 || nextCount === totalNew;

        try {
            const docRes = await post("/api/filetree/createDocByParent", {
                notebook: notebookId,
                parentID: parentDocId === notebookId ? null : parentDocId,
                id: newDocId,
                title: { format: "plain", text: safePlainTitle },
                markdown: "\u200B",
                listDocTree: isChunkBoundary
            });
            const createdId = typeof docRes === "string" ? docRes : (docRes?.id || docRes?.data?.id || "");
            if (createdId) {
                const createdPath = docRes?.document?.path;
                if (createdPath) knownPaths.set(createdId, createdPath);
                if (body !== safePlainTitle) {
                    await setDocTitleRich(createdId, body);
                }
                stack.push({ indent, docId: createdId });
                pushChildOrder(parentDocId, createdId);
                parentsWithNewDocs.add(parentDocId || "__root__");
                createdCount = nextCount;
                if (sourceListItemId) {
                    options?.onDocCreated?.(sourceListItemId, createdId);
                }

                if (isChunkBoundary && options?.onChunk && createdCount < totalNew) {
                    await options.onChunk(createdCount, totalNew);
                }
            }
        } catch (err) {
            console.warn(`[IndexAutoUpdate] 为新增目录行创建子文档失败 (${body}):`, err);
        }
    }

    // 同步排序：将包含新增文档的层级按当前列表顺序写入思源文档树排序
    if (parentsWithNewDocs.size > 0) {
        const missingPathIds = new Set<string>();
        for (const parentKey of parentsWithNewDocs) {
            for (const cid of orderedChildrenByParent.get(parentKey) || []) {
                if (!knownPaths.has(cid)) missingPathIds.add(cid);
            }
        }
        if (missingPathIds.size > 0) {
            await Promise.all(Array.from(missingPathIds).map(async (cid) => {
                try {
                    const pRes = await post("/api/filetree/getPathByID", { id: cid });
                    if (pRes?.path) knownPaths.set(cid, pRes.path);
                } catch (_) {}
            }));
        }
        for (const parentKey of parentsWithNewDocs) {
            const paths = (orderedChildrenByParent.get(parentKey) || [])
                .map(cid => knownPaths.get(cid))
                .filter((p): p is string => Boolean(p));
            if (paths.length > 1) {
                try {
                    await post("/api/filetree/changeSort", { notebook: notebookId, paths });
                } catch (err) {
                    console.warn(`[IndexAutoUpdate] 同步文档树排序失败:`, err);
                }
            }
        }
    }

    return createdCount;
}

/**
 * 高速批量从列表构建子文档并转为标准双向目录：
 * 1 次 getBlockKramdown ➔ 每篇 1 次 createDocByParent(listDocTree:false) ➔ 按层 1 次 changeSort ➔ 1 次整体更新目录块
 */
export async function buildDocsFromListFast(listBlockId: string): Promise<{ createdCount: number }> {
    await settings.load();
    const blockInfo = await client.getBlockInfo({ id: listBlockId });
    if (!blockInfo?.data) {
        throw new Error(`无法获取列表块信息: ${listBlockId}`);
    }
    const { box: notebookId, rootID: rootDocId, path: docPath } = blockInfo.data;
    return await withDocWriteLock(rootDocId, async () => {
        const kramRes = await client.getBlockKramdown({ id: listBlockId });
        const existingMd = kramRes?.data?.kramdown || "";
        if (!existingMd) return { createdCount: 0 };

        const mergedConfig = settings.getMergedConfig({ icon: true });
        const isNotebookDoc = rootDocId === notebookId || docPath === `/${notebookId}.sy`;
        const targetPath = isNotebookDoc ? "/" : docPath;

        const flushIndexView = async (): Promise<string> => {
            const indexQueue = new IndexQueue();
            const syncMap: Record<string, string> = {};
            await generateIndex(notebookId, targetPath, indexQueue, 0, mergedConfig, syncMap);
            const data = queuePopAll(indexQueue, "", mergedConfig);
            if (data !== "") {
                const res = await BlockService.insertOrUpdate(
                    rootDocId,
                    data,
                    "custom-index-create",
                    { ...mergedConfig, syncMap },
                    "index",
                    listBlockId
                );
                return res?.id || listBlockId;
            }
            return listBlockId;
        };

        const listAttrs = (await client.getBlockAttrs({ id: listBlockId }))?.data || {};
        const linkedAvId = listAttrs[ATTR_LINKED_AV] || "";
        const rebindPairs: Array<{ oldBlockId: string; newBlockId: string }> = [];

        // 在列表块被覆盖重绘之前，先从内核读取旧列表项对应的 AV itemID，避免旧块被删后行游离丢失映射
        let preBoundItemMap: Record<string, string> | undefined;
        if (linkedAvId) {
            const oldListItemIds: string[] = [];
            for (const rawLine of existingMd.split("\n")) {
                const m = rawLine.match(/^\s*(?:[*+-]|\d+\.)\s+\{:[^}]*\bid="([a-zA-Z0-9-]+)"/);
                if (m?.[1]) oldListItemIds.push(m[1]);
            }
            if (oldListItemIds.length > 0) {
                const mappingRes = await post("/api/av/getAttributeViewItemIDsByBoundIDs", {
                    avID: linkedAvId,
                    blockIDs: oldListItemIds
                });
                if (mappingRes && typeof mappingRes === "object") {
                    preBoundItemMap = mappingRes as Record<string, string>;
                }
            }
        }

        const flushPendingRebinds = async () => {
            if (!linkedAvId || rebindPairs.length === 0) return;
            const batch = rebindPairs.splice(0, rebindPairs.length);
            await rebindAttributeViewRows(linkedAvId, batch, preBoundItemMap);
        };

        const createdCount = await createDocsForNewIndexLines(existingMd, notebookId, rootDocId, {
            chunkSize: 8,
            onDocCreated: (sourceListItemId, createdDocId) => {
                rebindPairs.push({ oldBlockId: sourceListItemId, newBlockId: createdDocId });
            },
            onChunk: async (done, total) => {
                await flushPendingRebinds();
                client.pushMsg({ msg: `⏳ 正在构建子文档 (${done}/${total})...`, timeout: 2000 });
                await flushIndexView();
            }
        });

        // 在重绘覆盖旧列表前完成所有 AV 行换绑，确保原行所有列数据无损迁移至新建子文档
        await flushPendingRebinds();
        const finalListId = await flushIndexView();

        if (linkedAvId) {
            await createDatabaseWithBlocks([finalListId], true);
        }

        return { createdCount };
    });
}

export async function insertAction(targetBlockId?: string, commandOptions?: MocCommandOptions) {
    await settings.load();
    const effectiveOptions = commandOptions || resolveManagedMocOptions("index.insertIndex", targetBlockId);
    let forceLocalConfig: any = effectiveOptions?.configOverrides
        ? settings.getMergedConfig(effectiveOptions.configOverrides)
        : null;


    let parentId = effectiveOptions?.docId || getDocid();
    if (!parentId) {
        return;
    }

    const existing = await findExistingMocBlock(parentId, "custom-index-create");
    if (!commandOptions && existing) {
        const localSettings: any = settings.getMergedConfig(parseMocLocalSettings(existing.ial, "custom-index-create"));
        const keysToCheck = ["depth", "listType", "linkType", "fold", "col", "icon"];
        const mismatch = keysToCheck.some(key => localSettings[key] !== settings.get(key));

        if (mismatch) {
            await new Promise<void>((resolve) => {
                confirmDialog(i18n.confirmDialog.title, i18n.confirmDialog.content, () => {
                    resolve();
                }, () => {
                    forceLocalConfig = settings.getMergedConfig(localSettings);
                    resolve();
                }, i18n.update, i18n.keep);
            });
        }
    }

    let block = await client.getBlockInfo({ id: parentId });
    if (!block.data) return;

    let indexQueue = new IndexQueue();
    // Use the forced local config if available, otherwise use global/merged defaults
    const currentConfig = forceLocalConfig || settings.getMergedConfig({});

    // 适配 3.7.3 顶层笔记本文档：顶层笔记本文档的 rootID 就是 notebookID (box)，即 block.data.rootID === block.data.box。
    // 在顶层笔记本文档中，listDocsByPath 需要传 "/" 才能获取到笔记本根层的一级子文档。
    const isNotebookDoc = block.data.rootID === block.data.box || block.data.path === `/${block.data.box}.sy`;
    const targetPath = isNotebookDoc ? "/" : block.data.path;

    const syncMap: Record<string, string> = {};
    await generateIndex(block.data.box, targetPath, indexQueue, 0, currentConfig, syncMap);
    let data = queuePopAll(indexQueue, "", currentConfig);

    const isEmptyPlaceholder = data === "";
    const effectiveData = isEmptyPlaceholder ? EMPTY_INDEX_PLACEHOLDER : data;

    await withDocWriteLock(parentId, async () => {
        const res = await BlockService.insertOrUpdate(
            parentId,
            effectiveData,
            "custom-index-create",
            { ...currentConfig, syncMap: isEmptyPlaceholder ? {} : syncMap, isEmptyPlaceholder },
            "index",
            targetBlockId,
            undefined,
            effectiveOptions
                ? { position: effectiveOptions.position, title: effectiveOptions.title, anchorBlockId: effectiveOptions.anchorBlockId }
                : undefined
        );
        if (!isEmptyPlaceholder && effectiveOptions?.withDatabase && res?.id) {
            await createDatabaseWithBlocks([res.id], true);
        }
    });

    if (isEmptyPlaceholder && !commandOptions) {
        client.pushMsg({ msg: "📑 当前暂无子文档，已插入空目录占位（新建子文档后自动更新）", timeout: 3000 });
    }
}



export async function autoUpdateIndex(notebookId: string, path: string, parentId: string, existingBlock?: any) {
    const resolved = existingBlock || await findExistingMocBlock(parentId, "custom-index-create");
    if (!resolved?.id) return;

    const id = resolved.id;
    const ialStr = resolved.ial || "";
    const localSettings = parseMocLocalSettings(ialStr, "custom-index-create");

    if (localSettings.autoUpdate === false) return;
    const localConfig = settings.getMergedConfig(localSettings);
    if (!localConfig.autoUpdate) return;

    const wasEmptyPlaceholder = Boolean(localSettings.isEmptyPlaceholder);
    const hasSyncBaseline = Boolean(localSettings.syncMap && typeof localSettings.syncMap === "object");
    const prevSyncMap: Record<string, string> = hasSyncBaseline ? localSettings.syncMap : {};
    const existingMd = await readLiveBlockKramdown(id, resolved.markdown || "");
    let createdNewDocs = 0;
    let pushedToDoc = false;
    // 仅当目录块已完成双向同步基线初始化（含 syncMap）且非空目录占位块时，才在自动更新期间执行反向建文档与改标题；
    // 旧版（<= v1.11.7）目录首次打开时先按文档树重建并写入基线，绝不误建子文档。
    if (!wasEmptyPlaceholder && localConfig.icon && hasSyncBaseline && existingMd) {
        createdNewDocs = await createDocsForNewIndexLines(existingMd, notebookId, parentId);
        if (Object.keys(prevSyncMap).length > 0) {
            const currentItems = parseIconBoundTitlesFromMarkdown(existingMd);
            for (const [docId, listTitleMd] of currentItems.entries()) {
                const baseTitle = prevSyncMap[docId];
                if (!baseTitle || listTitleMd === baseTitle) continue;
                try {
                    const docInfo = await getDocTitleInfo(docId);
                    if (docInfo && docInfo.markdown === baseTitle) {
                        const ok = await setDocTitleRich(docId, listTitleMd);
                        if (ok) pushedToDoc = true;
                    }
                } catch (err) {
                    console.warn(`[IndexAutoUpdate] 反向同步标题失败 (${docId}):`, err);
                }
            }
        }
    }

    const indexQueue = new IndexQueue();
    const targetPath = path === `/${notebookId}.sy` ? "/" : path;

    const nextSyncMap: Record<string, string> = {};
    await generateIndex(notebookId, targetPath, indexQueue, 0, localConfig, nextSyncMap);
    const data = queuePopAll(indexQueue, "", localConfig);

    if (data !== "") {
        const contentUnchanged = !wasEmptyPlaceholder
            && createdNewDocs === 0
            && !pushedToDoc
            && existingMd
            && normalizeMocMdForDiff(existingMd) === normalizeMocMdForDiff(data);

        if (!contentUnchanged) {
            await BlockService.insertOrUpdate(
                parentId,
                data,
                "custom-index-create",
                { ...localConfig, syncMap: nextSyncMap, isEmptyPlaceholder: false },
                "index",
                undefined,
                resolved
            );
        } else if (needsMocConfigUpgrade(localSettings, nextSyncMap, Boolean(localConfig.icon))) {
            // Markdown 未变但 IAL 仍为旧版配置或缺少双向同步基线时，仅轻量升级块属性（零闪烁）
            await client.setBlockAttrs({
                id,
                attrs: { "custom-index-create": JSON.stringify({ ...localConfig, syncMap: nextSyncMap, isEmptyPlaceholder: false }) }
            });
        }

        if (createdNewDocs > 0 && ialStr.includes("custom-index-linked-av")) {
            await createDatabaseWithBlocks([id], true, true);
            return true;
        }
    } else if (!wasEmptyPlaceholder) {
        await BlockService.insertOrUpdate(
            parentId,
            EMPTY_INDEX_PLACEHOLDER,
            "custom-index-create",
            { ...localConfig, syncMap: {}, isEmptyPlaceholder: true },
            "index",
            undefined,
            resolved
        );
    }
    return false;
}

/**
 * 开启「自动更新」时，仅筛选与当前全局设置不符的目录块：
 * - 无差异则不弹窗；
 * - 确认后，当前打开文档立即重绘，其余文档仅批量更新 IAL 属性（保留 syncMap 基线），切过去时自动按新配置刷新（秒级完成）。
 */
export async function promptBatchRefreshIndexes(): Promise<void> {
    await settings.load();
    const globalConfig = settings.getMergedConfig({});
    const keysToCompare = ["depth", "listType", "linkType", "fold", "col", "icon", "autoUpdate"] as const;

    const rs = await client.sql({
        stmt: `SELECT id, root_id, parent_id, type, box, path, ial, markdown FROM blocks WHERE ial LIKE '%custom-index-create%' ORDER BY updated DESC LIMIT 1000`
    });
    const rows: any[] = rs?.data || [];
    const byDoc = new Map<string, { row: any; localSettings: Record<string, any> }>();
    for (const row of rows) {
        if (!row?.id || !row?.root_id || byDoc.has(row.root_id)) continue;
        const localSettings = parseMocLocalSettings(row.ial || "", "custom-index-create");
        const localConfig = settings.getMergedConfig(localSettings);
        const mismatch = keysToCompare.some(k => localConfig[k] !== globalConfig[k]);
        if (mismatch) {
            byDoc.set(row.root_id, { row, localSettings });
        }
    }
    const targets = Array.from(byDoc.values());
    if (targets.length === 0) return;

    const title = i18n.confirmDialog?.batchIndexTitle || "同步已有目录配置";
    const content = (i18n.confirmDialog?.batchIndexContent || "检测到有 {count} 个已有目录与当前全局设置不同，是否立即按当前设置更新？")
        .replace("{count}", String(targets.length));

    confirmDialog(title, content, async () => {
        const activeDocId = getDocid();
        const otherBlockAttrs: Array<{ id: string; attrs: Record<string, string> }> = [];
        let activeTarget: any = null;

        for (const { row, localSettings } of targets) {
            if (row.root_id === activeDocId) {
                activeTarget = { row, localSettings };
            } else {
                // 保留原有 syncMap 基线（若有），避免丢失基线导致切回时误建子文档
                const nextCfg: Record<string, any> = { ...globalConfig };
                if (localSettings.syncMap && typeof localSettings.syncMap === "object") {
                    nextCfg.syncMap = localSettings.syncMap;
                }
                otherBlockAttrs.push({
                    id: row.id,
                    attrs: { "custom-index-create": JSON.stringify(nextCfg) }
                });
            }
        }

        if (otherBlockAttrs.length > 0) {
            await post("/api/attr/batchSetBlockAttrs", { blockAttrs: otherBlockAttrs });
        }

        if (activeTarget) {
            try {
                const { row } = activeTarget;
                await withDocWriteLock(row.root_id, async () => {
                    const indexQueue = new IndexQueue();
                    const targetPath = row.path === `/${row.box}.sy` ? "/" : row.path;
                    const nextSyncMap: Record<string, string> = {};
                    await generateIndex(row.box, targetPath, indexQueue, 0, globalConfig, nextSyncMap);
                    const data = queuePopAll(indexQueue, "", globalConfig);
                    if (data !== "") {
                        await BlockService.insertOrUpdate(
                            row.root_id,
                            data,
                            "custom-index-create",
                            { ...globalConfig, syncMap: nextSyncMap },
                            "index",
                            undefined,
                            row
                        );
                    }
                });
            } catch (err) {
                console.warn(`[IndexBatchRefresh] 实时刷新当前目录失败:`, err);
            }
        }

        client.pushMsg({
            msg: activeTarget
                ? `✅ 已实时刷新当前目录，并更新其余 ${otherBlockAttrs.length} 个目录配置`
                : `✅ 已更新 ${otherBlockAttrs.length} 个目录配置，切换文档时自动生效`,
            timeout: 3000
        });
    }, undefined, i18n.update, i18n.keep);
}
