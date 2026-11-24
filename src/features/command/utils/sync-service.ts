import { post } from "../../../shared/api-client/request";
import { getSqliteEngine } from "../../sqlite/sqlite-manager";
import { initSystemTables } from "../indexos/command-sqlite";
import { getSeedCommandRows, getSeedSupertagRows } from "../indexos/seed-data";
import { syncCompositesFromCommandDb } from "../composite/manager";
import { parseManualConfig, type ManualCommandEntry } from "./manual-config";
import { parseSupertags } from "../../unified-attributes/core/supertag-diff";
import { 
    setCommandBindings,
    setSupertagRegistry,
    SUPERTAG_REGISTRY,
    globalSupertagsCache,
    type CommandBinding,
    type SupertagCommand
} from "../registration";
import { commandRegistry } from "../registry/command-registry";

/**
 * Preload supertags mapping into cache.
 */
export async function syncGlobalSupertagsCache() {
    try {
        const res = await post("/api/query/sql", {
            stmt: "SELECT block_id, value FROM attributes WHERE name = 'custom-supertags'"
        });
        const rows = res?.data || res || [];
        globalSupertagsCache.clear();
        if (Array.isArray(rows)) {
            for (const row of rows) {
                const blockId = row.block_id;
                const value = row.value;
                if (blockId && value) {
                    globalSupertagsCache.set(blockId, parseSupertags(value));
                }
            }
        }
    } catch (e) {
        console.error("[Supertag-Cache] Failed to sync supertags cache:", e);
    }
}

/**
 * 刷新 Supertag 注册表：优先直接从 SQLite 内存系统核心表 (command-db & supertag-db) 加载
 * 保证不论是否在思源建库，SQL 始终为唯一高效真理源
 */
export async function refreshSupertagRegistry() {
    let success = false;
    try {
        await initSystemTables();
        const coreOk = await refreshRegistryFromSqliteCore();
        if (coreOk && SUPERTAG_REGISTRY.length > 0) {
            success = true;
        }
    } catch (e) {
        console.warn("[Supertag Sync] SQLite core check failed, using seed data fallback:", e);
    }

    if (!success) {
        // 兜底：从 seed-data.ts 常量构建
        refreshRegistryFromSeed();
    }

    // 触发前端编辑器重新渲染 Supertag 与 Virtual Buttons
    try {
        const { SupertagRenderer } = await import("../../unified-attributes/renderer/SupertagRenderer");
        const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
        const editorEl = activeProtyle?.element || document.querySelector(".protyle-content") || document.body;
        if (editorEl) {
            SupertagRenderer.renderBlockTags(editorEl as HTMLElement);
        }
    } catch (_) {}

    // 加载并注册复合命令（Pipeline）
    await syncCompositesFromCommandDb();
}

/**
 * 核心路径：直接从 SQLite 内存系统表 (command-db & supertag-db) 构建 Layer 2/3 注册表
 */
async function refreshRegistryFromSqliteCore(): Promise<boolean> {
    try {
        const { db } = await getSqliteEngine();
        const cmdCheck = db.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='command-db';`);
        const tagCheck = db.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='supertag-db';`);
        if (cmdCheck.length === 0 || tagCheck.length === 0) return false;

        const cmdRes = db.exec(`SELECT rowID, "主键", "Command ID", "Input", "Output" FROM "command-db";`);
        const newCommandBindings: Record<string, CommandBinding> = {};
        if (cmdRes.length > 0 && cmdRes[0].values.length > 0) {
            for (const row of cmdRes[0].values) {
                const label = String(row[1] || "").trim();
                const cmdId = String(row[2] || "").trim();
                const inputMap = String(row[3] || "").trim();
                const outputMap = String(row[4] || "").trim();
                if (label && cmdId) {
                    newCommandBindings[label] = {
                        methodName: label,
                        commandRef: cmdId,
                        inputMapping: inputMap,
                        outputMapping: outputMap
                    };
                }
            }
        }
        setCommandBindings(newCommandBindings);

        const tagRes = db.exec(`SELECT rowID, "主键", "Manual", "Auto" FROM "supertag-db";`);
        const newRegistry: SupertagCommand[] = [];
        if (tagRes.length > 0 && tagRes[0].values.length > 0) {
            for (const row of tagRes[0].values) {
                const cleanTag = String(row[1] || "").replace(/\\/g, "").replace(/#/g, "").split("|")[0].split("(")[0].trim().toLowerCase();
                if (!cleanTag) continue;

                const manualStr = String(row[2] || "");
                const autoScript = String(row[3] || "");

                const findBinding = (token: string) => {
                    if (!token) return undefined;
                    const lower = token.toLowerCase();
                    const exact = Object.values(newCommandBindings).find(b => b.commandRef && b.commandRef.toLowerCase() === lower);
                    if (exact) return exact;
                    const byName = Object.values(newCommandBindings).find(b => b.methodName && b.methodName.toLowerCase() === lower);
                    if (byName) return byName;

                    const sysCmd = commandRegistry.getCommand(token) || commandRegistry.findByNameOrId(token);
                    if (sysCmd) {
                        const hasOutputs = sysCmd.outputs && sysCmd.outputs.length > 0;
                        return {
                            methodName: sysCmd.name,
                            commandRef: sysCmd.id,
                            inputMapping: "",
                            outputMapping: hasOutputs ? "{}" : ""
                        };
                    }
                    return undefined;
                };

                const manualEntries = parseManualConfig(manualStr);
                const pushEntry = (entry: ManualCommandEntry, location: "IconMenu" | "Slash" | "Button" | "VirtualButton") => {
                    const cmdId = entry?.id || (entry as any)?.commandRef;
                    if (!cmdId) return;
                    const found = findBinding(cmdId);
                    if (found) {
                        const hasParams = entry.params && Object.keys(entry.params).length > 0;
                        const inputMapping = hasParams ? JSON.stringify(entry.params) : found.inputMapping;
                        if (!newRegistry.some(r => r.typeTag === cleanTag && r.commandRef === found.commandRef && r.uiLocation === location)) {
                            newRegistry.push({
                                typeTag: cleanTag,
                                methodName: entry.buttonLabel || found.methodName,
                                commandRef: found.commandRef,
                                inputMapping,
                                outputMapping: found.outputMapping,
                                uiLocation: location,
                                condition: entry.condition || entry.blockFilter,
                                blockFilter: entry.condition || entry.blockFilter,
                                buttonLabel: entry.buttonLabel,
                                conditionalScript: autoScript
                            });
                        }
                    }
                };
                for (const e of manualEntries) {
                    if (e.showInMenu) pushEntry(e, "IconMenu");
                    if (e.showInSlash) pushEntry(e, "Slash");
                    if (e.showInButton) pushEntry(e, "Button");
                    if (e.showInVirtualButton) pushEntry(e, "VirtualButton");
                }

                if (autoScript) {
                    const matches = String(autoScript).matchAll(/dispatch\(\s*["']([^"']+)["']/g);
                    for (const m of matches) {
                        const cmdRef = m[1];
                        const foundCmd = Object.values(newCommandBindings).find(c => c.commandRef === cmdRef);
                        if (foundCmd
                            && !newRegistry.some(r => r.typeTag === cleanTag && r.commandRef === foundCmd.commandRef && r.uiLocation === "IconMenu")
                            && !newRegistry.some(r => r.typeTag === cleanTag && r.commandRef === foundCmd.commandRef)) {
                            newRegistry.push({ typeTag: cleanTag, methodName: foundCmd.methodName, commandRef: foundCmd.commandRef, inputMapping: foundCmd.inputMapping, outputMapping: foundCmd.outputMapping, uiLocation: "BoundOnly", conditionalScript: autoScript });
                        }
                    }
                }

                if (!newRegistry.some(r => r.typeTag === cleanTag)) {
                    newRegistry.push({ typeTag: cleanTag, methodName: "", commandRef: "", inputMapping: "", outputMapping: "", uiLocation: "IconMenu", conditionalScript: autoScript });
                }
            }
        }
        setSupertagRegistry(newRegistry);
        return true;
    } catch (e) {
        console.warn("[Supertag Sync] refreshRegistryFromSqliteCore error:", e);
        return false;
    }
}

/**
 * 种子回退路径：从 seed-data.ts 常量构建 Layer 2/3 注册表。
 * 解析规则与 SQLite 核心保持一致
 * （Icon Menu 精确/模糊匹配 + Conditional 脚本 dispatch 引用 + 兜底注册标签）。
 */
function refreshRegistryFromSeed() {
    const newCommandBindings: Record<string, CommandBinding> = {};
    for (const row of getSeedCommandRows()) {
        const label = row.label.trim();
        if (label && row.commandID) {
            newCommandBindings[label] = {
                methodName: label,
                commandRef: row.commandID.trim(),
                inputMapping: row.inputMapping.trim(),
                outputMapping: row.outputMapping.trim()
            };
        }
    }
    setCommandBindings(newCommandBindings);

    const newRegistry: SupertagCommand[] = [];
    for (const row of getSeedSupertagRows()) {
        const cleanTag = row.supertag.replace(/\\/g, "").replace(/#/g, "").split("|")[0].split("(")[0].trim().toLowerCase();
        if (!cleanTag) continue;

        const findBinding = (token: string) => {
            if (!token) return undefined;
            const lower = token.toLowerCase();
            const exact = Object.values(newCommandBindings).find(b => b.commandRef && b.commandRef.toLowerCase() === lower);
            if (exact) return exact;
            const byName = Object.values(newCommandBindings).find(b => b.methodName && b.methodName.toLowerCase() === lower);
            if (byName) return byName;

            const sysCmd = commandRegistry.getCommand(token);
            if (sysCmd) {
                const hasOutputs = sysCmd.outputs && sysCmd.outputs.length > 0;
                return {
                    methodName: sysCmd.name,
                    commandRef: sysCmd.id,
                    inputMapping: "",
                    outputMapping: hasOutputs ? "{}" : ""
                };
            }
            return undefined;
        };

        // 1. Manual 列：4 态分流分发
        const manualEntries = parseManualConfig(row.manual || row.iconMenu || "");
        const autoScript = row.auto || row.conditional || "";
        const pushEntry = (entry: ManualCommandEntry, uiLocation: "IconMenu" | "Slash" | "Button" | "VirtualButton") => {
            const cmdInfo = findBinding(entry.id);
            if (!cmdInfo) return;
            const hasParams = entry.params && Object.keys(entry.params).length > 0;
            const inputMapping = hasParams ? JSON.stringify(entry.params) : cmdInfo.inputMapping;
            if (!newRegistry.some(r => r.typeTag === cleanTag && r.commandRef === cmdInfo.commandRef && r.uiLocation === uiLocation)) {
                newRegistry.push({
                    typeTag: cleanTag,
                    methodName: cmdInfo.methodName,
                    commandRef: cmdInfo.commandRef,
                    inputMapping,
                    outputMapping: cmdInfo.outputMapping,
                    uiLocation,
                    condition: entry.condition || entry.blockFilter,
                    blockFilter: entry.condition || entry.blockFilter,
                    buttonLabel: entry.buttonLabel,
                    conditionalScript: autoScript
                });
            }
        };
        for (const e of manualEntries) {
            if (e.showInMenu) pushEntry(e, "IconMenu");
            if (e.showInSlash) pushEntry(e, "Slash");
            if (e.showInButton) pushEntry(e, "Button");
            if (e.showInVirtualButton) pushEntry(e, "VirtualButton");
        }

        // 2. Auto 规则脚本中的 dispatch 引用：标记为 BoundOnly
        if (autoScript) {
            const matches = String(autoScript).matchAll(/dispatch\(\s*["']([^"']+)["']/g);
            for (const m of matches) {
                const cmdRef = m[1];
                const foundCmd = Object.values(newCommandBindings).find(c => c.commandRef === cmdRef);
                if (foundCmd
                    && !newRegistry.some(r => r.typeTag === cleanTag && r.commandRef === foundCmd.commandRef && r.uiLocation === "IconMenu")
                    && !newRegistry.some(r => r.typeTag === cleanTag && r.commandRef === foundCmd.commandRef)) {
                    newRegistry.push({ typeTag: cleanTag, methodName: foundCmd.methodName, commandRef: foundCmd.commandRef, inputMapping: foundCmd.inputMapping, outputMapping: foundCmd.outputMapping, uiLocation: "BoundOnly", conditionalScript: autoScript });
                }
            }
        }

        // 3. 确保标签本身已注册（即使没有绑定任何命令）
        if (!newRegistry.some(r => r.typeTag === cleanTag)) {
            newRegistry.push({ typeTag: cleanTag, methodName: "", commandRef: "", inputMapping: "", outputMapping: "", uiLocation: "IconMenu", conditionalScript: autoScript });
        }
    }
    setSupertagRegistry(newRegistry);
}

export const syncService = {
    refreshSupertagRegistry,
    syncGlobalSupertagsCache
};
