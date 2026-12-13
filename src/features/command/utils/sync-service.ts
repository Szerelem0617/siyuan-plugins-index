import { post } from "../../../shared/api-client/request";
import { getSqliteEngine } from "../../sqlite/sqlite-manager";
import { initSystemTables } from "../indexos/command-sqlite";
import { getSeedCommandRows, getSeedSupertagRows } from "../indexos/seed-data";
import { syncCompositesFromCommandDb } from "../composite/manager";
import { parseSupertagRules, deriveShortTagButtonLabel, type SupertagRule } from "./supertag-rules";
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

        const tagRes = db.exec(`SELECT rowID, "主键", "Rules" FROM "supertag-db";`);
        const newRegistry: SupertagCommand[] = [];
        if (tagRes.length > 0 && tagRes[0].values.length > 0) {
            for (const row of tagRes[0].values) {
                const cleanTag = String(row[1] || "").replace(/\\/g, "").replace(/#/g, "").split("|")[0].split("(")[0].trim().toLowerCase();
                if (!cleanTag) continue;
                const rules = parseSupertagRules(String(row[2] || ""));
                pushRulesToRegistry(cleanTag, rules, newRegistry);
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
function pushRulesToRegistry(cleanTag: string, rules: SupertagRule[], newRegistry: SupertagCommand[]) {
    const manualRules = rules.filter(r => r.triggers.includes("manual"));
    const pushRule = (rule: SupertagRule, location: "IconMenu" | "Slash" | "Button" | "TagAction", labelOverride?: string) => {
        if (!newRegistry.some(r => r.typeTag === cleanTag && r.commandRef === rule.id && r.uiLocation === location)) {
            newRegistry.push({
                typeTag: cleanTag,
                methodName: rule.name || "未命名动作",
                commandRef: rule.id,
                inputMapping: "",
                outputMapping: "",
                uiLocation: location,
                condition: rule.condition || undefined,
                blockFilter: rule.condition || undefined,
                buttonLabel: labelOverride || rule.name || undefined,
                script: rule.script
            });
        }
    };
    let pinnedAdded = false;
    for (const rule of manualRules) {
        if (rule.showInMenu) pushRule(rule, "IconMenu");
        if (rule.showInSlash) pushRule(rule, "Slash");
        if (rule.showInButton) pushRule(rule, "Button");
        if (rule.pinToTag && !pinnedAdded) {
            pinnedAdded = true;
            pushRule(rule, "TagAction", deriveShortTagButtonLabel(rule.name, rule.tagButtonLabel));
        }
    }
    if (!newRegistry.some(r => r.typeTag === cleanTag)) {
        newRegistry.push({
            typeTag: cleanTag,
            methodName: "",
            commandRef: "",
            inputMapping: "",
            outputMapping: "",
            uiLocation: "IconMenu"
        });
    }
}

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
        const rules = parseSupertagRules(row.rules || "");
        pushRulesToRegistry(cleanTag, rules, newRegistry);
    }
    setSupertagRegistry(newRegistry);
}

export const syncService = {
    refreshSupertagRegistry,
    syncGlobalSupertagsCache
};
