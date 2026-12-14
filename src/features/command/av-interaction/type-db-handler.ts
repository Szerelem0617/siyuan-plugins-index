import { Dialog, showMessage } from "siyuan";
import UnifiedSupertagConfigDialog from "./dialogs/UnifiedSupertagConfigDialog.svelte";
import PresetSupertagImportDialog from "./dialogs/PresetSupertagImportDialog.svelte";
import { supertagStore, normalizeTagName } from "../../unified-attributes/store/supertag-store";
import { parseSupertagRules } from "../utils/supertag-rules";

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

/** 向 SupertagStore 中插入或更新一条 Supertag 记录 */
export async function insertOrUpdateSupertagDbRecord(
    tag: string,
    options?: { rules?: string; relatedAv?: string; scope?: "entity" | "both" | "block"; sortOrder?: number }
): Promise<void> {
    const cleanTag = normalizeTagName(tag);
    if (!cleanTag) return;

    await supertagStore.init();
    const existing = supertagStore.get(cleanTag);
    const rules = options?.rules !== undefined ? parseSupertagRules(options.rules) : (existing?.rules || []);
    supertagStore.update(cleanTag, {
        rules,
        relatedAvId: options?.relatedAv ? options.relatedAv.trim() : (existing?.relatedAvId || ""),
        scope: options?.scope || existing?.scope || "entity",
        sortOrder: options?.sortOrder ?? existing?.sortOrder ?? 1000
    });
}

/** 根据标签名直接打开 Supertag 统一规则配置中心 */
export async function openSupertagUnifiedConfigByTag(supertag: string) {
    const cleanTag = normalizeTagName(supertag);
    await supertagStore.init();

    const entity = supertagStore.get(cleanTag);
    const currentRulesVal = entity?.rules ? JSON.stringify(entity.rules) : "[]";
    const relatedAvId = entity?.relatedAvId || "";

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
                await supertagStore.init();
                supertagStore.update(cleanTag, {
                    rules: parseSupertagRules(rulesJson),
                    relatedAvId: relatedAvId || supertagStore.get(cleanTag)?.relatedAvId || ""
                });
                const { refreshSupertagRegistry } = await import("../utils/sync-service");
                await refreshSupertagRegistry();
                window.dispatchEvent(new CustomEvent("index-plugin-refresh-supertags"));
                showMessage(`✓ 已成功保存 #${cleanTag} 配置`);
            }
        }
    });
}
