/**
 * agentic/tools/execute-command.ts
 *
 * 暴露 IndexOS 命令系统给思源 Agent
 */

import { dispatchCommand } from "../../command/command-dispatcher";
import { findActiveBlock } from "../../command/utils/context-extractor";
import { commandRegistry } from "../../command/registry/command-registry";
import type { AgentCapabilityDefinition } from "../types";

export const executeCommandCapability: AgentCapabilityDefinition = {
    name: "execute_command",
    title: "Execute IndexOS Command",
    description: "Execute an IndexOS built-in command or custom composite command on a target block in SiYuan. Supported commands include 'index.visualEffect' (fireworks effect), 'index.setBlockAttribute' (set custom block attributes), 'index.insertContentBelow' (insert content below), 'index.showToast' (display toast message), 'index.toggleFlashcard' (add/remove SiYuan Riff flashcard), 'index.duplicateContent' (duplicate block/doc), 'index.deleteContent' (delete block/doc), 'index.moveContent' (move block/doc), 'index.addSupertag' (attach supertag), 'index.removeSupertag' (remove supertag), 'index.openTarget' (open linked doc), and user-defined composite commands.",
    inputSchema: {
        type: "object",
        properties: {
            commandId: {
                type: "string",
                description: "The full command identifier to run, e.g. 'index.visualEffect', 'index.setBlockAttribute', 'index.insertContentBelow', 'index.showToast', 'index.addSupertag'."
            },
            targetBlockId: {
                type: "string",
                description: "The SiYuan block ID (14-digit timestamp or UUID format) to target. If omitted, targets the currently active block in the editor."
            },
            params: {
                type: "object",
                description: "Execution parameters for the command. Examples: for 'index.visualEffect': { effect: 'fireworks' }; for 'index.setBlockAttribute': { attrName: 'custom-status', attrValue: 'done' }; for 'index.insertContentBelow': { markdown: 'your content' }; for 'index.showToast': { message: 'hello', timeout: 3000 }; for 'index.addSupertag': { tag: 'book' }."
            }
        },
        required: ["commandId"]
    },
    effects: {
        localWrite: true
    },
    handler: async (args: Record<string, unknown>) => {
        const commandId = String(args.commandId || "").trim();
        if (!commandId) {
            return { error: "Missing required parameter: commandId" };
        }

        const def = commandRegistry.getCommand(commandId);
        if (!def) {
            return { error: `Command not found: '${commandId}'. Please check registered commands.` };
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

        const params = (typeof args.params === "object" && args.params !== null) 
            ? (args.params as Record<string, unknown>) 
            : {};

        if (targetBlockId && !params.id) {
            params.id = targetBlockId;
        }

        const protyleEl = blockEl?.closest(".protyle") as HTMLElement | null;
        const context = {
            blockEl: blockEl || document.body,
            protyleEl: protyleEl || null,
            targetBlockId,
            vars: { target_id: targetBlockId, ...params }
        };

        const res = await dispatchCommand(commandId, params, context);
        if (!res.success) {
            return {
                error: `Command '${commandId}' failed: ${res.detail || "Unknown error"}`,
                structuredContent: { success: false, commandId, detail: res.detail }
            };
        }

        return {
            result: `Successfully executed '${commandId}' on block '${targetBlockId || "active"}'`,
            structuredContent: {
                success: true,
                commandId,
                targetBlockId,
                detail: res.detail
            }
        };
    }
};
