/**
 * project-progress.ts
 *
 * 通用作用域条目聚合服务（支持页面级与块级容器作用域）：
 * 1. 支持按任意 targetTag + statusAttr + doneValue 汇总同文档/子块及跨页指针关联条目；
 * 2. 结合 SQLite 查询与活跃编辑器 DOM 即时状态，保证 0 延迟准确性；
 * 3. 提供防抖事件通知 `scheduleRefreshVisibleProjectPills()` 触发所有可见 Widget 刷新。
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

function getHeadingLevel(el: Element): number {
    const subtype = el.getAttribute("data-subtype") || "";
    return /^h[1-6]$/.test(subtype) ? Number(subtype.substring(1)) : 0;
}

function collectScopedDomElements(hostEl: HTMLElement): HTMLElement[] {
    const result: HTMLElement[] = [];
    const seen = new Set<string>();

    const addIfCandidate = (el: HTMLElement) => {
        const id = el.getAttribute("data-node-id");
        if (!id || seen.has(id)) return;
        seen.add(id);
        result.push(el);
    };

    if (hostEl.getAttribute("data-type") === "NodeHeading") {
        const currentLevel = getHeadingLevel(hostEl) || 6;
        let curr = hostEl.nextElementSibling as HTMLElement | null;
        while (curr) {
            if (curr.getAttribute("data-type") === "NodeHeading") {
                const lvl = getHeadingLevel(curr);
                if (lvl > 0 && lvl <= currentLevel) break;
            }
            if (curr.getAttribute("data-node-id")) {
                addIfCandidate(curr);
            }
            curr.querySelectorAll<HTMLElement>("[data-node-id]").forEach(addIfCandidate);
            curr = curr.nextElementSibling as HTMLElement | null;
        }
        return result;
    }

    hostEl.querySelectorAll<HTMLElement>("[data-node-id]").forEach(addIfCandidate);
    return result;
}

function extractDomTextSnippet(el: HTMLElement): string {
    const clone = el.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".protyle-attr").forEach(n => n.remove());
    return (clone.textContent || "").replace(/\s+/g, " ").trim() || "(无标题)";
}

function readDomItemAttrs(el: HTMLElement, extraAttrs: string[]): Record<string, string> {
    const result: Record<string, string> = {};
    for (const key of extraAttrs) {
        if (!key) continue;
        const val = el.getAttribute(key);
        if (val) result[key] = val;
    }
    return result;
}

/**
 * 通用收集指定宿主块/文档下的关联条目（位置归属 ∪ 跨页属性指向归属）
 */
export async function collectScopedTagItems(
    hostId: string,
    hostEl: HTMLElement | null | undefined,
    options: ScopedItemCollectOptions
): Promise<ScopedTagItem[]> {
    const targetTag = (options.targetTag || "").replace(/^#+/, "").trim().toLowerCase();
    const statusAttr = (options.statusAttr || "").trim();
    const doneValue = (options.doneValue || "completed").trim();
    const extraAttrs = (options.extraAttrs || []).map(s => s.trim()).filter(Boolean);

    const isDocScope = !hostEl
        || hostEl.classList.contains("protyle-title")
        || hostEl.getAttribute("data-type") === "NodeDocument";

    const itemsById = new Map<string, ScopedTagItem>();

    if (!isDocScope && hostEl) {
        const scopedEls = collectScopedDomElements(hostEl);
        for (const el of scopedEls) {
            const id = el.getAttribute("data-node-id");
            if (!id) continue;
            const tags = parseSupertags(el.getAttribute("custom-supertags") || "");
            if (targetTag) {
                if (!matchesTargetTag(tags, targetTag)) continue;
            } else if (!statusAttr || !el.hasAttribute(statusAttr)) {
                continue;
            }

            const status = statusAttr ? (el.getAttribute(statusAttr) || "") : "";
            itemsById.set(id, {
                id,
                title: extractDomTextSnippet(el),
                status,
                isDone: isStatusDone(status, doneValue),
                attrs: readDomItemAttrs(el, extraAttrs)
            });
        }
        return Array.from(itemsById.values());
    }

    // 页面级作用域：SQL 查询整篇文档 + 跨页属性指向 hostId 的关联块
    const queryAttrNames = Array.from(new Set([statusAttr, ...extraAttrs].filter(Boolean)));
    const escapedHostId = escapeSqlStr(hostId);
    const attrInClause = queryAttrNames.map(a => `'${escapeSqlStr(a)}'`).join(", ");

    try {
        const tagJoin = targetTag
            ? `JOIN attributes t ON t.block_id = b.id AND t.name = 'custom-supertags'`
            : `LEFT JOIN attributes t ON t.block_id = b.id AND t.name = 'custom-supertags'`;
        const tagWhere = targetTag
            ? `AND LOWER(t.value) LIKE '%${escapeSqlStr(targetTag)}%'`
            : (statusAttr ? `AND EXISTS (SELECT 1 FROM attributes sa WHERE sa.block_id = b.id AND sa.name = '${escapeSqlStr(statusAttr)}')` : "");

        const sql = `
            SELECT b.id,
                   b.content,
                   COALESCE(t.value, '') AS tags,
                   a.name AS attr_name,
                   a.value AS attr_value
            FROM blocks b
            ${tagJoin}
            ${attrInClause ? `LEFT JOIN attributes a ON a.block_id = b.id AND a.name IN (${attrInClause})` : `LEFT JOIN attributes a ON 1 = 0`}
            LEFT JOIN attributes rel ON rel.block_id = b.id AND rel.name LIKE 'custom-%' AND rel.value = '${escapedHostId}'
            WHERE b.id != '${escapedHostId}'
              ${tagWhere}
              AND (b.root_id = '${escapedHostId}' OR rel.block_id IS NOT NULL)
        `;
        const res = await post("/api/query/sql", { stmt: sql });
        const rows = Array.isArray(res) ? res : (res?.data || []);

        const grouped = new Map<string, { title: string; tags: string; attrs: Record<string, string> }>();
        for (const row of rows) {
            const id = String(row?.id || "");
            if (!id) continue;
            let entry = grouped.get(id);
            if (!entry) {
                entry = {
                    title: String(row?.content || "").replace(/\s+/g, " ").trim() || "(无标题)",
                    tags: String(row?.tags || ""),
                    attrs: {}
                };
                grouped.set(id, entry);
            }
            const aName = String(row?.attr_name || "");
            const aVal = String(row?.attr_value || "");
            if (aName && aVal) {
                entry.attrs[aName] = aVal;
            }
        }

        for (const [id, entry] of grouped.entries()) {
            const tags = parseSupertags(entry.tags);
            if (targetTag && !matchesTargetTag(tags, targetTag)) continue;
            const status = statusAttr ? (entry.attrs[statusAttr] || "") : "";
            const attrs: Record<string, string> = {};
            for (const key of extraAttrs) {
                if (entry.attrs[key]) attrs[key] = entry.attrs[key];
            }
            itemsById.set(id, {
                id,
                title: entry.title,
                status,
                isDone: isStatusDone(status, doneValue),
                attrs
            });
        }
    } catch (err) {
        console.warn("[ScopedProgress] SQL 查询条目失败:", err);
    }

    // 活跃编辑器 DOM 实时覆盖，确保未落盘的刚修改状态即时生效
    const protyleEl = (hostEl?.closest(".protyle")
        || document.querySelector(`.protyle:not(.fn__none) .protyle-title[data-node-id="${hostId}"]`)?.closest(".protyle")) as HTMLElement | null;
    if (protyleEl) {
        protyleEl.querySelectorAll<HTMLElement>(".protyle-wysiwyg [data-node-id]").forEach(el => {
            const id = el.getAttribute("data-node-id");
            if (!id || id === hostId) return;
            const tags = parseSupertags(el.getAttribute("custom-supertags") || "");
            const matched = targetTag
                ? matchesTargetTag(tags, targetTag)
                : Boolean(statusAttr && el.hasAttribute(statusAttr));
            if (matched) {
                const liveStatus = statusAttr ? (el.getAttribute(statusAttr) || "") : "";
                const liveAttrs = readDomItemAttrs(el, extraAttrs);
                const prevAttrs = itemsById.get(id)?.attrs || {};
                itemsById.set(id, {
                    id,
                    title: extractDomTextSnippet(el),
                    status: liveStatus,
                    isDone: isStatusDone(liveStatus, doneValue),
                    attrs: { ...prevAttrs, ...liveAttrs }
                });
            } else {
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
