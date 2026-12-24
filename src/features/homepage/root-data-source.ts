/**
 * root-data-source.ts
 *
 * IndexOS 主页统一数据适配层：
 * - #root / #root.* 根空间查询（未来平滑迁移思源 4.0 原生 Type 的唯一隔离点）
 * - 工作区文档搜索（用于首页全局搜索与快捷方式文档选择器）
 * - 最近编辑文档 & 思源原生书签文档查询（用于活跃焦点组件）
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
    bookmark?: string;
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
    const bookmark = extractAttrFromIAL(ial, "bookmark");
    return {
        id,
        title: String(row.content || "").trim() || "未命名文档",
        box,
        notebookName: notebookMap.get(box) || box,
        hpath: String(row.hpath || ""),
        iconText: iconDecoded.text,
        iconIsImage: iconDecoded.isImage,
        updated: String(row.updated || ""),
        ...(bookmark ? { bookmark } : {})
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

export async function fetchBookmarkedDocuments(limit = 12): Promise<WorkspaceDocSummary[]> {
    const safeLimit = Math.max(1, Math.min(limit, 30));
    const [sqlRes, notebookMap] = await Promise.all([
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT id, box, hpath, content, updated, ial
                   FROM blocks
                   WHERE type = 'd' AND ial LIKE '%bookmark="%'
                   ORDER BY updated DESC
                   LIMIT ${safeLimit}`
        }),
        fetchNotebookNameMap()
    ]);

    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    return rows
        .filter(r => r?.id && extractAttrFromIAL(String(r.ial || ""), "bookmark"))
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

export function openShortcutTarget(app: App, kind: "doc" | "url", target: string): void {
    const clean = String(target || "").trim();
    if (!clean) return;
    const blockId = kind === "doc" ? (parseSiYuanBlockId(clean) || clean) : parseSiYuanBlockId(clean);
    if (blockId) {
        openRootDocument(app, blockId);
        return;
    }
    const url = normalizeExternalUrl(clean);
    if (url) {
        window.open(url, "_blank", "noopener,noreferrer");
    }
}
