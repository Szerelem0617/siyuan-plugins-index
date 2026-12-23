/**
 * trigger/descendant-doc-guard.ts
 *
 * 子孙文档跨层监听护栏：
 * 1. 宿主深度爬升熔断器：同一根宿主在 3 秒内连续跨超过 4 个不同 relativeDepth 级联触发时自动熔断，
 *    零跨文件侵入即可阻断任何形式的递归建页死循环，同时完整放行合法的多层初始化与同层批量建页；
 * 2. 根标签双向互斥：禁止在已有「子孙文档监听」标签的祖先或后代文档上重复挂载同类根标签。
 */

import { post } from "../../../../shared/api-client/request";
import { getAttrFromIAL } from "../../../../shared/utils";
import { globalSupertagsCache } from "../../../command/registration";
import { supertagStore, normalizeTagName } from "../../store/supertag-store";
import { parseSupertags } from "../supertag-diff";

const CIRCUIT_WINDOW_MS = 3_000;
const MAX_DISTINCT_DEPTHS_IN_WINDOW = 4;

interface DepthWindowEntry {
    depths: Set<number>;
    expiresAt: number;
    warned: boolean;
}

const hostDepthWindows = new Map<string, DepthWindowEntry>();

/**
 * 宿主深度爬升熔断检查：
 * 返回 { allowed, justTripped }。
 * - 同层批量创建（哪怕 50 篇）只占 1 个深度，绝不误熔断；
 * - 1→2→3→4 层合法脚手架初始化正常放行；
 * - 3 秒内连续爬升超过 4 个不同深度（死循环特征）立即熔断并仅提示一次。
 */
export function checkDescendantDepthCircuitBreaker(
    hostId: string,
    relativeDepth: number
): { allowed: boolean; justTripped: boolean } {
    if (!hostId || !relativeDepth || relativeDepth <= 0) {
        return { allowed: true, justTripped: false };
    }
    const now = Date.now();
    let entry = hostDepthWindows.get(hostId);
    if (!entry || now >= entry.expiresAt) {
        entry = {
            depths: new Set<number>([relativeDepth]),
            expiresAt: now + CIRCUIT_WINDOW_MS,
            warned: false
        };
        hostDepthWindows.set(hostId, entry);
        return { allowed: true, justTripped: false };
    }

    entry.depths.add(relativeDepth);
    if (entry.depths.size > MAX_DISTINCT_DEPTHS_IN_WINDOW) {
        const justTripped = !entry.warned;
        entry.warned = true;
        return { allowed: false, justTripped };
    }
    return { allowed: true, justTripped: false };
}

/**
 * O(N) 纯内存哨兵：检查当前是否至少存在一个启用了「子孙文档继承监听」的 Supertag
 */
export function hasAnyDescendantDocRule(): boolean {
    for (const entity of supertagStore.getAll()) {
        if (!entity.enabled) continue;
        for (const rule of entity.rules) {
            if (
                rule.triggers.includes("block_created") &&
                rule.scope === "children" &&
                rule.includeDescendantDocs === true
            ) {
                return true;
            }
        }
    }
    return false;
}

/**
 * 判断指定标签（或其根标签）是否开启了「子孙文档继承监听」
 */
export function tagHasDescendantDocRule(rawTag: string): boolean {
    const clean = normalizeTagName(rawTag);
    if (!clean) return false;
    const rootTag = clean.split(/[\.\/]/)[0];
    const candidates = rootTag && rootTag !== clean ? [clean, rootTag] : [clean];
    for (const cand of candidates) {
        const entity = supertagStore.get(cand);
        if (!entity || !entity.enabled) continue;
        if (entity.rules.some(
            r => r.triggers.includes("block_created") && r.scope === "children" && r.includeDescendantDocs === true
        )) {
            return true;
        }
    }
    return false;
}

/**
 * 从思源文档 path（如 /a/b/c.sy）提取全部祖先文档 ID（按由近到远顺序，不含自身）
 */
export function extractAncestorDocIdsFromPath(path: string): string[] {
    if (!path || typeof path !== "string") return [];
    const segments = path
        .split("/")
        .filter(Boolean)
        .map(seg => seg.replace(/\.sy$/i, ""))
        .filter(Boolean);
    if (segments.length <= 1) return [];
    return segments.slice(0, -1).reverse();
}

async function resolveDocPathLive(docId: string): Promise<string> {
    try {
        const res = await post("/api/filetree/getPathByID", { id: docId });
        const p = res?.path || res?.data?.path;
        if (typeof p === "string" && p) return p;
    } catch (_) {}
    return "";
}

/**
 * 根标签双向互斥检测（祖先 + 后代）：
 * 若待添加的标签开启了「子孙文档继承监听」，检查目标文档的：
 * 1) 全部祖先文档是否已挂载同类根标签（防先父后子嵌套）；
 * 2) 全部后代文档是否已挂载同类根标签（防先子后父嵌套）。
 */
export async function findConflictingDescendantDocAncestor(
    docId: string,
    candidateTag: string
): Promise<{ ancestorId: string; ancestorTag: string; direction: "ancestor" | "descendant" } | null> {
    if (!docId || !tagHasDescendantDocRule(candidateTag)) {
        return null;
    }

    const docPath = await resolveDocPathLive(docId);
    if (!docPath) {
        return null;
    }

    // 1. 向上查祖先链
    const ancestorIds = extractAncestorDocIdsFromPath(docPath);
    for (const ancestorId of ancestorIds) {
        let tags = globalSupertagsCache.get(ancestorId);
        if (!tags) {
            const attrRes = await post("/api/attr/getBlockAttrs", { id: ancestorId });
            const attrs = attrRes?.data || attrRes || {};
            tags = parseSupertags(attrs["custom-supertags"] || "");
            if (tags.length > 0) {
                globalSupertagsCache.set(ancestorId, tags);
            }
        }
        for (const t of tags) {
            if (tagHasDescendantDocRule(t)) {
                return { ancestorId, ancestorTag: t, direction: "ancestor" };
            }
        }
    }

    // 2. 向下查后代文档（仅检索自身路径前缀下已挂 custom-supertags 的文档）
    const pathPrefix = docPath.replace(/\.sy$/i, "");
    if (pathPrefix) {
        const sqlRes = await post("/api/query/sql", {
            stmt: `SELECT id, ial FROM blocks WHERE type = 'd' AND path LIKE '${pathPrefix}/%' AND ial LIKE '%custom-supertags%' LIMIT 100`
        });
        const rows = Array.isArray(sqlRes) ? sqlRes : (sqlRes?.data || []);
        for (const row of rows) {
            const rawSupertags = getAttrFromIAL(row?.ial || "", "custom-supertags") || "";
            const tags = parseSupertags(rawSupertags);
            for (const t of tags) {
                if (tagHasDescendantDocRule(t)) {
                    return { ancestorId: row.id, ancestorTag: t, direction: "descendant" };
                }
            }
        }
    }

    return null;
}
