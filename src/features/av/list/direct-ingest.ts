/**
 * direct-ingest.ts
 *
 * 新建文档直写入库（Direct AV Ingest）：
 * 监听文档树创建事件，绕过目录列表重绘，直接将新建子孙文档增量写入祖先目录关联的 AV 数据库，
 * 并立即执行数据库继承规则（自动套用 template / icon / title-img 等列效果）。
 * 目录列表本身保持切页签时按需刷新，切回时自动校准 Path 精确排序号（幂等无重复行）。
 */

import { client } from "../../../shared/api-client";
import { post } from "../../../shared/api-client/request";
import { ATTR_LINKED_AV, ATTR_LINKED_AV_BLOCK } from "../../../shared/constants";
import { formatDate, getAttrFromIAL } from "../../../shared/utils";
import { getColIDMap } from "../../../shared/utils/av-utils";
import { settings } from "../../../core/settings";
import { parseMocLocalSettings } from "../../insert-moc/shared/moc-common";
import { loadDbConfig, syncInheritanceToDb, withAvLock } from "../av-setting/db-config";

interface AncestorRelation {
    ancestorDocId: string;
    level: number;
    fatherId: string;
    relativeSegments: string[];
}

interface PendingDoc {
    docId: string;
    ancestors: AncestorRelation[];
}

interface MatchedAvTask {
    avId: string;
    avBlockId: string;
    items: Array<{
        docId: string;
        level: number;
        fatherId: string;
        relativeSegments: string[];
    }>;
}

const DEBOUNCE_MS = 200;
const SUPPRESS_TTL_MS = 10000;
const pendingDocs = new Map<string, PendingDoc>();
const suppressedDocIds = new Map<string, number>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushingPromise: Promise<void> = Promise.resolve();

/**
 * 标记由目录双向同步 / 列表构建主动创建的文档，避免 direct-ingest 与 createDatabaseWithBlocks 双入口抢跑。
 */
export function suppressDirectIngest(docId: string): void {
    if (!docId) return;
    suppressedDocIds.set(docId, Date.now() + SUPPRESS_TTL_MS);
}

function isSuppressedDoc(docId: string): boolean {
    const exp = suppressedDocIds.get(docId);
    if (!exp) return false;
    if (Date.now() > exp) {
        suppressedDocIds.delete(docId);
        return false;
    }
    return true;
}

function parseDocAncestors(path: string, box?: string): PendingDoc | null {
    const segments = path.split("/").filter(Boolean);
    if (segments.length === 0) return null;

    const lastSeg = segments[segments.length - 1];
    const docId = lastSeg.replace(/\.sy$/i, "");
    if (!docId) return null;

    const pathAncestors = segments.slice(0, -1);
    const ancestors: AncestorRelation[] = [];

    // 1. 常规文档树祖先（从浅到深）
    for (let i = 0; i < pathAncestors.length; i++) {
        const ancestorDocId = pathAncestors[i];
        const relativeSegments = [...pathAncestors.slice(i + 1), docId];
        const level = relativeSegments.length;
        const fatherId = level >= 2 ? relativeSegments[relativeSegments.length - 2] : "";
        ancestors.push({ ancestorDocId, level, fatherId, relativeSegments });
    }

    // 2. 适配思源 3.7.3+ 顶层笔记本文档（root_id === box）
    if (box && pathAncestors[0] !== box) {
        const relativeSegments = [...pathAncestors, docId];
        const level = relativeSegments.length;
        const fatherId = level >= 2 ? relativeSegments[relativeSegments.length - 2] : "";
        ancestors.unshift({ ancestorDocId: box, level, fatherId, relativeSegments });
    }

    if (ancestors.length === 0) return null;
    return { docId, ancestors };
}

/**
 * 将新建文档加入 200ms 防抖批处理队列，合并批量建文档场景下的 AV 写入与继承计算。
 */
export function enqueueNewDocDirectIngest(data: any): void {
    if (!data || typeof data.path !== "string") return;
    const parsed = parseDocAncestors(data.path, typeof data.box === "string" ? data.box : undefined);
    if (!parsed || isSuppressedDoc(parsed.docId)) return;

    pendingDocs.set(parsed.docId, parsed);

    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
        flushTimer = null;
        const batch = Array.from(pendingDocs.values());
        pendingDocs.clear();
    suppressedDocIds.clear();
        if (batch.length === 0) return;
        flushingPromise = flushingPromise
            .then(() => processBatchDirectIngest(batch))
            .catch(err => console.error("[DirectIngest] 批处理直写入库异常:", err));
    }, DEBOUNCE_MS);
}

export function destroyDirectIngest(): void {
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    pendingDocs.clear();
    suppressedDocIds.clear();
}

async function processBatchDirectIngest(batch: PendingDoc[]): Promise<void> {
    const ancestorIds = new Set<string>();
    for (const doc of batch) {
        for (const rel of doc.ancestors) {
            ancestorIds.add(rel.ancestorDocId);
        }
    }
    if (ancestorIds.size === 0) return;

    await settings.load();

    const inClause = Array.from(ancestorIds).map(id => `'${id.replace(/'/g, "''")}'`).join(",");
    const rs = await client.sql({
        stmt: `SELECT id, root_id, ial FROM blocks WHERE root_id IN (${inClause}) AND ial LIKE '%custom-index-create%' AND ial LIKE '%${ATTR_LINKED_AV}%'`
    });
    const rows: any[] = rs?.data || [];
    if (rows.length === 0) return;

    // 按祖先文档 ID 索引其关联目录数据库配置
    const dirsByRoot = new Map<string, Array<{ avId: string; avBlockId: string; maxDepth: number }>>();
    for (const row of rows) {
        const ial = String(row.ial || "");
        const avId = getAttrFromIAL(ial, ATTR_LINKED_AV);
        if (!avId) continue;

        const localSettings = parseMocLocalSettings(ial, "custom-index-create");
        if (localSettings.autoUpdate === false) continue;

        const merged = settings.getMergedConfig(localSettings);
        const maxDepth = Number(merged.depth ?? 0);
        const avBlockId = getAttrFromIAL(ial, ATTR_LINKED_AV_BLOCK) || "";

        if (!dirsByRoot.has(row.root_id)) dirsByRoot.set(row.root_id, []);
        dirsByRoot.get(row.root_id)!.push({ avId, avBlockId, maxDepth });
    }
    if (dirsByRoot.size === 0) return;

    // 按 avId 聚合待写入的新文档（同一 avId 去重）
    const tasksByAv = new Map<string, MatchedAvTask>();
    const seenPerAv = new Map<string, Set<string>>();

    for (const doc of batch) {
        for (const rel of doc.ancestors) {
            const dirs = dirsByRoot.get(rel.ancestorDocId);
            if (!dirs) continue;
            for (const dir of dirs) {
                if (dir.maxDepth > 0 && rel.level > dir.maxDepth) continue;

                let seen = seenPerAv.get(dir.avId);
                if (!seen) {
                    seen = new Set<string>();
                    seenPerAv.set(dir.avId, seen);
                }
                if (seen.has(doc.docId)) continue;
                seen.add(doc.docId);

                let task = tasksByAv.get(dir.avId);
                if (!task) {
                    task = { avId: dir.avId, avBlockId: dir.avBlockId, items: [] };
                    tasksByAv.set(dir.avId, task);
                }
                task.items.push({
                    docId: doc.docId,
                    level: rel.level,
                    fatherId: rel.fatherId,
                    relativeSegments: rel.relativeSegments
                });
            }
        }
    }

    for (const task of tasksByAv.values()) {
        await ingestItemsIntoAv(task);
    }
}

async function ingestItemsIntoAv(task: MatchedAvTask): Promise<void> {
    const { avId, avBlockId, items } = task;
    if (items.length === 0) return;

    await withAvLock(avId, async () => {
        // 1. 幂等过滤：已绑定在 AV 中的文档直接跳过
        const mappingRes = await post("/api/av/getAttributeViewItemIDsByBoundIDs", {
            avID: avId,
            blockIDs: items.map(i => i.docId)
        });
        const existingMap: Record<string, string> = (mappingRes && typeof mappingRes === "object") ? mappingRes : {};
        const freshItems = items.filter(i => !existingMap[i.docId]);
        if (freshItems.length === 0) return;

        // 2. 一次性读取 AV 列元数据与现有 Path 映射
        const colInfo = await getColIDMap(avId);
        const findKeyId = (name: string) =>
            colInfo.keyValues.find((kv: any) => kv?.key?.name?.toLowerCase() === name)?.key?.id as string | undefined;

        const levelKeyId = findKeyId("level");
        const fatherKeyId = findKeyId("father");
        const pathKeyId = findKeyId("path");
        const pathCellMap = pathKeyId ? colInfo.colToCells[pathKeyId] : undefined;

        const newSrcs: Array<{ itemID: string; id: string; isDetached: boolean }> = [];
        const updateValues: any[] = [];

        for (const item of freshItems) {
            const itemID = (window as any).Lute.NewNodeID();
            newSrcs.push({ itemID, id: item.docId, isDetached: false });

            if (levelKeyId) {
                updateValues.push({
                    keyID: levelKeyId,
                    itemID,
                    value: { type: "number", number: { content: item.level, isNotEmpty: true } }
                });
            }
            if (fatherKeyId) {
                updateValues.push({
                    keyID: fatherKeyId,
                    itemID,
                    value: { type: "text", text: { content: item.fatherId } }
                });
            }
            if (pathKeyId) {
                const parentPath = item.fatherId ? pathCellMap?.get(item.fatherId)?.text?.content : "";
                const provisionalPath = parentPath
                    ? `${parentPath}/999-${item.docId}`
                    : `/${item.relativeSegments.map(seg => `999-${seg}`).join("/")}`;
                updateValues.push({
                    keyID: pathKeyId,
                    itemID,
                    value: { type: "text", text: { content: provisionalPath } }
                });
            }
        }

        // 3. 批量入库并写入层级字段
        const chunkSize = 50;
        for (let i = 0; i < newSrcs.length; i += chunkSize) {
            await post("/api/av/addAttributeViewBlocks", { avID: avId, srcs: newSrcs.slice(i, i + chunkSize) });
        }
        for (let i = 0; i < updateValues.length; i += chunkSize) {
            await post("/api/av/batchSetAttributeViewBlockAttrs", { avID: avId, values: updateValues.slice(i, i + chunkSize) });
        }

        // 4. 立即执行数据库继承规则（自动回填 template / icon / title-img 并原子写回空白文档）
        const config = await loadDbConfig(avId);
        if (config.inheritanceRules && config.inheritanceRules.length > 0) {
            await syncInheritanceToDb(avId, config, avBlockId || undefined, {
                newlyAddedDocIds: freshItems.map(i => i.docId)
            });
        } else if (avBlockId) {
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
    });
}
