/**
 * entry-config.ts
 * 全局入口配置（方案 B）：位置 → 命令列表。
 * 与后台规则一致，配置存 Command-DB 数据库块的 custom attributes
 * （custom-indexos-entry-config），随数据在思源内，卸载插件不丢失。
 * 位置：顶栏/底栏/侧栏、命令按钮、;;菜单、快捷键、/菜单、块菜单、页面菜单、编辑器菜单。
 * 块菜单条目支持 types 过滤（空 = 所有块类型）。
 */

import { plugin } from "../../shared/utils";

export interface BlockMenuEntry {
    id: string;
    types?: string[];
}

export interface EntryConfig {
    positions: Record<string, (string | BlockMenuEntry)[]>;
}

export const ENTRY_POSITIONS = [
    "顶栏右", "顶栏左", "底栏右", "底栏左", "侧栏左", "侧栏右",
    ";;菜单", "快捷键", "/菜单", "块菜单", "页面菜单", "编辑器菜单"
];

export const DEFAULT_ENTRY_CONFIG: EntryConfig = {
    positions: {
        "顶栏右": [],
        "顶栏左": [],
        "底栏右": [],
        "底栏左": [],
        "侧栏左": [],
        "侧栏右": [],
        ";;菜单": [
            "index.openTarget",
            "index.deleteContent",
            "index.insertContentBelow",
            "index.safeUpdateBlock",
            "index.visualEffect",
            "index.showToast",
            "index.setBlockAttribute",
            "index.addSupertag",
            "index.removeSupertag",
            "index.moveContent"
        ],
        "快捷键": [],
        "/菜单": [],
        "块菜单": [],
        "页面菜单": [],
        "编辑器菜单": []
    }
};

/** 位置的补充说明（显示在入口配置对话框） */
export const POSITION_HINTS: Record<string, string> = {
    "快捷键": "加入后可在 设置 → 快捷键 → 插件 → 目录插件 中找到该命令，并为其绑定快捷键",
    "/菜单": "加入后可在编辑器内输入 / 呼出的菜单中找到该命令",
    ";;菜单": "在编辑器内输入 ;;（或；；）呼出的快捷命令面板"
};

function cloneDefault(): EntryConfig {
    return JSON.parse(JSON.stringify(DEFAULT_ENTRY_CONFIG)) as EntryConfig;
}

const LOCAL_FILE_NAME = "entry-config.json";
let g_entryConfigCache: EntryConfig = cloneDefault();

export function getEntryConfigSync(): EntryConfig {
    return g_entryConfigCache;
}

export async function loadEntryConfig(): Promise<EntryConfig> {
    try {
        if (plugin) {
            const data = await plugin.loadData(LOCAL_FILE_NAME);
            if (data && typeof data === "object" && data.positions) {
                const cfg = data as EntryConfig;
                // 确保 ;;菜单 拥有全量 10 大核心命令，迁移历史别名并剔除过时废弃命令
                if (Array.isArray(cfg.positions[";;菜单"])) {
                    cfg.positions[";;菜单"] = cfg.positions[";;菜单"]
                        .filter(id => id !== "index.duplicateContent")
                        .map(id => id === "index.insertBlockBelow" ? "index.insertContentBelow" : id);
                    for (const defaultId of DEFAULT_ENTRY_CONFIG.positions[";;菜单"]) {
                        if (!cfg.positions[";;菜单"].includes(defaultId)) {
                            cfg.positions[";;菜单"].push(defaultId);
                        }
                    }
                } else {
                    cfg.positions[";;菜单"] = [...DEFAULT_ENTRY_CONFIG.positions[";;菜单"]];
                }
                g_entryConfigCache = cfg;
                return g_entryConfigCache;
            }
        }
    } catch (_) {}

    g_entryConfigCache = cloneDefault();
    return g_entryConfigCache;
}

export async function saveEntryConfig(cfg: EntryConfig): Promise<void> {
    if (plugin) {
        await plugin.saveData(LOCAL_FILE_NAME, cfg);
    }
    g_entryConfigCache = cfg;
}

/** 某位置的命令 ID 列表 */
export function positionCommands(cfg: EntryConfig, position: string): string[] {
    return (cfg.positions[position] || []).map(e => (typeof e === "string" ? e : e.id)).filter(Boolean);
}

/** 块菜单条目（含类型过滤） */
export function blockMenuEntries(cfg: EntryConfig): BlockMenuEntry[] {
    return (cfg.positions["块菜单"] || [])
        .map(e => (typeof e === "string" ? { id: e } : e))
        .filter(e => e.id);
}

/** 思源块 data-type → 用户可选的块类型名 */
export function blockTypeOf(dataType: string): string | null {
    const map: Record<string, string> = {
        "NodeDocument": "文档",
        "NodeParagraph": "段落",
        "NodeHeading": "标题",
        "NodeListItem": "列表",
        "NodeList": "列表",
        "NodeBlockquoteLiteral": "引述",
        "NodeCodeBlock": "代码块",
        "NodeTable": "表格",
        "NodeSuperBlock": "超级块"
    };
    return map[dataType] || null;
}

export const BLOCK_TYPES = ["段落", "标题", "列表", "引述", "代码块", "表格", "超级块", "文档"];

import type { TargetScope } from "./registry/command-registry";

/** 命令裸绑定到某位置是否合适（基于 targetScope 4 枚举分类智能匹配，非强制阻断） */
export function suitableForPosition(targetScope: TargetScope | undefined, position: string): boolean {
    const scope = targetScope || "any";
    if (scope === "any") return true;

    // 1. 顶栏/底栏/侧栏/快捷键：主要适合全局无需上下文的命令 (none)
    if (position.includes("顶栏") || position.includes("底栏") || position.includes("侧栏") || position === "快捷键") {
        return scope === "none";
    }

    // 2. 页面菜单/编辑器菜单：适合页面命令 (doc) 及全局无上下文命令 (none)
    if (position === "页面菜单" || position === "编辑器菜单") {
        return scope === "doc" || scope === "none";
    }

    // 3. 块菜单//菜单：适合内容块命令 (block) 及全局命令 (none)
    if (position === "块菜单" || position === "/菜单") {
        return scope === "block" || scope === "none";
    }

    // 4. 命令按钮 / ;;菜单：允许任意匹配
    return true;
}
