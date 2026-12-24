/**
 * root-data-source.ts
 *
 * #root / #root.* 聚合看板的数据查询适配层（与 UI 彻底解耦，便于未来平滑迁移到思源 4.0 原生 Type）。
 */

import { fetchSyncPost, openTab, type App } from "siyuan";
import { parseSupertags } from "../unified-attributes/core/supertag-diff";

export const ROOT_SUPERTAG_NAME = "root";

export interface RootDocItem {
    id: string;
    title: string;
    box: string;
    notebookName: string;
    path: string;
    hpath: string;
    /** 命中 #root 或 #root.* 的完整标签列表 */
    rootTags: string[];
    /** 主展示用标签（优先取更具体的 subtag，如 root.教研；否则为 root） */
    primaryTag: string;
    /** Subtag 后缀（如 "教研"；纯 #root 时为空字符串） */
    subtag: string;
    iconText: string;
    iconIsImage: boolean;
    status: string;
    domain: string;
    desc: string;
    updated: string;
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

function decodeDocIcon(rawIcon: string): { text: string; isImage: boolean } {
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

        const id = String(row.id || "");
        const box = String(row.box || "");
        const path = String(row.path || "");
        const hpath = String(row.hpath || "");
        const ial = String(row.ial || "");

        const specificTag = rootTags.find(t => t.toLowerCase() !== ROOT_SUPERTAG_NAME);
        const primaryTag = specificTag || rootTags[0];
        const subtag = extractSubtagSuffix(primaryTag);
        const iconDecoded = decodeDocIcon(extractAttrFromIAL(ial, "icon"));

        items.push({
            id,
            title: String(row.content || "").trim() || "未命名文档",
            box,
            notebookName: notebookMap.get(box) || box,
            path,
            hpath,
            rootTags,
            primaryTag,
            subtag,
            iconText: iconDecoded.text,
            iconIsImage: iconDecoded.isImage,
            status: extractAttrFromIAL(ial, "custom-tag--root--status"),
            domain: extractAttrFromIAL(ial, "custom-tag--root--domain"),
            desc: extractAttrFromIAL(ial, "custom-tag--root--desc"),
            updated: String(row.updated || ""),
            created: String(row.created || "")
        });
    }

    return items;
}

export function formatSiYuanTimestamp(ts: string): string {
    if (!ts || ts.length < 12) return "";
    return `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)} ${ts.slice(8, 10)}:${ts.slice(10, 12)}`;
}

export function openRootDocument(app: App, docId: string): void {
    if (!docId) return;
    openTab({
        app,
        doc: { id: docId }
    });
}
