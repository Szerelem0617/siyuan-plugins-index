/**
 * project-progress.ts
 *
 * 宿主受管条目存储与聚合查询服务（基于固定通用字段 custom-index-badgeitems）：
 * 1. 宿主块/文档自身维护 custom-index-badgeitems（JSON ID 数组），不侵入被管块 Schema；
 * 2. 内置按 hostId 串行化写入队列，避免连续回车新建块时并发覆盖；
 * 3. 查询时使用主键 IN (...) 点查 + 活跃 DOM 即时覆盖，并自动清理已物理删除的死 ID。
 */

import { post } from "../../../shared/api-client/request";
import { withTransactionBatcher, type TransactionBatcher } from "../../command/dispatcher/tx-batcher";
import { parseSupertags } from "./supertag-diff";

export const MANAGED_ITEMS_ATTR = "custom-index-badgeitems";

export interface ScopedItemCollectOptions {
    targetTag?: string;
    statusAttr: string;
    extraAttrs?: string[];
}

export interface ScopedTagItem {
    id: string;
    title: string;
    status: string;
    isDone: boolean;
    attrs: Record<string, string>;
}

let refreshTimer: any = null;
const hostWriteQueue = new Map<string, Promise<void>>();

function escapeSqlStr(str: string): string {
    return str.replace(/'/g, "''");
}

function matchesTargetTag(tags: string[], targetTag: string): boolean {
    const cleanTarget = targetTag.replace(/^#+/, "").trim().toLowerCase();
    if (!cleanTarget) return true;
    return tags.some(raw => {
        const clean = raw.replace(/^#+/, "").trim().toLowerCase();
        return clean === cleanTarget || clean.startsWith(`${cleanTarget}.`) || clean.startsWith(`${cleanTarget}/`);
    });
}

function isStatusDone(status: string): boolean {
    return (status || "").trim().toLowerCase() === "true";
}

function extractDomTextSnippet(el: HTMLElement): string {
    const clone = el.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".protyle-attr").forEach(n => n.remove());
    return (clone.textContent || "").replace(/\s+/g, " ").trim() || "(无标题)";
}

/**
 * 从字符串中提取块 ID（兼容纯 ID、((id "title")) 块引用或 siyuan://blocks/id）
 */
export function extractBlockIdToken(raw: string): string {
    const trimmed = (raw || "").trim();
    if (!trimmed) return "";
    const match = trimmed.match(/\d{14}-[a-z0-9]{7}/i);
    return match ? match[0] : "";
}

export function parseManagedItemIds(raw: string | null | undefined): string[] {
    const text = (raw || "").trim();
    if (!text) return [];
    let list: string[] = [];
    if (text.startsWith("[")) {
        try {
            const parsed = JSON.parse(text);
            if (Array.isArray(parsed)) {
                list = parsed.map(v => String(v || "").trim());
            }
        } catch {
            list = [];
        }
    } else {
        list = text.split(/[,，\s]+/).map(s => extractBlockIdToken(s) || s.trim());
    }
    return Array.from(new Set(list.filter(Boolean)));
}

function findHostElement(hostId: string): HTMLElement | null {
    if (typeof document === "undefined") return null;
    return document.querySelector(`.protyle:not(.fn__none) [data-node-id="${hostId}"]`) as HTMLElement | null
        || document.querySelector(`[data-node-id="${hostId}"]`) as HTMLElement | null;
}

async function readManagedIdsRaw(hostId: string, hostEl?: HTMLElement | null): Promise<string[]> {
    const el = hostEl || findHostElement(hostId);
    const domAttr = el?.getAttribute(MANAGED_ITEMS_ATTR);
    if (domAttr) {
        return parseManagedItemIds(domAttr);
    }
    try {
        const res = await post("/api/attr/getBlockAttrs", { id: hostId });
        const attrs = res?.data || res || {};
        return parseManagedItemIds(attrs[MANAGED_ITEMS_ATTR]);
    } catch {
        return [];
    }
}

async function writeManagedIds(
    hostId: string,
    ids: string[],
    context?: { txBatcher?: TransactionBatcher } | null
): Promise<void> {
    const unique = Array.from(new Set(ids.filter(id => id && id !== hostId)));
    const nextVal = unique.length > 0 ? JSON.stringify(unique) : "";

    const el = findHostElement(hostId);
    if (el) {
        if (nextVal) el.setAttribute(MANAGED_ITEMS_ATTR, nextVal);
        else el.removeAttribute(MANAGED_ITEMS_ATTR);
    }

    await withTransactionBatcher(context, async (batcher) => {
        batcher.addSetAttrs(hostId, { [MANAGED_ITEMS_ATTR]: nextVal });
    });
}

function enqueueHostWrite(hostId: string, task: () => Promise<void>): Promise<void> {
    const prev = hostWriteQueue.get(hostId) || Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    hostWriteQueue.set(hostId, next);
    void next.finally(() => {
        if (hostWriteQueue.get(hostId) === next) {
            hostWriteQueue.delete(hostId);
        }
    });
    return next;
}

/**
 * 将一个或多个块 ID 纳管进宿主块的 custom-index-items 列表
 */
export async function addManagedItems(
    hostId: string,
    rawItemInputs: string[],
    context?: { txBatcher?: TransactionBatcher } | null
): Promise<void> {
    if (!hostId) return;
    const itemIds = rawItemInputs
        .map(r => extractBlockIdToken(r) || r.trim())
        .filter(id => id && id !== hostId);
    if (itemIds.length === 0) return;

    await enqueueHostWrite(hostId, async () => {
        const current = await readManagedIdsRaw(hostId);
        const merged = Array.from(new Set([...current, ...itemIds]));
        if (merged.length !== current.length) {
            await writeManagedIds(hostId, merged, context);
            scheduleRefreshVisibleProjectPills();
        }
    });
}

/**
 * 将指定块 ID 从宿主块的 custom-index-items 列表中移出（不删除原块）
 */
export async function removeManagedItem(hostId: string, itemId: string): Promise<void> {
    if (!hostId || !itemId) return;
    await enqueueHostWrite(hostId, async () => {
        const current = await readManagedIdsRaw(hostId);
        const filtered = current.filter(id => id !== itemId);
        if (filtered.length !== current.length) {
            await writeManagedIds(hostId, filtered);
            scheduleRefreshVisibleProjectPills();
        }
    });
}

/**
 * 收集宿主块 custom-index-items 中纳管的所有条目（主键点查 + DOM 实时覆盖 + 死 ID 自愈）
 */
export async function collectScopedTagItems(
    hostId: string,
    hostEl: HTMLElement | null | undefined,
    options: ScopedItemCollectOptions
): Promise<ScopedTagItem[]> {
    const targetTag = (options.targetTag || "").replace(/^#+/, "").trim().toLowerCase();
    const statusAttr = (options.statusAttr || "").trim();
    if (!hostId) return [];

    const managedIds = await readManagedIdsRaw(hostId, hostEl);
    if (managedIds.length === 0) return [];

    const itemsById = new Map<string, ScopedTagItem>();
    const existingIds = new Set<string>();
    const inClause = managedIds.map(id => `'${escapeSqlStr(id)}'`).join(", ");

    try {
        const statusSelect = statusAttr
            ? `COALESCE(MAX(CASE WHEN a.name = '${escapeSqlStr(statusAttr)}' THEN a.value END), '') AS status_val`
            : `'' AS status_val`;
        const statusJoin = statusAttr
            ? `LEFT JOIN attributes a ON a.block_id = b.id AND a.name = '${escapeSqlStr(statusAttr)}'`
            : ``;

        const sql = `
            SELECT b.id,
                   b.content,
                   COALESCE(t.value, '') AS tags,
                   ${statusSelect}
            FROM blocks b
            LEFT JOIN attributes t ON t.block_id = b.id AND t.name = 'custom-supertags'
            ${statusJoin}
            WHERE b.id IN (${inClause})
            GROUP BY b.id
        `;
        const res = await post("/api/query/sql", { stmt: sql });
        const rows = Array.isArray(res) ? res : (res?.data || []);

        for (const row of rows) {
            const id = String(row?.id || "");
            if (!id) continue;
            existingIds.add(id);
            const tags = parseSupertags(row?.tags || "");
            if (targetTag && !matchesTargetTag(tags, targetTag)) continue;
            const status = String(row?.status_val || "");
            itemsById.set(id, {
                id,
                title: String(row?.content || "").replace(/\s+/g, " ").trim() || "(无标题)",
                status,
                isDone: isStatusDone(status),
                attrs: {}
            });
        }
    } catch (err) {
        console.warn("[ScopedProgress] SQL 点查受管条目失败:", err);
        return [];
    }

    // 活跃编辑器 DOM 实时覆盖，确保刚新建未落盘或刚勾选状态即时生效
    const protyleEl = (hostEl?.closest(".protyle")
        || document.querySelector(`.protyle:not(.fn__none)`)
    ) as HTMLElement | null;
    if (protyleEl) {
        for (const id of managedIds) {
            const el = protyleEl.querySelector<HTMLElement>(`.protyle-wysiwyg [data-node-id="${id}"]`);
            if (!el) continue;
            existingIds.add(id);
            const tags = parseSupertags(el.getAttribute("custom-supertags") || "");
            if (targetTag && !matchesTargetTag(tags, targetTag)) {
                itemsById.delete(id);
                continue;
            }
            const liveStatus = statusAttr ? (el.getAttribute(statusAttr) || "") : "";
            itemsById.set(id, {
                id,
                title: extractDomTextSnippet(el),
                status: liveStatus,
                isDone: isStatusDone(liveStatus),
                attrs: {}
            });
        }
    }

    // 读时自愈：仅当 ID 既不在 SQLite 也不在当前 DOM 时，才判定为已删除并静默清理
    const aliveIds = managedIds.filter(id => existingIds.has(id));
    if (aliveIds.length < managedIds.length) {
        void enqueueHostWrite(hostId, async () => {
            const latest = await readManagedIdsRaw(hostId);
            const deadSet = new Set(managedIds.filter(id => !existingIds.has(id)));
            const cleaned = latest.filter(id => !deadSet.has(id));
            if (cleaned.length !== latest.length) {
                await writeManagedIds(hostId, cleaned);
            }
        });
    }

    // 按 managedIds 顺序稳定返回
    return managedIds
        .map(id => itemsById.get(id))
        .filter((item): item is ScopedTagItem => Boolean(item));
}

/**
 * 防抖刷新当前可见编辑器中所有展示组件
 */
export function scheduleRefreshVisibleProjectPills(): void {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
        refreshTimer = null;
        if (typeof document === "undefined") return;
        window.dispatchEvent(new CustomEvent("index-widget-refresh"));
    }, 150);
}
