import { client } from "../../../shared/api-client";
import { showMessage } from "siyuan";
import { ATTR_LINKED_AV, ATTR_LINKED_AV_BLOCK } from "../../../shared/constants";
import { post } from "../../../shared/api-client/request";
import { getColIDMap } from "../../../shared/utils/av-utils";

/**
 * 若列表项属于目录/大纲，解析其绑定的稳定目标 ID（文档 ID / 标题 ID）；普通列表直接返回列表项自身 ID
 */
function resolveBoundTargetId(listItemId: string): string {
    if (!listItemId || typeof document === "undefined") return listItemId;
    const liEl = document.querySelector(`[data-node-id="${listItemId}"]`);
    if (!liEl) return listItemId;
    const hostList = liEl.closest("[custom-index-create], [custom-outline-create]");
    if (!hostList) return listItemId;

    const explicitHeading = liEl.getAttribute("custom-index-heading-id");
    if (explicitHeading) return explicitHeading;

    const linkEl = liEl.querySelector('div[data-type="NodeParagraph"] span[data-type="a"], div[data-type="NodeParagraph"] span[data-type="block-ref"]');
    const href = linkEl?.getAttribute("data-href") || "";
    if (href.startsWith("siyuan://blocks/")) {
        return href.replace("siyuan://blocks/", "");
    }
    const dataId = linkEl?.getAttribute("data-id");
    return dataId || listItemId;
}

/**
 * 聚焦数据库视图：根据当前块的层级自动筛选 Level 或 Father
 */
export async function focusDatabaseView(blockId: string, protyle: any, mode: "level" | "siblings" | "descendants" = "level") {
    try {
        let linkedAvId: string | null = null;
        let linkedAvBlockId: string | null = null;
        let targetLevel = 0;

        // --- 1. 优先从实时 DOM O(1) 计算层级与绑定 AV（0ms，避免循环 SQL + getBlockAttrs）---
        if (typeof document !== "undefined") {
            const startEl = document.querySelector(`.protyle:not(.fn__none) [data-node-id="${blockId}"]`) as HTMLElement | null;
            let cursor: HTMLElement | null = startEl;
            while (cursor && !cursor.classList.contains("protyle-wysiwyg")) {
                if (cursor.getAttribute("data-type") === "NodeList") {
                    targetLevel++;
                }
                const avAttr = cursor.getAttribute(ATTR_LINKED_AV);
                if (avAttr) {
                    linkedAvId = avAttr;
                    linkedAvBlockId = cursor.getAttribute(ATTR_LINKED_AV_BLOCK) || null;
                    break;
                }
                cursor = cursor.parentElement;
            }
        }

        // DOM 未命中时回退内核查询
        if (!linkedAvId) {
            let currentId = blockId;
            let loopCount = 0;
            targetLevel = 0;
            while (currentId && loopCount < 40) {
                const res = await client.sql({
                    stmt: `SELECT type, parent_id FROM blocks WHERE id = '${currentId}'`
                });
                if (!res.data || res.data.length === 0) break;

                if (res.data[0].type === "l") targetLevel++;

                const attrs = (await client.getBlockAttrs({ id: currentId }))?.data || {};
                if (attrs[ATTR_LINKED_AV]) {
                    linkedAvId = attrs[ATTR_LINKED_AV];
                    linkedAvBlockId = attrs[ATTR_LINKED_AV_BLOCK] || null;
                    break;
                }
                currentId = res.data[0].parent_id;
                loopCount++;
            }
        }

        if (!linkedAvId) {
            showMessage("❌ 未找到绑定的数据库（请确保该列表已创建数据库）", 3000, "info");
            return;
        }

        if (!linkedAvBlockId && typeof document !== "undefined") {
            linkedAvBlockId = document.querySelector(`.av[data-av-id="${linkedAvId}"]`)?.getAttribute("data-node-id") || null;
        }

        // --- 2. 获取目标列与筛选值 ---
        const keysRes = await post("/api/av/getAttributeViewKeysByAvID", { avID: linkedAvId });
        const currentKeys = Array.isArray(keysRes) ? keysRes : (keysRes.keys || []);

        let filterColumn = "";
        let filterOperator = "=";
        let filterValue: any = null;
        let showMsg = "";

        if (mode === "level") {
            const levelKey = currentKeys.find((k: any) => k.name === "Level");
            if (!levelKey) throw new Error("数据库中未找到 Level 字段，请先同步");
            if (targetLevel === 0) targetLevel = 1;
            filterColumn = levelKey.id;
            filterOperator = "=";
            filterValue = { type: "number", number: { content: Number(targetLevel), isNotEmpty: true } };
            showMsg = `✅ 已聚焦: 第 ${targetLevel} 层级`;
        } else if (mode === "siblings") {
            const fatherKey = currentKeys.find((k: any) => k.name === "Father");
            if (!fatherKey) throw new Error("数据库中未找到 Father 字段，请先同步");
            filterColumn = fatherKey.id;

            let parentItemId = "";
            const liEl = typeof document !== "undefined"
                ? document.querySelector(`.protyle:not(.fn__none) [data-node-id="${blockId}"]`) as HTMLElement | null
                : null;
            const parentLiEl = liEl?.parentElement?.closest('[data-type="NodeListItem"]') as HTMLElement | null;
            const parentLiId = parentLiEl?.getAttribute("data-node-id") || "";
            if (parentLiId) {
                parentItemId = resolveBoundTargetId(parentLiId);
            }

            if (!parentItemId) {
                filterOperator = "Is empty";
                filterValue = { type: "text", text: { content: "" } };
            } else {
                filterOperator = "=";
                filterValue = { type: "text", text: { content: parentItemId } };
            }
            showMsg = `✅ 已聚焦: 兄弟项`;
        } else {
            const colInfo = await getColIDMap(linkedAvId);
            const pathKeyName = Object.keys(colInfo.nameToID).find(k => k.toLowerCase() === "path");
            if (!pathKeyName) throw new Error("数据库中未找到 Path 字段，请重新同步以支持后代筛选");

            filterColumn = colInfo.nameToID[pathKeyName];
            const pathCellMap = colInfo.colToCells[filterColumn];
            const targetId = resolveBoundTargetId(blockId);
            const currentPath = pathCellMap?.get(targetId)?.text?.content || pathCellMap?.get(blockId)?.text?.content;

            if (!currentPath) {
                console.error(`[FocusDB-Debug] Failed to fetch path`, { blockId, targetId, mapSize: pathCellMap?.size || 0 });
                throw new Error("无法获取当前项的路径，请先执行数据库同步");
            }

            const segments = currentPath.split("/");
            const lastSeg = segments[segments.length - 1];
            const identityId = lastSeg.replace(/^\d{3}-/, "");
            const identityPrefix = segments.slice(0, -1).join("/") + "/" + identityId + "/";

            filterOperator = "Contains";
            filterValue = { type: "text", text: { content: identityPrefix } };
            showMsg = `✅ 已聚焦: 所有后代项`;
        }

        // --- 3. 写入筛选并立即刷盘事务队列（避免等内核默认 7~8s 异步事务刷盘）---
        const filterBlockId = linkedAvBlockId || "";
        const doOperations = [{
            action: "setAttrViewFilters",
            avID: linkedAvId,
            blockID: filterBlockId,
            data: [{
                column: filterColumn,
                operator: filterOperator,
                value: filterValue
            }]
        }];

        await post("/api/transactions", {
            app: "plugin-index",
            reqId: Date.now(),
            transactions: [{ doOperations }]
        });
        await post("/api/sqlite/flushTransaction", {});
        await post("/api/ui/reloadAttributeView", { id: linkedAvId });

        showMessage(showMsg);

    } catch (e: any) {
        console.error("[FocusDB] Focus Error:", e);
        showMessage(`❌ 操作失败: ${e.message}`, 3000, "error");
    }
}
