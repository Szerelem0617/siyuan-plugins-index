import { i18n } from "../../shared/utils";
import { type Protyle } from "siyuan";
import { registerFriendlyTableName } from "../sqlite/sqlite-manager";
import { refreshSupertagRegistry } from "./utils/sync-service";

import { settings } from "../../core/settings";

import { commandRegistry, type CommandDef } from "./registry/command-registry";
import { getSeedCommandRows } from "./indexos/seed-data";

export function isDevInitSysEnabled(): boolean {
    return !!settings.get("devMode");
}

// --- 内存缓存：Supertag 注册表 ---
// Layer 2 的一行绑定（label → commandRef），不是命令定义。
// 命令定义（Layer 1）见 ./registry/command-registry.ts 的 CommandDef。
export interface CommandBinding {
    methodName: string;
    commandRef: string;
    inputMapping: string;
    outputMapping: string;
}

export interface SupertagCommand {
    typeTag: string;      // 匹配核心标签 (如 Project)
    methodName: string;   // UI 显示的方法名
    commandRef: string;   // 执行 of the command ID
    inputMapping: string;
    outputMapping: string;
    uiLocation: string;   // 绑定的界面位置: "IconMenu" | "Slash" | "Button" | "VirtualButton" | "BoundOnly"
    condition?: string;   // 显示条件 (Condition)
    blockFilter?: string; // 兼容
    buttonLabel?: string; // 定制按钮名
    script?: string;      // 统一规则内联执行脚本（手动动作）
    autoSync?: boolean;
    targetDbId?: string;
}

export const COMMAND_BINDINGS: Record<string, CommandBinding> = {};
export const SUPERTAG_REGISTRY: SupertagCommand[] = [];
export const globalSupertagsCache = new Map<string, string[]>();

export function getSupertagRegistry(): SupertagCommand[] {
    return SUPERTAG_REGISTRY;
}

// State modifiers (setters)
export function setSupertagRegistry(val: SupertagCommand[]) {
    SUPERTAG_REGISTRY.length = 0;
    if (val && Array.isArray(val)) {
        SUPERTAG_REGISTRY.push(...val);
    }
}

export function setCommandBindings(val: Record<string, CommandBinding>) {
    for (const k of Object.keys(COMMAND_BINDINGS)) {
        delete COMMAND_BINDINGS[k];
    }
    if (val) {
        Object.assign(COMMAND_BINDINGS, val);
    }
}

export function isActiveLayer2Command(def: { id: string; meta?: { tier?: string } } | undefined | null): boolean {
    if (!def) return false;
    if (def.meta?.tier === "library") {
        return Object.values(COMMAND_BINDINGS).some(b => b.commandRef === def.id);
    }
    return true;
}

export function getActiveLayer2CommandDefs(): CommandDef[] {
    return commandRegistry
        .getAllCommands()
        .filter(c => isActiveLayer2Command(c))
        .map(c => ({
            ...c,
            name: getLayer2CommandDisplayName(c.id, c.name)
        }));
}

/**
 * 获取当前所有已在 Layer 2 (Command-DB / 种子数据) 注册的可用命令
 */
export function getLayer2Commands(): { id: string; name: string; description?: string; params?: any[] }[] {
    const bindings = Object.values(COMMAND_BINDINGS);
    if (bindings.length > 0) {
        return bindings.map(b => {
            const def = commandRegistry.getCommand(b.commandRef) || commandRegistry.findByNameOrId(b.methodName);
            return {
                id: b.commandRef,
                name: b.methodName || def?.name || b.commandRef,
                description: def?.description || "",
                params: def?.params || []
            };
        }).sort((a, b) => a.name.localeCompare(b.name, "zh"));
    }

    // 若 bindings 尚未就绪，回退从 seed-data.ts 常量读取 Layer 2 种子命令
    return getSeedCommandRows().map(row => {
        const def = commandRegistry.getCommand(row.commandID) || commandRegistry.findByNameOrId(row.label);
        return {
            id: row.commandID,
            name: row.label || def?.name || row.commandID,
            description: def?.description || "",
            params: def?.params || []
        };
    }).sort((a, b) => a.name.localeCompare(b.name, "zh"));
}

/**
 * 根据 Command ID / Reference 解析其在 Layer 2 中的准确显示名称 (如 index.setBlockAttribute-1 -> "🔘 转换为任务")
 */
export function getLayer2CommandDisplayName(commandRef: string, fallback?: string): string {
    const binding = Object.values(COMMAND_BINDINGS).find(b => b.commandRef === commandRef || b.methodName === commandRef);
    if (binding?.methodName) return binding.methodName;
    const seed = getSeedCommandRows().find(r => r.commandID === commandRef || r.label === commandRef);
    if (seed?.label) return seed.label;
    const def = commandRegistry.getCommand(commandRef) || commandRegistry.findByNameOrId(commandRef);
    return fallback || def?.name || commandRef;
}
