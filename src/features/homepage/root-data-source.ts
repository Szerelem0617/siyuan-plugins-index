/**
 * root-data-source.ts
 *
 * IndexOS 主页统一数据适配层：
 * - #root / #root.* 根空间查询（未来平滑迁移思源 4.0 原生 Type 的唯一隔离点）
 * - 工作区文档搜索（用于首页全局搜索与快捷方式文档选择器）
 * - 最近编辑文档查询（用于首页底部双页签组件）
 * - 思源内部文档 / 外部 URL 统一打开与解析工具
 */

import { fetchSyncPost, openTab, type App } from "siyuan";
import { parseSupertags } from "../unified-attributes/core/supertag-diff";

export const ROOT_SUPERTAG_NAME = "root";
const SIYUAN_ID_RE = /^\d{14}-[0-9a-z]{7}$/;
const SIYUAN_URL_ID_RE = /^siyuan:\/\/blocks\/(\d{14}-[0-9a-z]{7})/i;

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
    /** 命中 #root 或 #root.* 的完整标签列表 */
    rootTags: string[];
    /** 主展示用标签（优先取更具体的 subtag，如 root.教研；否则为 root） */
    primaryTag: string;
    /** Subtag 后缀（如 "教研"；纯 #root 时为空字符串） */
    subtag: string;
    status: string;
    domain: string;
    desc: string;
    created: string;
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
    const data = res?.data as { notebooks?: any[] } | undefined;
    const notebooks: any[] = Array.isArray(data?.notebooks) ? data.notebooks : [];
    for (const nb of notebooks) {
        if (nb?.id) {
            map.set(String(nb.id), String(nb.name || nb.id));
        }
    }
    return map;
}

function mapDocSummaryRow(row: any, notebookMap: Map<string, string>): WorkspaceDocSummary {
    const id = String(row.id || "");
    const box = String(row.box || "");
    const ial = String(row.ial || "");
    const iconDecoded = decodeDocIcon(extractAttrFromIAL(ial, "icon"));
    return {
        id,
        title: String(row.content || "").trim() || "未命名文档",
        box,
        notebookName: notebookMap.get(box) || box,
        hpath: String(row.hpath || ""),
        iconText: iconDecoded.text,
        iconIsImage: iconDecoded.isImage,
        updated: String(row.updated || "")
    };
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
        const allTags = parseSupertags(row.supertags_raw);
        const rootTags = allTags.filter(isRootFamilyTag);
        if (rootTags.length === 0) continue;

        const base = mapDocSummaryRow(row, notebookMap);
        const ial = String(row.ial || "");
        const specificTag = rootTags.find(t => t.toLowerCase() !== ROOT_SUPERTAG_NAME);
        const primaryTag = specificTag || rootTags[0];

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

export async function searchWorkspaceDocuments(query: string, limit = 10): Promise<WorkspaceDocSummary[]> {
    const trimmed = query.trim();
    const safeLimit = Math.max(1, Math.min(limit, 30));
    const escaped = trimmed.replace(/'/g, "''");
    const whereClause = trimmed
        ? `type = 'd' AND (content LIKE '%${escaped}%' OR hpath LIKE '%${escaped}%')`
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
        .filter(r => r?.id && !String(notebookMap.get(String(r.box || "")) || "").startsWith("IndexOS_AV_Vault"))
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
        .filter(r => r?.id && r.id !== excludeDocId && !String(notebookMap.get(String(r.box || "")) || "").startsWith("IndexOS_AV_Vault"))
        .slice(0, limit)
        .map(r => mapDocSummaryRow(r, notebookMap));
}

export function formatSiYuanTimestamp(ts: string): string {
    if (!ts || ts.length < 12) return "";
    return `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)} ${ts.slice(8, 10)}:${ts.slice(10, 12)}`;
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
    if (diffMin < 1) return "刚刚";
    if (diffMin < 60) return `${diffMin} 分钟前`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour} 小时前`;
    const diffDay = Math.floor(diffHour / 24);
    if (diffDay === 1) return "昨天";
    if (diffDay < 7) return `${diffDay} 天前`;
    return `${ts.slice(4, 6)}-${ts.slice(6, 8)}`;
}

export function parseSiYuanBlockId(rawTarget: string): string | null {
    const trimmed = String(rawTarget || "").trim();
    if (!trimmed) return null;
    if (SIYUAN_ID_RE.test(trimmed)) return trimmed;
    const match = trimmed.match(SIYUAN_URL_ID_RE);
    return match ? match[1] : null;
}

export function normalizeExternalUrl(rawUrl: string): string {
    const trimmed = String(rawUrl || "").trim();
    if (!trimmed) return "";
    if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) return trimmed;
    return `https://${trimmed}`;
}

export function extractDisplayHost(rawUrl: string): string {
    try {
        const u = new URL(normalizeExternalUrl(rawUrl));
        return u.hostname.replace(/^www\./i, "");
    } catch {
        return rawUrl.trim();
    }
}

export function openRootDocument(app: App, docId: string): void {
    if (!docId) return;
    openTab({
        app,
        doc: { id: docId }
    });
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

function mapBlockJumpRow(row: any, notebookMap: Map<string, string>): BlockJumpItem {
    const id = String(row.id || "");
    const rootId = String(row.root_id || id);
    const type = String(row.type || "d");
    const box = String(row.box || "");
    const ial = String(row.ial || "");
    const iconDecoded = decodeDocIcon(extractAttrFromIAL(ial, "icon"));
    const rawContent = String(row.content || "").replace(/\s+/g, " ").trim();
    const fallbackName = String(row.hpath || "").split("/").filter(Boolean).pop() || "未命名块";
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
        stmt: `SELECT tag FROM blocks WHERE tag != '' LIMIT 3000`
    });
    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    const countMap = new Map<string, number>();
    const tagRe = /#([^#\s]+)#/g;
    for (const row of rows) {
        const raw = String(row?.tag || "");
        let m: RegExpExecArray | null;
        while ((m = tagRe.exec(raw)) !== null) {
            const name = m[1].trim();
            if (name) countMap.set(name, (countMap.get(name) || 0) + 1);
        }
    }
    return Array.from(countMap.entries())
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([name, count]) => ({ name, count }));
}

export async function fetchBlocksBySiYuanTag(tagName: string, limit = 24): Promise<BlockJumpItem[]> {
    const clean = tagName.trim().replace(/^#+|#+$/g, "");
    if (!clean) return [];
    const escaped = clean.replace(/'/g, "''");
    const [sqlRes, notebookMap] = await Promise.all([
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT id, root_id, box, type, hpath, content, updated, ial
                   FROM blocks
                   WHERE tag LIKE '%#${escaped}#%'
                   ORDER BY updated DESC
                   LIMIT ${Math.max(1, Math.min(limit, 50))}`
        }),
        fetchNotebookNameMap()
    ]);
    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    return rows.filter(r => r?.id).map(r => mapBlockJumpRow(r, notebookMap));
}

export function openJumpBlock(app: App, item: { id: string; rootId?: string; type?: string }): void {
    if (!item?.id) return;
    const isDoc = item.type === "d" || !item.rootId || item.id === item.rootId;
    openTab({
        app,
        doc: isDoc ? { id: item.id } : { id: item.id, zoomIn: false }
    });
}

export interface WorkspaceNotebook {
    id: string;
    name: string;
    closed: boolean;
}

export async function fetchOpenNotebooks(): Promise<WorkspaceNotebook[]> {
    const res = await fetchSyncPost("/api/notebook/lsNotebooks", {});
    const data = res?.data as { notebooks?: any[] } | undefined;
    const notebooks: any[] = Array.isArray(data?.notebooks) ? data.notebooks : [];
    return notebooks
        .filter(nb => nb?.id && !nb.closed && !String(nb.name || "").startsWith("IndexOS_AV_Vault"))
        .map(nb => ({ id: String(nb.id), name: String(nb.name || nb.id), closed: Boolean(nb.closed) }));
}

/**
 * 将闪念文本追加到指定笔记本（未指定则取首个已打开笔记本）的今日日记末尾。
 */
export async function appendToTodayDailyNote(
    text: string,
    notebookId?: string
): Promise<{ ok: boolean; docId?: string; notebookName?: string; error?: string }> {
    const clean = text.trim();
    if (!clean) return { ok: false, error: "内容为空" };

    const notebooks = await fetchOpenNotebooks();
    if (notebooks.length === 0) {
        return { ok: false, error: "当前没有已打开的笔记本" };
    }
    const targetNb = (notebookId && notebooks.find(n => n.id === notebookId)) || notebooks[0];

    const dailyRes = await fetchSyncPost("/api/filetree/createDailyNote", {
        notebook: targetNb.id
    });
    const dailyDocId = dailyRes?.data?.id;
    if (dailyRes?.code !== 0 || !dailyDocId) {
        return { ok: false, error: dailyRes?.msg || "创建/获取今日日记失败" };
    }

    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const lineMd = `- ${hhmm} ${clean}`;

    const appendRes = await fetchSyncPost("/api/block/appendBlock", {
        dataType: "markdown",
        data: lineMd,
        parentID: dailyDocId
    });
    if (appendRes?.code !== 0) {
        return { ok: false, error: appendRes?.msg || "写入今日日记失败" };
    }
    return { ok: true, docId: dailyDocId, notebookName: targetNb.name };
}

const UNFINISHED_TASK_RE = /^\s*(?:[-*+]|\d+\.)\s+\[ \]/;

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
            !String(notebookMap.get(String(r.box || "")) || "").startsWith("IndexOS_AV_Vault")
        )
        .slice(0, safeLimit)
        .map(r => mapBlockJumpRow(r, notebookMap));
}

export async function completeTodoBlock(blockId: string): Promise<boolean> {
    if (!blockId) return false;
    const kramRes = await fetchSyncPost("/api/block/getBlockKramdown", { id: blockId });
    const kramdown = String(kramRes?.data?.kramdown || "");
    if (!kramdown || !kramdown.includes("[ ]")) return false;

    const updated = kramdown.replace("[ ]", "[x]");
    const res = await fetchSyncPost("/api/block/updateBlock", {
        dataType: "markdown",
        data: updated,
        id: blockId
    });
    return res?.code === 0;
}

export interface HeatmapDayStat {
    dateKey: string; // YYYY-MM-DD
    count: number;
}

export interface ActivityHeatmapData {
    countsByDate: Record<string, number>;
    totalEdits: number;
    activeDays: number;
    currentStreak: number;
    maxDaily: number;
}

function formatDateKey(d: Date): string {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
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

    const activeDays = Object.keys(countsByDate).length;

    // 计算当前连续活跃天数（若今日尚无记录，允许从昨日起算）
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

    return { countsByDate, totalEdits, activeDays, currentStreak, maxDaily };
}

/**
 * 打开思源右侧原生 Agent 面板并将文本填入输入框（基于 SiYuan 3.9+ dock.toggleModel("agentChat", true) 与 composer.setData）
 */
export async function openSiYuanAgentWithPrompt(promptText: string): Promise<boolean> {
    const layout = (window as any).siyuan?.layout;
    const docks = [layout?.rightDock, layout?.leftDock, layout?.bottomDock].filter(Boolean);
    const targetDock = docks.find((d: any) =>
        d?.data?.agentChat !== undefined ||
        Boolean(d?.element?.querySelector?.('.dock__item[data-type="agentChat"]'))
    );
    if (!targetDock) return false;

    const activeItem = document.querySelector('.dock__item[data-type="agentChat"].dock__item--active');
    if (!targetDock.data?.agentChat || !activeItem) {
        targetDock.toggleModel("agentChat", true);
    } else if (typeof targetDock.isFloating === "function" && targetDock.isFloating()) {
        targetDock.showDock?.();
    }

    const trimmed = String(promptText || "").trim();
    for (let i = 0; i < 6; i++) {
        const chat = targetDock.data?.agentChat;
        const composer = chat?.composer;
        if (composer && typeof composer.setData === "function") {
            if (trimmed) {
                composer.setData({ text: trimmed, blockHTML: "", references: [] });
            }
            composer.focus?.(true);
            return true;
        }
        await new Promise(r => setTimeout(r, 60));
    }
    return Boolean(targetDock.data?.agentChat);
}

export function openShortcutTarget(
    app: App,
    kind: "doc" | "url",
    target: string,
    options?: { openInTab?: boolean; title?: string; splitRight?: boolean; openInTabFn?: (url: string, title?: string, splitRight?: boolean) => boolean }
): void {
    const clean = String(target || "").trim();
    if (!clean) return;
    const blockId = kind === "doc" ? (parseSiYuanBlockId(clean) || clean) : parseSiYuanBlockId(clean);
    if (blockId) {
        openRootDocument(app, blockId);
        return;
    }
    const url = normalizeExternalUrl(clean);
    if (!url) return;
    if (options?.openInTab && options.openInTabFn?.(url, options.title, options.splitRight)) {
        return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
}

export interface OnThisDayNote extends WorkspaceDocSummary {
    createdYear: number;
    yearsAgo: number;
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
        .filter(r => r?.id && r.id !== excludeDocId && !String(notebookMap.get(String(r.box || "")) || "").startsWith("IndexOS_AV_Vault"))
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
        .filter(r => r?.id && r.id !== excludeDocId && !String(notebookMap.get(String(r.box || "")) || "").startsWith("IndexOS_AV_Vault"))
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

export interface WorkspaceTemplateItem {
    path: string;
    name: string;
}

export async function fetchWorkspaceTemplates(): Promise<WorkspaceTemplateItem[]> {
    const res = await fetchSyncPost("/api/search/searchTemplate", { k: "" });
    const list: any[] = Array.isArray(res?.data?.templates) ? res.data.templates : [];
    return list
        .filter(t => t?.path)
        .map(t => ({
            path: String(t.path),
            name: String(t.content || t.path).replace(/\.md$/i, "")
        }));
}

export async function openTodayDailyNote(
    app: App,
    notebookId?: string
): Promise<{ ok: boolean; notebookName?: string; error?: string }> {
    const notebooks = await fetchOpenNotebooks();
    if (notebooks.length === 0) return { ok: false, error: "当前没有已打开的笔记本" };
    const targetNb = (notebookId && notebooks.find(n => n.id === notebookId)) || notebooks[0];
    const res = await fetchSyncPost("/api/filetree/createDailyNote", { notebook: targetNb.id });
    const docId = res?.data?.id;
    if (res?.code !== 0 || !docId) {
        return { ok: false, error: res?.msg || "打开今日日记失败" };
    }
    openRootDocument(app, docId);
    return { ok: true, notebookName: targetNb.name };
}

export async function createDocWithOptionalTemplate(
    app: App,
    notebookId: string,
    rawTitle: string,
    templatePath?: string
): Promise<{ ok: boolean; docId?: string; error?: string }> {
    const notebooks = await fetchOpenNotebooks();
    if (notebooks.length === 0) return { ok: false, error: "当前没有已打开的笔记本" };
    const targetNb = (notebookId && notebooks.find(n => n.id === notebookId)) || notebooks[0];

    const now = new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const title = (rawTitle.trim() || `新文档 ${dateStr}`).replace(/\{\{\s*date\s*\}\}/gi, dateStr);
    const hpath = title.startsWith("/") ? title : `/${title}`;

    const createRes = await fetchSyncPost("/api/filetree/createDocWithMd", {
        notebook: targetNb.id,
        path: hpath,
        markdown: ""
    });
    const docId = typeof createRes?.data === "string" ? createRes.data : createRes?.data?.id;
    if (createRes?.code !== 0 || !docId) {
        return { ok: false, error: createRes?.msg || "创建文档失败" };
    }

    if (templatePath) {
        const renderRes = await fetchSyncPost("/api/template/render", {
            id: docId,
            path: templatePath
        });
        const rendered = renderRes?.data?.content;
        if (renderRes?.code === 0 && typeof rendered === "string" && rendered.trim()) {
            await fetchSyncPost("/api/block/prependBlock", {
                dataType: "dom",
                data: rendered,
                parentID: docId
            });
        }
    }

    openRootDocument(app, docId);
    return { ok: true, docId };
}

/**
 * 查询指定笔记本某年某月已存在的日记文档（基于思源原生 custom-dailynote-YYYYMMDD 属性，零启发式）
 * 返回 Map<YYYY-MM-DD, docId>
 */
export async function fetchMonthlyDailyNotes(
    notebookId: string,
    year: number,
    month: number // 1-12
): Promise<Record<string, string>> {
    if (!notebookId) return {};
    const escapedBox = notebookId.replace(/'/g, "''");
    const prefix = `custom-dailynote-${year}${String(month).padStart(2, "0")}`;
    const sqlRes = await fetchSyncPost("/api/query/sql", {
        stmt: `SELECT block_id, name
               FROM attributes
               WHERE box = '${escapedBox}'
                 AND name LIKE '${prefix}%'
                 AND block_id = root_id`
    });
    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    const map: Record<string, string> = {};
    for (const r of rows) {
        const name = String(r?.name || "");
        const blockId = String(r?.block_id || "");
        const digits = name.slice("custom-dailynote-".length);
        if (digits.length === 8 && blockId) {
            const key = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
            if (!map[key]) map[key] = blockId;
        }
    }
    return map;
}

export async function openOrCreateDailyNoteByDate(
    app: App,
    notebookId: string,
    dateStr: string // YYYY-MM-DD
): Promise<{ ok: boolean; docId?: string; error?: string }> {
    const res = await fetchSyncPost("/api/filetree/createDailyNote", {
        notebook: notebookId,
        date: dateStr
    });
    const docId = res?.data?.id;
    if (res?.code !== 0 || !docId) {
        return { ok: false, error: res?.msg || "打开/创建日记失败" };
    }
    openRootDocument(app, docId);
    return { ok: true, docId };
}
