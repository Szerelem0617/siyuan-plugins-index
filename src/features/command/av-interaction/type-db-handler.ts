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
    dialog.element.querySelector(".b3-dialog__header")?.remove();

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
    options?: { rules?: string; relatedAv?: string; scope?: "entity" | "both" | "block"; sortOrder?: number }
): Promise<void> {
    const cleanTag = tag.replace(/^#+/, "").trim().toLowerCase();
    if (!cleanTag) return;

    await initSystemTables();
    const { db } = await getSqliteEngine();

    const rulesVal = options?.rules || "[]";
    const relatedAvVal = options?.relatedAv || "";
    const scopeVal = options?.scope || "entity";
    const sortOrderVal = options?.sortOrder ?? 1000;

    const rowCheck = db.exec(`SELECT rowID FROM "supertag-db" WHERE LOWER("主键") = ? OR LOWER("主键") = ?;`, [cleanTag, "#" + cleanTag]);
    if (rowCheck.length > 0 && rowCheck[0].values.length > 0) {
        db.run(
            `UPDATE "supertag-db" SET "Rules" = ?, "Related av" = COALESCE(NULLIF(?, ''), "Related av"), "Scope" = ?, _updated = ? WHERE LOWER("主键") = ? OR LOWER("主键") = ?;`,
            [rulesVal, relatedAvVal, scopeVal, Date.now(), cleanTag, "#" + cleanTag]
        );
    } else {
        const newRowId = `tag_${Date.now()}_${cleanTag}`;
        db.run(
            `INSERT INTO "supertag-db" (rowID, "主键", "Rules", "Related av", "Scope", "SortOrder", _updated) VALUES (?, ?, ?, ?, ?, ?, ?);`,
            [newRowId, cleanTag, rulesVal, relatedAvVal, scopeVal, sortOrderVal, Date.now()]
        );
    }

    await saveMetaToStorage();
}

/**
 * 根据标签名直接打开 Supertag 统一规则配置中心
 */
export async function openSupertagUnifiedConfigByTag(supertag: string) {
    const cleanTag = supertag.replace(/^#+/, "").trim().toLowerCase();
    let currentRulesVal = "[]";
    let relatedAvId = "";

    try {
        const { getUnifiedSupertagList } = await import("../../unified-attributes/core/supertag-entity");
        const allList = await getUnifiedSupertagList();
        const found = allList.find(item => item.typeName.toLowerCase() === cleanTag);
        if (found) {
            relatedAvId = found.selectedAvId || "";
        }
        const records = await getSupertagDbRecords();
        const rec = records.find(r => r.typeTag.toLowerCase() === cleanTag);
        if (rec) {
            currentRulesVal = rec.rules || "[]";
            if (rec.relatedAv) relatedAvId = rec.relatedAv;
        }
    } catch (e) {
        console.warn("[Supertag-UnifiedConfig] Failed to fetch existing supertag records:", e);
    }

    const dialog = new Dialog({
        title: `⚡ Supertag #${cleanTag} 规则配置`,
        content: `<div id="unified-supertag-config-container" style="height: 100%; min-height: 0; display: flex; flex-direction: column; overflow: hidden;"></div>`,
        width: "680px",
        height: "620px"
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector(".b3-dialog__header")?.remove();

    new UnifiedSupertagConfigDialog({
        target: dialog.element.querySelector("#unified-supertag-config-container")!,
        props: {
            dialog,
            supertag: cleanTag,
            currentRulesVal,
            onSave: async (rulesJson: string) => {
                await initSystemTables();
                const { db } = await getSqliteEngine();

                const rowCheck = db.exec(`SELECT rowID FROM "supertag-db" WHERE LOWER("主键") = ? OR LOWER("主键") = ?;`, [cleanTag, "#" + cleanTag]);
                if (rowCheck.length > 0 && rowCheck[0].values.length > 0) {
                    db.run(
                        `UPDATE "supertag-db" SET "Rules" = ?, "Related av" = COALESCE(NULLIF(?, ''), "Related av"), _updated = ? WHERE LOWER("主键") = ? OR LOWER("主键") = ?;`,
                        [rulesJson, relatedAvId, Date.now(), cleanTag, "#" + cleanTag]
                    );
                } else {
                    const newRowId = `tag_${Date.now()}_${cleanTag}`;
                    db.run(
                        `INSERT INTO "supertag-db" (rowID, "主键", "Rules", "Related av", _updated) VALUES (?, ?, ?, ?, ?);`,
                        [newRowId, cleanTag, rulesJson, relatedAvId, Date.now()]
                    );
                }

                await saveMetaToStorage();
                const { refreshSupertagRegistry } = await import("../utils/sync-service");
                await refreshSupertagRegistry();
                window.dispatchEvent(new CustomEvent("index-plugin-refresh-supertags"));
                showMessage(`✓ 已成功保存 #${cleanTag} 配置`);
            }
        }
    });
}
