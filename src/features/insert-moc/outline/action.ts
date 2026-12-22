import { client, BlockService, withDocWriteLock } from "../../../shared/api-client";
import { post } from "../../../shared/api-client/request";
import { getBlocksData, collectOutlineIds, requestGetDocOutline } from "../../../shared/api-client/query";
import { getDocid, i18n, confirmDialog } from "../../../shared/utils";
import { ATTR_LINKED_AV } from "../../../shared/constants";
import { createDatabaseWithBlocks, rebindAttributeViewRows } from "../../av/list/create-db";
import { normalizeInlineMd, parseIconBoundTitlesFromMarkdown } from "../../../shared/utils/doc-title-utils";
import { extractAnchors, isValidSeparator } from "../../../shared/utils/anchor-utils";
import { settings } from "../../../core/settings";
import { generateOutlineMarkdown } from "./generator";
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

function buildOutlineSyncMap(
    outlineData: any[],
    extraData: Record<string, { ial: string; markdown: string; content: string }>,
    syncMapOut: Record<string, string> = {}
): Record<string, string> {
    for (const item of outlineData || []) {
        const rawMd = extraData?.[item.id]?.markdown || "";
        const cleanMd = normalizeInlineMd(rawMd.replace(/^#+\s+/, ""));
        if (cleanMd) {
            syncMapOut[item.id] = cleanMd;
        }
        if (item.blocks?.length) {
            buildOutlineSyncMap(item.blocks, extraData, syncMapOut);
        }
        if (item.children?.length) {
            buildOutlineSyncMap(item.children, extraData, syncMapOut);
        }
    }
    return syncMapOut;
}

function extractStyleAttrsFromLine(rawLine: string): Record<string, string> {
    const out: Record<string, string> = {};
    const ialBlocks = rawLine.match(/\{:[^}]+\}/g);
    if (!ialBlocks) return out;
    for (const block of ialBlocks) {
        const styleMatch = block.match(/\bstyle="([^"]+)"/);
        if (styleMatch?.[1]) out.style = styleMatch[1];
        const classMatch = block.match(/\bclass="([^"]+)"/);
        if (classMatch?.[1]) out.class = classMatch[1];
    }
    return out;
}

/**
 * 扫描大纲列表 Kramdown，识别用户新敲入的未绑定链接行，按缩进层级在文档对应位置自动新建标题块
 */
async function createHeadingsForNewOutlineLines(
    liveOutlineMd: string,
    rootDocId: string,
    extraData: Record<string, { ial: string; markdown: string; content: string }>,
    options?: {
        onHeadingCreated?: (sourceListItemId: string, createdHeadingId: string) => void;
    }
): Promise<number> {
    if (!liveOutlineMd) return 0;

    // 推断文档当前顶层标题级（默认 1，即 #）
    let baseLevel = 6;
    for (const info of Object.values(extraData || {})) {
        const m = (info?.markdown || "").match(/^(#+)\s+/);
        if (m && m[1].length < baseLevel) baseLevel = m[1].length;
    }
    if (baseLevel > 6 || Object.keys(extraData || {}).length === 0) baseLevel = 1;

    const stack: Array<{ indent: number; headingId: string; level: number }> = [];
    let lastHeadingId: string | null = null;
    let createdCount = 0;

    for (const rawLine of liveOutlineMd.split("\n")) {
        const itemIdMatch = rawLine.match(/^\s*(?:>\s*)?(?:[*+-]|\d+\.)\s+\{:[^}]*\bid="([a-zA-Z0-9-]+)"/);
        const sourceListItemId = itemIdMatch ? itemIdMatch[1] : "";
        const styleAttrs = extractStyleAttrsFromLine(rawLine);
        const cleanLine = rawLine.replace(/\{:[^}]+\}/g, "");
        const strippedQuote = cleanLine.replace(/^\s*>\s?/, "");
        const listMatch = strippedQuote.match(/^(\s*)(?:[*+-]|\d+\.)\s+(.+)$/);
        if (!listMatch) continue;

        const indent = listMatch[1].replace(/\t/g, "    ").length;
        const body = normalizeInlineMd(listMatch[2]);
        if (!body) continue;

        while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
            stack.pop();
        }

        const existingHeadingId = extractLinkedBlockId(body);
        if (existingHeadingId) {
            const m = (extraData?.[existingHeadingId]?.markdown || "").match(/^(#+)\s+/);
            const lvl = m ? m[1].length : Math.min(6, baseLevel + stack.length);
            stack.push({ indent, headingId: existingHeadingId, level: lvl });
            lastHeadingId = existingHeadingId;
            continue;
        }

        // 未链接的新增行 ➔ 计算标题层级并插入对应位置
        const targetLevel = stack.length > 0
            ? Math.min(6, stack[stack.length - 1].level + 1)
            : baseLevel;
        const headingMd = `${"#".repeat(targetLevel)} ${body}`;

        try {
            let insertRes: any;
            if (lastHeadingId) {
                let afterId = lastHeadingId;
                try {
                    const childIds = await post("/api/block/getHeadingChildrenIDs", { id: lastHeadingId });
                    if (Array.isArray(childIds) && childIds.length > 0) {
                        afterId = childIds[childIds.length - 1];
                    }
                } catch (_) {}
                insertRes = await client.insertBlock({
                    previousID: afterId,
                    dataType: "markdown",
                    data: headingMd
                });
            } else {
                insertRes = await client.appendBlock({
                    parentID: rootDocId,
                    dataType: "markdown",
                    data: headingMd
                });
            }
            const newId = insertRes?.data?.[0]?.doOperations?.[0]?.id;
            if (newId) {
                if (Object.keys(styleAttrs).length > 0) {
                    await client.setBlockAttrs({ id: newId, attrs: styleAttrs });
                }
                if (sourceListItemId) {
                    options?.onHeadingCreated?.(sourceListItemId, newId);
                }
                stack.push({ indent, headingId: newId, level: targetLevel });
                lastHeadingId = newId;
                createdCount++;
            }
        } catch (err) {
            console.warn(`[OutlineAutoUpdate] 为新增大纲行创建标题块失败 (${body}):`, err);
        }
    }

    return createdCount;
}

/**
 * 批量将纯列表构建为文末标题树并转为标准双向大纲（保留列表项 style/class 与已绑定 AV 行换绑）
 */
export async function buildHeadingsFromListFast(listBlockId: string): Promise<{ createdCount: number }> {
    await settings.load();
    const blockInfo = await client.getBlockInfo({ id: listBlockId });
    if (!blockInfo?.data) {
        throw new Error(`无法获取列表块信息: ${listBlockId}`);
    }
    const { rootID: rootDocId } = blockInfo.data;
    return await withDocWriteLock(rootDocId, async () => {
        const kramRes = await client.getBlockKramdown({ id: listBlockId });
        const existingMd = kramRes?.data?.kramdown || "";
        if (!existingMd) return { createdCount: 0 };

        const listAttrs = (await client.getBlockAttrs({ id: listBlockId }))?.data || {};
        const linkedAvId = listAttrs[ATTR_LINKED_AV] || "";
        const rebindPairs: Array<{ oldBlockId: string; newBlockId: string }> = [];

        let preBoundItemMap: Record<string, string> | undefined;
        if (linkedAvId) {
            const oldListItemIds: string[] = [];
            for (const rawLine of existingMd.split("\n")) {
                const m = rawLine.match(/^\s*(?:>\s*)?(?:[*+-]|\d+\.)\s+\{:[^}]*\bid="([a-zA-Z0-9-]+)"/);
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

        const mergedConfig = settings.getMergedConfigForOutline({ iconOutline: true });
        let outlineData = await requestGetDocOutline(rootDocId);
        let ids = collectOutlineIds(outlineData, [], 0, mergedConfig.depthOutline);
        let extraData = await getBlocksData(ids);

        const createdCount = await createHeadingsForNewOutlineLines(existingMd, rootDocId, extraData, {
            onHeadingCreated: (sourceListItemId, createdHeadingId) => {
                rebindPairs.push({ oldBlockId: sourceListItemId, newBlockId: createdHeadingId });
            }
        });

        if (linkedAvId && rebindPairs.length > 0) {
            await rebindAttributeViewRows(linkedAvId, rebindPairs, preBoundItemMap);
        }

        outlineData = await requestGetDocOutline(rootDocId);
        ids = collectOutlineIds(outlineData, [], 0, mergedConfig.depthOutline);
        extraData = await getBlocksData(ids);
        const data = generateOutlineMarkdown(outlineData, 0, 0, extraData, new Map<string, string>(), mergedConfig);
        const syncMap = buildOutlineSyncMap(outlineData, extraData);

        let finalListId = listBlockId;
        if (data !== "") {
            const res = await BlockService.insertOrUpdate(
                rootDocId,
                data,
                "custom-outline-create",
                { ...mergedConfig, syncMap },
                "outline",
                listBlockId
            );
            finalListId = res?.id || listBlockId;
        }

        if (linkedAvId) {
            await createDatabaseWithBlocks([finalListId], true);
        }

        return { createdCount };
    });
}


export async function insertOutlineAction(targetBlockId?: string, commandOptions?: MocCommandOptions) {
    await settings.load();
    const effectiveOptions = commandOptions || resolveManagedMocOptions("index.insertOutline", targetBlockId);
    let forceLocalConfig: any = effectiveOptions?.configOverrides
        ? settings.getMergedConfigForOutline(effectiveOptions.configOverrides)
        : null;

    let parentId = effectiveOptions?.docId || getDocid();
    if (parentId == null) {
        console.error("No doc ID found");
        return;
    }

    const existing = await findExistingMocBlock(parentId, "custom-outline-create");
    if (!commandOptions && existing) {
        const localSettings: any = settings.getMergedConfigForOutline(parseMocLocalSettings(existing.ial, "custom-outline-create"));
        const keysToCheck = ["depthOutline", "outlineType", "listTypeOutline", "iconOutline"];
        const mismatch = keysToCheck.some(key => localSettings[key] !== settings.get(key));

        if (mismatch) {
            await new Promise<void>((resolve) => {
                confirmDialog(i18n.confirmDialog.title, i18n.confirmDialog.content, () => {
                    resolve();
                }, () => {
                    forceLocalConfig = settings.getMergedConfigForOutline(localSettings);
                    resolve();
                }, i18n.update, i18n.keep);
            });
        }
    }

    const currentConfig = forceLocalConfig || settings.getMergedConfigForOutline({});

    let outlineData = await requestGetDocOutline(parentId);
    let ids = collectOutlineIds(outlineData, [], 0, currentConfig.depthOutline);
    let extraData = await getBlocksData(ids);

    // Manual insert: Pass empty map to reset anchors
    let data = generateOutlineMarkdown(outlineData, 0, 0, extraData, new Map<string, string>(), currentConfig);
    const syncMap = buildOutlineSyncMap(outlineData, extraData);

    if (data != '') {
        await withDocWriteLock(parentId, () => BlockService.insertOrUpdate(
            parentId,
            data,
            "custom-outline-create",
            { ...currentConfig, syncMap },
            "outline",
            targetBlockId,
            undefined,
            effectiveOptions
                ? { position: effectiveOptions.position, title: effectiveOptions.title, anchorBlockId: effectiveOptions.anchorBlockId }
                : undefined
        ));
    } else {
        client.pushMsg({ msg: i18n.msg_no_outline, timeout: 3000 });
        // error
    }
}

export async function autoUpdateOutline(parentId: string, existingBlock?: any, force = false) {
    const resolved = existingBlock || await findExistingMocBlock(parentId, "custom-outline-create");
    if (!resolved?.id) return;

    const id = resolved.id;
    const ialStr = resolved.ial || "";
    const liveOutlineMd = await readLiveBlockKramdown(id, resolved.markdown || "");

    let existingAnchors = new Map<string, string>();
    if (liveOutlineMd) {
        existingAnchors = extractAnchors(liveOutlineMd);
        for (const [aid, anchor] of existingAnchors) {
            if (!isValidSeparator(anchor) || anchor === "➖") {
                existingAnchors.delete(aid);
            }
        }
    }

    const localSettings = parseMocLocalSettings(ialStr, "custom-outline-create");
    if (!force && localSettings.outlineAutoUpdate === false) return;

    const localConfig = settings.getMergedConfigForOutline(localSettings);
    if (!force && !localConfig.outlineAutoUpdate) return;

    let outlineData = await requestGetDocOutline(parentId);
    let ids = collectOutlineIds(outlineData, [], 0, localConfig.depthOutline);
    let extraData = await getBlocksData(ids);

    const hasSyncBaseline = Boolean(localSettings.syncMap && typeof localSettings.syncMap === "object");
    const prevSyncMap: Record<string, string> = hasSyncBaseline ? localSettings.syncMap : {};
    let createdNewHeadings = 0;
    let pushedHeadingUpdate = false;
    // 仅当大纲块已完成双向同步基线初始化（含 syncMap）时，才在自动更新期间执行反向建标题与改标题；
    // 旧版（<= v1.11.7）大纲首次打开时先按文档标题重建并写入基线，绝不误建标题块。
    if (localConfig.iconOutline && hasSyncBaseline && liveOutlineMd) {
        createdNewHeadings = await createHeadingsForNewOutlineLines(liveOutlineMd, parentId, extraData);
        if (createdNewHeadings > 0) {
            outlineData = await requestGetDocOutline(parentId);
            ids = collectOutlineIds(outlineData, [], 0, localConfig.depthOutline);
            extraData = await getBlocksData(ids);
        }

        if (Object.keys(prevSyncMap).length > 0) {
            const currentItems = parseIconBoundTitlesFromMarkdown(liveOutlineMd);
            for (const [headingId, itemMd] of currentItems.entries()) {
                const base = prevSyncMap[headingId];
                const rawHeadingMd = extraData?.[headingId]?.markdown || "";
                const headingPrefixMatch = rawHeadingMd.match(/^(#+)\s+/);
                const actualHeadingMd = normalizeInlineMd(rawHeadingMd.replace(/^#+\s+/, ""));
                if (!base || itemMd === base || actualHeadingMd !== base || !headingPrefixMatch) continue;
                try {
                    const nextHeadingMd = `${headingPrefixMatch[1]} ${itemMd}`;
                    await client.updateBlock({ id: headingId, dataType: "markdown", data: nextHeadingMd });
                    extraData[headingId].markdown = nextHeadingMd;
                    pushedHeadingUpdate = true;
                } catch (err) {
                    console.warn(`[OutlineAutoUpdate] 反向同步标题块失败 (${headingId}):`, err);
                }
            }
        }
    }

    const data = generateOutlineMarkdown(outlineData, 0, 0, extraData, existingAnchors, localConfig);
    const nextSyncMap = buildOutlineSyncMap(outlineData, extraData);

    if (data !== "") {
        const contentUnchanged = !force
            && createdNewHeadings === 0
            && !pushedHeadingUpdate
            && liveOutlineMd
            && normalizeMocMdForDiff(liveOutlineMd) === normalizeMocMdForDiff(data);

        if (!contentUnchanged) {
            await BlockService.insertOrUpdate(
                parentId,
                data,
                "custom-outline-create",
                { ...localConfig, syncMap: nextSyncMap },
                "outline",
                undefined,
                resolved
            );
        } else if (needsMocConfigUpgrade(localSettings, nextSyncMap, Boolean(localConfig.iconOutline))) {
            // Markdown 未变但 IAL 仍为旧版配置或缺少双向同步基线时，仅轻量升级块属性（零闪烁）
            await client.setBlockAttrs({
                id,
                attrs: { "custom-outline-create": JSON.stringify({ ...localConfig, syncMap: nextSyncMap }) }
            });
        }
    }
}

/**
 * 开启「大纲自动更新」时，仅筛选与当前全局设置不符的大纲块：
 * - 无差异则不弹窗；
 * - 确认后，当前打开文档立即重绘，其余文档仅批量更新 IAL 属性（保留 syncMap 基线），切过去时自动按新配置刷新（秒级完成）。
 */
export async function promptBatchRefreshOutlines(): Promise<void> {
    await settings.load();
    const globalConfig = settings.getMergedConfigForOutline({});
    const keysToCompare = ["depthOutline", "outlineType", "listTypeOutline", "iconOutline", "outlineAutoUpdate"] as const;

    const rs = await client.sql({
        stmt: `SELECT id, root_id, parent_id, type, ial, markdown FROM blocks WHERE ial LIKE '%custom-outline-create%' ORDER BY updated DESC LIMIT 1000`
    });
    const rows: any[] = rs?.data || [];
    const byDoc = new Map<string, { row: any; localSettings: Record<string, any> }>();
    for (const row of rows) {
        if (!row?.id || !row?.root_id || byDoc.has(row.root_id)) continue;
        const localSettings = parseMocLocalSettings(row.ial || "", "custom-outline-create");
        const localConfig = settings.getMergedConfigForOutline(localSettings);
        const mismatch = keysToCompare.some(k => localConfig[k] !== globalConfig[k]);
        if (mismatch) {
            byDoc.set(row.root_id, { row, localSettings });
        }
    }
    const targets = Array.from(byDoc.values());
    if (targets.length === 0) return;

    const title = i18n.confirmDialog?.batchOutlineTitle || "同步已有大纲配置";
    const content = (i18n.confirmDialog?.batchOutlineContent || "检测到有 {count} 个已有大纲与当前全局设置不同，是否立即按当前设置更新？")
        .replace("{count}", String(targets.length));

    confirmDialog(title, content, async () => {
        const activeDocId = getDocid();
        const otherBlockAttrs: Array<{ id: string; attrs: Record<string, string> }> = [];
        let activeTarget: any = null;

        for (const { row, localSettings } of targets) {
            if (row.root_id === activeDocId) {
                activeTarget = { row, localSettings };
            } else {
                const nextCfg: Record<string, any> = { ...globalConfig };
                if (localSettings.syncMap && typeof localSettings.syncMap === "object") {
                    nextCfg.syncMap = localSettings.syncMap;
                }
                otherBlockAttrs.push({
                    id: row.id,
                    attrs: { "custom-outline-create": JSON.stringify(nextCfg) }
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
                    const outlineData = await requestGetDocOutline(row.root_id);
                    const ids = collectOutlineIds(outlineData, [], 0, globalConfig.depthOutline);
                    const extraData = await getBlocksData(ids);
                    const data = generateOutlineMarkdown(outlineData, 0, 0, extraData, new Map<string, string>(), globalConfig);
                    const nextSyncMap = buildOutlineSyncMap(outlineData, extraData);
                    if (data !== "") {
                        await BlockService.insertOrUpdate(
                            row.root_id,
                            data,
                            "custom-outline-create",
                            { ...globalConfig, syncMap: nextSyncMap },
                            "outline",
                            undefined,
                            row
                        );
                    }
                });
            } catch (err) {
                console.warn(`[OutlineBatchRefresh] 实时刷新当前大纲失败:`, err);
            }
        }

        client.pushMsg({
            msg: activeTarget
                ? `✅ 已实时刷新当前大纲，并更新其余 ${otherBlockAttrs.length} 个大纲配置`
                : `✅ 已更新 ${otherBlockAttrs.length} 个大纲配置，切换文档时自动生效`,
            timeout: 3000
        });
    }, undefined, i18n.update, i18n.keep);
}
