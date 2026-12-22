import { settings } from "../../core/settings";
import { type CommandDef } from "./registry/command-registry";
import { commandStore } from "./store/command-store";

export function isDevInitSysEnabled(): boolean {
    return !!settings.get("devMode");
}

export interface SupertagCommand {
    typeTag: string;      // 匹配核心标签 (如 project)
    methodName: string;   // UI 显示的方法名
    commandRef: string;   // 执行的命令 ID
    inputMapping: string;
    outputMapping: string;
    uiLocation: string;   // 绑定的界面位置: "IconMenu" | "Slash" | "Button" | "VirtualButton" | "BoundOnly"
    condition?: string;   // 显示条件 (Condition)
    targetTags?: string[]; // 适用标签列表（空 = 全部继承）
    targetMode?: "include" | "exclude"; // include=仅列表内生效，exclude=排除列表内
    blockFilter?: string;
    buttonLabel?: string; // 定制按钮名
    script?: string;      // 统一规则内联执行脚本（手动动作）
    autoSync?: boolean;
    targetDbId?: string;
}

export const SUPERTAG_REGISTRY: SupertagCommand[] = [];
export const globalSupertagsCache = new Map<string, string[]>();

export function getSupertagRegistry(): SupertagCommand[] {
    return SUPERTAG_REGISTRY;
}

export function setSupertagRegistry(val: SupertagCommand[]) {
    SUPERTAG_REGISTRY.length = 0;
    if (val && Array.isArray(val)) {
        SUPERTAG_REGISTRY.push(...val);
    }
}

export function isActiveLayer2Command(def: { id: string } | undefined | null): boolean {
    if (!def?.id) return false;
    return Boolean(commandStore.get(def.id)?.enabled);
}

export function getActiveLayer2CommandDefs(): CommandDef[] {
    return commandStore.getActive();
}

export function getLayer2Commands(): { id: string; name: string; description?: string; params?: any[] }[] {
    return commandStore.getActive()
        .map(c => ({
            id: c.id,
            name: c.name,
            description: c.description,
            params: c.params
        }))
        .sort((a, b) => a.name.localeCompare(b.name, "zh"));
}

export function getLayer2CommandDisplayName(commandRef: string, fallback?: string): string {
    const entity = commandStore.get(commandRef) || commandStore.findByNameOrId(commandRef);
    return entity?.name || fallback || commandRef;
}
