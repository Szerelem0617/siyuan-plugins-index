/**
 * workbench-service.ts
 *
 * 工作台 Dock（命令与超级标签面板）的纯数据加载、目标解析、执行与持久化服务。
 */

import { getActiveEditor, showMessage } from "siyuan";
import { type CommandDef, type CommandCategory } from "../../command/registry/command-registry";
import { commandStore } from "../../command/store/command-store";
import { supertagStore } from "../store/supertag-store";
import { dispatchCommand } from "../../command/command-dispatcher";
import { type UnifiedSupertagDefinition } from "../core/supertag-entity";
import { parseSupertags } from "../core/supertag-diff";
import {
    openHostedAvSubdoc,
    ensureHostedDatabaseForTag,
    createHostedAvForTag,
    deleteHostedAvSubdoc
} from "../projection/av-vault";
import { post } from "../../../shared/api-client/request";
import { supertagBinder } from "../core/supertag-binder";
import { supertagAVProjector } from "../projection/supertag-av-projector";
import { refreshSupertagRegistry } from "../../command/utils/sync-service";
import { openDbConfigDialog } from "../../av/av-setting/db-config";
import { insertOrUpdateSupertagDbRecord } from "../../command/av-interaction/type-db-handler";

export interface WorkbenchCommandItem {
    cmd: CommandDef;
    displayName: string;
    description: string;
    category: CommandCategory;
    sortOrder: number;
    isDefault: boolean;
    rowId?: string;
    script?: string;
    inputMapping?: string;
}

export interface ExecutionTarget {
    protyleEl: HTMLElement | null;
    blockEl: HTMLElement | null;
    blockId: string;
    docId: string;
    source: "filetree" | "editor";
}

export async function loadWorkbenchCommands(): Promise<WorkbenchCommandItem[]> {
    await commandStore.init();
    return commandStore.getActive().map(entity => ({
        cmd: entity as CommandDef,
        displayName: entity.name || entity.id,
        description: entity.description || (entity.category === "view" ? "交互命令" : "系统命令"),
        category: entity.category,
        sortOrder: entity.sortOrder,
        isDefault: entity.source === "builtin" && entity.tier === "core",
        rowId: entity.id,
        script: entity.compositeScript || undefined,
        inputMapping: entity.defaultInput && Object.keys(entity.defaultInput).length > 0
            ? JSON.stringify(entity.defaultInput)
            : undefined
    }));
}

export async function fetchSupertagCounts(): Promise<Map<string, number>> {
    const rows = await post("/api/query/sql", {
        stmt: `SELECT value FROM attributes WHERE name = 'custom-supertags' LIMIT 99999`
    });
    const counts = new Map<string, number>();
    const list = Array.isArray(rows) ? rows : (rows?.data || []);
    for (const row of list) {
        for (const t of parseSupertags(row?.value)) {
            const clean = t.replace(/^#/, "").trim().toLowerCase();
            if (clean) counts.set(clean, (counts.get(clean) || 0) + 1);
        }
    }
    return counts;
}

export function resolveExecutionTargets(): ExecutionTarget[] {
    const activeEl = document.activeElement as HTMLElement | null;
    const fileTreeContainer = activeEl?.closest(".file-tree, .b3-list--files") as HTMLElement | null;
    if (fileTreeContainer) {
        const selectedFiles = Array.from(
            fileTreeContainer.querySelectorAll('.b3-list-item--focus[data-type="navigation-file"][data-node-id]')
        ) as HTMLElement[];
        if (selectedFiles.length > 0) {
            return selectedFiles
                .map(el => ({
                    protyleEl: null,
                    blockEl: el,
                    blockId: el.getAttribute("data-node-id") || "",
                    docId: el.getAttribute("data-node-id") || "",
                    source: "filetree" as const
                }))
                .filter(t => Boolean(t.blockId));
        }
    }

    const editor = getActiveEditor();
    const protyleEl = (editor?.protyle?.element as HTMLElement | undefined) || null;
    const docId = editor?.protyle?.block?.rootID || "";
    let blockEl: HTMLElement | null = null;

    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && protyleEl) {
        const anchor = sel.anchorNode;
        const anchorEl = anchor instanceof Element ? anchor : anchor?.parentElement;
        if (anchorEl && protyleEl.contains(anchorEl)) {
            blockEl = anchorEl.closest("[data-node-id]") as HTMLElement | null;
        }
    }
    if (!blockEl && protyleEl) {
        blockEl = protyleEl.querySelector(".protyle-wysiwyg [data-node-id].protyle-wysiwyg--select") as HTMLElement | null;
    }
    const blockId = blockEl?.getAttribute("data-node-id") || docId;
    if (!protyleEl && !blockId) return [];
    return [{ protyleEl, blockEl, blockId, docId, source: "editor" }];
}

export async function executeWorkbenchCommand(item: WorkbenchCommandItem): Promise<void> {
    const targets = resolveExecutionTargets();
    if (targets.length === 0) {
        showMessage("请先将光标置于笔记正文，或在文档树中选择页面", 2500, "info");
        return;
    }
    for (const ctx of targets) {
        await dispatchCommand(item.cmd.id, item.inputMapping || "", {
            blockEl: ctx.blockEl || ctx.protyleEl,
            protyleEl: ctx.protyleEl,
            blockId: ctx.blockId || undefined,
            docId: ctx.docId || undefined
        });
    }
}

export async function applySupertagToTargets(tagName: string): Promise<boolean> {
    const cleanTag = tagName.replace(/^#+/, "").trim();
    const targets = resolveExecutionTargets();
    if (targets.length === 0) {
        showMessage("请先将光标置于笔记块/标题，或在文档树中选择页面", 2500, "info");
        return false;
    }
    for (const ctx of targets) {
        const targetId = ctx.blockId || ctx.docId;
        if (!targetId) continue;
        await dispatchCommand("index.toggleSupertag", { tag: cleanTag, id: targetId, action: "add" }, {
            blockEl: ctx.blockEl || ctx.protyleEl,
            protyleEl: ctx.protyleEl,
            blockId: targetId,
            docId: ctx.docId || undefined
        });
    }
    const suffix = targets.length > 1 ? `（共 ${targets.length} 项）` : "";
    showMessage(`🏷️ 已添加 #${cleanTag}${suffix}`);
    return true;
}

export async function openSupertagDatabase(tag: UnifiedSupertagDefinition): Promise<void> {
    if (tag.selectedAvId) {
        const opened = await openHostedAvSubdoc(tag.selectedAvId, tag.typeName);
        if (opened) return;
    }
    const ensured = await ensureHostedDatabaseForTag(tag.typeName);
    if (ensured?.avId) {
        await openHostedAvSubdoc(ensured.avId, tag.typeName, ensured.docId || undefined);
    } else {
        showMessage(`无法打开 #${tag.typeName} 数据库`, 3000, "error");
    }
}

export async function persistCommandField(
    item: WorkbenchCommandItem,
    column: "主键" | "Description",
    value: string
): Promise<void> {
    await commandStore.init();
    if (column === "主键") {
        commandStore.updateCommand(item.cmd.id, { name: value });
    } else {
        commandStore.updateCommand(item.cmd.id, { description: value });
    }
    const { refreshEntryRegistrations } = await import("../../command/global-registration/entry-registration");
    await refreshEntryRegistrations();
}

export async function deleteWorkbenchCommandRecord(item: WorkbenchCommandItem): Promise<void> {
    await commandStore.init();
    commandStore.deleteCommand(item.cmd.id);
    const { refreshEntryRegistrations } = await import("../../command/global-registration/entry-registration");
    await refreshEntryRegistrations();
}

export async function openOrCreateTagDatabaseSettings(
    tag: UnifiedSupertagDefinition,
    onCreated: () => Promise<void>
): Promise<void> {
    const tagName = tag.typeName;
    let avId = tag.selectedAvId;
    let avBlockId = tag.matchedAvBlocks?.find(b => b.id === avId)?.blockId || tag.matchedAvBlocks?.[0]?.blockId || "";

    if (avId && !avBlockId) {
        try {
            const checkRes = await post("/api/query/sql", {
                stmt: `SELECT id FROM blocks WHERE type = 'av' AND (id = '${avId}' OR markdown LIKE '%data-av-id="${avId}"%') LIMIT 1`
            });
            const rows = Array.isArray(checkRes) ? checkRes : (checkRes?.data || []);
            if (rows.length > 0 && rows[0]?.id) {
                avBlockId = rows[0].id;
            } else {
                avId = "";
            }
        } catch {
            avId = "";
        }
    }

    if (!avId || !avBlockId) {
        const created = await createHostedAvForTag(tagName);
        if (!created?.avId) {
            showMessage(`无法为 #${tagName} 创建数据库`, 3000, "error");
            return;
        }
        avId = created.avId;
        avBlockId = created.blockId || created.avId;
        await supertagBinder.setPref(tagName, avId);
        const { SupertagAVProjector } = await import("../projection/supertag-av-projector");
        await SupertagAVProjector.getInstance().projectSupertagToAV(tagName, avId);
        await onCreated();
    }
    openDbConfigDialog(avId, avBlockId);
}

export async function deleteCustomSupertagRecord(tag: UnifiedSupertagDefinition): Promise<void> {
    const clean = tag.typeName.toLowerCase().trim();
    await supertagStore.init();
    supertagStore.delete(clean);
    await supertagBinder.setPref(clean, "");
    if (tag.selectedAvId) {
        if (supertagAVProjector.isVirtualProjection(tag.selectedAvId)) {
            await supertagAVProjector.unbindTagFromAV(tag.selectedAvId);
        }
        await deleteHostedAvSubdoc(tag.selectedAvId);
    }
    await refreshSupertagRegistry();
}

export async function saveTagDescription(tag: UnifiedSupertagDefinition, trimmed: string): Promise<void> {
    const clean = tag.typeName.replace(/^#+/, "").trim().toLowerCase();
    await supertagStore.init();
    supertagStore.update(clean, { description: trimmed });
}

export async function createNewSupertagRecord(clean: string): Promise<void> {
    await supertagBinder.setPref(clean, "enabled");
    await insertOrUpdateSupertagDbRecord(clean);
    await createHostedAvForTag(clean);
    await refreshSupertagRegistry();
}

export function detectDropAxisAndPos(e: DragEvent): { axis: "vertical" | "horizontal"; pos: "before" | "after" } {
    const el = e.currentTarget as HTMLElement | null;
    if (!el) return { axis: "vertical", pos: "before" };
    const rect = el.getBoundingClientRect();
    const grid = el.parentElement;
    const colCount = grid
        ? getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).filter(Boolean).length
        : 1;
    if (colCount > 1) {
        return { axis: "horizontal", pos: e.clientX < rect.left + rect.width / 2 ? "before" : "after" };
    }
    return { axis: "vertical", pos: e.clientY < rect.top + rect.height / 2 ? "before" : "after" };
}

export function reorderByCardDrop<T>(
    sourceList: T[],
    draggedKey: string,
    targetKey: string,
    pos: "before" | "after",
    getKey: (item: T) => string,
    setGroup: (item: T) => void
): T[] | null {
    const list = [...sourceList];
    const fromIdx = list.findIndex(item => getKey(item) === draggedKey);
    if (fromIdx === -1) return null;
    const [moved] = list.splice(fromIdx, 1);
    setGroup(moved);
    const toIdx = list.findIndex(item => getKey(item) === targetKey);
    if (toIdx === -1) list.push(moved);
    else list.splice(pos === "after" ? toIdx + 1 : toIdx, 0, moved);
    return list;
}

export function reorderByGroupDrop<T>(
    sourceList: T[],
    draggedKey: string,
    getKey: (item: T) => string,
    inTargetGroup: (item: T) => boolean,
    setGroup: (item: T) => void
): T[] | null {
    const list = [...sourceList];
    const fromIdx = list.findIndex(item => getKey(item) === draggedKey);
    if (fromIdx === -1) return null;
    const [moved] = list.splice(fromIdx, 1);
    setGroup(moved);
    let insertIdx = list.length;
    for (let i = list.length - 1; i >= 0; i--) {
        if (inTargetGroup(list[i])) {
            insertIdx = i + 1;
            break;
        }
    }
    list.splice(insertIdx, 0, moved);
    return list;
}
