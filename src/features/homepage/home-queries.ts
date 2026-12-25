/**
 * home-queries.ts
 * 主页只读数据查询层：#root 核心空间、文档搜索、最近编辑、书签/标签/未完成待办、热力图与知识偶遇。
 */

import { fetchSyncPost } from "siyuan";
import { parseSupertags } from "../unified-attributes/core/supertag-diff";
import { ht } from "./home-ui";

export const ROOT_SUPERTAG_NAME = "root";
const UNFINISHED_TASK_RE = /^\s*(?:[-*+]|\d+\.)\s+\[ \]/;

export interface WorkspaceDocSummary {
    id: string;
    title: string;
    box: string;
    notebookName: string;
    hpath: string;
    iconText: string;
    iconIsImage: boolean;
    updated: string;
}

export interface RootDocItem extends WorkspaceDocSummary {
    path: string;
    rootTags: string[];
    primaryTag: string;
    subtag: string;
    status: string;
    domain: string;
    desc: string;
    created: string;
}

export interface WorkspaceNamedCount {
    name: string;
    count: number;
}

export interface BlockJumpItem {
    id: string;
    rootId: string;
    type: string;
    title: string;
    notebookName: string;
    hpath: string;
    iconText: string;
    iconIsImage: boolean;
    updated: string;
}

export interface WorkspaceNotebook {
    id: string;
    name: string;
    closed: boolean;
}

export interface ActivityHeatmapData {
    countsByDate: Record<string, number>;
    totalEdits: number;
    activeDays: number;
    currentStreak: number;
    maxDaily: number;
}

export interface OnThisDayNote extends WorkspaceDocSummary {
    createdYear: number;
    yearsAgo: number;
}

function isRootFamilyTag(tag: string): boolean {
    const lower = tag.toLowerCase();
    return (
        lower === ROOT_SUPERTAG_NAME ||
        lower.startsWith(`${ROOT_SUPERTAG_NAME}.`) ||
        lower.startsWith(`${ROOT_SUPERTAG_NAME}/`)
    );
}

function extractSubtagSuffix(tag: string): string {
    if (tag.toLowerCase() === ROOT_SUPERTAG_NAME) return "";
    return tag.split(/[\.\/]/).slice(1).join(".");
}

function extractAttrFromIAL(ial: string, key: string): string {
    if (!ial) return "";
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = ial.match(new RegExp(`(?:\\s|^|\\{:)\\s*${escapedKey}="([^"]*)"`));
    return match ? match[1] : "";
}

export function decodeDocIcon(rawIcon: string): { text: string; isImage: boolean } {
    const trimmed = String(rawIcon || "").trim();
    if (!trimmed) return { text: "", isImage: false };
    if (trimmed.includes(".") || trimmed.includes("/")) {
        return { text: trimmed, isImage: true };
    }
    try {
        const codePoints = trimmed
            .split("-")
            .map(hex => parseInt(hex, 16))
            .filter(cp => Number.isFinite(cp) && cp > 0);
        if (codePoints.length > 0) {
            return { text: String.fromCodePoint(...codePoints), isImage: false };
        }
    } catch {
        // ignore invalid codepoint
    }
    return { text: trimmed, isImage: false };
}

async function fetchNotebookNameMap(): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const res = await fetchSyncPost("/api/notebook/lsNotebooks", {});
    const notebooks: any[] = Array.isArray(res?.data?.notebooks) ? res.data.notebooks : [];
    for (const nb of notebooks) {
        if (nb?.id) map.set(String(nb.id), String(nb.name || nb.id));
    }
    return map;
}

function isVaultNotebook(notebookMap: Map<string, string>, box: unknown): boolean {
    return String(notebookMap.get(String(box || "")) || "").startsWith("IndexOS_AV_Vault");
}

function mapDocSummaryRow(row: any, notebookMap: Map<string, string>): WorkspaceDocSummary {
    const id = String(row.id || "");
    const box = String(row.box || "");
    const iconDecoded = decodeDocIcon(extractAttrFromIAL(String(row.ial || ""), "icon"));
    return {
        id,
        title: String(row.content || "").trim() || ht("未命名文档", "Untitled"),
        box,
        notebookName: notebookMap.get(box) || box,
        hpath: String(row.hpath || ""),
        iconText: iconDecoded.text,
        iconIsImage: iconDecoded.isImage,
        updated: String(row.updated || "")
    };
}

function mapBlockJumpRow(row: any, notebookMap: Map<string, string>): BlockJumpItem {
    const id = String(row.id || "");
    const rootId = String(row.root_id || id);
    const box = String(row.box || "");
    const iconDecoded = decodeDocIcon(extractAttrFromIAL(String(row.ial || ""), "icon"));
    const rawContent = String(row.content || "").replace(/\s+/g, " ").trim();
    const fallbackName = String(row.hpath || "").split("/").filter(Boolean).pop() || ht("未命名块", "Untitled Block");
    return {
        id,
        rootId,
        type: String(row.type || "d"),
        title: rawContent || fallbackName,
        notebookName: notebookMap.get(box) || box,
        hpath: String(row.hpath || ""),
        iconText: iconDecoded.text,
        iconIsImage: iconDecoded.isImage,
        updated: String(row.updated || "")
    };
}

export function formatRelativeSiYuanTime(ts: string): string {
    if (!ts || ts.length < 14) return "";
    const parsed = new Date(
        Number(ts.slice(0, 4)),
        Number(ts.slice(4, 6)) - 1,
        Number(ts.slice(6, 8)),
        Number(ts.slice(8, 10)),
        Number(ts.slice(10, 12)),
        Number(ts.slice(12, 14))
    ).getTime();
    if (!Number.isFinite(parsed)) return "";
    const diffMin = Math.floor((Date.now() - parsed) / 60000);
    if (diffMin < 1) return ht("刚刚", "Just now");
    if (diffMin < 60) return ht(`${diffMin} 分钟前`, `${diffMin}m ago`);
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return ht(`${diffHour} 小时前`, `${diffHour}h ago`);
    const diffDay = Math.floor(diffHour / 24);
    if (diffDay === 1) return ht("昨天", "Yesterday");
    if (diffDay < 7) return ht(`${diffDay} 天前`, `${diffDay}d ago`);
    return `${ts.slice(4, 6)}-${ts.slice(6, 8)}`;
}

export async function fetchOpenNotebooks(): Promise<WorkspaceNotebook[]> {
    const res = await fetchSyncPost("/api/notebook/lsNotebooks", {});
    const notebooks: any[] = Array.isArray(res?.data?.notebooks) ? res.data.notebooks : [];
    return notebooks
        .filter(nb => nb?.id && !nb.closed && !String(nb.name || "").startsWith("IndexOS_AV_Vault"))
        .map(nb => ({ id: String(nb.id), name: String(nb.name || nb.id), closed: Boolean(nb.closed) }));
}

export async function fetchRootDocuments(): Promise<RootDocItem[]> {
    const [sqlRes, notebookMap] = await Promise.all([
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT b.id, b.box, b.path, b.hpath, b.content, b.updated, b.created, b.ial, a.value AS supertags_raw
                   FROM attributes a
                   JOIN blocks b ON a.block_id = b.id
                   WHERE a.name = 'custom-supertags' AND b.type = 'd'
                   ORDER BY b.updated DESC
                   LIMIT 500`
        }),
        fetchNotebookNameMap()
    ]);

    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    const items: RootDocItem[] = [];
    for (const row of rows) {
        const rootTags = parseSupertags(row.supertags_raw).filter(isRootFamilyTag);
        if (rootTags.length === 0) continue;
        const base = mapDocSummaryRow(row, notebookMap);
        const ial = String(row.ial || "");
        const primaryTag = rootTags.find(t => t.toLowerCase() !== ROOT_SUPERTAG_NAME) || rootTags[0];
        items.push({
            ...base,
            path: String(row.path || ""),
            rootTags,
            primaryTag,
            subtag: extractSubtagSuffix(primaryTag),
            status: extractAttrFromIAL(ial, "custom-tag--root--status"),
            domain: extractAttrFromIAL(ial, "custom-tag--root--domain"),
            desc: extractAttrFromIAL(ial, "custom-tag--root--desc"),
            created: String(row.created || "")
        });
    }
    return items;
}

function escapeSqlLike(raw: string): string {
    return raw
        .replace(/\\/g, "\\\\")
        .replace(/'/g, "''")
        .replace(/%/g, "\\%")
        .replace(/_/g, "\\_");
}

export async function searchWorkspaceDocuments(query: string, limit = 10): Promise<WorkspaceDocSummary[]> {
    const trimmed = query.trim();
    const safeLimit = Math.max(1, Math.min(limit, 30));
    const escaped = escapeSqlLike(trimmed);
    const whereClause = trimmed
        ? `type = 'd' AND (content LIKE '%${escaped}%' ESCAPE '\\' OR hpath LIKE '%${escaped}%' ESCAPE '\\')`
        : `type = 'd'`;

    const [sqlRes, notebookMap] = await Promise.all([
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT id, box, hpath, content, updated, ial
                   FROM blocks
                   WHERE ${whereClause}
                   ORDER BY updated DESC
                   LIMIT ${safeLimit}`
        }),
        fetchNotebookNameMap()
    ]);

    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    return rows
        .filter(r => r?.id && !isVaultNotebook(notebookMap, r.box))
        .map(r => mapDocSummaryRow(r, notebookMap));
}

export async function fetchRecentDocuments(limit = 8, excludeDocId = ""): Promise<WorkspaceDocSummary[]> {
    const safeLimit = Math.max(1, Math.min(limit + 3, 24));
    const [sqlRes, notebookMap] = await Promise.all([
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT id, box, hpath, content, updated, ial
                   FROM blocks
                   WHERE type = 'd'
                   ORDER BY updated DESC
                   LIMIT ${safeLimit}`
        }),
        fetchNotebookNameMap()
    ]);

    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    return rows
        .filter(r => r?.id && r.id !== excludeDocId && !isVaultNotebook(notebookMap, r.box))
        .slice(0, limit)
        .map(r => mapDocSummaryRow(r, notebookMap));
}

export async function fetchWorkspaceBookmarks(): Promise<WorkspaceNamedCount[]> {
    const sqlRes = await fetchSyncPost("/api/query/sql", {
        stmt: `SELECT value AS name, COUNT(*) AS cnt
               FROM attributes
               WHERE name = 'bookmark' AND value != ''
               GROUP BY value
               ORDER BY cnt DESC, value ASC
               LIMIT 100`
    });
    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    return rows
        .filter(r => r?.name)
        .map(r => ({ name: String(r.name), count: Number(r.cnt || 0) }));
}

export async function fetchBlocksByBookmark(bookmarkName: string, limit = 24): Promise<BlockJumpItem[]> {
    const clean = bookmarkName.trim();
    if (!clean) return [];
    const escaped = clean.replace(/'/g, "''");
    const [sqlRes, notebookMap] = await Promise.all([
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT b.id, b.root_id, b.box, b.type, b.hpath, b.content, b.updated, b.ial
                   FROM attributes a
                   JOIN blocks b ON a.block_id = b.id
                   WHERE a.name = 'bookmark' AND a.value = '${escaped}'
                   ORDER BY b.updated DESC
                   LIMIT ${Math.max(1, Math.min(limit, 50))}`
        }),
        fetchNotebookNameMap()
    ]);
    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    return rows.filter(r => r?.id).map(r => mapBlockJumpRow(r, notebookMap));
}

export async function fetchWorkspaceSiYuanTags(): Promise<WorkspaceNamedCount[]> {
    const sqlRes = await fetchSyncPost("/api/query/sql", {
        stmt: `SELECT tag FROM blocks WHERE tag != '' LIMIT 2000`
    });
    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    const counts = new Map<string, number>();
    for (const row of rows) {
        const raw = String(row?.tag || "");
        const seen = new Set<string>();
        for (const match of raw.matchAll(/#([^#\s]+)#/g)) {
            const name = match[1]?.trim();
            if (!name || seen.has(name)) continue;
            seen.add(name);
            counts.set(name, (counts.get(name) || 0) + 1);
        }
    }
    return Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 120)
        .map(([name, count]) => ({ name, count }));
}

export async function fetchBlocksBySiYuanTag(tagName: string, limit = 24): Promise<BlockJumpItem[]> {
    const clean = tagName.trim().replace(/^#+|#+$/g, "");
    if (!clean) return [];
    const escaped = escapeSqlLike(clean);
    const [sqlRes, notebookMap] = await Promise.all([
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT id, root_id, box, type, hpath, content, updated, ial
                   FROM blocks
                   WHERE tag LIKE '%#${escaped}#%' ESCAPE '\\'
                   ORDER BY updated DESC
                   LIMIT ${Math.max(1, Math.min(limit, 50))}`
        }),
        fetchNotebookNameMap()
    ]);
    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    return rows.filter(r => r?.id).map(r => mapBlockJumpRow(r, notebookMap));
}

export async function fetchPendingTodos(limit = 24): Promise<BlockJumpItem[]> {
    const safeLimit = Math.max(1, Math.min(limit, 50));
    const [sqlRes, notebookMap] = await Promise.all([
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT id, root_id, box, type, hpath, content, markdown, updated, ial
                   FROM blocks
                   WHERE type = 'i' AND subtype = 't' AND markdown LIKE '%[ ]%'
                   ORDER BY updated DESC
                   LIMIT ${safeLimit * 2}`
        }),
        fetchNotebookNameMap()
    ]);

    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    return rows
        .filter(r =>
            r?.id &&
            UNFINISHED_TASK_RE.test(String(r.markdown || "")) &&
            !isVaultNotebook(notebookMap, r.box)
        )
        .slice(0, safeLimit)
        .map(r => mapBlockJumpRow(r, notebookMap));
}

function formatDateKey(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export async function fetchActivityHeatmap(days = 365): Promise<ActivityHeatmapData> {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - Math.max(30, days));
    const startPrefix = `${start.getFullYear()}${String(start.getMonth() + 1).padStart(2, "0")}${String(start.getDate()).padStart(2, "0")}000000`;

    const sqlRes = await fetchSyncPost("/api/query/sql", {
        stmt: `SELECT substr(updated, 1, 8) AS day, COUNT(*) AS cnt
               FROM blocks
               WHERE updated >= '${startPrefix}'
               GROUP BY day
               ORDER BY day ASC`
    });

    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    const countsByDate: Record<string, number> = {};
    let totalEdits = 0;
    let maxDaily = 0;

    for (const row of rows) {
        const raw = String(row?.day || "");
        const cnt = Number(row?.cnt || 0);
        if (raw.length !== 8 || cnt <= 0) continue;
        const key = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
        countsByDate[key] = cnt;
        totalEdits += cnt;
        if (cnt > maxDaily) maxDaily = cnt;
    }

    let currentStreak = 0;
    const cursor = new Date();
    cursor.setHours(0, 0, 0, 0);
    if (!countsByDate[formatDateKey(cursor)]) {
        cursor.setDate(cursor.getDate() - 1);
    }
    while (countsByDate[formatDateKey(cursor)] > 0) {
        currentStreak++;
        cursor.setDate(cursor.getDate() - 1);
    }

    return {
        countsByDate,
        totalEdits,
        activeDays: Object.keys(countsByDate).length,
        currentStreak,
        maxDaily
    };
}

export async function fetchRandomDocuments(limit = 6, excludeDocId = ""): Promise<WorkspaceDocSummary[]> {
    const safeLimit = Math.max(1, Math.min(limit, 16));
    const [sqlRes, notebookMap] = await Promise.all([
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT id, box, hpath, content, updated, ial
                   FROM blocks
                   WHERE type = 'd'
                   ORDER BY RANDOM()
                   LIMIT ${safeLimit * 2 + 4}`
        }),
        fetchNotebookNameMap()
    ]);

    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    return rows
        .filter(r => r?.id && r.id !== excludeDocId && !isVaultNotebook(notebookMap, r.box))
        .slice(0, safeLimit)
        .map(r => mapDocSummaryRow(r, notebookMap));
}

export async function fetchOnThisDayDocuments(excludeDocId = ""): Promise<OnThisDayNote[]> {
    const now = new Date();
    const curYear = now.getFullYear();
    const mmdd = `${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
    const [sqlRes, notebookMap] = await Promise.all([
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT id, box, hpath, content, created, updated, ial
                   FROM blocks
                   WHERE type = 'd'
                     AND substr(created, 5, 4) = '${mmdd}'
                     AND substr(created, 1, 4) < '${curYear}'
                   ORDER BY created DESC
                   LIMIT 20`
        }),
        fetchNotebookNameMap()
    ]);

    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    return rows
        .filter(r => r?.id && r.id !== excludeDocId && !isVaultNotebook(notebookMap, r.box))
        .map(r => {
            const base = mapDocSummaryRow(r, notebookMap);
            const createdYear = Number(String(r.created || "").slice(0, 4)) || curYear - 1;
            return {
                ...base,
                createdYear,
                yearsAgo: Math.max(1, curYear - createdYear)
            };
        });
}
