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

const TASK_DONE_VALUES = new Set(["completed", "done", "true", "1"]);
let refreshTimer: any = null;

function isTaskTagList(tags: string[]): boolean {
    return tags.some(raw => {
        const clean = raw.replace(/^#/, "").trim().toLowerCase();
        return clean === "task" || clean.startsWith("task.") || clean.startsWith("task/");
    });
}

function isTaskDone(status: string): boolean {
    return TASK_DONE_VALUES.has((status || "").trim().toLowerCase());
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

/**
 * 计算指定 #project（页面级或块级）下的 #task 完成进度
 */
export async function computeProjectProgress(
    projectId: string,
    projectEl?: HTMLElement | null
): Promise<ProjectProgressStats> {
    const isDocScope = !projectEl
        || projectEl.classList.contains("protyle-title")
        || projectEl.getAttribute("data-type") === "NodeDocument";

    if (!isDocScope && projectEl) {
        const scopedEls = collectScopedDomTaskElements(projectEl);
        let total = 0;
        let done = 0;
        for (const el of scopedEls) {
            const tags = parseSupertags(el.getAttribute("custom-supertags") || "");
            if (!isTaskTagList(tags)) continue;
            total++;
            const status = el.getAttribute("custom-task")
                || el.getAttribute("custom-index-task")
                || el.getAttribute("custom-task-status")
                || "";
            if (isTaskDone(status)) done++;
        }
        const percent = total > 0 ? Math.round((done / total) * 100) : 0;
        return { total, done, percent };
    }

    // 页面级作用域：SQL 查询整篇文档 + 活跃 DOM 状态即时覆盖（消除 SQLite 写入延迟）
    const taskStatusById = new Map<string, string>();
    try {
        const sql = `
            SELECT b.id,
                   t.value AS tags,
                   COALESCE(MAX(CASE WHEN a.name IN ('custom-task', 'custom-index-task') THEN a.value END), '') AS task_status
            FROM blocks b
            JOIN attributes t ON t.block_id = b.id AND t.name = 'custom-supertags'
            LEFT JOIN attributes a ON a.block_id = b.id AND a.name IN ('custom-task', 'custom-index-task')
            WHERE b.root_id = '${projectId}' AND b.id != '${projectId}'
              AND LOWER(t.value) LIKE '%task%'
            GROUP BY b.id
        `;
        const res = await post("/api/query/sql", { stmt: sql });
        const rows = Array.isArray(res) ? res : (res?.data || []);
        for (const row of rows) {
            const id = String(row?.id || "");
            if (!id) continue;
            const tags = parseSupertags(row?.tags || "");
            if (isTaskTagList(tags)) {
                taskStatusById.set(id, String(row?.task_status || ""));
            }
        }
    } catch (_) {}

    const protyleEl = projectEl?.closest(".protyle") as HTMLElement | null;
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
                taskStatusById.set(id, liveStatus);
            } else {
                taskStatusById.delete(id);
            }
        });
    }

    const total = taskStatusById.size;
    let done = 0;
    for (const status of taskStatusById.values()) {
        if (isTaskDone(status)) done++;
    }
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
        const pills = document.querySelectorAll<HTMLElement>('.protyle:not(.fn__none) .index-supertag-pill[data-supertag="project"]');
        pills.forEach(pill => {
            const hostEl = pill.closest("[data-node-id]") as HTMLElement | null;
            const hostId = hostEl?.getAttribute("data-node-id") || "";
            if (hostEl && hostId) {
                void syncAndRenderProjectPill(hostId, hostEl, pill);
            }
        });
    }, 150);
}
