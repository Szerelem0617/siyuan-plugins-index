/**
 * home-queries.ts
 * 主页只读数据查询层：#root 核心空间、文档搜索、最近编辑、书签/标签/未完成待办、热力图与知识偶遇。
 */

import { fetchSyncPost } from "siyuan";
import { parseSupertags } from "../unified-attributes/core/supertag-diff";
import { ht } from "./home-ui";

export const ROOT_SUPERTAG_NAME = "root";
const UNFINISHED_TASK_RE = /^\s*(?:[-*+]|\d+\.)\s+\[ \]/;
const CHECKED_TASK_RE = /^\s*(?:[-*+]|\d+\.)\s+\[[xX]\]/;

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

export interface TodayTodoItem extends BlockJumpItem {
    checked: boolean;
    created: string;
}

export interface TodayTodosData {
    dailyNoteIds: string[];
    dailyNoteTasks: TodayTodoItem[];
    createdTodayTasks: TodayTodoItem[];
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

const NOTEBOOK_CACHE_TTL_MS = 30_000;
let cachedRawNotebooks: any[] | null = null;
let cachedRawNotebooksAt = 0;

async function fetchRawNotebooks(): Promise<any[]> {
    const now = Date.now();
    if (cachedRawNotebooks && now - cachedRawNotebooksAt < NOTEBOOK_CACHE_TTL_MS) {
        return cachedRawNotebooks;
    }
    const res = await fetchSyncPost("/api/notebook/lsNotebooks", {});
    const list: any[] = Array.isArray(res?.data?.notebooks) ? res.data.notebooks : [];
    cachedRawNotebooks = list;
    cachedRawNotebooksAt = now;
    return list;
}

async function fetchNotebookNameMap(): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const notebooks = await fetchRawNotebooks();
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
    const type = String(row.type || "d");
    const iconDecoded = decodeDocIcon(extractAttrFromIAL(String(row.ial || ""), "icon"));
    // 列表项等容器块优先取 fcontent（自身首段文本），避免把嵌套子任务/子段落拼成一长串
    const primaryText = type === "i" && row.fcontent ? row.fcontent : row.content;
    const rawContent = String(primaryText || "").replace(/\s+/g, " ").trim();
    const fallbackName = String(row.hpath || "").split("/").filter(Boolean).pop() || ht("未命名块", "Untitled Block");
    return {
        id,
        rootId,
        type,
        title: rawContent || fallbackName,
        notebookName: notebookMap.get(box) || box,
        hpath: String(row.hpath || ""),
        iconText: iconDecoded.text,
        iconIsImage: iconDecoded.isImage,
        updated: String(row.updated || "")
    };
}

export function parseSiYuanTimestamp(ts: string): number {
    if (!ts || ts.length < 14) return NaN;
    return new Date(
        Number(ts.slice(0, 4)),
        Number(ts.slice(4, 6)) - 1,
        Number(ts.slice(6, 8)),
        Number(ts.slice(8, 10)),
        Number(ts.slice(10, 12)),
        Number(ts.slice(12, 14))
    ).getTime();
}

export function formatRelativeSiYuanTime(ts: string): string {
    const parsed = parseSiYuanTimestamp(ts);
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
    const notebooks = await fetchRawNotebooks();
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

/** 按 Supertag（含 #tag.* / #tag/* 子标签）聚合全库实体文档与块 */
export async function fetchSupertagBlocks(tagName: string, limit = 24): Promise<BlockJumpItem[]> {
    const clean = tagName.replace(/^#+/, "").trim().toLowerCase();
    if (!clean) return [];
    const safeLimit = Math.max(4, Math.min(limit, 48));
    const [sqlRes, notebookMap] = await Promise.all([
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT b.id, b.root_id, b.box, b.type, b.hpath, b.fcontent, b.content, b.updated, b.ial, a.value AS supertags_raw
                   FROM attributes a
                   JOIN blocks b ON a.block_id = b.id
                   WHERE a.name = 'custom-supertags'
                   ORDER BY b.updated DESC
                   LIMIT 500`
        }),
        fetchNotebookNameMap()
    ]);

    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    const out: BlockJumpItem[] = [];
    for (const row of rows) {
        if (!row?.id || isVaultNotebook(notebookMap, row.box)) continue;
        const tags = parseSupertags(row.supertags_raw);
        const matched = tags.some((t) => {
            const l = t.toLowerCase();
            return l === clean || l.startsWith(`${clean}.`) || l.startsWith(`${clean}/`);
        });
        if (!matched) continue;
        const item = mapBlockJumpRow(row, notebookMap);
        const ial = String(row.ial || "");
        const statusVal =
            extractAttrFromIAL(ial, `custom-tag--${clean}--status`) ||
            extractAttrFromIAL(ial, `custom-tag--${clean}--maturity`) ||
            extractAttrFromIAL(ial, `custom-tag--${clean}--domain`);
        if (statusVal) {
            item.hpath = `${statusVal} · ${item.hpath}`;
        }
        out.push(item);
        if (out.length >= safeLimit) break;
    }
    return out;
}

export async function fetchPendingTodos(limit = 24): Promise<BlockJumpItem[]> {
    const safeLimit = Math.max(1, Math.min(limit, 50));
    const [sqlRes, notebookMap] = await Promise.all([
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT id, root_id, box, type, hpath, fcontent, content, markdown, updated, ial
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

function parseTodayTaskRows(
    rows: any[],
    notebookMap: Map<string, string>,
    limit: number,
    excludeRootIds?: Set<string>
): TodayTodoItem[] {
    const items: TodayTodoItem[] = [];
    for (const row of rows) {
        if (!row?.id || isVaultNotebook(notebookMap, row.box)) continue;
        const rootId = String(row.root_id || row.id);
        if (excludeRootIds?.has(rootId)) continue;
        const md = String(row.markdown || "");
        const unchecked = UNFINISHED_TASK_RE.test(md);
        const checked = !unchecked && CHECKED_TASK_RE.test(md);
        if (!unchecked && !checked) continue;
        items.push({
            ...mapBlockJumpRow(row, notebookMap),
            checked,
            created: String(row.created || "")
        });
    }
    // 未完成置顶、已完成顺延在下，保持各自内部自然顺序
    items.sort((a, b) => Number(a.checked) - Number(b.checked));
    return items.slice(0, limit);
}

/**
 * 聚合「今日任务」：严格分开返回
 * 1) 今日 Daily Note 内的全部任务（按文档内创建顺序，未完成在前）；
 * 2) 今日新建于其他文档的任务（自动排除今日日记 root_id，零重复）。
 */
export async function fetchTodayTodos(limit = 40): Promise<TodayTodosData> {
    const safeLimit = Math.max(1, Math.min(limit, 80));
    const now = new Date();
    const todayStamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;

    const [dailyAttrRes, createdSqlRes, notebookMap] = await Promise.all([
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT DISTINCT root_id, box
                   FROM attributes
                   WHERE name = 'custom-dailynote-${todayStamp}'
                     AND value = '${todayStamp}'
                     AND block_id = root_id`
        }),
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT id, root_id, box, type, hpath, fcontent, content, markdown, created, updated, ial
                   FROM blocks
                   WHERE type = 'i' AND subtype = 't'
                     AND created >= '${todayStamp}000000'
                     AND created <= '${todayStamp}235959'
                   ORDER BY created DESC
                   LIMIT ${safeLimit * 2}`
        }),
        fetchNotebookNameMap()
    ]);

    const dailyAttrRows: any[] = Array.isArray(dailyAttrRes?.data) ? dailyAttrRes.data : [];
    const dailyNoteIds = dailyAttrRows
        .filter(r => r?.root_id && !isVaultNotebook(notebookMap, r.box))
        .map(r => String(r.root_id));
    const dailyNoteIdSet = new Set(dailyNoteIds);

    let dailyNoteTasks: TodayTodoItem[] = [];
    if (dailyNoteIds.length > 0) {
        const idListSql = dailyNoteIds.map(id => `'${id.replace(/'/g, "''")}'`).join(", ");
        const dailyTaskRes = await fetchSyncPost("/api/query/sql", {
            stmt: `SELECT id, root_id, box, type, hpath, fcontent, content, markdown, created, updated, ial
                   FROM blocks
                   WHERE type = 'i' AND subtype = 't'
                     AND root_id IN (${idListSql})
                   ORDER BY created ASC
                   LIMIT ${safeLimit * 2}`
        });
        const dailyRows: any[] = Array.isArray(dailyTaskRes?.data) ? dailyTaskRes.data : [];
        dailyNoteTasks = parseTodayTaskRows(dailyRows, notebookMap, safeLimit);
    }

    const createdRows: any[] = Array.isArray(createdSqlRes?.data) ? createdSqlRes.data : [];
    const createdTodayTasks = parseTodayTaskRows(createdRows, notebookMap, safeLimit, dailyNoteIdSet);

    return { dailyNoteIds, dailyNoteTasks, createdTodayTasks };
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
