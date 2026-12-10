/**
 * display-widget.ts
 *
 * IndexOS 声明式展示组件基础设施 (Display Widget Engine)：
 * 1. 数据源抽象：支持 self_attr（自身属性）、project_tasks（项目任务聚合）、sql（自定义 SQL 查询）；
 * 2. 内置预设注册：默认将 #task 复选框与 #project 进度汇总纳入统一配置模型；
 * 3. 状态同步：支持通过 custom-index-widget 属性覆盖或扩展任意块/文档的展示组件。
 */

import { post } from "../../../shared/api-client/request";
import { supertagMonitor } from "../core/supertag-listener";
import { collectProjectTaskItems, scheduleRefreshVisibleProjectPills } from "../core/project-progress";
import { supertagAVProjector } from "../projection/supertag-av-projector";
import { parseSupertags } from "../core/supertag-diff";
import { getSupertagSchema, type SupertagFieldSchema } from "../core/supertag-schema";

export type WidgetSourceType = "self_attr" | "project_tasks";
export type WidgetInlineMode =
    | "none"
    | "checkbox"
    | "progress"
    | "count"
    | "sum"
    | "select_pill"
    | "mselect_pills"
    | "date_badge"
    | "rating";
export type WidgetPopoverMode = "none" | "checklist" | "grouped_list" | "quick_attrs";

export interface DisplayWidgetConfig {
    id: string;
    key?: string;
    title?: string;
    targetTag?: string;
    sourceType: WidgetSourceType;
    statusAttr: string;
    doneValue: string;
    toggleValues: [string, string];
    inlineMode: WidgetInlineMode;
    popoverMode: WidgetPopoverMode;
    editableAttrs?: string[];
    groupByAttr?: string;
    syncProgressAttr?: string;
}

export interface WidgetRowItem {
    id: string;
    title: string;
    status: string;
    isDone: boolean;
    attrs: Record<string, string>;
}

const DEFAULT_DONE_VALUE = "completed";

export const BUILTIN_DISPLAY_WIDGETS: Record<string, DisplayWidgetConfig> = {
    task: {
        id: "task-checkbox",
        title: "任务状态",
        targetTag: "task",
        sourceType: "self_attr",
        statusAttr: "custom-task",
        doneValue: DEFAULT_DONE_VALUE,
        toggleValues: ["pending", "completed"],
        inlineMode: "checkbox",
        popoverMode: "none"
    },
    project: {
        id: "project-progress",
        title: "项目任务汇总",
        targetTag: "project",
        sourceType: "project_tasks",
        statusAttr: "custom-task",
        doneValue: DEFAULT_DONE_VALUE,
        toggleValues: ["pending", "completed"],
        inlineMode: "progress",
        popoverMode: "checklist",
        editableAttrs: ["custom-task-priority"],
        syncProgressAttr: "custom-project-progress"
    }
};

export function isWidgetValueDone(status: string, doneValue: string = DEFAULT_DONE_VALUE): boolean {
    return (status || "").trim().toLowerCase() === doneValue.trim().toLowerCase();
}

export function computeWidgetKey(widgetType: string, attr: string): string {
    return `${widgetType.trim().toLowerCase()}:${attr.trim().toLowerCase()}`;
}

function normalizeWidgetConfig(parsed: any): DisplayWidgetConfig | null {
    if (!parsed || typeof parsed !== "object") return null;
    const inlineMode = (parsed.inlineMode || "progress") as WidgetInlineMode;
    const statusAttr = String(parsed.statusAttr || "custom-task");
    const defaultSource: WidgetSourceType = (inlineMode === "progress" || inlineMode === "count" || inlineMode === "sum")
        ? "project_tasks"
        : "self_attr";
    const sourceType: WidgetSourceType = parsed.sourceType === "project_tasks" || parsed.sourceType === "self_attr"
        ? parsed.sourceType
        : defaultSource;

    return {
        id: String(parsed.id || "custom-widget"),
        key: parsed.key ? String(parsed.key) : `${inlineMode}:${statusAttr.toLowerCase()}`,
        title: parsed.title ? String(parsed.title) : "汇总视图",
        targetTag: parsed.targetTag ? String(parsed.targetTag) : undefined,
        sourceType,
        statusAttr,
        doneValue: parsed.doneValue ? String(parsed.doneValue) : DEFAULT_DONE_VALUE,
        toggleValues: Array.isArray(parsed.toggleValues) && parsed.toggleValues.length === 2
            ? [String(parsed.toggleValues[0]), String(parsed.toggleValues[1])]
            : ["pending", "completed"],
        inlineMode,
        popoverMode: (parsed.popoverMode || "checklist") as WidgetPopoverMode,
        editableAttrs: Array.isArray(parsed.editableAttrs) ? parsed.editableAttrs.map(String) : undefined,
        groupByAttr: parsed.groupByAttr ? String(parsed.groupByAttr) : undefined,
        syncProgressAttr: parsed.syncProgressAttr ? String(parsed.syncProgressAttr) : undefined
    };
}

/**
 * 读取块/文档上的 custom-index-widget 多组件配置数组（由 index.enableDisplayWidget 命令写入）
 */
export function parseWidgetConfigsFromBlock(blockEl: HTMLElement): DisplayWidgetConfig[] {
    const raw = blockEl.getAttribute("custom-index-widget");
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        return list.map(normalizeWidgetConfig).filter((w): w is DisplayWidgetConfig => w !== null);
    } catch {
        return [];
    }
}

/**
 * 根据 Widget 数据源配置查询标准化条目列表
 */
export async function resolveWidgetItems(
    config: DisplayWidgetConfig,
    hostId: string,
    hostEl?: HTMLElement | null
): Promise<WidgetRowItem[]> {
    if (config.sourceType === "self_attr") {
        const status = hostEl?.getAttribute(config.statusAttr)
            || hostEl?.getAttribute("custom-index-task")
            || hostEl?.getAttribute("custom-task-status")
            || (config.targetTag === "task" ? "pending" : "");
        return [{
            id: hostId,
            title: "",
            status,
            isDone: isWidgetValueDone(status, config.doneValue),
            attrs: {}
        }];
    }

    if (config.sourceType === "project_tasks") {
        const items = await collectProjectTaskItems(hostId, hostEl);
        return items.map(item => ({
            id: item.id,
            title: item.title,
            status: item.status,
            isDone: isWidgetValueDone(item.status, config.doneValue),
            attrs: item.attrs
        }));
    }

    return [];
}

/**
 * 切换指定条目的状态属性（同步更新 DOM、后端块属性与项目进度）
 */
export async function toggleWidgetItemStatus(
    itemId: string,
    config: DisplayWidgetConfig,
    nextDone: boolean
): Promise<string> {
    const newStatus = nextDone ? config.toggleValues[1] : config.toggleValues[0];
    const attrKey = config.statusAttr || "custom-task";

    const targetEl = document.querySelector(`.protyle-wysiwyg [data-node-id="${itemId}"]`) as HTMLElement | null;
    if (targetEl) {
        targetEl.setAttribute(attrKey, newStatus);
        if (attrKey === "custom-task") {
            targetEl.setAttribute("custom-index-task", newStatus);
        }
    }

    await post("/api/attr/setBlockAttrs", {
        id: itemId,
        attrs: { [attrKey]: newStatus }
    });

    if (nextDone && attrKey === "custom-task") {
        await supertagMonitor.processTaskCompleted(itemId);
    }

    if (attrKey === "custom-task") {
        const boundAvId = supertagAVProjector.getBoundAVId("task");
        if (boundAvId) supertagAVProjector.notifyFrontendToRerender(boundAvId, itemId);
    }

    scheduleRefreshVisibleProjectPills();
    return newStatus;
}

/**
 * 快捷修改浮层条目的属性字段（如优先级）
 */
export async function updateWidgetItemAttr(
    itemId: string,
    attrKey: string,
    attrVal: string
): Promise<void> {
    const targetEl = document.querySelector(`.protyle-wysiwyg [data-node-id="${itemId}"]`) as HTMLElement | null;
    if (targetEl) {
        if (attrVal) targetEl.setAttribute(attrKey, attrVal);
        else targetEl.removeAttribute(attrKey);
    }

    await post("/api/attr/setBlockAttrs", {
        id: itemId,
        attrs: { [attrKey]: attrVal }
    });

    const boundAvId = supertagAVProjector.getBoundAVId("task");
    if (boundAvId) supertagAVProjector.notifyFrontendToRerender(boundAvId, itemId);
}

/**
 * 从块挂载的 Supertag Schema 中解析指定属性字段的定义与选项（用于 select_pill / mselect_pills / quick_attrs）
 */
export async function resolveFieldSchemaFromBlock(
    blockEl: HTMLElement,
    attrKey: string
): Promise<SupertagFieldSchema | null> {
    const cleanAttr = attrKey.replace(/^custom-/, "").toLowerCase();
    const tags = parseSupertags(blockEl.getAttribute("custom-supertags") || "");
    for (const rawTag of tags) {
        const tag = rawTag.replace(/^#/, "").trim().toLowerCase().split(/[\.\/]/)[0];
        if (!tag) continue;
        const fields = await getSupertagSchema(tag);
        for (const f of fields) {
            const fname = f.name.trim().toLowerCase();
            if (fname === cleanAttr || `${tag}-${fname}` === cleanAttr) {
                return f;
            }
        }
    }
    return null;
}
