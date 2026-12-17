import { Dialog, showMessage } from "siyuan";
import { commandStore } from "../store/command-store";
import RegistryCommandSelectorDialog from "./dialogs/RegistryCommandSelectorDialog.svelte";

/** 打开全局后台自动化调度管理面板 */
export function openGlobalAutomationDialog() {
    const dialog = new Dialog({
        title: "🌐 全局后台自动化调度中心",
        content: `<div id="global-bg-engine-container" style="height: 100%; display: flex; flex-direction: column;"></div>`,
        width: "760px",
        height: "620px"
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector(".b3-dialog__header")?.remove();

    import("./dialogs/GlobalBackgroundEngineDialog.svelte").then(m => {
        new m.default({
            target: dialog.element.querySelector("#global-bg-engine-container")!,
            props: { dialog }
        });
    });
}

export function openCustomUserCommandDialog(
    onCreatedCallback?: (newCmdId: string) => void,
    initialCommand?: {
        id: string;
        name: string;
        description?: string;
        prompt?: string;
        params?: any[];
        outputs?: any[];
    }
) {
    const dialog = new Dialog({
        title: initialCommand ? "✏️ 编辑自定义命令 (user.*)" : "✨ 创建自定义命令 (user.*)",
        content: `<div id="custom-user-cmd-container" style="height: 100%; display: flex; flex-direction: column;"></div>`,
        width: "650px",
        height: "590px"
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector(".b3-dialog__header")?.remove();

    import("./dialogs/CustomUserCommandDialog.svelte").then(m => {
        new m.default({
            target: dialog.element.querySelector("#custom-user-cmd-container")!,
            props: {
                dialog,
                initialCommand,
                onCreated: async (newCmdId: string) => {
                    const { refreshEntryRegistrations } = await import("../global-registration/entry-registration");
                    await refreshEntryRegistrations();
                    if (onCreatedCallback) onCreatedCallback(newCmdId);
                }
            }
        });
    });
}

export async function openRegistryCommandSelectorDialog(onSelectCallback?: (cmd: any) => void) {
    await commandStore.init();
    const commands = commandStore.getAll()
        .filter(c => !(c.source === "builtin" && c.tier === "core"))
        .map(c => ({
            id: c.id,
            name: c.name,
            description: c.description || "",
            params: c.params || [],
            outputs: c.outputs || [],
            tier: c.tier,
            alreadyImported: c.enabled
        }))
        .sort((a, b) => Number(a.alreadyImported) - Number(b.alreadyImported));

    if (commands.length === 0) {
        showMessage("系统命令注册表为空");
        return;
    }

    const dialog = new Dialog({
        title: `选择内置命令并添加`,
        content: `<div id="registry-command-selector-dialog" style="height: 100%;"></div>`,
        width: "560px",
        height: "600px"
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector(".b3-dialog__header")?.remove();

    new RegistryCommandSelectorDialog({
        target: document.getElementById("registry-command-selector-dialog")!,
        props: {
            commands,
            onClose: () => dialog.destroy(),
            onSelect: async (cmd: any) => {
                dialog.destroy();
                const importedId = await enableCommandInStore(cmd);
                if (onSelectCallback) onSelectCallback({ ...cmd, importedId });
            }
        }
    });
}

async function enableCommandInStore(cmd: any): Promise<string | null> {
    const existing = commandStore.get(cmd.id);
    if (!existing) {
        showMessage(`未找到命令: ${cmd.id}`, 3000, "error");
        return null;
    }
    if (existing.enabled) {
        showMessage(`命令「${existing.name}」已存在，无需重复导入`, 2500, "info");
        return existing.id;
    }

    commandStore.setEnabled(existing.id, true);
    const { refreshEntryRegistrations } = await import("../global-registration/entry-registration");
    await refreshEntryRegistrations();
    showMessage(`✓ 已成功添加命令: ${existing.name}`);
    return existing.id;
}

export async function openConfigForCommand(cmdDef: any, cleanLabel: string) {
    const paramsSchema = cmdDef.params || [];
    if (paramsSchema.length === 0) {
        showMessage(`命令 "${cleanLabel}" 不支持参数配置`);
        return;
    }

    await commandStore.init();
    const entity = commandStore.get(cmdDef.id);
    const currentInputParams = entity?.defaultInput ? { ...entity.defaultInput } : {};
    const currentOutputMapping = entity?.defaultOutput ? { ...entity.defaultOutput } : {};

    const dialog = new Dialog({
        title: "配置命令参数 & 出参",
        content: `<div class="b3-dialog__content" id="param-config-container" style="height: 100%; display: flex; flex-direction: column;"></div>`,
        width: "560px",
        height: "540px"
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector(".b3-dialog__header")?.remove();

    const { default: UnifiedCommandConfigDialog } = await import("./dialogs/UnifiedCommandConfigDialog.svelte");
    const outputsSchema = Array.isArray(cmdDef.outputs) ? cmdDef.outputs : [];

    new UnifiedCommandConfigDialog({
        target: dialog.element.querySelector("#param-config-container")!,
        props: {
            dialog,
            commandName: entity?.name || cmdDef.name || cleanLabel,
            commandId: cmdDef.id,
            initialTab: "input",
            paramsSchema,
            outputsSchema,
            currentInputParams,
            currentOutputMapping,
            onSave: async (updatedInput: Record<string, any>, updatedOutput: Record<string, string>) => {
                commandStore.updateCommand(cmdDef.id, {
                    defaultInput: updatedInput,
                    defaultOutput: updatedOutput
                });
                const { refreshEntryRegistrations } = await import("../global-registration/entry-registration");
                await refreshEntryRegistrations();
                window.dispatchEvent(new CustomEvent("index-plugin-refresh-commands"));
                showMessage(`✓ 已保存命令 "${entity?.name || cleanLabel}" 参数配置`);
            }
        }
    });
}
