/**
 * moc-common.ts
 *
 * 目录（Index）与大纲（Outline）共用的基础设施：
 * - 命令默认参数解析（resolveManagedMocOptions）
 * - 实时 DOM 优先 + SQLite 回退的已有块定位（findExistingMocBlock）
 * - 内核实时 Kramdown 读取（readLiveBlockKramdown）
 * - 归一化 Markdown Diff（normalizeMocMdForDiff）
 * - 块属性 JSON 解析（parseMocLocalSettings）
 */

import { client, findExistingBlockInDom } from "../../../shared/api-client";
import { getAttrFromIAL } from "../../../shared/utils";
import { isDevInitSysEnabled } from "../../command/registration";
import { commandStore } from "../../command/store/command-store";

export interface MocCommandOptions {
    docId?: string;
    anchorBlockId?: string;
    position?: "inherit" | "top" | "bottom" | "after" | "before";
    title?: string;
    withDatabase?: boolean;
    configOverrides?: Record<string, any>;
}

function getActiveSelectionBlockId(): string | undefined {
    const sel = window.getSelection();
    if (!sel || !sel.anchorNode) return undefined;
    const node = sel.anchorNode.nodeType === Node.ELEMENT_NODE
        ? (sel.anchorNode as HTMLElement)
        : sel.anchorNode.parentElement;
    const block = node?.closest?.("[data-node-id]") as HTMLElement | null;
    if (!block || block.classList.contains("protyle-title")) return undefined;
    return block.getAttribute("data-node-id") || undefined;
}

/**
 * 若对应内置命令已在命令管理系统中导入并启用，提取其配置的插入位置与前置标题，
 * 使插件原生入口（顶栏/快捷键/斜杠菜单）自动应用命令配置。
 */
export function resolveManagedMocOptions(
    commandId: "index.insertIndex" | "index.insertOutline",
    targetBlockId?: string
): MocCommandOptions | undefined {
    if (!isDevInitSysEnabled()) return undefined;
    const entity = commandStore.get(commandId);
    if (!entity || !entity.enabled) return undefined;

    const defaults = entity.defaultInput || {};
    const position = defaults.position && defaults.position !== "inherit"
        ? defaults.position
        : undefined;
    const title = typeof defaults.title === "string" ? defaults.title.trim() : "";
    const withDatabase = Boolean(defaults.withDatabase);
    if (!position && !title && !withDatabase) return undefined;

    return {
        anchorBlockId: targetBlockId || getActiveSelectionBlockId(),
        position,
        title,
        ...(withDatabase ? { withDatabase: true } : {})
    };
}

/**
 * 从目录/大纲列表项正文中提取已绑定的思源块 ID。
 * 兼容所有合法的思源链接与块引用形态：
 * - 新版图标链接: `[📄](siyuan://blocks/ID) 标题` / `((ID "📄")) 标题` / `((ID '📄')) 标题`
 * - 旧版图标前置: `🛒 [购物](siyuan://blocks/ID)` / `🛒 ((ID '购物'))` / `![icon](...) [购物](siyuan://blocks/ID)`
 * - 动态块引用: `<span data-type="block-ref" data-id="ID" ...>...</span>`
 */
export function extractLinkedBlockId(body: string): string | null {
    if (!body) return null;
    const linkMatch = body.match(/siyuan:\/\/blocks\/(\d{14}-[0-9a-z]{7})/);
    if (linkMatch) return linkMatch[1];

    const refMatch = body.match(/\(\((\d{14}-[0-9a-z]{7})\s+["'][^"']*["']\)\)/);
    if (refMatch) return refMatch[1];

    const spanMatch = body.match(/data-type="block-ref"[^>]*data-id="(\d{14}-[0-9a-z]{7})"/)
        || body.match(/data-id="(\d{14}-[0-9a-z]{7})"[^>]*data-type="block-ref"/);
    if (spanMatch) return spanMatch[1];

    return null;
}

/**
 * 归一化目录/大纲 Markdown（剥离 IAL、零宽字符、统一列表符号），用于无变化短路比对
 */
export function normalizeMocMdForDiff(md: string): string {
    return String(md || "")
        .split("\n")
        .map(line => line
            .replace(/\{:[^}]+\}/g, "")
            .replace(/[\u200B\u2060]/g, "")
            .replace(/^(\s*(?:>\s*)*)[*+-]\s+/, "$1- ")
            .trimEnd()
        )
        .filter(line => line.trim() !== "")
        .join("\n");
}

/**
 * 从思源内核实时读取块 Kramdown（零 SQLite 索引延迟）
 */
export async function readLiveBlockKramdown(blockId: string, fallbackMd = ""): Promise<string> {
    try {
        const kramRes = await client.getBlockKramdown({ id: blockId });
        if (kramRes?.data?.kramdown) {
            return kramRes.data.kramdown;
        }
    } catch (_) {}
    return fallbackMd;
}

/**
 * 实时 DOM 优先 + SQLite 回退查找文档内已有的目录或大纲块
 */
export async function findExistingMocBlock(
    rootId: string,
    attrName: "custom-index-create" | "custom-outline-create"
): Promise<{ id: string; type: string; parent_id: string; ial: string; markdown: string } | null> {
    const domBlock = findExistingBlockInDom(rootId, attrName);
    if (domBlock) {
        const attrsRes = await client.getBlockAttrs({ id: domBlock.id }).catch(() => null);
        const rawVal = attrsRes?.data?.[attrName] || "";
        return {
            ...domBlock,
            ial: rawVal ? `${attrName}="${rawVal.replace(/"/g, "&quot;")}"` : "",
            markdown: ""
        };
    }

    const rs = await client.sql({
        stmt: `SELECT * FROM blocks WHERE root_id = '${rootId}' AND ial like '%${attrName}%' order by updated desc limit 1`
    });
    const row = rs.data?.[0];
    if (!row?.id) return null;
    return {
        id: row.id,
        type: row.type,
        parent_id: row.parent_id,
        ial: row.ial || "",
        markdown: row.markdown || ""
    };
}

/**
 * 解析目录/大纲块 IAL 中的 JSON 配置对象（兼容早期版本写入非对象值如 "true"）
 */
export function parseMocLocalSettings(ialStr: string, attrName: string): Record<string, any> {
    const str = getAttrFromIAL(ialStr, attrName);
    if (!str) return {};
    try {
        const parsed = JSON.parse(str);
        return (parsed && typeof parsed === "object" && !Array.isArray(parsed)) ? parsed : {};
    } catch (e) {
        console.error(`[MOC] Failed to parse ${attrName}:`, e);
        return {};
    }
}

const LEGACY_LINK_TYPES = new Set(["ref", "embed", "tree"]);

/**
 * 判断旧版目录/大纲块的本地 IAL 配置是否需要静默升级为新版 Schema（含补齐双向同步基线 syncMap）
 */
export function needsMocConfigUpgrade(
    localSettings: Record<string, any>,
    nextSyncMap: Record<string, string>,
    isBidirectional: boolean
): boolean {
    if (!localSettings || Object.keys(localSettings).length === 0) return true;
    if (localSettings.useDynamicAnchor !== undefined || localSettings.useDynamicAnchorOutline !== undefined) return true;
    if (LEGACY_LINK_TYPES.has(localSettings.linkType) || LEGACY_LINK_TYPES.has(localSettings.outlineType)) return true;
    if (isBidirectional && Object.keys(nextSyncMap).length > 0 && !localSettings.syncMap) return true;
    return false;
}
