/**
 * project-progress.ts
 *
 * 通用属性关联条目聚合服务（仅关注属性关联）：
 * 1. 统一以块上的 custom-* 属性指向 hostId（精确 ID 或 ((hostId)) 块引用）作为唯一归属依据；
 * 2. 不区分页面级/块级位置嵌套，彻底消除重复计数与作用域歧义；
 * 3. 结合 SQLite 查询与活跃编辑器 DOM 即时状态，保证 0 延迟准确性。
 */

import { post } from "../../../shared/api-client/request";
import { parseSupertags } from "./supertag-diff";

export interface ScopedItemCollectOptions {
    targetTag?: string;
    statusAttr: string;
    doneValue: string;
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

function isStatusDone(status: string, doneValue: string): boolean {
    const target = (doneValue || "completed").trim().toLowerCase();
    return (status || "").trim().toLowerCase() === target;
}

function hasAttributeLinkToHost(el: HTMLElement, hostId: string): boolean {
    for (let i = 0; i < el.attributes.length; i++) {
        const attr = el.attributes[i];
        if (!attr.name.startsWith("custom-") || attr.name === "custom-supertags" || attr.name === "custom-index-widget") {
            continue;
        }
        const val = attr.value || "";
        if (val === hostId || val.includes(`((${hostId}`)) {
            return true;
        }
    }
    return false;
}

function extractDomTextSnippet(el: HTMLElement): string {
    const clone = el.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".protyle-attr").forEach(n => n.remove());
    return (clone.textContent || "").replace(/\s+/g, " ").trim() || "(无标题)";
}

/**
 * 通用收集通过属性关联指向 hostId 的条目
 */
export async function collectScopedTagItems(
    hostId: string,
    hostEl: HTMLElement | null | undefined,
    options: ScopedItemCollectOptions
): Promise<ScopedTagItem[]> {
    const targetTag = (options.targetTag || "").replace(/^#+/, "").trim().toLowerCase();
    const statusAttr = (options.statusAttr || "").trim();
    const doneValue = (options.doneValue || "completed").trim();
    if (!hostId) return [];

    const itemsById = new Map<string, ScopedTagItem>();
    const escapedHostId = escapeSqlStr(hostId);

    try {
        const tagJoin = targetTag
            ? `JOIN attributes t ON t.block_id = b.id AND t.name = 'custom-supertags'`
            : `LEFT JOIN attributes t ON t.block_id = b.id AND t.name = 'custom-supertags'`;
        const tagWhere = targetTag
            ? `AND LOWER(t.value) LIKE '%${escapeSqlStr(targetTag)}%'`
            : "";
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
            JOIN attributes rel ON rel.block_id = b.id
                AND rel.name LIKE 'custom-%'
                AND rel.name NOT IN ('custom-supertags', 'custom-index-widget')
                AND (rel.value = '${escapedHostId}' OR rel.value LIKE '%((${escapedHostId}%')
            ${tagJoin}
            ${statusJoin}
            WHERE b.id != '${escapedHostId}'
              ${tagWhere}
            GROUP BY b.id
        `;
        const res = await post("/api/query/sql", { stmt: sql });
        const rows = Array.isArray(res) ? res : (res?.data || []);

        for (const row of rows) {
            const id = String(row?.id || "");
            if (!id) continue;
            const tags = parseSupertags(row?.tags || "");
            if (targetTag && !matchesTargetTag(tags, targetTag)) continue;
            const status = String(row?.status_val || "");
            itemsById.set(id, {
                id,
                title: String(row?.content || "").replace(/\s+/g, " ").trim() || "(无标题)",
                status,
                isDone: isStatusDone(status, doneValue),
                attrs: {}
            });
        }
    } catch (err) {
        console.warn("[ScopedProgress] SQL 查询属性关联条目失败:", err);
    }

    // 活跃编辑器 DOM 实时覆盖，确保刚修改的属性或刚建立的关联即时生效
    const protyleEl = (hostEl?.closest(".protyle")
        || document.querySelector(`.protyle:not(.fn__none)`)
    ) as HTMLElement | null;
    if (protyleEl) {
        protyleEl.querySelectorAll<HTMLElement>(".protyle-wysiwyg [data-node-id]").forEach(el => {
            const id = el.getAttribute("data-node-id");
            if (!id || id === hostId) return;
            const tags = parseSupertags(el.getAttribute("custom-supertags") || "");
            const tagOk = !targetTag || matchesTargetTag(tags, targetTag);
            const linked = hasAttributeLinkToHost(el, hostId);
            if (tagOk && linked) {
                const liveStatus = statusAttr ? (el.getAttribute(statusAttr) || "") : "";
                itemsById.set(id, {
                    id,
                    title: extractDomTextSnippet(el),
                    status: liveStatus,
                    isDone: isStatusDone(liveStatus, doneValue),
                    attrs: {}
                });
            } else if (itemsById.has(id) && !linked) {
                itemsById.delete(id);
            }
        });
    }

    return Array.from(itemsById.values());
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
