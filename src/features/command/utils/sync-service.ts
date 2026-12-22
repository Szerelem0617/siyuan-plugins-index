import { post } from "../../../shared/api-client/request";
import { commandStore } from "../store/command-store";
import { supertagStore } from "../../unified-attributes/store/supertag-store";
import { syncCompositesFromCommandDb } from "../composite/manager";
import { deriveShortTagButtonLabel, type SupertagRule } from "./supertag-rules";
import { parseSupertags } from "../../unified-attributes/core/supertag-diff";
import {
    setSupertagRegistry,
    globalSupertagsCache,
    type SupertagCommand
} from "../registration";

/**
 * 预热全库块级 custom-supertags 映射缓存（来自思源原生 C++ SQLite attributes 表）
 */
export async function syncGlobalSupertagsCache() {
    try {
        const res = await post("/api/query/sql", {
            stmt: "SELECT block_id, value FROM attributes WHERE name = 'custom-supertags'"
        });
        const rows = Array.isArray(res) ? res : (res?.data || []);
        globalSupertagsCache.clear();
        for (const row of rows) {
            if (row.block_id && row.value) {
                const tags = parseSupertags(row.value);
                if (tags.length > 0) {
                    globalSupertagsCache.set(row.block_id, tags);
                }
            }
        }
    } catch (e) {
        console.warn("[Supertag Cache] Failed to sync global supertags cache:", e);
    }
}

/**
 * 刷新 Supertag 运行时命令注册表与复合命令执行器：
 * 直接从纯内存 SupertagStore / CommandStore 同步构建，零 SQLite 往返。
 */
export async function refreshSupertagRegistry() {
    await Promise.all([commandStore.init(), supertagStore.init()]);

    const newRegistry: SupertagCommand[] = [];
    for (const tag of supertagStore.getAll()) {
        pushRulesToRegistry(tag.name, tag.rules, newRegistry);
    }
    setSupertagRegistry(newRegistry);

    try {
        const { SupertagRenderer } = await import("../../unified-attributes/renderer/SupertagRenderer");
        const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
        const editorEl = activeProtyle?.element || document.querySelector(".protyle-content") || document.body;
        if (editorEl) {
            SupertagRenderer.renderBlockTags(editorEl as HTMLElement);
        }
    } catch (_) {}

    await syncCompositesFromCommandDb();
}

function pushRulesToRegistry(cleanTag: string, rules: SupertagRule[], out: SupertagCommand[]) {
    let addedAny = false;
    for (const rule of rules) {
        const triggers = Array.isArray(rule.triggers) ? rule.triggers : [];
        if (!triggers.includes("manual")) continue;
        const script = (rule.script || "").trim();
        if (!script) continue;

        const baseName = (rule.name || "执行动作").trim();
        const cmdRef = `rule:${rule.id}`;
        const locations: string[] = [];
        if (rule.showInSlash !== false) locations.push("Slash");
        if (rule.showInMenu !== false) locations.push("IconMenu");
        if (rule.pinToTag) locations.push("TagAction");
        if (rule.showInButton) locations.push("VirtualButton");

        for (const uiLocation of locations) {
            out.push({
                typeTag: cleanTag,
                methodName: baseName,
                commandRef: cmdRef,
                inputMapping: "",
                outputMapping: "",
                uiLocation,
                condition: rule.condition || "",
                ...(rule.targetTags && rule.targetTags.length > 0
                    ? { targetTags: rule.targetTags, ...(rule.targetMode === "exclude" ? { targetMode: "exclude" as const } : {}) }
                    : {}),
                buttonLabel: uiLocation === "TagAction"
                    ? (rule.tagButtonLabel?.trim() || deriveShortTagButtonLabel(baseName))
                    : baseName,
                script
            });
            addedAny = true;
        }
    }

    if (!addedAny) {
        out.push({
            typeTag: cleanTag,
            methodName: "",
            commandRef: "",
            inputMapping: "",
            outputMapping: "",
            uiLocation: "IconMenu"
        });
    }
}

export const syncService = {
    refreshSupertagRegistry,
    syncGlobalSupertagsCache
};
