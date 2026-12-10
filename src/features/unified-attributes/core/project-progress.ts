/**
 * project-progress.ts
 *
 * #project 任务统计与进度同步服务：
 * 1. 支持页面级（#project 打在文档标题）与块级（#project 打在标题块 / 列表项 / 超级块等容器块）；
 * 2. 结合 SQLite 完整度与活跃编辑器 DOM 零延迟状态，实时计算 { total, done, percent }；
 * 3. 在 #project 胶囊旁展示进度，并在变化时按需同步写入 custom-project-progress 属性。
 */

import { post } from "../../../shared/api-client/request";
import { parseSupertags } from "./supertag-diff";
import { supertagAVProjector } from "../projection/supertag-av-projector";

export interface ProjectProgressStats {
    total: number;
    done: number;
    percent: number;
}

export interface ProjectTaskItem {
    id: string;
    title: string;
    status: string;
    isDone: boolean;
    attrs: Record<string, string>;
}

const TASK_DONE_VALUE = "completed";
let refreshTimer: any = null;

function isTaskTagList(tags: string[]): boolean {
    return tags.some(raw => {
        const clean = raw.replace(/^#/, "").trim().toLowerCase();
        return clean === "task" || clean.startsWith("task.") || clean.startsWith("task/");
    });
}

function isTaskDone(status: string): boolean {
    return (status || "").trim().toLowerCase() === TASK_DONE_VALUE;
}

function getHeadingLevel(el: Element): number {
    const subtype = el.getAttribute("data-subtype") || "";
    return /^h[1-6]$/.test(subtype) ? Number(subtype.substring(1)) : 0;
}

function collectScopedDomTaskElements(projectEl: HTMLElement): HTMLElement[] {
    const result: HTMLElement[] = [];
    const seen = new Set<string>();

    const addIfCandidate = (el: HTMLElement) => {
        const id = el.getAttribute("data-node-id");
        if (!id || seen.has(id)) return;
        seen.add(id);
        result.push(el);
    };

    if (projectEl.getAttribute("data-type") === "NodeHeading") {
        const currentLevel = getHeadingLevel(projectEl) || 6;
        let curr = projectEl.nextElementSibling as HTMLElement | null;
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

    // 容器块（列表项、列表、超级块、引述等）：扫描所有后代块
    projectEl.querySelectorAll<HTMLElement>("[data-node-id]").forEach(addIfCandidate);
    return result;
}

function extractDomTextSnippet(el: HTMLElement): string {
    const clone = el.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".protyle-attr").forEach(n => n.remove());
    return (clone.textContent || "").replace(/\s+/g, " ").trim() || "(无标题)";
}

/**
 * 收集指定 #project（页面级或块级）下的所有 #task 项（位置归属 ∪ 跨页 project 属性归属）
 */
export async function collectProjectTaskItems(
    projectId: string,
    projectEl?: HTMLElement | null
): Promise<ProjectTaskItem[]> {
    const isDocScope = !projectEl
        || projectEl.classList.contains("protyle-title")
        || projectEl.getAttribute("data-type") === "NodeDocument";

    const itemsById = new Map<string, ProjectTaskItem>();

    if (!isDocScope && projectEl) {
        const scopedEls = collectScopedDomTaskElements(projectEl);
        for (const el of scopedEls) {
            const id = el.getAttribute("data-node-id");
            if (!id) continue;
            const tags = parseSupertags(el.getAttribute("custom-supertags") || "");
            if (!isTaskTagList(tags)) continue;
            const status = el.getAttribute("custom-task")
                || el.getAttribute("custom-index-task")
                || el.getAttribute("custom-task-status")
                || "";
            const priority = el.getAttribute("custom-task-priority") || "";
            itemsById.set(id, {
                id,
                title: extractDomTextSnippet(el),
                status,
                isDone: isTaskDone(status),
                attrs: priority ? { "custom-task-priority": priority } : {}
            });
        }
    } else {
        // 页面级作用域：SQL 查询整篇文档 + 跨页 project 指针关联 + 活跃 DOM 状态即时覆盖
        try {
            const sql = `
                SELECT b.id,
                       b.content,
                       t.value AS tags,
                       COALESCE(MAX(CASE WHEN a.name IN ('custom-task', 'custom-index-task') THEN a.value END), '') AS task_status,
                       COALESCE(MAX(CASE WHEN a.name = 'custom-task-priority' THEN a.value END), '') AS task_priority
                FROM blocks b
                JOIN attributes t ON t.block_id = b.id AND t.name = 'custom-supertags'
                LEFT JOIN attributes a ON a.block_id = b.id AND a.name IN ('custom-task', 'custom-index-task', 'custom-task-priority')
                LEFT JOIN attributes rel ON rel.block_id = b.id AND rel.name IN ('custom-task-project', 'custom-project')
                WHERE b.id != '${projectId}'
                  AND LOWER(t.value) LIKE '%task%'
                  AND (b.root_id = '${projectId}' OR rel.value = '${projectId}')
                GROUP BY b.id
            `;
            const res = await post("/api/query/sql", { stmt: sql });
            const rows = Array.isArray(res) ? res : (res?.data || []);
            for (const row of rows) {
                const id = String(row?.id || "");
                if (!id) continue;
                const tags = parseSupertags(row?.tags || "");
                if (!isTaskTagList(tags)) continue;
                const status = String(row?.task_status || "");
                const priority = String(row?.task_priority || "");
                itemsById.set(id, {
                    id,
                    title: String(row?.content || "").replace(/\s+/g, " ").trim() || "(无标题)",
                    status,
                    isDone: isTaskDone(status),
                    attrs: priority ? { "custom-task-priority": priority } : {}
                });
            }
        } catch (err) {
            console.warn("[ProjectProgress] SQL 查询任务失败:", err);
        }

        const protyleEl = (projectEl?.closest(".protyle")
            || document.querySelector(`.protyle:not(.fn__none) .protyle-title[data-node-id="${projectId}"]`)?.closest(".protyle")) as HTMLElement | null;
        if (protyleEl) {
            protyleEl.querySelectorAll<HTMLElement>(".protyle-wysiwyg [data-node-id]").forEach(el => {
                const id = el.getAttribute("data-node-id");
                if (!id || id === projectId) return;
                const tags = parseSupertags(el.getAttribute("custom-supertags") || "");
                if (isTaskTagList(tags)) {
                    const liveStatus = el.getAttribute("custom-task")
                        || el.getAttribute("custom-index-task")
                        || el.getAttribute("custom-task-status")
                        || "";
                    const priority = el.getAttribute("custom-task-priority") || itemsById.get(id)?.attrs?.["custom-task-priority"] || "";
                    itemsById.set(id, {
                        id,
                        title: extractDomTextSnippet(el),
                        status: liveStatus,
                        isDone: isTaskDone(liveStatus),
                        attrs: priority ? { "custom-task-priority": priority } : {}
                    });
                } else {
                    itemsById.delete(id);
                }
            });
        }
    }

    return Array.from(itemsById.values());
}

/**
 * 计算指定 #project（页面级或块级）下的 #task 完成进度
 */
export async function computeProjectProgress(
    projectId: string,
    projectEl?: HTMLElement | null
): Promise<ProjectProgressStats> {
    const items = await collectProjectTaskItems(projectId, projectEl);
    const total = items.length;
    const done = items.filter(i => i.isDone).length;
    const percent = total > 0 ? Math.round((done / total) * 100) : 0;
    return { total, done, percent };
}

/**
 * 更新 #project 胶囊上的进度徽标，并在数值变化时同步写入 custom-project-progress
 */
export async function syncAndRenderProjectPill(
    projectId: string,
    projectEl: HTMLElement,
    pillEl: HTMLElement
): Promise<void> {
    if (!projectId || !projectEl.isConnected || !pillEl.isConnected) return;

    const stats = await computeProjectProgress(projectId, projectEl);
    if (!pillEl.isConnected) return;

    let badge = pillEl.querySelector(".index-project-progress-badge") as HTMLElement | null;
    if (stats.total > 0) {
        if (!badge) {
            badge = document.createElement("span");
            badge.className = "index-project-progress-badge";
            badge.style.cssText = "margin-left: 4px; padding: 0 4px; border-radius: 3px; font-size: 10px; font-family: ui-monospace, monospace; font-weight: 700; background: rgba(40, 81, 127, 0.14); color: var(--indexos-accent-primary, #28517F);";
            pillEl.appendChild(badge);
        }
        badge.textContent = `${stats.done}/${stats.total} · ${stats.percent}%`;
        pillEl.title = `项目任务进度：已完成 ${stats.done} / 共 ${stats.total} 项 (${stats.percent}%)`;
    } else if (badge) {
        badge.remove();
    }

    const nextStr = String(stats.percent);
    const prevStr = projectEl.getAttribute("custom-project-progress") ?? "";
    if (prevStr !== nextStr) {
        projectEl.setAttribute("custom-project-progress", nextStr);
        try {
            await post("/api/attr/setBlockAttrs", {
                id: projectId,
                attrs: { "custom-project-progress": nextStr }
            });
            const boundAvId = supertagAVProjector.getBoundAVId("project");
            if (boundAvId) {
                supertagAVProjector.notifyFrontendToRerender(boundAvId, projectId);
            }
        } catch (_) {}
    }
}

/**
 * 防抖刷新当前可见编辑器中所有 #project 胶囊进度
 */
export function scheduleRefreshVisibleProjectPills(): void {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
        refreshTimer = null;
        if (typeof document === "undefined") return;
        window.dispatchEvent(new CustomEvent("index-widget-refresh"));
        const pills = document.querySelectorAll<HTMLElement>('.protyle:not(.fn__none) .index-supertag-pill[data-supertag="project"]');
        pills.forEach(pill => {
            const hostEl = pill.closest("[data-node-id]") as HTMLElement | null;
            const hostId = hostEl?.getAttribute("data-node-id") || "";
            if (hostEl && hostId && pill.querySelector(".index-project-progress-badge")) {
                void syncAndRenderProjectPill(hostId, hostEl, pill);
            }
        });
    }, 150);
}
