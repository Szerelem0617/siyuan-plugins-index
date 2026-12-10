/**
 * trigger/target-resolver.ts
 *
 * 目标块实时类型检测、DOM/AST 解析与列表项 ID 提权定位器
 */

import { post } from "../../../../shared/api-client/request";
import { parseSupertags } from "../supertag-diff";
import { globalSupertagsCache } from "../../../command/registration";
import { TargetBlockInfo } from "./types";

function mapNodeTypeToSiYuanType(rawType: string): string {
    switch (rawType) {
        case "NodeList": return "l";
        case "NodeListItem": return "i";
        case "NodeParagraph": return "p";
        case "NodeHeading": return "h";
        case "NodeBlockquote": return "b";
        case "NodeSuperBlock": return "sb";
        case "NodeTable": return "table";
        case "NodeAttributeView": return "av";
        default: return "";
    }
}

export async function resolveTargetBlockInfo(targetBlockId: string): Promise<TargetBlockInfo | null> {
    if (!targetBlockId) return null;

    let domEl = document.querySelector(`[data-node-id="${targetBlockId}"]`) as HTMLElement | null;
    let domType = "";
    let domSubType = "";

    if (domEl) {
        domType = mapNodeTypeToSiYuanType(domEl.getAttribute("data-type") || "");
        domSubType = domEl.getAttribute("data-subtype") || "";
    }

    let rawInfo: {
        id: string;
        root_id: string;
        parent_id: string;
        path: string;
        type: string;
        subType: string;
        markdown: string;
        tags: string[];
    } | null = null;

    // 🌟 纯前端 DOM 极速通道：优先从当前活跃 DOM 树解析上下文，彻底避免向后端发起异步未落盘的 HTTP 查询
    if (domEl && domEl.isConnected) {
        const protyleEl = domEl.closest(".protyle");
        const titleEl = protyleEl?.querySelector(".protyle-title");
        const rootId = titleEl?.getAttribute("data-node-id") || (window as any).activeProtyleInstance?.block?.rootID || (window as any).activeProtyleInstance?.block?.id || "";
        const parentEl = domEl.parentElement?.closest("[data-node-id]");
        const parentId = parentEl?.getAttribute("data-node-id") || rootId;
        const ial = domEl.getAttribute("custom-supertags") || "";
        const tags = globalSupertagsCache.get(targetBlockId) || parseSupertags(ial);

        rawInfo = {
            id: targetBlockId,
            root_id: rootId,
            parent_id: parentId,
            path: "",
            type: domType,
            subType: domSubType,
            markdown: domEl.textContent || "",
            tags
        };
    } else {
        // 只有当 DOM 节点离屏或不存在时（如后台 WebSocket 事务处理），才向思源后端做异步查询
        try {
            const sqlRes = await post("/api/query/sql", {
                stmt: `SELECT id, root_id, parent_id, path, type, subtype, markdown, ial FROM blocks WHERE id = '${targetBlockId}' LIMIT 1`
            });
            const rows = Array.isArray(sqlRes) ? sqlRes : (sqlRes?.data || []);
            if (rows.length > 0) {
                const row = rows[0];
                rawInfo = {
                    id: String(row.id || ""),
                    root_id: String(row.root_id || ""),
                    parent_id: String(row.parent_id || ""),
                    path: String(row.path || ""),
                    type: domType || String(row.type || ""),
                    subType: domSubType || String(row.subtype || row.subType || ""),
                    markdown: String(row.markdown || ""),
                    tags: parseSupertags(String(row.ial || ""))
                };
            }
        } catch (queryErr) {
            console.warn("[Supertag-Scope] 离屏目标块 /api/query/sql 失败:", queryErr);
        }

        // 若 SQL 尚未建立索引，先探针是否为文档，若不是再安全从 getBlockDOM 及 getBlockInfo 获取第一手实时数据
        if (!rawInfo) {
            try {
                const hpathRes = await post("/api/filetree/getHPathByID", { id: targetBlockId });
                const hpath = typeof hpathRes === "string" ? hpathRes : (hpathRes?.data || "");
                if (hpath) {
                    const attrRes = await post("/api/attr/getBlockAttrs", { id: targetBlockId });
                    const ial = attrRes?.["custom-supertags"] || "";
                    rawInfo = {
                        id: targetBlockId,
                        root_id: targetBlockId,
                        parent_id: "",
                        path: hpath,
                        type: "d",
                        subType: "doc",
                        markdown: hpath.split("/").pop() || "",
                        tags: parseSupertags(ial)
                    };
                }
            } catch (_) {}
        }

        if (!rawInfo) {
            try {
                let liveType = domType;
                let liveSubType = domSubType;

                if (!liveType) {
                    const domRes = await post("/api/block/getBlockDOM", { id: targetBlockId });
                    const domHtml = domRes?.data?.dom || domRes?.dom || "";
                    if (domHtml) {
                        const tpl = document.createElement("template");
                        tpl.innerHTML = domHtml;
                        const rootEl = tpl.content.firstElementChild;
                        if (rootEl) {
                            liveType = mapNodeTypeToSiYuanType(rootEl.getAttribute("data-type") || "");
                            liveSubType = rootEl.getAttribute("data-subtype") || "";
                        }
                    }
                }

                const infoRes = await post("/api/block/getBlockInfo", { id: targetBlockId });
                const rootID = infoRes?.rootID || infoRes?.root_id || "";
                const parentID = infoRes?.parentID || infoRes?.parent_id || "";
                const path = infoRes?.path || "";
                const attrRes = await post("/api/attr/getBlockAttrs", { id: targetBlockId });
                const ial = attrRes?.["custom-supertags"] || "";

                rawInfo = {
                    id: targetBlockId,
                    root_id: rootID,
                    parent_id: parentID,
                    path: path,
                    type: liveType,
                    subType: liveSubType,
                    markdown: "",
                    tags: parseSupertags(ial)
                };
            } catch {
                return null;
            }
        }
    }

    if (!rawInfo) {
        return null;
    }

    if (!domEl) {
        domEl = document.querySelector(`[data-node-id="${targetBlockId}"]`) as HTMLElement | null;
    }

    const closestListItem = domEl?.closest('[data-type="NodeListItem"], .li');
    const closestList = domEl?.closest('[data-type="NodeList"], .list');
    const hasChildListItem = Boolean(domEl?.querySelector('[data-type="NodeListItem"], .li'));

    const effectiveSubType = rawInfo.subType
        || domSubType
        || domEl?.getAttribute("data-subtype")
        || closestListItem?.getAttribute("data-subtype")
        || closestList?.getAttribute("data-subtype")
        || "";

    const isOrderedOrTodo = effectiveSubType === "o"
        || effectiveSubType === "t"
        || Boolean(domEl?.closest('[data-subtype="o"], [data-subtype="t"], [data-task]'));

    let isList = !isOrderedOrTodo && (
        rawInfo.type === "l" || 
        rawInfo.type === "i" ||
        domType === "l" ||
        domType === "i" ||
        domEl?.getAttribute("data-type") === "NodeList" ||
        domEl?.getAttribute("data-type") === "NodeListItem" ||
        domEl?.classList.contains("list") ||
        domEl?.classList.contains("li") ||
        Boolean(closestListItem) ||
        Boolean(closestList) ||
        hasChildListItem
    );

    // 若判定为列表且为列表容器，修正 type 为 "l"；若为列表项，修正 type 为 "i"
    if (isList) {
        if (domType === "l" || domEl?.getAttribute("data-type") === "NodeList" || hasChildListItem) {
            rawInfo.type = "l";
        } else if (domType === "i" || domEl?.getAttribute("data-type") === "NodeListItem" || Boolean(closestListItem)) {
            rawInfo.type = "i";
        }
    }

    let parentIsListItem = false;
    if (!isList && !isOrderedOrTodo && rawInfo.parent_id) {
        const parentDom = document.querySelector(`[data-node-id="${rawInfo.parent_id}"]`);
        if (parentDom) {
            const pType = parentDom.getAttribute("data-type");
            const pSub = parentDom.getAttribute("data-subtype") || "";
            if ((pType === "NodeListItem" || parentDom.classList.contains("li")) && pSub !== "o" && pSub !== "t") {
                isList = true;
                parentIsListItem = true;
            }
        }
        if (!isList && !domEl) {
            try {
                const pSql = await post("/api/query/sql", {
                    stmt: `SELECT type, subtype FROM blocks WHERE id = '${rawInfo.parent_id}' LIMIT 1`
                });
                const pRows = Array.isArray(pSql) ? pSql : (pSql?.data || []);
                if (pRows.length > 0 && pRows[0].type === "i" && pRows[0].subtype !== "o" && pRows[0].subtype !== "t") {
                    isList = true;
                    parentIsListItem = true;
                }
            } catch (_) {}
        }
    }

    const isTodo = (rawInfo.subType === "t") ||
                   (rawInfo.type === "l" && rawInfo.subType === "t") ||
                   (rawInfo.type === "i" && rawInfo.subType === "t") ||
                   Boolean(domEl?.closest('.li[data-subtype="t"], [data-subtype="t"], [data-task]'));

    const isHeading = rawInfo.type === "h";
    const isParagraph = rawInfo.type === "p";
    const isDoc = rawInfo.type === "d";
    const isAv = rawInfo.type === "av";

    // 🌟 列表块适配：优先提权并绑定到列表项 (NodeListItem)，若目标是列表容器，找到其首个列表项
    let actualTargetId = rawInfo.id;
    if (isList) {
        if (rawInfo.type === "i") {
            actualTargetId = rawInfo.id;
        } else if (closestListItem) {
            actualTargetId = closestListItem.getAttribute("data-node-id") || actualTargetId;
        } else if (parentIsListItem && rawInfo.parent_id) {
            actualTargetId = rawInfo.parent_id;
        } else if (domEl) {
            if (rawInfo.type === "l" || domEl.getAttribute("data-type") === "NodeList" || hasChildListItem) {
                const firstLi = domEl.querySelector('[data-type="NodeListItem"], .li') as HTMLElement | null;
                if (firstLi) {
                    actualTargetId = firstLi.getAttribute("data-node-id") || actualTargetId;
                }
            }
        }
    }

    if ((rawInfo.type === "l" || domType === "l") && actualTargetId === rawInfo.id) {
        if (!domEl) {
            try {
                const domRes = await post("/api/block/getBlockDOM", { id: rawInfo.id });
                const domHtml = domRes?.data?.dom || domRes?.dom || "";
                if (domHtml) {
                    const match = domHtml.match(/data-type="NodeListItem"[^>]*data-node-id="([^"]+)"/);
                    if (match && match[1]) {
                        actualTargetId = match[1];
                    }
                }
            } catch (_) {}
        }
    }

    return {
        ...rawInfo,
        isList,
        isTodo,
        isHeading,
        isParagraph,
        isDoc,
        isAv,
        actualTargetId,
        domEl
    };
}
