/**
 * display-widget.ts
 *
 * IndexOS 声明式展示组件基础设施 (Display Widget Engine)：
 * 1. 数据源抽象：支持 self_attr（自身属性）、scoped_items（作用域关联条目聚合）；
 * 2. 零硬编码：完全由 custom-index-widget 配置与 Supertag Schema 驱动。
 */

import { post } from "../../../shared/api-client/request";
import { collectScopedTagItems, scheduleRefreshVisibleProjectPills } from "../core/project-progress";
import { supertagAVProjector } from "../projection/supertag-av-projector";
import { parseSupertags } from "../core/supertag-diff";
import { getSupertagSchema, getPhysicalAttrKey, parsePhysicalAttrKey, type SupertagFieldSchema } from "../core/supertag-schema";
import { getSupertagWidgetSync, type SupertagWidgetSpec } from "../../command/indexos/command-sqlite";

export type WidgetSourceType = "self_attr" | "scoped_items";
export type WidgetInlineMode =
    | "none"
    | "auto_pill"
    | "checkbox"
    | "progress"
    | "select_pill"
    | "mselect_pills"
    | "date_badge"
    | "number_pill"
    | "rating";
export type WidgetPopoverMode = "none" | "checklist";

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

export function isWidgetValueDone(status: string, doneValue: string = DEFAULT_DONE_VALUE): boolean {
    return (status || "").trim().toLowerCase() === doneValue.trim().toLowerCase();
}

/**
 * 根据 Supertag 绑定的唯一 Widget 声明构造标准 DisplayWidgetConfig
 */
export function buildWidgetConfigFromSpec(tagName: string, spec: SupertagWidgetSpec | null): DisplayWidgetConfig | null {
    if (!spec || !spec.attr) return null;
    const cleanTag = (tagName || "").replace(/^#+/, "").trim().toLowerCase().split(/[\.\/]/)[0];
    const rawAttr = spec.attr.trim();

    let statusAttr = rawAttr;
    let targetTag: string | undefined;
    if (!rawAttr.startsWith("custom-")) {
        const dotIdx = rawAttr.indexOf(".");
        if (dotIdx > 0) {
            const explicitTag = rawAttr.slice(0, dotIdx).replace(/^#+/, "").trim().toLowerCase();
            const explicitProp = rawAttr.slice(dotIdx + 1).trim();
            targetTag = explicitTag;
            statusAttr = getPhysicalAttrKey(explicitTag, explicitProp);
        } else if (spec.type === "progress_checklist") {
            statusAttr = getPhysicalAttrKey("", rawAttr);
        } else if (cleanTag) {
            statusAttr = getPhysicalAttrKey(cleanTag, rawAttr);
        } else {
            statusAttr = getPhysicalAttrKey("", rawAttr);
        }
    } else if (spec.type === "progress_checklist") {
        targetTag = parsePhysicalAttrKey(rawAttr).tag || undefined;
    }

    const doneVal = spec.doneValue !== undefined ? spec.doneValue : DEFAULT_DONE_VALUE;
    const undoneVal = spec.undoneValue !== undefined ? spec.undoneValue : "pending";

    return {
        id: `tag_widget_${cleanTag}`,
        key: `${spec.type}:${statusAttr}`,
        title: `#${cleanTag} 关联清单`,
        targetTag,
        sourceType: spec.type === "progress_checklist" ? "scoped_items" : "self_attr",
        statusAttr,
        doneValue: doneVal,
        toggleValues: [undoneVal, doneVal],
        inlineMode: spec.type === "progress_checklist" ? "progress" : (spec.type === "checkbox" ? "checkbox" : "auto_pill"),
        popoverMode: spec.type === "progress_checklist" ? "checklist" : "none"
    };
}

export function getDisplayWidgetForSupertag(tagName: string): DisplayWidgetConfig | null {
    return buildWidgetConfigFromSpec(tagName, getSupertagWidgetSync(tagName));
}

function normalizeWidgetConfig(parsed: any): DisplayWidgetConfig | null {
    if (!parsed || typeof parsed !== "object") return null;
    const inlineMode = (parsed.inlineMode || "auto_pill") as WidgetInlineMode;
    const statusAttr = String(parsed.statusAttr || "").trim();
    if (!statusAttr) return null;

    const defaultSource: WidgetSourceType = inlineMode === "progress"
        ? "scoped_items"
        : "self_attr";
    const rawSource = parsed.sourceType === "project_tasks" ? "scoped_items" : parsed.sourceType;
    const sourceType: WidgetSourceType = (rawSource === "scoped_items" || rawSource === "self_attr")
        ? rawSource
        : defaultSource;

    const doneVal = parsed.doneValue ? String(parsed.doneValue) : DEFAULT_DONE_VALUE;
    return {
        id: String(parsed.id || "custom-widget"),
        key: parsed.key ? String(parsed.key) : `${inlineMode}:${statusAttr.toLowerCase()}`,
        title: parsed.title ? String(parsed.title) : "汇总视图",
        targetTag: parsed.targetTag ? String(parsed.targetTag) : undefined,
        sourceType,
        statusAttr,
        doneValue: doneVal,
        toggleValues: Array.isArray(parsed.toggleValues) && parsed.toggleValues.length === 2
            ? [String(parsed.toggleValues[0]), String(parsed.toggleValues[1])]
            : ["pending", doneVal],
        inlineMode,
        popoverMode: (parsed.popoverMode || "none") as WidgetPopoverMode,
        editableAttrs: Array.isArray(parsed.editableAttrs) ? parsed.editableAttrs.map(String) : undefined,
        syncProgressAttr: parsed.syncProgressAttr ? String(parsed.syncProgressAttr) : undefined
    };
}

/**
 * 读取块/文档上的 custom-index-widget 多组件配置数组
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
        const status = hostEl?.getAttribute(config.statusAttr) || "";
        return [{
            id: hostId,
            title: "",
            status,
            isDone: isWidgetValueDone(status, config.doneValue),
            attrs: {}
        }];
    }

    if (config.sourceType === "scoped_items") {
        return await collectScopedTagItems(hostId, hostEl, {
            targetTag: config.targetTag,
            statusAttr: config.statusAttr,
            doneValue: config.doneValue,
            extraAttrs: config.editableAttrs
        });
    }

    return [];
}

function notifyBoundAvForAttr(itemId: string, attrKey: string): void {
    const parsed = parsePhysicalAttrKey(attrKey);
    if (!parsed.tag) return;
    const boundAvId = supertagAVProjector.getBoundAVId(parsed.tag);
    if (boundAvId) {
        supertagAVProjector.notifyFrontendToRerender(boundAvId, itemId);
    }
}

/**
 * 切换指定条目的状态属性（同步更新 DOM、后端块属性与汇总视图）
 */
export async function toggleWidgetItemStatus(
    itemId: string,
    config: DisplayWidgetConfig,
    nextDone: boolean
): Promise<string> {
    const newStatus = nextDone ? config.toggleValues[1] : config.toggleValues[0];
    const attrKey = config.statusAttr;
    if (!attrKey) return "";

    const targetEl = document.querySelector(`.protyle-wysiwyg [data-node-id="${itemId}"]`) as HTMLElement | null;
    if (targetEl) {
        if (newStatus) targetEl.setAttribute(attrKey, newStatus);
        else targetEl.removeAttribute(attrKey);
    }

    await post("/api/attr/setBlockAttrs", {
        id: itemId,
        attrs: { [attrKey]: newStatus }
    });

    notifyBoundAvForAttr(itemId, attrKey);
    scheduleRefreshVisibleProjectPills();
    return newStatus;
}

/**
 * 快捷修改条目的属性字段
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

    notifyBoundAvForAttr(itemId, attrKey);
    scheduleRefreshVisibleProjectPills();
}

/**
 * 通用解析指定物理属性在 Supertag Schema 中的字段定义
 */
export async function resolveFieldSchemaForAttr(
    attrKey: string,
    candidateTags: string[] = []
): Promise<SupertagFieldSchema | null> {
    const parsed = parsePhysicalAttrKey(attrKey);
    const searchTags: string[] = [];
    if (parsed.tag) searchTags.push(parsed.tag);
    for (const rawTag of candidateTags) {
        const clean = rawTag.replace(/^#+/, "").trim().toLowerCase().split(/[\.\/]/)[0];
        if (clean && !searchTags.includes(clean)) searchTags.push(clean);
    }

    const targetName = (parsed.originalName || attrKey.replace(/^custom-/, "")).trim().toLowerCase();
    for (const tag of searchTags) {
        const fields = await getSupertagSchema(tag);
        const matched = fields.find(f => f.slug.toLowerCase() === targetName);
        if (matched) return matched;
    }
    return null;
}

export function detectRatingSelectKind(schema?: SupertagFieldSchema | null): "numeric" | "stars" | null {
    if (!schema || schema.type !== "select" || !schema.options || schema.options.length !== 5) {
        return null;
    }
    const names = new Set(schema.options.map(o => (o.name || "").trim()));
    if (["1", "2", "3", "4", "5"].every(n => names.has(n))) {
        return "numeric";
    }
    if (["⭐", "⭐⭐", "⭐⭐⭐", "⭐⭐⭐⭐", "⭐⭐⭐⭐⭐"].every(s => names.has(s))) {
        return "stars";
    }
    return null;
}

/**
 * 从块挂载的 Supertag Schema 中解析指定属性字段的定义与选项
 */
export async function resolveFieldSchemaFromBlock(
    blockEl: HTMLElement,
    attrKey: string,
    preferredTag?: string
): Promise<SupertagFieldSchema | null> {
    const blockTags = parseSupertags(blockEl.getAttribute("custom-supertags") || "");
    const candidateTags = preferredTag ? [preferredTag, ...blockTags] : blockTags;
    return await resolveFieldSchemaForAttr(attrKey, candidateTags);
}
