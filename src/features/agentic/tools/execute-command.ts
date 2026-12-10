/**
 * agentic/tools/execute-command.ts
 *
 * 暴露 IndexOS 命令系统给思源 Agent
 */

import { dispatchCommand } from "../../command/command-dispatcher";
import { findActiveBlock } from "../../command/utils/context-extractor";
import { commandRegistry } from "../../command/registry/command-registry";
import { decodeBtnHref } from "../../command/global-registration/inline-button";
import type { AgentCapabilityDefinition } from "../types";

export const executeCommandCapability: AgentCapabilityDefinition = {
    name: "execute_command",
    title: "Execute IndexOS Command",
    description: "Execute an IndexOS built-in command, user-defined composite command, or inline command button link (siyuan://plugins/siyuan-plugins-index/exec/<commandId>?p=...) on a target block in SiYuan. Call list_capabilities first to inspect available command IDs and parameters. Supported built-in commands include 'index.visualEffect', 'index.updateBlockAttribute', 'index.insertContentBelow', 'index.safeUpdateBlock', 'index.showToast', 'index.toggleFlashcard', 'index.deleteContent', 'index.moveContent', 'index.toggleSupertag', 'index.openTarget', and user-defined 'composite.*' commands.",
    inputSchema: {
        type: "object",
        properties: {
            commandId: {
                type: "string",
                description: "The full command identifier to run, e.g. 'index.visualEffect', 'index.updateBlockAttribute', 'index.insertContentBelow', 'index.showToast', 'index.toggleFlashcard', 'index.toggleSupertag', or a 'composite.*' ID. Optional if buttonHref is provided."
            },
            buttonHref: {
                type: "string",
                description: "Optional IndexOS command button URL (siyuan://plugins/siyuan-plugins-index/exec/<commandId>?p=...) extracted from a note block to trigger its exact command and parameters."
            },
            targetBlockId: {
                type: "string",
                description: "The SiYuan block ID (14-digit timestamp format) to target. If omitted, targets the currently active block in the editor."
            },
            params: {
                type: "object",
                description: "Execution parameters for the command. Examples: for 'index.visualEffect': { type: 'fireworks' }; for 'index.updateBlockAttribute': { attrs: 'priority: P1' }; for 'index.insertContentBelow': { data: 'your content' }; for 'index.showToast': { message: 'hello', timeout: 3000 }; for 'index.toggleSupertag': { tag: 'task', action: 'toggle' }."
            }
        }
    },
    effects: {
        localWrite: true
    },
    handler: async (args: Record<string, unknown>) => {
        let commandId = String(args.commandId || "").trim();
        let params: Record<string, unknown> = (typeof args.params === "object" && args.params !== null)
            ? { ...(args.params as Record<string, unknown>) }
            : {};

        const buttonHref = String(args.buttonHref || "").trim();
        if (buttonHref) {
            const decoded = decodeBtnHref(buttonHref);
            if (!decoded) {
                return { error: `Invalid IndexOS command button href: '${buttonHref}'` };
            }
            commandId = decoded.command;
            if (decoded.param) {
                try {
                    const parsedParam = JSON.parse(decoded.param);
                    if (parsedParam && typeof parsedParam === "object") {
                        params = { ...parsedParam, ...params };
                    }
                } catch {
                    if (!params.param) params.param = decoded.param;
                }
            }
        }

        if (!commandId) {
            return { error: "Missing required parameter: commandId (or buttonHref)" };
        }

        const def = commandRegistry.getCommand(commandId);
        if (!def) {
            return { error: `Command not found: '${commandId}'. Call list_capabilities to check registered commands.` };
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
