import { client } from "../../../shared/api-client";
import { Dialog, showMessage } from "siyuan";
import DbConfigDialog from "./db-config-dialog.svelte";
import { getColIDMap, buildAvHierarchy, resolveInheritance, isValueEmpty } from "../../../shared/utils/av-utils";
import { post } from "../../../shared/api-client/request";
import { formatDate, i18n } from "../../../shared/utils";
import { fetchAllAVBlocks } from "../av-data-fetcher";
import { runtimeStore } from "../../unified-attributes/store/runtime-store";
import { supertagStore } from "../../unified-attributes/store/supertag-store";
import { applyDocEffectsBatch, detectSpecialColKind, extractSpecialCellText, type DocEffectBundle } from "../attribute-view/special/doc-effects";

export type { DbConfig, TypeConfig, InheritanceRule, TagDefaultRule, AvConfig } from "./types";
import type { DbConfig, TypeConfig, InheritanceRule, TagDefaultRule } from "./types";

const avWriteQueues = new Map<string, Promise<unknown>>();

/**
 * AV 级串行互斥锁：确保 direct-ingest、createDatabaseWithBlocks 与 autoUpdateListAVs
 * 对同一个 avId 的读写与继承严格串行，消除双入口竞态。
 */
export function withAvLock<T>(avId: string, fn: () => Promise<T>): Promise<T> {
    if (!avId) return fn();
    const prev = avWriteQueues.get(avId) || Promise.resolve();
    const next = prev.catch(() => {}).then(() => fn());
    const cleanup = next.finally(() => {
        if (avWriteQueues.get(avId) === cleanup) {
            avWriteQueues.delete(avId);
        }
    });
    avWriteQueues.set(avId, cleanup);
    return next;
}

export async function syncInheritanceToDb(
    avId: string,
    config: { inheritanceRules?: InheritanceRule[] },
    avBlockId?: string,
    options?: { newlyAddedDocIds?: string[] }
) {
    if (!config.inheritanceRules || config.inheritanceRules.length === 0) {
        return 0;
    }

    try {
        const colInfo = await getColIDMap(avId);
        const { blockToItem } = colInfo;
        const parentMap = await buildAvHierarchy(colInfo.keyValues, colInfo.itemToBlock);

        const allBlockIds = Array.from(blockToItem.keys());
        const updateOps: any[] = [];

        const getValStr = (v: any) => {
            if (!v) return "";
            if (typeof v === "string") return v;
            return v.text?.content || v.number?.content || v.mOption?.[0]?.content || v.content || "";
        };

        for (const bid of allBlockIds) {
            for (const rule of config.inheritanceRules) {
                if (rule.mode === "none") continue;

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
                }
            }
        }

        if (updateOps.length > 0) {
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
        }

        // 按文档聚合 icon / title-img / template 写回（含本次新入库文档的幂等补齐），零 SQLite 过滤延迟
        const colMetaMap = new Map<string, { name: string; type: string }>();
        const knownDocIds = new Set<string>(options?.newlyAddedDocIds || []);
        for (const kv of colInfo.keyValues || []) {
            if (kv?.key?.id) {
                colMetaMap.set(kv.key.id, { name: kv.key.name || "", type: kv.key.type || "" });
            }
            if (kv?.key?.type === "block" && Array.isArray(kv.values)) {
                for (const v of kv.values) {
                    if (v?.block?.id && v.block.refSubtype === "d") {
                        knownDocIds.add(v.block.id);
                    }
                }
            }
        }

        const effectsByDoc = new Map<string, DocEffectBundle>();
        const appendEffect = (docId: string, colId: string, rawVal: any) => {
            const meta = colMetaMap.get(colId);
            const kind = meta ? detectSpecialColKind(meta.name, meta.type) : null;
            if (!kind) return;
            const text = extractSpecialCellText(rawVal);
            if (!text) return;
            const bundle = effectsByDoc.get(docId) || {};
            if (kind === "icon") bundle.icon = text;
            else if (kind === "title-img") bundle.titleImg = text;
            else if (kind === "template") bundle.template = text;
            effectsByDoc.set(docId, bundle);
        };

        for (const op of updateOps) {
            appendEffect(op.itemID, op.keyID, op.value);
        }
        for (const newDocId of options?.newlyAddedDocIds || []) {
            for (const rule of config.inheritanceRules) {
                if (rule.mode === "none") continue;
                const existing = colInfo.colToCells[rule.colId]?.get(newDocId);
                if (existing) appendEffect(newDocId, rule.colId, existing);
            }
        }

        if (effectsByDoc.size > 0) {
            await applyDocEffectsBatch(effectsByDoc, knownDocIds.size > 0 ? knownDocIds : undefined);
        }

        return updateOps.length;
    } catch (e) {
        console.error("[Materialized Sync] Fatal Error", e);
        throw e;
    }
}

/**
 * 从插件统一 SQLite 存储 (indexos-meta.json) 读取 AV 局部配置与可选 Supertag 默认规则
 */
export async function loadDbConfig(avId: string, tagName?: string): Promise<DbConfig> {
    await Promise.all([runtimeStore.init(), supertagStore.init()]);
    const cleanAvId = (avId || "").trim();
    const avCfg = cleanAvId
        ? runtimeStore.getAvConfig(cleanAvId)
        : { avId: "", inheritanceRules: [], linkedListIds: [] };
    const tagDefaults = tagName ? supertagStore.getDefaults(tagName) : [];

    return {
        avId: cleanAvId,
        inheritanceRules: avCfg.inheritanceRules,
        linkedListIds: avCfg.linkedListIds,
        tagDefaults
    };
}

/**
 * 保存配置到插件纯内存 Store (SupertagStore & RuntimeStore)
 */
export async function saveDbConfig(params: {
    avId: string;
    tagName?: string;
    tagDefaults?: TagDefaultRule[];
    inheritanceRules?: InheritanceRule[];
    linkedListIds?: string[];
}) {
    const { avId, tagName, tagDefaults, inheritanceRules, linkedListIds } = params;
    await Promise.all([runtimeStore.init(), supertagStore.init()]);
    if (tagName && tagDefaults !== undefined) {
        supertagStore.setDefaults(tagName, tagDefaults, avId);
    }
    if (avId && (inheritanceRules !== undefined || linkedListIds !== undefined)) {
        runtimeStore.saveAvConfig(avId, { inheritanceRules, linkedListIds });
    }
    window.dispatchEvent(new CustomEvent("index-plugin-refresh-supertags"));
}

export async function setColumnWeakInheritance(avId: string, colId: string, avBlockId?: string) {
    await runtimeStore.init();
    const config = runtimeStore.getAvConfig(avId);
    const rules = [...config.inheritanceRules];
    const existingRuleIndex = rules.findIndex(r => r.colId === colId);
    if (existingRuleIndex !== -1) {
        rules[existingRuleIndex] = { colId, mode: "weak" };
    } else {
        rules.push({ colId, mode: "weak" });
    }

    const updated = runtimeStore.saveAvConfig(avId, { inheritanceRules: rules });
    window.dispatchEvent(new CustomEvent("index-plugin-refresh-supertags"));
    return await syncInheritanceToDb(avId, updated, avBlockId);
}

/**
 * 汇总插件存储中的 Supertag/Subtag 与工作区 AV 数据库映射，供面板、指令上下文与监听器使用
 */
export async function getGlobalTypeConfigs(): Promise<TypeConfig[]> {
    try {
        const configs: TypeConfig[] = [];
        const seenKeys = new Set<string>();
        const SYSTEM_EXCLUDED = new Set(["commanddb", "command-db", "supertagdb", "supertag-db", "command", "supertag"]);

        await supertagStore.init();
        const rawAvBlocks = await fetchAllAVBlocks();
        const defaultsMap = new Map<string, { relatedAv: string; rules: TagDefaultRule[] }>();
        for (const entity of supertagStore.getAll()) {
            defaultsMap.set(entity.name, { relatedAv: entity.relatedAvId, rules: entity.defaults });
        }

        const avByTag = new Map<string, { avId: string; blockId: string; name: string }>();

        for (const b of rawAvBlocks) {
            const targetAvId = b.avId;
            if (!targetAvId || targetAvId === "Not Found") continue;

            let dbName = b.name;
            if (!dbName || dbName === "Unnamed Database" || dbName === "Unnamed") {
                try {
                    const renderRes = await post("/api/av/renderAttributeView", { id: targetAvId });
                    dbName = (renderRes?.name || renderRes?.view?.name || "").trim();
                } catch {}
            }
            if (!dbName || dbName === "Unnamed Database" || dbName === "Unnamed") continue;

            const cleanDbName = dbName.toLowerCase().replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
            if (!cleanDbName || SYSTEM_EXCLUDED.has(cleanDbName)) continue;

            if (!avByTag.has(cleanDbName)) {
                avByTag.set(cleanDbName, { avId: targetAvId, blockId: b.blockId, name: dbName });
            }

            if (!seenKeys.has(cleanDbName)) {
                seenKeys.add(cleanDbName);
                configs.push({
                    typeName: cleanDbName,
                    avId: targetAvId,
                    blockId: b.blockId,
                    avName: dbName
                });
            }
        }

        // 从 supertag-db 补充所有主标签及其 Subtag（不依赖 AV 块属性）
        for (const [rootTag, info] of defaultsMap.entries()) {
            if (!rootTag || SYSTEM_EXCLUDED.has(rootTag)) continue;
            const avEntry = avByTag.get(rootTag);
            const resolvedAvId = info.relatedAv || avEntry?.avId || "";
            const resolvedBlockId = avEntry?.blockId || "";
            const resolvedAvName = avEntry?.name || rootTag;

            if (!seenKeys.has(rootTag)) {
                seenKeys.add(rootTag);
                configs.push({
                    typeName: rootTag,
                    avId: resolvedAvId,
                    blockId: resolvedBlockId,
                    avName: resolvedAvName
                });
            }

            for (const rule of info.rules) {
                const pat = (rule.tagPattern || "").replace(/^#+/, "").trim().toLowerCase();
                if (!pat) continue;
                const fullSubTagName = pat.includes(".") ? pat : `${rootTag}.${pat}`;
                if (!seenKeys.has(fullSubTagName)) {
                    seenKeys.add(fullSubTagName);
                    configs.push({
                        typeName: fullSubTagName,
                        avId: resolvedAvId,
                        blockId: resolvedBlockId,
                        avName: resolvedAvName
                    });
                }
            }
        }

        return configs;
    } catch (e) {
        console.error("[DbConfig] Failed to get global type configs:", e);
        return [];
    }
}

async function resolveAvBlockId(avIdOrBlockId: string): Promise<string> {
    const clean = (avIdOrBlockId || "").trim();
    if (!clean) return "";
    try {
        const res = await post("/api/query/sql", {
            stmt: `SELECT id FROM blocks WHERE type = 'av' AND (id = '${clean}' OR markdown LIKE '%data-av-id="${clean}"%') LIMIT 1`
        });
        const rows = Array.isArray(res) ? res : (res?.data || []);
        if (rows.length > 0 && rows[0]?.id) {
            return String(rows[0].id);
        }
    } catch {}
    return clean;
}

export async function openDbConfigDialog(avId: string, blockId?: string) {
    if (!avId && !blockId) {
        showMessage("无法打开数据库设置：缺少关键 ID 参数", 3000, "error");
        return;
    }

    if (!blockId || blockId === avId) {
        blockId = await resolveAvBlockId(avId || blockId || "");
    }

    const colInfo = await getColIDMap(avId);
    const columns: any[] = [];

    if (colInfo?.keyValues) {
        let isFirst = true;
        for (const kv of colInfo.keyValues) {
            const nameLower = kv.key.name.toLowerCase();
            columns.push({
                id: kv.key.id,
                name: kv.key.name,
                type: kv.key.type,
                options: kv.key.options || [],
                values: kv.values,
                isPrimary: isFirst,
                isPinned: nameLower === "level" || nameLower === "icon"
            });
            isFirst = false;
        }
    }

    let dbName = "";
    try {
        const renderRes = await post("/api/av/renderAttributeView", { id: avId });
        dbName = renderRes?.name || renderRes?.view?.name || "";
    } catch {}

    let tagName = "";
    try {
        const attrsRes = await client.getBlockAttrs({ id: blockId });
        tagName = (attrsRes?.data?.["custom-supertag-tag"] || "").replace(/^#+/, "").trim().toLowerCase();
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

    const [currentConfig, schemaFields] = await Promise.all([
        loadDbConfig(avId, tagName),
        tagName
            ? import("../../unified-attributes/core/supertag-schema").then(m => m.getSupertagSchema(tagName)).catch(() => [])
            : Promise.resolve([])
    ]);

    const hasLinkedList = (currentConfig.linkedListIds?.length || 0) > 0;

    const dialog = new Dialog({
        title: i18n.dbConfig.dialogTitle,
        content: `<div id="db-config-container" style="height: 100%;"></div>`,
        width: "600px",
        height: "600px",
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector(".b3-dialog__header")?.remove();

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
 * 从 supertag-db 的 Defaults 读取默认属性值与 Subtag 规则，打标签时直接赋予对应物理属性（无需 AV 块就绪）
 */
export async function applyDbTagDefaults(
    blockId: string,
    tagName: string,
    context?: { txBatcher?: any } | null
): Promise<void> {
    const cleanTag = (tagName || "").replace(/^#+/, "").trim().toLowerCase();
    if (!blockId || !cleanTag) return;

    const rootTag = cleanTag.split(/[\.\/]/)[0];
    await supertagStore.init();
    const rules = supertagStore.getDefaults(rootTag);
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
    if (entries.length === 0) return;

    const now = new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const timeStr = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    const { getPhysicalAttrKey } = await import("../../unified-attributes/core/supertag-schema");
    const attrsPayload: Record<string, string> = {};
    for (const [colName, rawVal] of entries) {
        const val = String(rawVal ?? "").replace(/\{\{date\}\}/g, dateStr).replace(/\{\{time\}\}/g, timeStr);
        attrsPayload[getPhysicalAttrKey(rootTag, colName)] = val;
    }

    const { withTransactionBatcher } = await import("../../command/dispatcher/tx-batcher");
    await withTransactionBatcher(context, async (batcher) => {
        batcher.addSetAttrs(blockId, attrsPayload);
    });

    if (typeof document !== "undefined") {
        const el = document.querySelector(`.protyle:not(.fn__none) .protyle-wysiwyg [data-node-id="${blockId}"], .protyle:not(.fn__none) .protyle-title[data-node-id="${blockId}"]`) as HTMLElement | null;
        if (el) {
            for (const [k, v] of Object.entries(attrsPayload)) {
                if (v) el.setAttribute(k, v);
                else el.removeAttribute(k);
            }
            try {
                const { SupertagRenderer } = await import("../../unified-attributes/renderer/SupertagRenderer");
                SupertagRenderer.renderSingleBlockElement(el);
            } catch {}
        }
    }

    try {
        const { supertagAVProjector } = await import("../../unified-attributes/projection/supertag-av-projector");
        const targetAvId = avIdHint || supertagAVProjector.getBoundAv(cleanTag) || supertagAVProjector.getBoundAv(rootTag) || "";
        if (targetAvId) {
            const fullAttrs = (await post("/api/attr/getBlockAttrs", { id: blockId })) || attrsPayload;
            await supertagAVProjector.syncBlockToVirtualTable(blockId, rootTag, { ...fullAttrs, ...attrsPayload });
            supertagAVProjector.notifyFrontendToRerender(targetAvId, blockId);
        }
    } catch {}
}
