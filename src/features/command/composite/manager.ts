/**
 * composite/manager.ts
 * 复合命令注册管理：Command-DB 的 "Composite" 列存统一规则脚本（script-dsl），
 * 读取后注册为 composite.* 命令，执行走统一引擎 runRuleScript。
 */

import { Dialog, showMessage } from "siyuan";
import { getSqliteEngine } from "../../sqlite/sqlite-manager";
import { saveMetaToStorage } from "../indexos/command-sqlite";
import { commandRegistry } from "../registry/command-registry";
import type { CommandContext } from "../command-dispatcher";
import { runRuleScript } from "./engine";
import { parseRuleScript, type RuleScript } from "./script-dsl";
import { inspectCompositeSteps } from "./composite-step-schema";

const registeredComposites = new Set<string>();
const compositeFingerprints = new Map<string, string>();

/** 由 AV 行 ID 派生稳定的短哈希后缀（避免与思源 block id 格式混淆） */
function shortHash(input: string): string {
    let h1 = 0xdeadbeef ^ input.length;
    let h2 = 0x41c6ce57 ^ input.length;
    for (let i = 0; i < input.length; i++) {
        const ch = input.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return ((h2 >>> 0).toString(36) + (h1 >>> 0).toString(36)).slice(0, 10);
}

/** 复合命令 ID：composite. + 短哈希（不含时间戳-连字符模式，避免与 block id 误判） */
export function compositeCommandId(rowId: string): string {
    return `composite.${shortHash(rowId)}`;
}
export const pipelineCommandId = compositeCommandId;

export function unregisterAllComposites(): void {
    for (const id of registeredComposites) {
        commandRegistry.unregisterCommand(id);
    }
    registeredComposites.clear();
    compositeFingerprints.clear();
}
export const unregisterAllPipelines = unregisterAllComposites;

/** 注册（或更新）一个复合命令。executor 闭包携带脚本，并将暴露的 Input / Output 注册进 commandRegistry。 */
export function registerCompositeCommand(
    id: string,
    name: string,
    script: string,
    globalParams: string,
    globalOutputs: string = ""
): string {
    const fingerprint = `${name}:::${script}:::${globalParams}:::${globalOutputs}`;
    if (compositeFingerprints.get(id) === fingerprint && commandRegistry.hasCommand(id)) {
        return id; // 指纹未变且命令存在，静默跳过重复注销/注册，避免控制台刷屏
    }

    if (commandRegistry.getCommand(id)) {
        commandRegistry.unregisterCommand(id);
    }
    compositeFingerprints.set(id, fingerprint);

    const parsedInputs = parseGlobalParams(globalParams);
    const parsedOutputs = parseGlobalParams(globalOutputs);
    const rule = parseRuleScript(script);
    const stepSchemas = rule ? inspectCompositeSteps(rule) : [];

    // 从步骤 Schema 中反查暴露入参的完整类型定义
    const paramsList: any[] = [];
    for (const [key, val] of Object.entries(parsedInputs)) {
        let matchedType = "string";
        let matchedDesc = "";
        for (const s of stepSchemas) {
            const found = s.params.find(p => p.key === key);
            if (found) {
                matchedType = found.type || "string";
                matchedDesc = found.label || "";
                break;
            }
        }
        paramsList.push({
            key,
            type: matchedType,
            paramMode: "template",
            default: val !== undefined && val !== null ? String(val) : "",
            description: matchedDesc
        });
    }

    // 组装导出的出参列表（若显式配置了 Output，则只导出勾选的键）
    const outputsList: any[] = [];
    const outputEntries = Object.entries(parsedOutputs);
    if (outputEntries.length > 0) {
        for (const [key, aliasVal] of outputEntries) {
            let matchedType = "string";
            let matchedLabel = key;
            for (const s of stepSchemas) {
                const found = s.outputs.find(o => o.key === key);
                if (found) {
                    matchedType = found.type || "string";
                    matchedLabel = found.label || key;
                    break;
                }
            }
            outputsList.push({
                key,
                label: matchedLabel,
                type: matchedType,
                default: String(aliasVal || `{{var.${key}}}`)
            });
        }
    }

    commandRegistry.registerCommand({
        id,
        name,
        description: `复合命令：${name}`,
        dispatch: {
            method: "custom",
            executor: async (params, ctx) => {
                const merged: Record<string, unknown> = { ...parsedInputs, ...(params || {}) };
                const runCtx: CommandContext = {
                    ...ctx,
                    vars: { ...((ctx as any).vars || {}), ...merged }
                };
                const result = await runRuleScript(script, runCtx);
                return result.success
                    ? { success: true, method: "custom", detail: "composite ok", value: result.vars, outputs: result.vars }
                    : { success: false, method: "custom", detail: result.detail || "composite failed" };
            }
        },
        params: paramsList,
        outputs: outputsList,
        constraints: { environment: "universal", targetScope: "any" },
        meta: { contextNeed: "none", category: "custom", source: "user", plugin: "composite" }
    });
    registeredComposites.add(id);
    return id;
}
export const registerPipelineCommand = registerCompositeCommand;

function parseGlobalParams(raw: string): Record<string, unknown> {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        return typeof parsed === "object" && parsed !== null ? parsed : {};
    } catch {
        return {};
    }
}

function cleanJsonOrEmpty(jsonStr?: string): string {
    if (!jsonStr) return "";
    const trimmed = jsonStr.trim();
    if (!trimmed || trimmed === "{}" || trimmed === "null") return "";
    try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed === "object" && parsed !== null && Object.keys(parsed).length === 0) return "";
    } catch (_) {}
    return trimmed;
}

/** 在 Command-DB 创建一行复合命令记录（自动填充 Input, Output, Composite） */
export async function createCompositeRow(
    name: string,
    script: string,
    inputParams?: string,
    outputParams?: string
): Promise<string> {
    const rule = parseRuleScript(script);
    let finalInputJson = inputParams || "";
    let finalOutputJson = outputParams;

    if (finalOutputJson === undefined && rule) {
        const stepSchemas = inspectCompositeSteps(rule);
        const defaultOutputs: Record<string, string> = {};
        for (const s of stepSchemas) {
            for (const o of s.outputs) {
                defaultOutputs[o.key] = o.canonicalToken;
            }
        }
        finalOutputJson = Object.keys(defaultOutputs).length > 0 ? JSON.stringify(defaultOutputs, null, 2) : "";
    }

    // @ts-ignore
    const rowId = (window as any).Lute?.NewNodeID?.() || `comp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const commandId = compositeCommandId(rowId);

    const { db } = await getSqliteEngine();

    // 确保 Composite 字段存在
    try {
        const pragma = db.exec(`PRAGMA table_info("command-db");`);
        const cols = (pragma[0]?.values || []).map((v: any) => String(v[1]));
        if (!cols.includes("Composite")) {
            db.run(`ALTER TABLE "command-db" ADD COLUMN "Composite" TEXT DEFAULT '';`);
        }
    } catch (_) {}

    db.run(
        `INSERT INTO "command-db" (rowID, "主键", "Command ID", "Input", "Output", "Composite", _updated) VALUES (?, ?, ?, ?, ?, ?, ?);`,
        [rowId, name, commandId, cleanJsonOrEmpty(finalInputJson), cleanJsonOrEmpty(finalOutputJson), script, Date.now()]
    );

    await saveMetaToStorage();
    return rowId;
}
export const createPipelineRow = createCompositeRow;

/** 读取一行复合命令的脚本与 Input/Output */
export async function readCompositeRow(rowId: string): Promise<{
    name: string;
    script: string;
    inputStr: string;
    outputStr: string;
    rule: RuleScript | null;
} | null> {
    try {
        const { db } = await getSqliteEngine();
        const tblCheck = db.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='command-db';`);
        if (tblCheck.length === 0 || tblCheck[0].values.length === 0) return null;

        const pragma = db.exec(`PRAGMA table_info("command-db");`);
        const cols = (pragma[0]?.values || []).map((v: any) => String(v[1]));
        if (!cols.includes("Composite")) return null;

        const rows = db.exec(`SELECT "主键", "Composite", "Input", "Output" FROM "command-db" WHERE rowID = ?`, [rowId]);
        if (rows.length === 0 || rows[0].values.length === 0) return null;
        const r = rows[0].values[0];
        const name = String(r[0] || "");
        const script = String(r[1] || "").trim();
        const inputStr = String(r[2] || "");
        const outputStr = String(r[3] || "");

        if (!script) return null;
        return { name, script, inputStr, outputStr, rule: parseRuleScript(script) };
    } catch (e) {
        console.error("[Composite] readCompositeRow failed:", e);
        return null;
    }
}
export const readPipelineRow = readCompositeRow;

/** 更新一行复合命令的名称、脚本与 Input/Output */
export async function updateCompositeRow(
    rowId: string,
    name: string,
    script: string,
    inputParams?: string,
    outputParams?: string
): Promise<void> {
    const rule = parseRuleScript(script);
    let finalInputJson = inputParams !== undefined ? inputParams : "";
    let finalOutputJson = outputParams;

    if (finalOutputJson === undefined && rule) {
        const stepSchemas = inspectCompositeSteps(rule);
        const defaultOutputs: Record<string, string> = {};
        for (const s of stepSchemas) {
            for (const o of s.outputs) {
                defaultOutputs[o.key] = o.canonicalToken;
            }
        }
        finalOutputJson = Object.keys(defaultOutputs).length > 0 ? JSON.stringify(defaultOutputs, null, 2) : "";
    }

    const { db } = await getSqliteEngine();

    // 确保 Composite 字段存在
    try {
        const pragma = db.exec(`PRAGMA table_info("command-db");`);
        const cols = (pragma[0]?.values || []).map((v: any) => String(v[1]));
        if (!cols.includes("Composite")) {
            db.run(`ALTER TABLE "command-db" ADD COLUMN "Composite" TEXT DEFAULT '';`);
        }
    } catch (_) {}

    db.run(
        `UPDATE "command-db" SET "主键" = ?, "Input" = ?, "Output" = ?, "Composite" = ?, _updated = ? WHERE rowID = ?;`,
        [name, cleanJsonOrEmpty(finalInputJson), cleanJsonOrEmpty(finalOutputJson), script, Date.now(), rowId]
    );

    await saveMetaToStorage();
}
export const updatePipelineRow = updateCompositeRow;

/** 从 Command-DB 同步所有复合命令脚本并注册 */
export async function syncCompositesFromCommandDb(): Promise<void> {
    try {
        const { db } = await getSqliteEngine();
        const tblCheck = db.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='command-db';`);
        if (tblCheck.length === 0 || tblCheck[0].values.length === 0) return;

        const pragma = db.exec(`PRAGMA table_info("command-db");`);
        const cols = (pragma[0]?.values || []).map((v: any) => String(v[1]));
        if (!cols.includes("Composite")) return;

        const rows = db.exec(`SELECT rowID, "主键", "Composite", "Input", "Command ID", "Output" FROM "command-db" WHERE "Composite" IS NOT NULL AND "Composite" != ''`);
        if (rows.length === 0 || rows[0].values.length === 0) return;

        const validIds = new Set<string>();

        for (const row of rows[0].values) {
            const rowId = String(row[0] || "");
            const label = String(row[1] || "");
            const script = String(row[2] || "").trim();
            const globalParams = String(row[3] || "");
            const storedCmdId = String(row[4] || "").trim();
            const globalOutputs = String(row[5] || "");
            if (!rowId || !script) continue;
            const rule = parseRuleScript(script);
            if (!rule) {
                console.warn(`[Composite] 跳过无法解析的脚本行 "${label}"`);
                continue;
            }
            const commandId = (storedCmdId.startsWith("composite.") || storedCmdId.startsWith("pipeline."))
                ? storedCmdId
                : compositeCommandId(rowId);
            registerCompositeCommand(commandId, rule.name || label || rowId, script, globalParams, globalOutputs);
            validIds.add(commandId);
        }

        // 仅移除数据库中已物理删除的复合命令，杜绝每次全量清空导致的控制台刷屏
        for (const registeredId of Array.from(registeredComposites)) {
            if (!validIds.has(registeredId)) {
                commandRegistry.unregisterCommand(registeredId);
                registeredComposites.delete(registeredId);
                compositeFingerprints.delete(registeredId);
            }
        }
    } catch (e) {
        console.error("[Composite] syncCompositesFromCommandDb failed:", e);
    }
}
export const syncPipelinesFromCommandDb = syncCompositesFromCommandDb;

/** 自动生成不重复的复合命令默认名称（复合命令 1, 复合命令 2, ...） */
export function generateUniqueCompositeName(): string {
    const existingNames = new Set(commandRegistry.getAllCommands().map(c => c.name.trim()));
    let index = 1;
    while (existingNames.has(`复合命令 ${index}`) || existingNames.has(`复合命令${index}`)) {
        index++;
    }
    return `复合命令 ${index}`;
}
export const generateUniquePipelineName = generateUniqueCompositeName;

/** 打开复合命令编辑器（新建） */
export function openCompositeEditor(
    initialTab: "steps" | "input" | "output" = "steps",
    onCreated?: (rowId: string, name: string) => void
): void {
    const dialog = new Dialog({
        title: "创建复合命令 (Composite Command)",
        content: `<div id="composite-editor-container" style="height: 100%;"></div>`,
        width: "680px",
        height: "720px"
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector('.b3-dialog__header')?.remove();

    import("./CompositeEditorDialog.svelte").then(m => {
        new m.default({
            target: dialog.element.querySelector("#composite-editor-container")!,
            props: { dialog, initialTab, onCreated }
        });
    }).catch(e => {
        console.error("[Composite] Failed to load editor:", e);
        showMessage("加载复合命令编辑器失败", 5000, "error");
        dialog.destroy();
    });
}
export const openPipelineEditor = openCompositeEditor;

/** 打开复合命令编辑器（编辑已有行） */
export function openCompositeEditorForRow(
    rowId: string, 
    initialScript: string, 
    initialTab: "steps" | "input" | "output" = "steps",
    onSaved?: (rowId: string, name: string) => void
): void {
    const dialog = new Dialog({
        title: "编辑复合命令 (Composite)",
        content: `<div id="composite-editor-container" style="height: 100%;"></div>`,
        width: "680px",
        height: "720px"
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector('.b3-dialog__header')?.remove();

    import("./CompositeEditorDialog.svelte").then(m => {
        new m.default({
            target: dialog.element.querySelector("#composite-editor-container")!,
            props: { dialog, initialScript, editRowId: rowId, initialTab, onCreated: onSaved }
        });
    }).catch(e => {
        console.error("[Composite] Failed to load editor:", e);
        showMessage("加载复合命令编辑器失败", 5000, "error");
        dialog.destroy();
    });
}
export const openPipelineEditorForRow = openCompositeEditorForRow;
