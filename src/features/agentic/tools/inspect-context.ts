/**
 * agentic/tools/inspect-context.ts
 *
 * 暴露块上下文、大纲层级与 Supertag 规则探测能力给思源 Agent
 */

import { resolveTargetBlockInfo } from "../../unified-attributes/core/trigger/target-resolver";
import { findActiveBlock } from "../../command/utils/context-extractor";
import { querySupertagRuleScript } from "../../unified-attributes/core/trigger/rule-query";
import { parseMultiEventRuleScript } from "../../command/composite/script-dsl";
import { globalSupertagsCache } from "../../command/registration";
import { parseSupertags, cleanTagString } from "../../unified-attributes/core/supertag-diff";
import { post } from "../../../shared/api-client/request";
import type { AgentCapabilityDefinition } from "../types";

function getHeadingLevelFromElement(el: Element): number {
    const subtype = el.getAttribute("data-subtype") || "";
    return /^h[1-6]$/.test(subtype) ? Number(subtype.substring(1)) : 0;
}

export const inspectContextCapability: AgentCapabilityDefinition = {
    name: "inspect_context",
    title: "Inspect Block & Supertag Context",
    description: "Inspect the semantic state, heading hierarchy, supertags, and active IndexOS trigger rules of a block in SiYuan. Essential for observing why a block behaves in a certain way, verifying outline parentage, or understanding available rules before taking action.",
    inputSchema: {
        type: "object",
        properties: {
            targetBlockId: {
                type: "string",
                description: "The block ID to inspect. If omitted, inspects the currently active block in the editor."
            }
        }
    },
    effects: {
        localRead: true
    },
    handler: async (args: Record<string, unknown>) => {
        let targetBlockId = String(args.targetBlockId || "").trim();
        let blockEl: HTMLElement | null = null;
        if (targetBlockId) {
            blockEl = document.querySelector(`[data-node-id="${targetBlockId}"]`) as HTMLElement | null;
        } else {
            const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
            blockEl = findActiveBlock(activeProtyle);
            if (blockEl) {
                targetBlockId = blockEl.getAttribute("data-node-id") || "";
            }
        }

        if (!targetBlockId) {
            return { error: "No target block specified and no active block found in the editor." };
        }

        const info = await resolveTargetBlockInfo(targetBlockId);
        if (!info) {
            return { error: `Block not found or failed to resolve info for ID: ${targetBlockId}` };
        }

        // 1. 大纲祖先层级反查
        const headingAncestors: Array<{
            id: string;
            level: number;
            isDirectParent: boolean;
            tags: string[];
        }> = [];

        if (info.domEl && info.domEl.isConnected) {
            const wysiwygEl = info.domEl.closest(".protyle-wysiwyg");
            const isDirectTopLevel = (!wysiwygEl || info.domEl.parentElement === wysiwygEl);
            const topBlockEl = (wysiwygEl && !isDirectTopLevel)
                ? (info.domEl.closest(".protyle-wysiwyg > [data-node-id]") as HTMLElement | null)
                : info.domEl;

            const targetLevel = (info.isHeading && isDirectTopLevel)
                ? getHeadingLevelFromElement(info.domEl)
                : 7;

            let currEl = topBlockEl?.previousElementSibling as HTMLElement | null;
            let currMaxLevel = targetLevel;
            let isFirstFound = false;

            while (currEl && !currEl.classList.contains("protyle-breadcrumb__bar")) {
                const hLevel = getHeadingLevelFromElement(currEl);
                if (hLevel > 0 && hLevel < currMaxLevel) {
                    const hId = currEl.getAttribute("data-node-id") || "";
                    const isDirect = isDirectTopLevel && !isFirstFound;
                    isFirstFound = true;
                    const hTags = globalSupertagsCache.get(hId) || parseSupertags(currEl.getAttribute("custom-supertags") || "");

                    headingAncestors.push({
                        id: hId,
                        level: hLevel,
                        isDirectParent: isDirect,
                        tags: hTags
                    });
                    currMaxLevel = hLevel;
                    if (currMaxLevel <= 1) break;
                }
                currEl = currEl.previousElementSibling as HTMLElement | null;
            }
        }

        // 2. 检查与该块及祖先关联的所有 Supertag 规则
        const relevantTags = new Set<string>();
        for (const t of info.tags) relevantTags.add(cleanTagString(t));
        for (const ha of headingAncestors) {
            for (const t of ha.tags) relevantTags.add(cleanTagString(t));
        }

        const tagRules: Record<string, unknown> = {};
        for (const tag of relevantTags) {
            if (!tag) continue;
            const script = await querySupertagRuleScript(tag);
            if (script) {
                const parsed = parseMultiEventRuleScript(script);
                tagRules[tag] = {
                    events: parsed?.events || [],
                    eventConfigs: parsed?.eventConfigsMap || {}
                };
            }
        }

        // 3. 读取块属性
        let attrs: Record<string, string> = {};
        try {
            const attrRes = await post("/api/attr/getBlockAttrs", { id: targetBlockId });
            attrs = attrRes?.data || attrRes || {};
        } catch (_) {}

        const structuredContent = {
            blockId: info.id,
            type: info.type,
            subType: info.subType,
            isHeading: info.isHeading,
            isList: info.isList,
            isTodo: info.isTodo,
            isDoc: info.isDoc,
            rootDocId: info.root_id,
            parentId: info.parent_id,
            supertags: info.tags,
            headingAncestors,
            activeRules: tagRules,
            customAttributes: Object.fromEntries(
                Object.entries(attrs).filter(([k]) => k.startsWith("custom-"))
            )
        };

        const resultSummary = `Block ${info.id} [${info.type}${info.subType ? `/${info.subType}` : ""}] | Supertags: ${info.tags.length > 0 ? info.tags.join(", ") : "(none)"} | Parent Headings: ${headingAncestors.map(h => `H${h.level}(${h.id})`).join(" -> ") || "(none)"}`;

        return {
            result: resultSummary,
            structuredContent
        };
    }
};
