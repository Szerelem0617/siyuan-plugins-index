/**
 * workbench-service.ts
 *
 * 工作台 Dock（命令与超级标签面板）的纯数据加载、目标解析、执行与持久化服务。
 */

import { getActiveEditor, showMessage } from "siyuan";
import { commandRegistry, type CommandDef, type CommandCategory } from "../../command/registry/command-registry";
import { getLayer2CommandDisplayName } from "../../command/registration";
import { dispatchCommand } from "../../command/command-dispatcher";
import { type UnifiedSupertagDefinition } from "../core/supertag-entity";
import {
    getCommandLayoutMap,
    normalizeCommandCategory,
    initSystemTables,
    saveMetaToStorage
} from "../../command/indexos/command-sqlite";
import { getSeedCommandRows } from "../../command/indexos/seed-data";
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
import { getSqliteEngine } from "../../sqlite/sqlite-manager";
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
    const rawCmds = commandRegistry.getAllCommands();
    const layoutMap = await getCommandLayoutMap().catch(() => new Map());
    const seedIds = new Set(getSeedCommandRows().map(s => s.commandID));
    const dbMeta = new Map<string, { rowId: string; label: string; script: string; description: string; inputMapping: string }>();
    try {
        await initSystemTables();
        const { db } = await getSqliteEngine();
        const pragma = db.exec(`PRAGMA table_info("command-db");`);
        const cols = (pragma[0]?.values || []).map((v: any) => String(v[1]));
        const hasComposite = cols.includes("Composite");
        const hasDesc = cols.includes("Description");
        const sql = `SELECT rowID, "主键", "Command ID", "Input", ${hasComposite ? '"Composite"' : "''"}, ${hasDesc ? '"Description"' : "''"} FROM "command-db";`;
        const res = db.exec(sql);
        for (const r of (res[0]?.values || [])) {
            const cmdId = String(r[2] || "").toLowerCase();
            if (!cmdId) continue;
            dbMeta.set(cmdId, {
                rowId: String(r[0] || ""),
                label: String(r[1] || ""),
                inputMapping: String(r[3] || ""),
                script: String(r[4] || ""),
                description: String(r[5] || "")
            });
        }
    } catch {
        // 忽略 sqlite 尚未就绪时的读取异常
    }

    return rawCmds
        .filter(cmd => !(cmd.meta?.tier === "library" && !dbMeta.has(cmd.id.toLowerCase())))
        .map((cmd, idx) => {
            const key = cmd.id.toLowerCase();
            const saved = layoutMap.get(key);
            const meta = dbMeta.get(key);
            const category = saved?.category
                ? normalizeCommandCategory(saved.category)
                : normalizeCommandCategory(cmd.meta?.category);
            const sortOrder = saved?.sortOrder ?? (idx + 1) * 10;
            const displayName = meta?.label || getLayer2CommandDisplayName(cmd.id, cmd.name);
            const description = meta?.description || cmd.description || (category === "interactive" ? "交互命令" : "系统命令");
            return {
                cmd,
                displayName,
                description,
                category,
                sortOrder,
                isDefault: seedIds.has(cmd.id),
                rowId: meta?.rowId,
                script: meta?.script || undefined,
                inputMapping: meta?.inputMapping || undefined
            };
        })
        .sort((a, b) => a.sortOrder - b.sortOrder);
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
    await initSystemTables();
    const { db } = await getSqliteEngine();
    if (item.rowId) {
        db.run(`UPDATE "command-db" SET "${column}" = ?, _updated = ? WHERE rowID = ?;`, [value, Date.now(), item.rowId]);
    } else {
        db.run(`UPDATE "command-db" SET "${column}" = ?, _updated = ? WHERE "Command ID" = ?;`, [value, Date.now(), item.cmd.id]);
    }
    const def = commandRegistry.getCommand(item.cmd.id);
    if (def) {
        if (column === "主键") def.name = value;
        else def.description = value;
    }
    await saveMetaToStorage();
    await refreshSupertagRegistry();
}

export async function deleteWorkbenchCommandRecord(item: WorkbenchCommandItem): Promise<void> {
    const { db } = await getSqliteEngine();
    if (item.rowId) {
        db.run(`DELETE FROM "command-db" WHERE rowID = ?;`, [item.rowId]);
    }
    db.run(`DELETE FROM "command-db" WHERE "Command ID" = ?;`, [item.cmd.id]);
    if (item.cmd.id.startsWith("composite.") || item.cmd.id.startsWith("pipeline.") || item.cmd.id.startsWith("user.")) {
        commandRegistry.unregisterCommand(item.cmd.id);
    }
    await saveMetaToStorage();
    await refreshSupertagRegistry();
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
    await initSystemTables();
    const { db } = await getSqliteEngine();
    db.run(`DELETE FROM "supertag-db" WHERE lower("主键") = ?;`, [clean]);
    await supertagBinder.setPref(clean, "");
    if (tag.selectedAvId) {
        if (supertagAVProjector.isVirtualProjection(tag.selectedAvId)) {
            await supertagAVProjector.unbindTagFromAV(tag.selectedAvId);
        }
        await deleteHostedAvSubdoc(tag.selectedAvId);
    }
    await saveMetaToStorage();
    await refreshSupertagRegistry();
}

export async function saveTagDescription(tag: UnifiedSupertagDefinition, trimmed: string): Promise<void> {
    const clean = tag.typeName.replace(/^#+/, "").trim().toLowerCase();
    await initSystemTables();
    const { db } = await getSqliteEngine();
    const exists = db.exec(`SELECT rowID FROM "supertag-db" WHERE lower("主键") = ? LIMIT 1;`, [clean]);
    if (!exists.length || !exists[0].values.length) {
        await insertOrUpdateSupertagDbRecord(clean);
    }
    db.run(`UPDATE "supertag-db" SET "Description" = ?, _updated = ? WHERE lower("主键") = ?;`, [trimmed, Date.now(), clean]);
    await saveMetaToStorage();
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
