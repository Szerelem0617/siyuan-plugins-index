/**
 * home-utils.ts
 * 主页纯工具集（零业务模块依赖，避免循环引用）：
 * 日期键格式化、SQL 转义、IAL 属性解析、Vault 过滤与文档变更签名采集。
 */

import { fetchSyncPost } from "siyuan";

/** 格式化为 `YYYY-MM-DD` */
export function formatDateKey(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 格式化为 `YYYYMMDD`（思源 Daily Note `custom-dailynote-YYYYMMDD` 后缀格式） */
export function formatDayStamp(d: Date): string {
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

export function escapeSql(value: string): string {
    return value.replace(/'/g, "''");
}

export function escapeSqlLike(raw: string): string {
    return raw
        .replace(/\\/g, "\\\\")
        .replace(/'/g, "''")
        .replace(/%/g, "\\%")
        .replace(/_/g, "\\_");
}

export function isVaultNotebook(notebookMap: Map<string, string>, box: unknown): boolean {
    return String(notebookMap.get(String(box || "")) || "").startsWith("Index_AV_Vault");
}

export function extractAttrFromIAL(ial: string, key: string): string {
    if (!ial) return "";
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = ial.match(new RegExp(`(?:\\s|^|\\{:)\\s*${escapedKey}="([^"]*)"`));
    return match ? match[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").trim() : "";
}

export function parseIalTags(ial: string): string[] {
    const raw = extractAttrFromIAL(ial, "tags");
    if (!raw) return [];
    return raw.split(",").map(t => t.trim()).filter(Boolean);
}

/** 采集整篇文档（含其内部任意子块）的最新修改签名，用于判定悬浮精读关闭后是否进行了编辑 */
export async function fetchDocModStamp(docId: string): Promise<string> {
    if (!docId) return "";
    const safeId = escapeSql(docId);
    const res = await fetchSyncPost("/api/query/sql", {
        stmt: `SELECT MAX(updated) AS max_u, COUNT(*) AS cnt,
                      (SELECT ial FROM blocks WHERE id = '${safeId}' LIMIT 1) AS doc_ial
               FROM blocks
               WHERE root_id = '${safeId}'`
    });
    const row = Array.isArray(res?.data) ? res.data[0] : null;
    if (!row) return "";
    return `${row.max_u || ""}|${row.cnt || 0}|${row.doc_ial || ""}`;
}
