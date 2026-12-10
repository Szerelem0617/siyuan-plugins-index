/**
 * agentic/tools/apply-supertag.ts
 *
 * 暴露超级标签绑定能力给思源 Agent
 */

import { triggerToggleSupertag } from "../../command/effect/toggle-supertag";
import { findActiveBlock } from "../../command/utils/context-extractor";
import { globalSupertagsCache } from "../../command/registration";
import type { AgentCapabilityDefinition } from "../types";

export const applySupertagCapability: AgentCapabilityDefinition = {
    name: "apply_supertag",
    title: "Apply Supertag to Block",
    description: "Attach an IndexOS Supertag (e.g. 'book', 'project', 'todo', 'meeting') to a specific block in SiYuan. This writes custom-supertags to the block attributes, renders the visual tag capsule, updates the memory cache, and immediately activates any configured reactive trigger rules (e.g. tag_created commands).",
    inputSchema: {
        type: "object",
        properties: {
            tag: {
                type: "string",
                description: "The name of the supertag to apply (with or without '#', e.g. 'book' or '#book')."
            },
            targetBlockId: {
                type: "string",
                description: "The ID of the block to receive the supertag. If omitted, targets the currently active block."
            }
        },
        required: ["tag"]
    },
    effects: {
        localWrite: true
    },
    handler: async (args: Record<string, unknown>) => {
        const tag = String(args.tag || "").replace(/^#/, "").trim();
        if (!tag) {
            return { error: "Missing required parameter: tag" };
        }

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

        const protyleEl = blockEl?.closest(".protyle") as HTMLElement | null;
        const res = await triggerToggleSupertag(
            { id: targetBlockId, tag, action: "add" },
            {
                blockEl: blockEl || document.body,
                protyleEl: protyleEl || null,
                vars: { target_id: targetBlockId, tag }
            }
        );

        if (!res.success) {
            return {
                error: `Failed to apply supertag '#${tag}' to block '${targetBlockId}': ${res.detail || "Unknown error"}`
            };
        }

        const updatedTags = globalSupertagsCache.get(targetBlockId) || [tag];

        return {
            result: `Successfully applied supertag '#${tag}' to block '${targetBlockId}'`,
            structuredContent: {
                success: true,
                targetBlockId,
                tag,
                allSupertags: updatedTags
            }
        };
    }
};
