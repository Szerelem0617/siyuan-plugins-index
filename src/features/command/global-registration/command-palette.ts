/**
 * Command Palette — triggered by ";;" (or "；；")
 */

import { dispatchCommand } from "../command-dispatcher";
import { executeSupertagCommand } from "../utils/supertag-rules";
import { SUPERTAG_REGISTRY, globalSupertagsCache, getLayer2CommandDisplayName } from "../registration";
import { commandRegistry } from "../registry/command-registry";
import { getCommandLayoutMap, normalizeCommandCategory } from "../indexos/command-sqlite";
import { parseSupertags } from "../../unified-attributes/core/supertag-diff";
import { FloatingPalette, type PaletteCardItem, type PaletteSection } from "../../../ui/components/floating-palette";

export interface PaletteCommand {
    id: string;
    label: string;
    description?: string;
    commandId: string;
    commandParam: string;
    requiresParams: string;
    section?: "block" | "page" | "general";
    supertag?: string;
    targetId?: string;
    targetEl?: HTMLElement | null;
    script?: string;
}

let registeredCommands: PaletteCommand[] = [];

const commandPalette = new FloatingPalette({
    id: "siyuan-plugin-cmd-palette",
    triggers: [";;", "；；"],
    headerTitle: "COMMAND PALETTE",
    emptyText: "没有匹配的快捷命令",
    gridCols: 4,
    onRender: async (query, { triggerTextNode }) => {
        const [{ blockCmds, pageCmds }, layoutMap] = await Promise.all([
            Promise.resolve(resolveContextualSupertagCommands(triggerTextNode)),
            getCommandLayoutMap().catch(() => new Map())
        ]);
        const generalCmds = registeredCommands.map((c, idx) => {
            const def = commandRegistry.getCommand(c.commandId);
            const saved = layoutMap.get(c.commandId.toLowerCase()) || layoutMap.get(c.id.toLowerCase());
            const category = saved?.category
                ? normalizeCommandCategory(saved.category)
                : normalizeCommandCategory(def?.meta?.category);
            const sortOrder = saved?.sortOrder ?? (idx + 1) * 10;
            return {
                cmd: { ...c, id: `general:${idx}:${c.id}`, section: "general" as const },
                category,
                sortOrder
            };
        }).sort((a, b) => a.sortOrder - b.sortOrder);

        const q = query.trim().toLowerCase();
        const filterFn = (cmd: PaletteCommand) => !q
            || cmd.label.toLowerCase().includes(q)
            || cmd.commandId.toLowerCase().includes(q)
            || (cmd.description || "").toLowerCase().includes(q)
            || (cmd.supertag || "").toLowerCase().includes(q);

        const toCards = (cmds: PaletteCommand[], badge: string): PaletteCardItem[] =>
            cmds.filter(filterFn).map(cmd => ({
                id: cmd.id,
                title: cmd.label,
                desc: cmd.supertag ? `#${cmd.supertag} · ${badge}` : (cmd.description || ";;菜单"),
                icon: "iconPlay",
                meta: cmd
            }));

        const contentCmds = generalCmds.filter(x => x.category === "content").map(x => x.cmd);
        const attrCmds = generalCmds.filter(x => x.category === "attribute").map(x => x.cmd);
        const viewCmds = generalCmds.filter(x => x.category === "view").map(x => x.cmd);

        const sections: PaletteSection[] = [
            { title: "🧱 块绑定", items: toCards(blockCmds, "当前块") },
            { title: "📄 页面绑定", items: toCards(pageCmds, "当前页面") },
            { title: "📝 内容", items: toCards(contentCmds, "内容") },
            { title: "🏷️ 属性", items: toCards(attrCmds, "属性") },
            { title: "✨ 交互", items: toCards(viewCmds, "交互") }
        ];
        return sections;
    },
    onSelect: (item, { deleteTrigger, close, triggerTextNode }) => {
        const cmd = item.meta as PaletteCommand | undefined;
        if (!cmd) return;

        const titleEl = triggerTextNode?.parentElement?.closest(".protyle-title") as HTMLElement | null;
        let blockEl = cmd.targetEl !== undefined
            ? cmd.targetEl
            : (titleEl || (triggerTextNode ? (triggerTextNode.parentElement?.closest("[data-node-id]") as HTMLElement | null) : null));

        const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
        const protyleEl = (blockEl?.closest(".protyle-content") as HTMLElement | null)
            || activeProtyle?.element
            || null;

        if (!blockEl && activeProtyle?.block?.rootID) {
            blockEl = protyleEl?.querySelector(".protyle-title") as HTMLElement | null;
        }

        let targetId = cmd.targetId || "";
        if (!targetId) {
            if (titleEl) {
                targetId = titleEl.getAttribute("data-node-id") || activeProtyle?.block?.rootID || "";
            } else {
                targetId = blockEl?.getAttribute("data-node-id")
                    || activeProtyle?.block?.rootID
                    || "";
            }
        }

        const context: any = {
            blockEl: blockEl || null,
            protyleEl: protyleEl as HTMLElement | null,
            supertag: cmd.supertag,
            vars: targetId ? { block_id: targetId, target_id: targetId, id: targetId } : {}
        };

        deleteTrigger();
        if (cmd.script) {
            void executeSupertagCommand({ commandRef: cmd.commandId, inputMapping: cmd.commandParam, script: cmd.script }, context);
        } else {
            dispatchCommand(cmd.commandId, cmd.commandParam, context);
        }
        close();
    }
});

export function updateCommandPaletteList(cmds: PaletteCommand[]) {
    registeredCommands = cmds;
}

export function initCommandPalette() {
    commandPalette.init();
}

export function destroyCommandPalette() {
    commandPalette.destroy();
}

function resolveContextualSupertagCommands(triggerTextNode: Text | null): { blockCmds: PaletteCommand[]; pageCmds: PaletteCommand[] } {
    const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
    const titleEl = (triggerTextNode?.parentElement?.closest(".protyle-title") as HTMLElement | null)
        || (activeProtyle?.element?.querySelector(".protyle-title") as HTMLElement | null);
    let blockEl = triggerTextNode
        ? (triggerTextNode.parentElement?.closest("[data-node-id]") as HTMLElement | null)
        : null;
    if (blockEl) {
        const parentLi = blockEl.closest('[data-type="NodeListItem"]') as HTMLElement | null;
        if (parentLi && parentLi !== blockEl) blockEl = parentLi;
    }

    const blockId = blockEl && !blockEl.classList.contains("protyle-title")
        ? (blockEl.getAttribute("data-node-id") || "")
        : "";
    const docId = titleEl?.getAttribute("data-node-id")
        || activeProtyle?.block?.rootID
        || activeProtyle?.block?.id
        || "";

    const readTags = (id: string, el: HTMLElement | null): string[] => {
        if (!id && !el) return [];
        const cached = id ? (globalSupertagsCache.get(id) || []) : [];
        const domTags = el ? parseSupertags(el.getAttribute("custom-supertags") || "") : [];
        return Array.from(new Set([...cached, ...domTags].map(t => t.replace(/^#+/, "").trim().toLowerCase()).filter(Boolean)));
    };

    const buildTagCmds = (tags: string[], section: "block" | "page", targetId: string, targetEl: HTMLElement | null): PaletteCommand[] => {
        if (tags.length === 0 || !targetId) return [];
        const list: PaletteCommand[] = [];
        const seen = new Set<string>();
        for (const tag of tags) {
            for (const stCmd of SUPERTAG_REGISTRY) {
                const stTag = stCmd.typeTag.replace(/^#+/, "").trim().toLowerCase();
                if (stTag !== tag || !stCmd.commandRef) continue;
                if (stCmd.uiLocation !== "Slash" && stCmd.uiLocation !== "IconMenu") continue;
                const dedupKey = `${section}:${stTag}:${stCmd.commandRef}:${stCmd.buttonLabel || ""}`;
                if (seen.has(dedupKey)) continue;
                seen.add(dedupKey);

                const def = commandRegistry.getCommand(stCmd.commandRef);
                const displayLabel = stCmd.buttonLabel || stCmd.methodName || getLayer2CommandDisplayName(stCmd.commandRef, def?.name);
                list.push({
                    id: dedupKey,
                    label: displayLabel,
                    description: `#${stTag}`,
                    commandId: stCmd.commandRef,
                    commandParam: stCmd.inputMapping || "",
                    requiresParams: "",
                    section,
                    supertag: stTag,
                    targetId,
                    targetEl,
                    script: stCmd.script
                });
            }
        }
        return list;
    };

    return {
        blockCmds: buildTagCmds(readTags(blockId, blockEl), "block", blockId, blockEl),
        pageCmds: buildTagCmds(readTags(docId, titleEl), "page", docId, titleEl)
    };
}
