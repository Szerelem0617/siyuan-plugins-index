/**
 * Supertag Palette — triggered by "@" (or "＠")
 * 复用统一 FloatingPalette 控制器，展示与 ;; 命令面板一致的 2D 卡片网格与外部点击收起体验。
 */

import { Plugin, showMessage } from "siyuan";
import { TransactionBatcher } from "../../command/dispatcher/tx-batcher";
import { supertagMonitor } from "../core/supertag-listener";
import { findConflictingDescendantDocAncestor } from "../core/trigger/descendant-doc-guard";
import { globalSupertagsCache } from "../../command/registration";
import { SupertagRenderer } from "../renderer/SupertagRenderer";
import { parseSupertags, serializeSupertags, upsertSupertagInFamily } from "../core/supertag-diff";
import { findActiveBlock } from "../../command/utils/context-extractor";
import { commandRegistry } from "../../command/registry/command-registry";
import { getBlockType } from "../../command/command-dispatcher";
import { getUnifiedSupertagList, type UnifiedSupertagDefinition } from "../core/supertag-entity";
import { supertagStore } from "../store/supertag-store";
import { FloatingPalette, type PaletteCardItem, type PaletteSection } from "../../../ui/components/floating-palette";

const supertagPalette = new FloatingPalette({
    id: "siyuan-plugin-supertag-palette",
    triggers: ["@", "＠"],
    headerTitle: "SUPERTAG PALETTE",
    emptyText: "无匹配的超级标签 (@)",
    gridCols: 4,
    stopOnSpace: true,
    onRender: async (query, { protyle }) => {
        await supertagStore.init();
        const baseSupertags = await getUnifiedSupertagList();

        const allSupertags: UnifiedSupertagDefinition[] = [...baseSupertags];
        const baseByTag = new Map(baseSupertags.map(t => [t.typeName.toLowerCase(), t]));
        for (const entity of supertagStore.getAll()) {
            const rootTag = entity.name;
            const parent = baseByTag.get(rootTag);
            if (!parent || !parent.enabled) continue;
            for (const rule of entity.defaults) {
                const pat = (rule.tagPattern || "").replace(/^#+/, "").trim().toLowerCase();
                if (!pat) continue;
                const fullSub = pat.includes(".") ? pat : `${rootTag}.${pat}`;
                if (allSupertags.some(t => t.typeName.toLowerCase() === fullSub)) continue;
                allSupertags.push({
                    ...parent,
                    typeName: fullSub,
                    displayName: `#${fullSub}`,
                    isBuiltin: false
                });
            }
        }

        const q = query.toLowerCase();
        const matched = allSupertags.filter(item =>
            item.enabled && item.typeName.toLowerCase().includes(q)
        );

        let activeBlock = protyle ? findActiveBlock(protyle) : null;
        if (activeBlock) {
            const parentLi = activeBlock.closest('[data-type="NodeListItem"]') as HTMLElement | null;
            if (parentLi && parentLi !== activeBlock) activeBlock = parentLi;
        }
        const isDocTitle = Boolean(activeBlock?.classList?.contains("protyle-title"));
        const currentBlockType = activeBlock ? getBlockType(activeBlock) : null;

        const incompatibleTags = new Set<string>();
        if (currentBlockType) {
            for (const item of matched) {
                for (const bound of item.logicConfigs) {
                    const cmdDef = commandRegistry.getCommand(bound.commandRef);
                    if (cmdDef?.meta?.appliesTo && cmdDef.meta.appliesTo.length > 0 && !cmdDef.meta.appliesTo.includes("any")) {
                        if (!cmdDef.meta.appliesTo.includes(currentBlockType as any)) {
                            incompatibleTags.add(item.typeName);
                            break;
                        }
                    }
                }
            }
        }

        const buildCard = (item: UnifiedSupertagDefinition): PaletteCardItem => {
            const isIncompat = incompatibleTags.has(item.typeName);
            const parts: string[] = [];
            if (item.isBuiltin) parts.push("内置");
            if (item.hasDataSchema) parts.push("📊 属性");
            if (item.hasBehavior) parts.push("⚡ 动作");
            if (isIncompat) parts.push("不推荐");
            else if (!item.hasDataSchema && !item.hasBehavior) parts.push("打标自建");

            return {
                id: item.typeName,
                title: `@${item.typeName}`,
                desc: parts.join(" · ") || "超级标签",
                icon: "iconTags",
                dimmed: isIncompat || !item.isReady,
                meta: item.typeName
            };
        };

        matched.sort((a, b) => a.sortOrder - b.sortOrder);

        const entityItems = matched.filter(m => m.scope === "entity").map(buildCard);
        const bothItems = matched.filter(m => m.scope === "both").map(buildCard);
        const blockItems = matched.filter(m => m.scope === "block").map(buildCard);

        const sections: PaletteSection[] = isDocTitle
            ? [
                { title: "📄 实体（推荐用于页面）", items: entityItems },
                { title: "✨ 通用", items: bothItems },
                { title: "⚡ 捕捉（块级）", items: blockItems }
            ]
            : [
                { title: "⚡ 捕捉（推荐用于块）", items: blockItems },
                { title: "✨ 通用", items: bothItems },
                { title: "📄 实体（页面）", items: entityItems }
            ];

        return sections;
    },
    onSelect: async (item, { deleteTrigger, close, protyle }) => {
        const tag = String(item.meta || item.id);
        await applySupertag(tag, protyle, deleteTrigger, close);
    }
});

export function initSupertagPalette(_plugin: Plugin) {
    supertagPalette.init();
}

export function destroySupertagPalette() {
    supertagPalette.destroy();
}

async function applySupertag(
    tag: string,
    activeProtyle: any,
    deleteTrigger: () => void,
    closePalette: () => void
) {
    const protyle = activeProtyle || (window as any).activeProtyleInstance;
    let blockEl = protyle ? findActiveBlock(protyle) : null;

    const sel = window.getSelection();
    if (!blockEl && sel && sel.rangeCount > 0) {
        const container = sel.getRangeAt(0).startContainer;
        const el = container instanceof Element ? container : container.parentElement;
        blockEl = el?.closest('[data-node-id][data-type], .protyle-title') as HTMLElement | null;
    }

    if (blockEl) {
        const parentLi = blockEl.closest('[data-type="NodeListItem"]') as HTMLElement | null;
        if (parentLi && parentLi !== blockEl) {
            blockEl = parentLi;
        }
    }

    deleteTrigger();
    closePalette();

    if (!blockEl) {
        console.warn("[SupertagPalette] 未找到目标块，无法挂载标签:", tag);
        return;
    }

    const blockId = blockEl.getAttribute("data-node-id")
        || (blockEl.classList.contains("protyle-title") ? (protyle?.block?.rootID || protyle?.block?.id || "") : "");
    if (!blockId) {
        console.warn("[SupertagPalette] 目标块缺少 data-node-id，无法挂载标签:", tag);
        return;
    }
    if (!blockEl.getAttribute("data-node-id")) {
        blockEl.setAttribute("data-node-id", blockId);
    }
    const raw = blockEl.getAttribute("custom-supertags");
    const currentCustom = parseSupertags(raw);
    if (!currentCustom.some(t => t.toLowerCase() === tag.toLowerCase())) {
        const conflict = await findConflictingDescendantDocAncestor(blockId, tag);
        if (conflict) {
            showMessage(`⚠️ 禁止添加 #${tag}：祖先文档已存在子孙文档监听根标签 #${conflict.ancestorTag}`, 4000, "error");
            return;
        }
    }
    const { nextTags: updatedCustom, replacedTags } = upsertSupertagInFamily(currentCustom, tag);
    const updatedCustomJSON = serializeSupertags(updatedCustom);

    blockEl.setAttribute("custom-supertags", updatedCustomJSON);
    globalSupertagsCache.set(blockId, updatedCustom);

    try {
        const batcher = new TransactionBatcher();
        const isContentBlock = !blockEl.classList.contains("protyle-title") && Boolean(blockEl.closest(".protyle-wysiwyg"));
        if (isContentBlock) {
            const cleanClone = blockEl.cloneNode(true) as HTMLElement;
            cleanClone.querySelectorAll(".index-block-meta-container").forEach(el => el.remove());
            batcher.addOperation({
                action: "update",
                id: blockId,
                data: cleanClone.outerHTML
            }, blockId);
        }
        batcher.addSetAttrs(blockId, {
            "custom-supertags": updatedCustomJSON
        });
        await batcher.flush();
    } catch (e) {
        console.error("[SupertagPalette] transaction failed:", e);
    }

    await supertagMonitor.processNewTag(blockId, tag, { replacedTags });
    if (protyle) {
        SupertagRenderer.render(protyle);
    } else if (blockEl.classList.contains("protyle-title")) {
        await SupertagRenderer.renderDocumentTags(blockId, blockEl);
    } else {
        SupertagRenderer.renderSingleBlockElement(blockEl);
    }
}
