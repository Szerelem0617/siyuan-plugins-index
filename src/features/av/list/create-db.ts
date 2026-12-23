import { client } from "../../../shared/api-client";
import { showMessage } from "siyuan";
import { ATTR_LINKED_AV, ATTR_LINKED_AV_BLOCK, ATTR_LAST_SYNC } from "../../../shared/constants";
import { runtimeStore } from "../../unified-attributes/store/runtime-store";
import { post } from "../../../shared/api-client/request";
import { formatDate, i18n } from "../../../shared/utils";
import { getColIDMap, hexToEmoji } from "../../../shared/utils/av-utils";
import { loadDbConfig, syncInheritanceToDb, withAvLock } from "../av-setting/db-config";

export interface DBItemProp {
    icon: string;
    titleImg: string;
}

interface ParsedListItem {
    originalId: string;
    targetBlockId: string;
    level: number;
    parentId: string | null;
    path: string;
    subDocId: string | null;
}

function extractBoundBlockIdFromDOM(pChild: Element | null): string | null {
    if (!pChild) return null;

    const parentListItem = pChild.parentElement;
    const explicitTarget = parentListItem?.getAttribute("custom-index-heading-id");
    if (explicitTarget) return explicitTarget;

    const links = pChild.querySelectorAll('span[data-type="a"], span[data-type="block-ref"]');
    for (let i = 0; i < links.length; i++) {
        const href = links[i].getAttribute("data-href");
        if (href && href.startsWith("siyuan://blocks/")) {
            return href.replace("siyuan://blocks/", "");
        }
        const dataId = links[i].getAttribute("data-id");
        if (dataId) return dataId;
    }

    return null;
}

function extractItemTitleText(itemElement: Element): string {
    const textParts: string[] = [];
    for (let i = 0; i < itemElement.children.length; i++) {
        const child = itemElement.children[i];
        const type = child.getAttribute("data-type");
        const className = child.className || "";
        if (type !== "NodeList" && !className.includes("protyle-action")) {
            textParts.push((child as HTMLElement).textContent || "");
        }
    }
    return textParts.join("").replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
}

/**
 * 将 AV 中已绑定在旧块（如列表项）上的行原子换绑到新目标块（如新建子文档或标题块），
 * 完整保留原行所有列数据（模板、状态、标签、自定义字段等）。
 * 支持传入已提前查好的 preBoundItemMap（避免旧列表块被覆盖后反查不到原 itemID）。
 */
export async function rebindAttributeViewRows(
    avID: string,
    pairs: Array<{ oldBlockId: string; newBlockId: string }>,
    preBoundItemMap?: Record<string, string>
): Promise<number> {
    if (!avID || pairs.length === 0) return 0;
    const validPairs = pairs.filter(p => p.oldBlockId && p.newBlockId && p.oldBlockId !== p.newBlockId);
    if (validPairs.length === 0) return 0;

    let itemMap: Record<string, string> = preBoundItemMap ? { ...preBoundItemMap } : {};
    const queryIds = Array.from(new Set([
        ...(preBoundItemMap ? [] : validPairs.map(p => p.oldBlockId)),
        ...validPairs.map(p => p.newBlockId)
    ]));
    if (queryIds.length > 0) {
        const mappingRes = await post("/api/av/getAttributeViewItemIDsByBoundIDs", {
            avID,
            blockIDs: queryIds
        });
        if (mappingRes && typeof mappingRes === "object") {
            itemMap = { ...itemMap, ...(mappingRes as Record<string, string>) };
        }
    }

    const oldNew: Array<Record<string, string>> = [];
    for (const { oldBlockId, newBlockId } of validPairs) {
        if (itemMap[newBlockId]) continue;
        const existingItemID = itemMap[oldBlockId];
        if (existingItemID) {
            oldNew.push({ [existingItemID]: newBlockId });
        }
    }
    if (oldNew.length === 0) return 0;

    await post("/api/av/batchReplaceAttributeViewBlocks", {
        avID,
        isDetached: false,
        oldNew
    });
    return oldNew.length;
}

/**
 * 批量读取目标文档的真实 icon 与 title-img（以文档块本身作为 Source of Truth）
 */
async function fetchDocumentPropsForDBItems(targetIds: string[]): Promise<Record<string, DBItemProp>> {
    const itemPropsMap: Record<string, DBItemProp> = {};
    const uniqueIds = Array.from(new Set(targetIds.filter(Boolean)));
    if (uniqueIds.length === 0) return itemPropsMap;

    const chunkSize = 80;
    for (let i = 0; i < uniqueIds.length; i += chunkSize) {
        const chunk = uniqueIds.slice(i, i + chunkSize).map(id => `'${id}'`).join(",");
        const sqlRes = await client.sql({
            stmt: `SELECT id, ial FROM blocks WHERE id IN (${chunk}) AND type = 'd'`
        });

        for (const row of sqlRes?.data || []) {
            let icon = "";
            let titleImg = "";

            if (row.ial) {
                const iconMatch = row.ial.match(/\bicon="([^"]+)"/);
                if (iconMatch) {
                    const rawIcon = iconMatch[1];
                    if (!rawIcon.startsWith("api/icon/") && !rawIcon.includes(".")) {
                        icon = /^[0-9a-fA-F-]+$/.test(rawIcon) ? hexToEmoji(rawIcon) : rawIcon;
                        if (icon === "📄" || icon === "📑" || icon === "➖") icon = "";
                    }
                }

                const imgMatch = row.ial.match(/\btitle-img="([^"]+)"/);
                if (imgMatch) {
                    titleImg = imgMatch[1].replace(/&quot;/g, '"');
                }
            }

            itemPropsMap[row.id] = { icon, titleImg };
        }
    }

    return itemPropsMap;
}

/**
 * 创建或同步列表关联数据库（单次 DOM 遍历、零 custom-av-item-id 写风暴、文档 → AV 双向一致）
 */
export async function createDatabaseWithBlocks(sourceBlockIds: string[], silent: boolean = false, skipTemplateCols: boolean = false) {
    if (!sourceBlockIds || sourceBlockIds.length === 0) return;

    const lastBlockId = sourceBlockIds[sourceBlockIds.length - 1];
    try {
        const sql = `SELECT root_id FROM attributes WHERE name IN ('custom-index-command-db', 'custom-index-supertag-db') AND root_id = (SELECT root_id FROM blocks WHERE id = '${lastBlockId}' LIMIT 1) LIMIT 1`;
        const res = await post("/api/query/sql", { stmt: sql });
        if (res && res.length > 0) {
            skipTemplateCols = true;
        }
    } catch (e) {
        console.warn(`[createDatabaseWithBlocks] Error checking system DB status:`, e);
    }

    try {
        // 1. 一次读取所有源列表块属性，同时判定目录/大纲绑定与已有数据库关联
        let hasIndexConnection = false;
        let hasBuilderConnection = false;
        let existingAvID: string | null = null;
        let existingAvBlockID: string | null = null;

        for (const listId of sourceBlockIds) {
            const attrs = (await client.getBlockAttrs({ id: listId }))?.data || {};
            if (attrs["custom-index-create"]) {
                hasIndexConnection = true;
                hasBuilderConnection = true;
            } else if (attrs["custom-outline-create"]) {
                hasBuilderConnection = true;
            }
            if (!existingAvID && attrs[ATTR_LINKED_AV]) {
                const linkedAvId = attrs[ATTR_LINKED_AV];
                const linkedAvBlockId = attrs[ATTR_LINKED_AV_BLOCK];
                let isDeadLink = false;
                if (linkedAvBlockId) {
                    try {
                        const blockInfo = await post("/api/block/getBlockInfo", { id: linkedAvBlockId });
                        if (!blockInfo) isDeadLink = true;
                    } catch {
                        isDeadLink = true;
                    }
                }
                if (!isDeadLink) {
                    try {
                        const keysRes = await post("/api/av/getAttributeViewKeysByAvID", { avID: linkedAvId });
                        if (keysRes) {
                            existingAvID = linkedAvId;
                            existingAvBlockID = linkedAvBlockId;
                        }
                    } catch (e) {
                        console.warn(`[Data] AV Check failed for [${linkedAvId}]`, e);
                    }
                }
            }
        }

        // 2. 单次 DOM 拉取与遍历：同时提取层级 Path、目标绑定 ID 与首项名称
        const allItems: ParsedListItem[] = [];
        let firstItemName = "";
        let rootLevelRank = 1;

        const traverseWithContext = (
            element: Element,
            level: number,
            parentId: string | null,
            identityPath: string,
            startingRank = 1
        ): number => {
            let currentItemRank = startingRank;
            for (let i = 0; i < element.children.length; i++) {
                const child = element.children[i];
                const type = child.getAttribute("data-type");

                if (type === "NodeListItem") {
                    const originalId = child.getAttribute("data-node-id");
                    if (originalId) {
                        if (!firstItemName) {
                            firstItemName = extractItemTitleText(child);
                        }
                        const rankStr = currentItemRank.toString().padStart(3, "0");
                        const pChild = child.querySelector('div[data-type="NodeParagraph"]');
                        const subDocId = extractBoundBlockIdFromDOM(pChild);
                        const targetBlockId = (hasBuilderConnection && subDocId) ? subDocId : originalId;
                        // 统一以稳定主键 targetBlockId（文档/标题 ID）构造 Father 与 Path，避免目录重绘时列表项 ID 变更导致筛选/继承失效
                        const currentPath = identityPath ? `${identityPath}/${rankStr}-${targetBlockId}` : `/${rankStr}-${targetBlockId}`;
                        const nextIdentityPath = identityPath ? `${identityPath}/${targetBlockId}` : `/${targetBlockId}`;

                        allItems.push({ originalId, targetBlockId, level, parentId, path: currentPath, subDocId });
                        traverseWithContext(child, level, targetBlockId, nextIdentityPath, 1);
                        currentItemRank++;
                    }
                } else if (type === "NodeList") {
                    if (parentId) {
                        traverseWithContext(child, level + 1, parentId, identityPath, 1);
                    } else {
                        currentItemRank = traverseWithContext(child, level, null, "", currentItemRank);
                    }
                } else {
                    currentItemRank = traverseWithContext(child, level, parentId, identityPath, currentItemRank);
                }
            }
            return currentItemRank;
        };

        for (const listId of sourceBlockIds) {
            const domRes = await client.getBlockDOM({ id: listId });
            if (!domRes?.data?.dom) continue;
            const tempDiv = document.createElement("div");
            tempDiv.innerHTML = domRes.data.dom;
            const rootEl = tempDiv.firstElementChild;
            if (!rootEl) continue;

            if (rootEl.getAttribute("data-type") === "NodeListItem") {
                const originalId = rootEl.getAttribute("data-node-id");
                if (originalId) {
                    if (!firstItemName) firstItemName = extractItemTitleText(rootEl);
                    const rankStr = rootLevelRank.toString().padStart(3, "0");
                    const pChild = rootEl.querySelector('div[data-type="NodeParagraph"]');
                    const subDocId = extractBoundBlockIdFromDOM(pChild);
                    const targetBlockId = (hasBuilderConnection && subDocId) ? subDocId : originalId;

                    allItems.push({
                        originalId,
                        targetBlockId,
                        level: 1,
                        parentId: null,
                        path: `/${rankStr}-${targetBlockId}`,
                        subDocId
                    });
                    traverseWithContext(rootEl, 1, targetBlockId, `/${targetBlockId}`, 1);
                    rootLevelRank++;
                }
            } else {
                rootLevelRank = traverseWithContext(rootEl, 1, null, "", rootLevelRank);
            }
        }

        if (allItems.length === 0) {
            if (!silent) showMessage("未找到任何列表项", 3000, "info");
            return;
        }

        // 3. 初始化新数据库或获取现有数据库视图
        let realAvID = existingAvID;
        let blockID = existingAvBlockID || existingAvID;
        let viewID: string | null = null;

        if (!existingAvID) {
            const createRes = await client.insertBlock({
                dataType: "markdown",
                data: `<div data-type="NodeAttributeView" data-av-type="table"></div>`,
                previousID: lastBlockId
            });

            if (!createRes?.data?.[0]) throw new Error("初始化数据库块失败");
            blockID = createRes.data[0].doOperations[0].id;
            const createdHTML = createRes.data[0].doOperations[0].data;
            const avIdMatch = createdHTML.match(/data-av-id="([^"]+)"/);
            realAvID = avIdMatch?.[1] || blockID;

            const initData = await post("/api/av/renderAttributeView", { id: realAvID, page: 1, pageSize: 1 });
            viewID = initData.views?.[0]?.id || null;
            if (!viewID) throw new Error("无法获取初始视图 ID");

            // 清理默认单选列
            const initialKeysRes = await post("/api/av/getAttributeViewKeysByAvID", { avID: realAvID });
            const initialKeys = Array.isArray(initialKeysRes) ? initialKeysRes : (initialKeysRes?.keys || []);
            const defaultSelectKey = initialKeys.find((k: any) => k.type === "select");
            if (defaultSelectKey) {
                await post("/api/av/removeAttributeViewKey", { avID: realAvID, keyID: defaultSelectKey.id });
            }
        } else {
            if (!silent) showMessage("正在更新现有数据库...", 3000, "info");
        }

        if (!realAvID) throw new Error("无法解析数据库 ID");

        // 4. 确保系统列存在：仅目录列表（含普通列表构建子文档升级为目录）自动配备 icon / title-img / template 三列
        const keysRes = await post("/api/av/getAttributeViewKeysByAvID", { avID: realAvID });
        const currentKeys = Array.isArray(keysRes) ? keysRes : (keysRes?.keys || []);
        let lastKeyID = currentKeys.length > 0 ? currentKeys[currentKeys.length - 1].id : "";

        const ensureKey = async (name: string, type: string, icon: string, allowAddToExisting = false): Promise<string | null> => {
            const existing = currentKeys.find((k: any) => k.name.toLowerCase() === name.toLowerCase());
            if (existing) {
                lastKeyID = existing.id;
                return existing.id;
            }
            if (existingAvID && !allowAddToExisting) return null;

            const newID = (window as any).Lute.NewNodeID();
            await post("/api/av/addAttributeViewKey", {
                avID: realAvID,
                keyID: newID,
                keyName: name,
                keyType: type,
                keyIcon: icon,
                previousKeyID: lastKeyID
            });
            lastKeyID = newID;
            return newID;
        };

        const levelKeyId = await ensureKey("Level", "number", "iconSort");
        const fatherKeyId = await ensureKey("Father", "text", "iconLink");
        const pathKeyId = await ensureKey("Path", "text", "iconMap");

        const shouldEnsureDocCols = hasIndexConnection && !skipTemplateCols;
        const iconKeyId = shouldEnsureDocCols
            ? await ensureKey("icon", "text", "iconEmoji", true)
            : (currentKeys.find((k: any) => /^icon$/i.test(k.name))?.id || null);
        const titleImgKeyId = shouldEnsureDocCols
            ? await ensureKey("title-img", "text", "iconImage", true)
            : (currentKeys.find((k: any) => /^title-img$/i.test(k.name))?.id || null);
        const templateKeyId = shouldEnsureDocCols
            ? await ensureKey("template", "text", "iconLayout", true)
            : null;

        // 仅在新建库时配置列显隐与默认库名（合并为单次事务，零 sleep）
        if (!existingAvID && viewID && blockID) {
            const initOps: any[] = [];
            if (levelKeyId) initOps.push({ action: "setAttrViewColHidden", avID: realAvID, blockID: viewID, id: levelKeyId, data: true });
            if (fatherKeyId) initOps.push({ action: "setAttrViewColHidden", avID: realAvID, blockID: viewID, id: fatherKeyId, data: true });
            if (pathKeyId) initOps.push({ action: "setAttrViewColHidden", avID: realAvID, blockID: viewID, id: pathKeyId, data: true });
            if (iconKeyId) initOps.push({ action: "setAttrViewColHidden", avID: realAvID, blockID: viewID, id: iconKeyId, data: false });
            initOps.push({ action: "setAttrViewShowIcon", avID: realAvID, viewID, blockID, data: false });
            initOps.push({ action: "setAttrViewName", id: realAvID, data: (firstItemName || "新数据库").substring(0, 30) });
            initOps.push({ action: "doUpdateUpdated", id: blockID, data: formatDate(new Date()) });

            await post("/api/transactions", {
                app: "plugin-index",
                reqId: Date.now(),
                transactions: [{ doOperations: initOps }]
            });
        }

        let syncedNewCount = 0;
        let syncedUpdateCount = 0;

        await withAvLock(realAvID, async () => {
            // 5. 内核级主键映射（唯一真相源）+ 自动原子换绑（列表项 ➔ 文档/标题）
            const itemIDMap: Record<string, string> = {};
            const queryBlockIds = Array.from(new Set(
                allItems.flatMap(item => item.targetBlockId !== item.originalId ? [item.targetBlockId, item.originalId] : [item.originalId])
            ));
            const mappingRes = await post("/api/av/getAttributeViewItemIDsByBoundIDs", {
                avID: realAvID,
                blockIDs: queryBlockIds
            });
            if (mappingRes && typeof mappingRes === "object") {
                Object.entries(mappingRes).forEach(([bid, iid]) => {
                    if (iid) itemIDMap[bid] = iid as string;
                });
            }

            const pendingRebinds: Array<Record<string, string>> = [];
            for (const item of allItems) {
                if (item.targetBlockId !== item.originalId && !itemIDMap[item.targetBlockId] && itemIDMap[item.originalId]) {
                    const existingRowId = itemIDMap[item.originalId];
                    pendingRebinds.push({ [existingRowId]: item.targetBlockId });
                    itemIDMap[item.targetBlockId] = existingRowId;
                }
            }
            if (pendingRebinds.length > 0) {
                await post("/api/av/batchReplaceAttributeViewBlocks", {
                    avID: realAvID,
                    isDetached: false,
                    oldNew: pendingRebinds
                });
            }

            // 6. 并行拉取：已有 AV 单元格快照 + 文档真实 icon/title-img + 数据库继承规则
            const docIdsToSync = (iconKeyId || titleImgKeyId)
                ? allItems.map(item => item.targetBlockId).filter(Boolean)
                : [];
            const [existingColInfo, docPropsMap, avConfig] = await Promise.all([
                existingAvID ? getColIDMap(realAvID) : Promise.resolve(null),
                docIdsToSync.length > 0 ? fetchDocumentPropsForDBItems(docIdsToSync) : Promise.resolve({} as Record<string, DBItemProp>),
                loadDbConfig(realAvID)
            ]);

            const colToCells = existingColInfo?.colToCells || {};
            const newSrcs: any[] = [];
            const updateValues: any[] = [];
            const addedTargetIds = new Set<string>();

            for (const item of allItems) {
                let itemID = itemIDMap[item.targetBlockId];
                const isNewRow = !itemID;
                if (!itemID) {
                    if (addedTargetIds.has(item.targetBlockId)) continue;
                    addedTargetIds.add(item.targetBlockId);
                    itemID = (window as any).Lute.NewNodeID();
                    itemIDMap[item.targetBlockId] = itemID;
                    newSrcs.push({ itemID, id: item.targetBlockId, isDetached: false });
                }

                if (levelKeyId) {
                    const curLevel = colToCells[levelKeyId]?.get(item.targetBlockId)?.number?.content;
                    if (isNewRow || curLevel != item.level) {
                        updateValues.push({
                            keyID: levelKeyId,
                            itemID,
                            value: { type: "number", number: { content: Number(item.level), isNotEmpty: true } }
                        });
                    }
                }
                if (fatherKeyId) {
                    const newFather = item.parentId || "";
                    const curFather = colToCells[fatherKeyId]?.get(item.targetBlockId)?.text?.content ?? "";
                    if (isNewRow || curFather !== newFather) {
                        updateValues.push({
                            keyID: fatherKeyId,
                            itemID,
                            value: { type: "text", text: { content: newFather } }
                        });
                    }
                }
                if (pathKeyId) {
                    const curPath = colToCells[pathKeyId]?.get(item.targetBlockId)?.text?.content ?? "";
                    if (isNewRow || curPath !== item.path) {
                        updateValues.push({
                            keyID: pathKeyId,
                            itemID,
                            value: { type: "text", text: { content: item.path } }
                        });
                    }
                }

                // 文档 ➔ AV 反向同步（以文档块本身为 Source of Truth）
                const docProps = docPropsMap[item.targetBlockId];
                if (docProps) {
                    if (iconKeyId) {
                        const curIcon = colToCells[iconKeyId]?.get(item.targetBlockId)?.text?.content ?? "";
                        if (isNewRow || curIcon !== docProps.icon) {
                            updateValues.push({
                                keyID: iconKeyId,
                                itemID,
                                value: { type: "text", text: { content: docProps.icon } }
                            });
                        }
                    }
                    if (titleImgKeyId) {
                        const curTitleImg = colToCells[titleImgKeyId]?.get(item.targetBlockId)?.text?.content ?? "";
                        if (isNewRow || curTitleImg !== docProps.titleImg) {
                            updateValues.push({
                                keyID: titleImgKeyId,
                                itemID,
                                value: { type: "text", text: { content: docProps.titleImg } }
                            });
                        }
                    }
                } else if (!existingAvID && templateKeyId) {
                    updateValues.push({
                        keyID: templateKeyId,
                        itemID,
                        value: { type: "text", text: { content: "" } }
                    });
                }
            }

            // 7. 分批落盘新行与变更字段
            const chunkSize = 50;
            for (let i = 0; i < newSrcs.length; i += chunkSize) {
                await post("/api/av/addAttributeViewBlocks", { avID: realAvID, srcs: newSrcs.slice(i, i + chunkSize) });
            }
            for (let i = 0; i < updateValues.length; i += chunkSize) {
                await post("/api/av/batchSetAttributeViewBlockAttrs", { avID: realAvID, values: updateValues.slice(i, i + chunkSize) });
            }

            // 8. 仅更新列表容器上的 AV 绑定属性与同步时间戳
            const now = formatDate(new Date()).replace(/[-: ]/g, "");
            await Promise.all(sourceBlockIds.map(listId =>
                client.setBlockAttrs({
                    id: listId,
                    attrs: {
                        [ATTR_LINKED_AV]: realAvID!,
                        [ATTR_LINKED_AV_BLOCK]: blockID || "",
                        [ATTR_LAST_SYNC]: now
                    }
                })
            ));

            await runtimeStore.init();
            runtimeStore.saveAvConfig(realAvID, { linkedListIds: sourceBlockIds });

            // 新增行或由临时列表项换绑为真实子文档后，立即执行数据库继承并原子写回文档
            const reboundIds = pendingRebinds.map(pair => Object.values(pair)[0]).filter(Boolean);
            const targetDocIds = hasIndexConnection
                ? Array.from(new Set([
                    ...allItems.filter(i => i.subDocId && newSrcs.some(s => s.id === i.targetBlockId)).map(i => i.targetBlockId),
                    ...reboundIds
                ]))
                : [];
            if ((newSrcs.length > 0 || reboundIds.length > 0) && avConfig.inheritanceRules && avConfig.inheritanceRules.length > 0) {
                await syncInheritanceToDb(realAvID, avConfig, blockID || undefined, {
                    newlyAddedDocIds: targetDocIds
                });
            }

            syncedNewCount = newSrcs.length;
            syncedUpdateCount = updateValues.length;
        });

        if (!silent) {
            showMessage(`✅ 数据库已同步: ${syncedNewCount} 新增, ${syncedUpdateCount} 字段更新`);
        }
    } catch (e: any) {
        console.error("[Data] Create DB Error:", e);
        if (!silent) showMessage(`❌ 操作失败: ${e.message}`, 3000, "error");
    }
}

/**
 * 移除列表绑定的关联数据库：
 * 1. 删除绑定的数据库块
 * 2. 清空列表块上的 AV 绑定属性
 * 3. 检查工作区是否仍有其他文档镜像引用该 avId：
 *    - 有其他引用：仅解绑列表并保留 .json 数据文件与继承配置
 *    - 无其他引用：清理 runtimeStore 配置并删除 /data/storage/av/<avId>.json，避免孤儿垃圾文件
 */
export async function removeLinkedDatabase(listBlockId: string): Promise<void> {
    if (!listBlockId) return;
    try {
        const attrs = (await client.getBlockAttrs({ id: listBlockId }))?.data || {};
        const avId = String(attrs[ATTR_LINKED_AV] || "").trim();
        const avBlockId = String(attrs[ATTR_LINKED_AV_BLOCK] || "").trim();
        if (!avId) return;

        // 1. 删除绑定的数据库块（若已被用户提前手动删除则忽略）
        if (avBlockId) {
            await client.deleteBlock({ id: avBlockId }).catch(() => {});
        }

        // 2. 清空列表块上的绑定属性
        await client.setBlockAttrs({
            id: listBlockId,
            attrs: {
                [ATTR_LINKED_AV]: "",
                [ATTR_LINKED_AV_BLOCK]: "",
                [ATTR_LAST_SYNC]: ""
            }
        });

        // 3. 检查是否仍有其他文档的 AV 块引用同一个 avId
        const escapedAvId = avId.replace(/'/g, "''");
        const excludeClause = avBlockId ? ` AND id != '${avBlockId.replace(/'/g, "''")}'` : "";
        const refRes = await client.sql({
            stmt: `SELECT id FROM blocks WHERE type = 'av' AND markdown LIKE '%data-av-id="${escapedAvId}"%'${excludeClause} LIMIT 1`
        });
        const hasOtherRefs = Array.isArray(refRes?.data) && refRes.data.length > 0;

        // 4. 清理插件运行时配置与底层 .json 文件
        await runtimeStore.init();
        if (hasOtherRefs) {
            const cfg = runtimeStore.getAvConfig(avId);
            runtimeStore.saveAvConfig(avId, {
                linkedListIds: cfg.linkedListIds.filter(id => id !== listBlockId)
            });
            showMessage(i18n.dataMenu.removeDatabaseKeptFile);
        } else {
            runtimeStore.deleteAvConfig(avId);
            await post("/api/file/removeFile", { path: `/data/storage/av/${avId}.json` });
            showMessage(i18n.dataMenu.removeDatabaseSuccess);
        }
    } catch (e: any) {
        console.error("[Data] Remove Linked DB Error:", e);
        showMessage(`❌ 移除数据库失败: ${e.message}`, 3000, "error");
    }
}
