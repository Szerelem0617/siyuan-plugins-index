import { Dialog, showMessage } from "siyuan";
import { commandRegistry } from "../registry/command-registry";
import { getSqliteEngine } from "../../sqlite/sqlite-manager";
import RegistryCommandSelectorDialog from "./dialogs/RegistryCommandSelectorDialog.svelte";
import GlobalBackgroundEngineDialog from "./dialogs/GlobalBackgroundEngineDialog.svelte";

export function openGlobalAutomationDialog() {
    const dialog = new Dialog({
        title: "⚡ 后台执行控制中心 (Background Engine)",
        content: `<div class="b3-dialog__content" id="global-bg-config-container" style="height: 100%; display: flex; flex-direction: column;"></div>`,
        width: "720px",
        height: "560px"
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector('.b3-dialog__header')?.remove();

    new GlobalBackgroundEngineDialog({
        target: dialog.element.querySelector("#global-bg-config-container")!,
        props: { dialog }
    });
}

export function openCustomUserCommandDialog(onCreatedCallback?: (newCmdId: string) => void) {
    const dialog = new Dialog({
        title: "新建自定义 user. 命令",
        content: `<div id="custom-user-cmd-container"></div>`,
        width: "500px",
        destroyCallback: () => {}
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector('.b3-dialog__header')?.remove();

    import("./dialogs/CustomUserCommandDialog.svelte").then(m => {
        new m.default({
            target: dialog.element.querySelector("#custom-user-cmd-container")!,
            props: {
                dialog,
                onCreated: (newCmdId: string) => {
                    if (onCreatedCallback) onCreatedCallback(newCmdId);
                }
            }
        });
    });
}

export async function openRegistryCommandSelectorDialog(onSelectCallback?: (cmd: any) => void) {
    const existingIds = new Set<string>();
    try {
        const { db } = await getSqliteEngine();
        const cmdCheck = db.exec(`SELECT "Command ID" FROM "command-db";`);
        for (const r of (cmdCheck[0]?.values || [])) {
            const raw = String(r[0] || "").trim().toLowerCase();
            if (raw) existingIds.add(raw.replace(/-\d+$/, ""));
        }
    } catch (e) {
        console.warn("[openRegistryCommandSelectorDialog] SQLite query failed:", e);
    }

    const commands = commandRegistry.getAllCommands()
        .map(c => {
            const tier = c.meta?.tier || "library";
            const alreadyImported = tier === "core" || existingIds.has(c.id.toLowerCase());
            return {
                id: c.id,
                name: c.name,
                description: c.description || "",
                params: c.params || [],
                outputs: c.outputs || [],
                tier,
                alreadyImported
            };
        })
        .sort((a, b) => Number(a.alreadyImported) - Number(b.alreadyImported));

    if (commands.length === 0) {
        showMessage("系统命令注册表为空或查询失败");
        return;
    }

    const dialog = new Dialog({
        title: `选择内置命令并添加`,
        content: `<div id="registry-command-selector-dialog" style="height: 100%;"></div>`,
        width: "560px",
        height: "600px"
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector('.b3-dialog__header')?.remove();

    new RegistryCommandSelectorDialog({
        target: document.getElementById("registry-command-selector-dialog")!,
        props: {
            commands,
            onClose: () => dialog.destroy(),
            onSelect: async (cmd: any) => {
                dialog.destroy();
                const importedId = await insertCommandIntoAv("", cmd);
                if (onSelectCallback) onSelectCallback({ ...cmd, importedId });
            }
        }
    });
}

async function insertCommandIntoAv(_avId: string, cmd: any): Promise<string | null> {
    try {
        const { db } = await getSqliteEngine();
        
        // 1. 查询 SQLite command-db 获取当前已存在的所有 Command ID
        let existingIds: string[] = [];
        try {
            const cmdCheck = db.exec(`SELECT "Command ID" FROM "command-db";`);
            if (cmdCheck.length > 0 && cmdCheck[0].values.length > 0) {
                existingIds = cmdCheck[0].values.map((r: any) => String(r[0] || "")).filter(Boolean);
            }
        } catch (e) {
            console.warn("[insertCommandIntoAv] SQLite query failed:", e);
        }

        const baseId = cmd.id;
        const lowerBase = String(baseId).toLowerCase();
        const hasParams = Array.isArray(cmd.params) && cmd.params.length > 0;
        const duplicateExists = cmd.tier === "core" || existingIds.some(id => {
            const lower = id.toLowerCase();
            return lower === lowerBase || lower.startsWith(lowerBase + "-");
        });

        if (duplicateExists) {
            showMessage(`命令「${cmd.name || baseId}」已存在，无需重复导入`, 2500, "info");
            return baseId;
        }

        const hasOutputs = cmd.outputs && Array.isArray(cmd.outputs) && cmd.outputs.length > 0;
        const inputVal = hasParams ? "{}" : "";
        const outputVal = hasOutputs ? "{}" : "";
        const newRowId = `cmd_${Date.now()}_${baseId.replace(/[^a-zA-Z0-9]/g, "_")}`;

        // 2. 写入 SQLite 核心 command-db 表并持久化
        db.run(
            `INSERT INTO "command-db" (rowID, "主键", "Command ID", "Input", "Output", _updated) VALUES (?, ?, ?, ?, ?, ?);`,
            [newRowId, cmd.name || baseId, baseId, inputVal, outputVal, Date.now()]
        );
        const { saveMetaToStorage } = await import("../indexos/command-sqlite");
        await saveMetaToStorage();

        const { refreshSupertagRegistry } = await import("../utils/sync-service");
        await refreshSupertagRegistry();
        const { refreshEntryRegistrations } = await import("../global-registration/entry-registration");
        await refreshEntryRegistrations();
        showMessage(`✓ 已成功添加命令: ${cmd.name || baseId}`);
        return baseId;
    } catch (e: any) {
        console.error("[FooterClick] Failed to insert command:", e);
        showMessage(`添加命令失败: ${e.message || e}`, 5000, "error");
        return null;
    }
}

export async function openConfigForCommand(cmdDef: any, cleanLabel: string) {
    const paramsSchema = cmdDef.params || [];
    if (paramsSchema.length === 0) {
        showMessage(`命令 "${cleanLabel}" 不支持参数配置`);
        return;
    }

    try {
        const { db } = await getSqliteEngine();

        // 1. 优先从 SQLite 内存 command-db 表匹配行
        let cmdRowId = "";
        let currentInputStr = "{}";
        let currentOutputStr = "{}";

        const sqlRowCheck = db.exec(
            `SELECT rowID, "主键", "Command ID", "Input", "Output" FROM "command-db" WHERE "主键" = ? OR "Command ID" = ? OR "主键" LIKE ? OR "Command ID" LIKE ? LIMIT 1;`,
            [cleanLabel, cmdDef.id, `%${cleanLabel}%`, `%${cmdDef.id}%`]
        );

        if (sqlRowCheck.length > 0 && sqlRowCheck[0].values.length > 0) {
            const v = sqlRowCheck[0].values[0];
            cmdRowId = String(v[0]);
            currentInputStr = String(v[3] || "{}");
            currentOutputStr = String(v[4] || "{}");
        } else {
            // 若 SQLite 中尚无此命令行，自动创建并持久化
            cmdRowId = `cmd_${Date.now()}_${cmdDef.id.replace(/[^a-zA-Z0-9]/g, "_")}`;
            db.run(
                `INSERT INTO "command-db" (rowID, "主键", "Command ID", "Input", "Output", _updated) VALUES (?, ?, ?, ?, ?, ?);`,
                [cmdRowId, cleanLabel, cmdDef.id, "{}", "{}", Date.now()]
            );
            const { saveMetaToStorage } = await import("../indexos/command-sqlite");
            await saveMetaToStorage();
        }

        let currentInputParams = {};
        try { currentInputParams = JSON.parse(currentInputStr); } catch (_) {}
        let currentOutputMapping = {};
        try { currentOutputMapping = JSON.parse(currentOutputStr); } catch (_) {}

        // 2. 唤起配置弹窗
        const dialog = new Dialog({
            title: "配置命令参数 & 出参",
            content: `<div class="b3-dialog__content" id="param-config-container" style="height: 100%; display: flex; flex-direction: column;"></div>`,
            width: "560px",
            height: "540px"
        });
        dialog.element.classList.add("indexos-dialog");
        dialog.element.querySelector('.b3-dialog__header')?.remove();

        const { default: UnifiedCommandConfigDialog } = await import("./dialogs/UnifiedCommandConfigDialog.svelte");
        const outputsSchema = (cmdDef && cmdDef.outputs && Array.isArray(cmdDef.outputs)) ? cmdDef.outputs : [];

        new UnifiedCommandConfigDialog({
            target: dialog.element.querySelector("#param-config-container")!,
            props: {
                dialog,
                commandName: cmdDef.name || cleanLabel,
                commandId: cmdDef.id,
                initialTab: "input",
                paramsSchema,
                outputsSchema,
                currentInputParams,
                currentOutputMapping,
                onSave: async (updatedInput: Record<string, any>, updatedOutput: Record<string, string>) => {
                    const inputJson = JSON.stringify(updatedInput, null, 2);
                    const outputJson = JSON.stringify(updatedOutput, null, 2);

                    // 1. 更新 SQLite command-db 内存表并落盘
                    try {
                        db.run(
                            `UPDATE "command-db" SET "Input" = ?, "Output" = ?, _updated = ? WHERE rowID = ?;`,
                            [inputJson, outputJson, Date.now(), cmdRowId]
                        );
                        const { saveMetaToStorage } = await import("../indexos/command-sqlite");
                        await saveMetaToStorage();
                    } catch (sqlErr) {
                        console.error("[openConfigForCommand] SQLite update error:", sqlErr);
                    }

                    const { refreshSupertagRegistry } = await import("../utils/sync-service");
                    await refreshSupertagRegistry();
                    const { refreshEntryRegistrations } = await import("../global-registration/entry-registration");
                    await refreshEntryRegistrations();
                    window.dispatchEvent(new CustomEvent("index-plugin-refresh-commands"));
                    showMessage(`✓ 已保存命令 "${cleanLabel}" 参数配置`);
                }
            }
        });
    } catch (e: any) {
        console.error("Open Config for Command error:", e);
        showMessage(`读取配置失败: ${e.message}`, 3000, "error");
    }
}

