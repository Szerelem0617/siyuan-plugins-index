import { Dialog, showMessage } from "siyuan";
import { getSqliteEngine } from "../../sqlite/sqlite-manager";
import UnifiedSupertagConfigDialog from "./dialogs/UnifiedSupertagConfigDialog.svelte";
import PresetSupertagImportDialog from "./dialogs/PresetSupertagImportDialog.svelte";
import { getSupertagDbRecords } from "../../unified-attributes/core/supertag-entity";
import { initSystemTables, saveMetaToStorage } from "../indexos/command-sqlite";

export function openPresetSupertagImportDialog(onImportedCallback?: () => void) {
    const dialog = new Dialog({
        title: "导入预设超级标签 (Preset Supertags)",
        content: `<div id="preset-supertag-import-container" style="height: 100%;"></div>`,
        width: "560px",
        height: "540px",
        destroyCallback: () => {}
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector('.b3-dialog__header')?.remove();

    new PresetSupertagImportDialog({
        target: dialog.element.querySelector("#preset-supertag-import-container")!,
        props: {
            dialog,
            onImported: async () => {
                const { refreshSupertagRegistry } = await import("../utils/sync-service");
                await refreshSupertagRegistry();
                window.dispatchEvent(new CustomEvent("index-plugin-refresh-supertags"));
                if (onImportedCallback) onImportedCallback();
            }
        }
    });
}

/**
 * 向 supertag-db 核心表中插入或更新一条 Supertag 记录 (SQL-First 单一真理源)
 */
export async function insertOrUpdateSupertagDbRecord(
    tag: string,
    options?: { manual?: string; auto?: string; relatedAv?: string; scope?: "entity" | "both" | "block"; sortOrder?: number }
): Promise<void> {
    const cleanTag = tag.replace(/^#+/, "").trim().toLowerCase();
    if (!cleanTag) return;

    await initSystemTables();
    const { db } = await getSqliteEngine();

    const manualVal = options?.manual || "";
    const autoVal = options?.auto || "";
    const relatedAvVal = options?.relatedAv || "";
    const scopeVal = options?.scope || "entity";
    const sortOrderVal = options?.sortOrder ?? 1000;

    const rowCheck = db.exec(`SELECT rowID FROM "supertag-db" WHERE LOWER("主键") = ? OR LOWER("主键") = ?;`, [cleanTag, '#' + cleanTag]);
    if (rowCheck.length > 0 && rowCheck[0].values.length > 0) {
        db.run(
            `UPDATE "supertag-db" SET "Manual" = ?, "Auto" = ?, "Related av" = COALESCE(NULLIF(?, ''), "Related av"), "Scope" = ?, _updated = ? WHERE LOWER("主键") = ? OR LOWER("主键") = ?;`,
            [manualVal, autoVal, relatedAvVal, scopeVal, Date.now(), cleanTag, '#' + cleanTag]
        );
    } else {
        const newRowId = `tag_${Date.now()}_${cleanTag}`;
        db.run(
            `INSERT INTO "supertag-db" (rowID, "主键", "Manual", "Auto", "Related av", "Scope", "SortOrder", _updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
            [newRowId, cleanTag, manualVal, autoVal, relatedAvVal, scopeVal, sortOrderVal, Date.now()]
        );
    }

    await saveMetaToStorage();
}

/**
 * 根据标签名直接打开 Supertag 统一聚合配置中心（用于超级标签管理器及全局触发）
 */
export async function openSupertagUnifiedConfigByTag(
    supertag: string,
    initialTab: "manual" | "auto" = "manual"
) {
    const cleanTag = supertag.replace(/^#+/, "").trim().toLowerCase();
    let currentManualVal = "";
    let currentAutoVal = "";
    let relatedAvId = "";

    try {
        const { getUnifiedSupertagList } = await import("../../unified-attributes/core/supertag-entity");
        const allList = await getUnifiedSupertagList();
        const found = allList.find(item => item.typeName.toLowerCase() === cleanTag);
        if (found) {
            relatedAvId = found.selectedAvId || "";
            currentAutoVal = found.conditionalScript || "";
        }
        const records = await getSupertagDbRecords();
        const rec = records.find(r => r.typeTag.toLowerCase() === cleanTag);
        if (rec) {
            currentManualVal = rec.manual || "";
            currentAutoVal = rec.auto || "";
            if (rec.relatedAv) relatedAvId = rec.relatedAv;
        }
    } catch (e) {
        console.warn("[Supertag-UnifiedConfig] Failed to fetch existing supertag records:", e);
    }

    const dialog = new Dialog({
        title: `⚡ Supertag #${cleanTag} 配置中心`,
        content: `<div id="unified-supertag-config-container" style="height: 100%; min-height: 0; display: flex; flex-direction: column; overflow: hidden;"></div>`,
        width: "840px",
        height: "720px"
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector('.b3-dialog__header')?.remove();

    new UnifiedSupertagConfigDialog({
        target: dialog.element.querySelector("#unified-supertag-config-container")!,
        props: {
            dialog,
            supertag: cleanTag,
            initialTab,
            currentManualVal,
            currentAutoVal,
            onSave: async ({ manual, auto }) => {
                const cleanManual = (manual === "[]" || !manual) ? "" : manual.trim();
                const cleanAuto = (auto || "").trim();

                // 1. 同步更新 SQLite 内存系统表并持久化 (SQL-First 单一真理源，即开即用)
                await initSystemTables();
                const { db } = await getSqliteEngine();

                const rowCheck = db.exec(`SELECT rowID FROM "supertag-db" WHERE LOWER("主键") = ? OR LOWER("主键") = ?;`, [cleanTag, '#' + cleanTag]);
                if (rowCheck.length > 0 && rowCheck[0].values.length > 0) {
                    db.run(
                        `UPDATE "supertag-db" SET "Manual" = ?, "Auto" = ?, "Related av" = COALESCE(NULLIF(?, ''), "Related av"), _updated = ? WHERE LOWER("主键") = ? OR LOWER("主键") = ?;`,
                        [cleanManual, cleanAuto, relatedAvId, Date.now(), cleanTag, '#' + cleanTag]
                    );
                } else {
                    const newRowId = `tag_${Date.now()}_${cleanTag}`;
                    db.run(
                        `INSERT INTO "supertag-db" (rowID, "主键", "Manual", "Auto", "Related av", _updated) VALUES (?, ?, ?, ?, ?, ?);`,
                        [newRowId, cleanTag, cleanManual, cleanAuto, relatedAvId, Date.now()]
                    );
                }

                await saveMetaToStorage();

                // 2. 立即刷新注册表并通知 UI 重新加载
                const { refreshSupertagRegistry } = await import("../utils/sync-service");
                await refreshSupertagRegistry();
                window.dispatchEvent(new CustomEvent("index-plugin-refresh-supertags"));
                showMessage(`✓ 已成功保存 #${cleanTag} 配置`);
            }
        }
    });
}
