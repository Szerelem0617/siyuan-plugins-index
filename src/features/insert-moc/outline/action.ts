import { client, BlockService, withDocWriteLock } from "../../../shared/api-client";
import { post } from "../../../shared/api-client/request";
import { getBlocksData, collectOutlineIds, requestGetDocOutline } from "../../../shared/api-client/query";
import { getDocid, i18n, confirmDialog } from "../../../shared/utils";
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

/**
 * 扫描大纲列表 Kramdown，识别用户新敲入的未绑定链接行，按缩进层级在文档对应位置自动新建标题块
 */
async function createHeadingsForNewOutlineLines(
    liveOutlineMd: string,
    rootDocId: string,
    extraData: Record<string, { ial: string; markdown: string; content: string }>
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
