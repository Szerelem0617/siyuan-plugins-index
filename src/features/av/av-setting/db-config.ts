import { client } from "../../../shared/api-client";
import { Dialog, showMessage } from "siyuan";
import DbConfigDialog from "./db-config-dialog.svelte";
import { getColIDMap, buildAvHierarchy, resolveInheritance, isValueEmpty } from "../../../shared/utils/av-utils";
import { post } from "../../../shared/api-client/request";
import { formatDate, getAttrFromIAL, i18n } from "../../../shared/utils";
import { fetchAllAVBlocks } from "../../sqlite/sqlite-data-fetcher";

import { ATTR_LINKED_LIST } from "../../../shared/constants";
export const ATTR_DB_CONFIG = "custom-index-db-config";

export type { DbConfig, TypeConfig, IDBTypeMapping, InheritanceRule } from "./types";
import { type DbConfig, type TypeConfig } from "./types";

// syncTypeToTypeDb logic removed to decouple Layer 4 from Layer 3.
// Configuration is now stored exclusively in block attributes and discovered via scanning.


export async function syncInheritanceToDb(avId: string, config: DbConfig, avBlockId?: string) {
    if (!config.inheritanceRules || config.inheritanceRules.length === 0) {
        return;
    }

    try {
        const colInfo = await getColIDMap(avId);
        const { blockToItem } = colInfo;
        const parentMap = await buildAvHierarchy(colInfo.keyValues, colInfo.itemToBlock);

        const allBlockIds = Array.from(blockToItem.keys());
        const updateOps: any[] = [];

        const getValStr = (v: any) => {
            if (!v) return "";
            if (typeof v === 'string') return v;
            return v.text?.content || v.number?.content || v.mOption?.[0]?.content || v.content || "";
        };

        for (const bid of allBlockIds) {
            for (const rule of config.inheritanceRules) {
                if (rule.mode === 'none') continue;

                const cellMap = colInfo.colToCells[rule.colId];
                if (!cellMap) continue;

                const cell = cellMap.get(bid);
                const resolvedVal = resolveInheritance(bid, rule.mode, cellMap, parentMap);

                if (!isValueEmpty(resolvedVal)) {
                    let isDifferent = false;
                    const localStr = getValStr(cell);
                    const resolvedStr = getValStr(resolvedVal);

                    if (!cell || isValueEmpty(cell)) {
                        isDifferent = true;
                    } else if (String(localStr) !== String(resolvedStr)) {
                        isDifferent = true;
                    }

                    if (isDifferent) {
                        updateOps.push({
                            keyID: rule.colId,
                            itemID: bid,
                            value: resolvedVal
                        });
                    }
                } else {
                    // console.log(`[Materialized-V3] Skip ${bid} Col ${rule.colId}: No inherited value found.`);
                }
            }
        }

        if (updateOps.length > 0) {
            // Use the authoritative mapping from Kernel
            const blockIDsToMap = Array.from(new Set(updateOps.map(op => op.itemID)));
            let idMap: Record<string, string> = {};
            
            try {
                const mappingRes = await post("/api/av/getAttributeViewItemIDsByBoundIDs", {
                    avID: avId,
                    blockIDs: blockIDsToMap
                });
                if (mappingRes && typeof mappingRes === "object") {
                    idMap = mappingRes as Record<string, string>;
                }
            } catch (e) {
                console.warn("[Materialized-V3] Kernel mapping failed, using local map", e);
            }

            const finalUpdateValues = updateOps.map(op => {
                // If kernel knows the Item ID, use it. Otherwise, fallback to local map or bid itself (for new rows)
                const mappedId = idMap[op.itemID] || blockToItem.get(op.itemID) || op.itemID;
                return { ...op, itemID: mappedId };
            });

            const chunkSize = 50;
            for (let i = 0; i < finalUpdateValues.length; i += chunkSize) {
                const chunk = finalUpdateValues.slice(i, i + chunkSize);
                await post("/api/av/batchSetAttributeViewBlockAttrs", {
                    avID: avId,
                    values: chunk
                });
            }

            if (avBlockId) {
                await post("/api/transactions", {
                    app: "plugin-index",
                    reqId: Date.now(),
                    transactions: [{
                        doOperations: [{
                            action: "doUpdateUpdated",
                            id: avBlockId,
                            data: formatDate(new Date())
                        }]
                    }]
                });
            }
            return finalUpdateValues.length;
        }
        return 0;
    } catch (e) {
        console.error("[Materialized Sync] Fatal Error", e);
        throw e;
    }
}

const avConfigCache = new Map<string, DbConfig>();
const avIdToBlockIdCache = new Map<string, string>();

export async function loadDbConfig(blockId: string): Promise<DbConfig> {
    if (avConfigCache.has(blockId)) {
        return avConfigCache.get(blockId)!;
    }
    try {
        const attrsRes = await client.getBlockAttrs({ id: blockId });
        const configStr = attrsRes.data?.[ATTR_DB_CONFIG];
        if (configStr) {
            const parsed = JSON.parse(configStr);
            avConfigCache.set(blockId, parsed);
            if (parsed?.avId) avIdToBlockIdCache.set(parsed.avId, blockId);
            return parsed;
        }
    } catch (e) {
        console.error("Failed to load DB config", e);
    }
    return { typeMappings: [], inheritanceRules: [] };
}

export async function saveDbConfig(blockId: string, config: DbConfig) {
    try {
        avConfigCache.set(blockId, config);
        if (config?.avId) avIdToBlockIdCache.set(config.avId, blockId);
        await client.setBlockAttrs({
            id: blockId,
            attrs: { [ATTR_DB_CONFIG]: JSON.stringify(config) }
        });
        window.dispatchEvent(new CustomEvent("index-plugin-refresh-supertags"));
    } catch (e) {
        console.error("Failed to save DB config", e);
    }
}



export async function setColumnWeakInheritance(avId: string, colId: string, avBlockId: string) {
    try {
        console.log(`[DbConfig] Setting column ${colId} to weak inheritance`);
        const config = await loadDbConfig(avBlockId);

        if (!config.inheritanceRules) {
            config.inheritanceRules = [];
        }

        const existingRuleIndex = config.inheritanceRules.findIndex(r => r.colId === colId);
        if (existingRuleIndex !== -1) {
            config.inheritanceRules[existingRuleIndex].mode = "weak";
        } else {
            config.inheritanceRules.push({ colId, mode: "weak" });
        }

        await saveDbConfig(avBlockId, config);

        const updatedCount = await syncInheritanceToDb(avId, config, avBlockId);

        return updatedCount;
    } catch (e) {
        console.error("[DbConfig] Failed to set weak inheritance", e);
        throw e;
    }
}

/**
 * Retrieves all type mappings across the entire workspace.
 * Used for uniqueness validation and Supertag resolution.
 */
export async function getGlobalTypeConfigs(): Promise<TypeConfig[]> {
    try {
        const configs: TypeConfig[] = [];
        const processedAvIds = new Set<string>();

        // System AV names/types to exclude from supertag data management
        const SYSTEM_EXCLUDED = new Set(["commanddb", "command-db", "supertagdb", "supertag-db", "command", "supertag"]);

        // 1. Fetch explicitly configured AV blocks (IAL contains custom-index-db-config)
        const stmtConfig = `SELECT id, name, content, ial FROM blocks WHERE ial LIKE '%${ATTR_DB_CONFIG}="%'`;
        const resConfig = await client.sql({ stmt: stmtConfig });

        if (resConfig.data) {
            for (const row of resConfig.data) {
                const configStr = getAttrFromIAL(row.ial, ATTR_DB_CONFIG);
                const blockAttr = getAttrFromIAL(row.ial, "name") || getAttrFromIAL(row.ial, "custom-av-name") || "";
                let dbName = row.name || blockAttr || "";

                if (configStr) {
                    try {
                        const config: DbConfig = JSON.parse(configStr);
                        const targetAvId = config.avId || row.id;

                        let finalAvName = dbName.trim();
                        if (!finalAvName) {
                            try {
                                const renderRes = await post("/api/av/renderAttributeView", { id: targetAvId });
                                finalAvName = (renderRes?.name || renderRes?.view?.name || "").trim();
                            } catch (e) { }
                        }

                        const cleanAvName = finalAvName.toLowerCase().replace(/[\u200B-\u200D\uFEFF]/g, '').trim();

                        if (finalAvName && !SYSTEM_EXCLUDED.has(cleanAvName)) {
                            processedAvIds.add(targetAvId);
                            processedAvIds.add(row.id);

                            configs.push({
                                typeName: cleanAvName,
                                avId: targetAvId,
                                blockId: row.id,
                                avName: finalAvName
                            });

                            if (config.typeFieldId && config.typeMappings) {
                                for (const m of config.typeMappings) {
                                    const subTagName = (m.name || "").trim();
                                    if (subTagName) {
                                        const fullSubTagName = `${finalAvName}.${subTagName}`.toLowerCase();
                                        configs.push({
                                            typeName: fullSubTagName,
                                            avId: targetAvId,
                                            blockId: row.id,
                                            typeFieldId: config.typeFieldId,
                                            mappedValue: m.value,
                                            avName: finalAvName
                                        });
                                    }
                                }
                            }

                            if (Array.isArray(config.tagDefaults)) {
                                for (const rule of config.tagDefaults) {
                                    const pat = (rule.tagPattern || "").replace(/^#+/, "").trim().toLowerCase();
                                    if (!pat) continue;
                                    const fullSubTagName = pat.includes(".") ? pat : `${cleanAvName}.${pat}`;
                                    if (!configs.some(c => c.typeName === fullSubTagName && c.avId === targetAvId)) {
                                        configs.push({
                                            typeName: fullSubTagName,
                                            avId: targetAvId,
                                            blockId: row.id,
                                            avName: finalAvName
                                        });
                                    }
                                }
                            }
                        }
                    } catch (e) {
                        console.error("[DbConfig] Failed to parse db config:", e);
                    }
                }
            }
        }

        // 2. Full Workspace Scan: Use fetchAllAVBlocks methodology to resolve real avId and realName
        try {
            const rawAvBlocks = await fetchAllAVBlocks();
            for (const b of rawAvBlocks) {
                const targetAvId = b.avId;
                if (!targetAvId || targetAvId === "Not Found") continue;

                let dbName = b.name;
                if (!dbName || dbName === "Unnamed Database" || dbName === "Unnamed") {
                    try {
                        const renderRes = await post("/api/av/renderAttributeView", { id: targetAvId });
                        dbName = (renderRes?.name || renderRes?.view?.name || "").trim();
                    } catch (e) { }
                }

                if (!dbName || dbName === "Unnamed Database" || dbName === "Unnamed") continue;

                const cleanDbName = dbName.toLowerCase().replace(/[\u200B-\u200D\uFEFF]/g, '').trim();

                // Real-time check for sub-tags on the block
                try {
                    const blockConfig = await loadDbConfig(b.blockId);
                            if (blockConfig && blockConfig.typeFieldId && blockConfig.typeMappings) {
                                for (const m of blockConfig.typeMappings) {
                                    const subTagName = (m.name || "").trim();
                                    if (subTagName) {
                                        const fullSubTagName = `${cleanDbName}.${subTagName}`.toLowerCase();
                                        const subKey = `${targetAvId}_sub_${subTagName}`;
                                        if (!processedAvIds.has(subKey)) {
                                            processedAvIds.add(subKey);
                                            configs.push({
                                                typeName: fullSubTagName,
                                                avId: targetAvId,
                                                blockId: b.blockId,
                                                typeFieldId: blockConfig.typeFieldId,
                                                mappedValue: m.value,
                                                avName: dbName
                                            });
                                        }
                                    }
                                }
                            }

                            if (blockConfig && Array.isArray(blockConfig.tagDefaults)) {
                                for (const rule of blockConfig.tagDefaults) {
                                    const pat = (rule.tagPattern || "").replace(/^#+/, "").trim().toLowerCase();
                                    if (!pat) continue;
                                    const subName = pat.includes(".") ? pat.split(".").slice(1).join(".") : pat;
                                    const fullSubTagName = `${cleanDbName}.${subName}`;
                                    const subKey = `${targetAvId}_sub_${subName}`;
                                    if (!processedAvIds.has(subKey)) {
                                        processedAvIds.add(subKey);
                                        configs.push({
                                            typeName: fullSubTagName,
                                            avId: targetAvId,
                                            blockId: b.blockId,
                                            avName: dbName
                                        });
                                    }
                                }
                            }
                } catch (e) {}

                if (processedAvIds.has(targetAvId)) continue;

                if (cleanDbName && !SYSTEM_EXCLUDED.has(cleanDbName)) {
                    processedAvIds.add(targetAvId);
                    configs.push({
                        typeName: cleanDbName,
                        avId: targetAvId,
                        blockId: b.blockId,
                        avName: dbName
                    });
                }
            }
        } catch (scanErr) {
            console.error("[DbConfig] Failed to scan all workspace AV blocks via fetchAllAVBlocks:", scanErr);
        }

        return configs;
    } catch (e) {
        console.error("[DbConfig] Failed to get global type configs:", e);
        return [];
    }
}

export async function scanColumnValues(blockId: string, colId: string, colName: string): Promise<string[]> {
    try {
        // 1. Get Root ID
        const rootRes = await client.sql({ stmt: `SELECT root_id FROM blocks WHERE id = '${blockId}'` });
        const rootId = rootRes.data?.[0]?.root_id;

        if (!rootId) {
            console.warn("[DbConfig] Could not determine root_id for block:", blockId);
            return [];
        }

        console.log(`[DbConfig] Scanning document (root_id: ${rootId}) for column: ${colName} (${colId})`);

        // 2. Scan blocks
        const stmt = `SELECT ial, markdown FROM blocks WHERE root_id = '${rootId}' LIMIT 2000`;
        const res = await client.sql({ stmt });

        const values = new Set<string>();
        const potentialKeys = [
            `custom-${colId}`,
            `custom-${colName.toLowerCase()}`,
            `custom-${colName}`,
            colName.toLowerCase(), // e.g. "level", "icon"
            colId
        ];

        console.log("[DbConfig] Checking for attribute keys:", potentialKeys);

        let sampleCount = 0;
        const debugKeys = new Set<string>();

        res.data?.forEach((row: any) => {
            if (!row.ial) return;

            // Debug: Collect keys from first 10 non-empty blocks
            if (sampleCount < 10) {
                const keys = row.ial.match(/[\w-]+=/g)?.map((k: string) => k.slice(0, -1));
                if (keys) keys.forEach((k: string) => debugKeys.add(k));
                sampleCount++;
            }

            // Iterate potential keys to find a match
            for (const key of potentialKeys) {
                const val = getAttrFromIAL(row.ial, key);
                if (val) {
                    values.add(val);
                }
            }

            // Special handling for "Icon" in markdown if column name is Icon
            if (colName.toLowerCase() === "icon") {
                const emojiMatch = row.markdown?.match(/^(\p{Extended_Pictographic}\uFE0F?|\p{Emoji_Presentation})/u);
                if (emojiMatch) values.add(emojiMatch[1]);
            }
        });

        console.log("[DbConfig] DEBUG: Sample Attribute Keys found in first 10 blocks:", Array.from(debugKeys));

        const result = Array.from(values).filter(v => v !== "").sort((a, b) => {
            const numA = parseFloat(a);
            const numB = parseFloat(b);
            if (!isNaN(numA) && !isNaN(numB)) return numA - numB;
            return a.localeCompare(b);
        });

        console.log(`[DbConfig] Scanned ${result.length} unique values for '${colName}'`);
        return result;

    } catch (e) {
        console.error("Failed to scan column values", e);
        return [];
    }
}

async function resolveAvBlockId(avIdOrBlockId: string): Promise<string> {
    const clean = (avIdOrBlockId || "").trim();
    if (!clean) return "";
    if (avIdToBlockIdCache.has(clean)) {
        return avIdToBlockIdCache.get(clean)!;
    }
    try {
        const res = await post("/api/query/sql", {
            stmt: `SELECT id FROM blocks WHERE type = 'av' AND (id = '${clean}' OR markdown LIKE '%data-av-id="${clean}"%') LIMIT 1`
        });
        const rows = Array.isArray(res) ? res : (res?.data || []);
        if (rows.length > 0 && rows[0]?.id) {
            const found = String(rows[0].id);
            if (found !== clean) avIdToBlockIdCache.set(clean, found);
            return found;
        }
    } catch {}
    return clean;
}

export async function openDbConfigDialog(avId: string, blockId?: string) {
    console.log("[IndexOS-DbConfig-Debug] openDbConfigDialog invoked with args:", { avId, blockId });

    if (!avId && !blockId) {
        console.error("[IndexOS-DbConfig-Debug] Missing required avId or blockId:", { avId, blockId });
        showMessage("无法打开数据库设置：缺少关键 ID 参数", 3000, "error");
        return;
    }

    if (!blockId || blockId === avId) {
        blockId = await resolveAvBlockId(avId || blockId || "");
    }

    console.log(`[IndexOS-DbConfig-Debug] Fetching column schema and config for avId: ${avId}, blockId: ${blockId}`);
    
    const colInfo = await getColIDMap(avId);
    const columns = [];

    // 1. Add AV Columns and check for pinned names
    if (colInfo?.keyValues) {
        let isFirst = true;
        for (const kv of colInfo.keyValues) {
            const nameLower = kv.key.name.toLowerCase();
            const isPinned = nameLower === "level" || nameLower === "icon";

            columns.push({
                id: kv.key.id,
                name: kv.key.name,
                type: kv.key.type,
                options: kv.key.options || [],
                values: kv.values, // Potential values for type mapping
                isPrimary: isFirst,
                isPinned: isPinned
            });
            isFirst = false;
        }
    }



    const currentConfig = await loadDbConfig(blockId);
    let dbName = "";
    try {
        const renderRes = await post("/api/av/renderAttributeView", { id: avId });
        dbName = renderRes?.name || renderRes?.view?.name || "";
    } catch (e) {}

    // 解析归属 Supertag 名称并拉取命令侧 Schema 字段，以便在弹窗中完整合并呈现
    let tagName = "";
    try {
        const attrs = await client.getBlockAttrs({ id: blockId });
        tagName = (attrs?.["custom-supertag-tag"] || "").replace(/^#+/, "").trim().toLowerCase();
    } catch {}
    if (!tagName) {
        try {
            const { supertagAVProjector } = await import("../../unified-attributes/projection/supertag-av-projector");
            tagName = supertagAVProjector.getBoundTag(avId) || "";
        } catch {}
    }
    if (!tagName && dbName) {
        tagName = dbName.replace(/^supertag-/i, "").replace(/^#+/, "").trim().toLowerCase();
    }

    let schemaFields: any[] = [];
    if (tagName) {
        try {
            const { getSupertagSchema } = await import("../../unified-attributes/core/supertag-schema");
            schemaFields = await getSupertagSchema(tagName);
        } catch {}
    }

    // Check if the database block is bound to an index-linked-list (custom-index-linked-list)
    let hasLinkedList = false;
    try {
        const attrs = await client.getBlockAttrs({ id: blockId });
        const linkedListAttr = attrs[ATTR_LINKED_LIST] || attrs["custom-index-linked-list"] || "";
        hasLinkedList = Boolean(linkedListAttr && linkedListAttr.trim().length > 0);
        console.log(`[DbConfig] Checked custom-index-linked-list for block ${blockId}:`, hasLinkedList, linkedListAttr);
    } catch (e) {
        console.error(`[DbConfig] Failed to fetch block attrs for ${blockId}:`, e);
    }

    const dialog = new Dialog({
        title: i18n.dbConfig.dialogTitle,
        content: `<div id="db-config-container" style="height: 100%;"></div>`,
        width: "600px",
        height: "600px",
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector('.b3-dialog__header')?.remove();

    new DbConfigDialog({
        target: dialog.element.querySelector("#db-config-container"),
        props: {
            avId,
            blockId,
            currentConfig,
            columns,
            dialog,
            dbName,
            tagName,
            schemaFields,
            hasLinkedList
        }
    });
}

/**
 * 读取数据库配置中的 tagDefaults，在打上原标签或子标签 (subtag) 时自动赋予/覆写对应物理属性
 */
export async function applyDbTagDefaults(blockId: string, tagName: string, avBlockId?: string): Promise<void> {
    const cleanTag = (tagName || "").replace(/^#+/, "").trim().toLowerCase();
    console.log("[DbTagDefaults] Start:", { blockId, tagName, cleanTag, avBlockId });
    if (!blockId || !cleanTag) return;

    const rootTag = cleanTag.split(/[\.\/]/)[0];
    let targetAvId = "";
    try {
        const { supertagAVProjector } = await import("../../unified-attributes/projection/supertag-av-projector");
        targetAvId = supertagAVProjector.getBoundAv(cleanTag) || supertagAVProjector.getBoundAv(rootTag) || "";
    } catch {}
    if (!targetAvId) {
        try {
            const { supertagBinder } = await import("../../unified-attributes/core/supertag-binder");
            const pref = supertagBinder.getPref(cleanTag) || supertagBinder.getPref(rootTag);
            if (pref && pref !== "enabled" && pref !== "disabled" && pref !== "auto") {
                targetAvId = pref;
            }
        } catch {}
    }

    let resolvedAvBlockId = avBlockId ? await resolveAvBlockId(avBlockId) : (targetAvId ? await resolveAvBlockId(targetAvId) : "");
    if (!resolvedAvBlockId) {
        try {
            const res = await post("/api/query/sql", {
                stmt: `SELECT id, markdown FROM blocks WHERE type = 'av' AND (ial LIKE '%custom-supertag-tag="${rootTag}"%' OR content = '${rootTag}' OR content = 'supertag-${rootTag}') LIMIT 1`
            });
            const rows = Array.isArray(res) ? res : (res?.data || []);
            if (rows.length > 0 && rows[0]?.id) {
                resolvedAvBlockId = String(rows[0].id);
                if (!targetAvId && rows[0]?.markdown) {
                    const m = String(rows[0].markdown).match(/data-av-id="([^"]+)"/);
                    if (m?.[1]) targetAvId = m[1];
                }
            }
        } catch {}
    }
    console.log("[DbTagDefaults] Resolved AV:", { rootTag, targetAvId, resolvedAvBlockId });
    if (!resolvedAvBlockId) {
        console.warn("[DbTagDefaults] No AV block found for tag:", cleanTag);
        return;
    }

    const cfg = await loadDbConfig(resolvedAvBlockId);
    if (!targetAvId && cfg?.avId) targetAvId = cfg.avId;
    const rules = cfg?.tagDefaults;
    console.log("[DbTagDefaults] Loaded config rules:", { resolvedAvBlockId, rules });
    if (!Array.isArray(rules) || rules.length === 0) return;

    const merged: Record<string, string> = {};
    const baseRule = rules.find(r => !r.tagPattern);
    if (baseRule?.defaults) {
        Object.assign(merged, baseRule.defaults);
    }

    if (cleanTag !== rootTag) {
        const subSuffix = cleanTag.slice(rootTag.length + 1);
        for (const r of rules) {
            const pat = (r.tagPattern || "").replace(/^#+/, "").trim().toLowerCase();
            if (!pat) continue;
            if (pat === cleanTag || pat === subSuffix || cleanTag.endsWith(`.${pat}`) || cleanTag.endsWith(`/${pat}`)) {
                Object.assign(merged, r.defaults);
            }
        }
    }

    const entries = Object.entries(merged).filter(([k]) => k.trim() !== "");
    console.log("[DbTagDefaults] Merged entries to apply:", entries);
    if (entries.length === 0) return;

    const now = new Date();
    const dateStr = formatDate(now);
    const timeStr = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    const { getPhysicalAttrKey } = await import("../../unified-attributes/core/supertag-schema");
    const attrsPayload: Record<string, string> = {};
    for (const [colName, rawVal] of entries) {
        const val = String(rawVal ?? "").replace(/\{\{date\}\}/g, dateStr).replace(/\{\{time\}\}/g, timeStr);
        attrsPayload[getPhysicalAttrKey(rootTag, colName)] = val;
    }

    console.log("[DbTagDefaults] Writing block attrs:", { blockId, attrsPayload });
    await post("/api/attr/setBlockAttrs", {
        id: blockId,
        attrs: attrsPayload
    });

    if (typeof document !== "undefined") {
        const el = document.querySelector(`[data-node-id="${blockId}"]`) as HTMLElement | null;
        if (el) {
            for (const [k, v] of Object.entries(attrsPayload)) {
                if (v) el.setAttribute(k, v);
                else el.removeAttribute(k);
            }
            try {
                const { SupertagRenderer } = await import("../../unified-attributes/renderer/SupertagRenderer");
                if (el.classList.contains("protyle-title")) {
                    const protyleEl = el.closest(".protyle") as HTMLElement | null;
                    if (protyleEl) await SupertagRenderer.renderDocumentTags(blockId, protyleEl);
                } else {
                    SupertagRenderer.renderSingleBlockElement(el);
                }
            } catch {}
        }
    }

    if (targetAvId) {
        try {
            const { supertagAVProjector } = await import("../../unified-attributes/projection/supertag-av-projector");
            supertagAVProjector.notifyFrontendToRerender(targetAvId, blockId);
        } catch {}
    }
}
