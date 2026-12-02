/**
 * agentic/tools/insert-command-button.ts
 *
 * 允许思源原生 Agent 在指定块下方挂载可点击的 IndexOS 行内命令链接按钮
 */

import { post } from "../../../shared/api-client/request";
import { commandRegistry } from "../../command/registry/command-registry";
import { encodeBtnHref } from "../../command/global-registration/inline-button";
import { findActiveBlock } from "../../command/utils/context-extractor";
import type { AgentCapabilityDefinition } from "../types";

export const insertCommandButtonCapability: AgentCapabilityDefinition = {
    name: "insert_command_button",
    title: "Insert IndexOS Command Button",
    description: "Insert a clickable IndexOS inline command button link (siyuan://plugins/siyuan-plugins-index/exec/<commandId>?p=...) below a target block or inside a document. Use this when the user asks to add/mount a clickable action button in their notes.",
    inputSchema: {
        type: "object",
        properties: {
            commandId: {
                type: "string",
                description: "The command ID to bind to the button, e.g. 'index.visualEffect', 'index.toggleFlashcard', or a 'composite.*' ID."
            },
            label: {
                type: "string",
                description: "Display text on the button. If omitted, defaults to the command name."
            },
            param: {
                type: "string",
                description: "Optional JSON string or parameter string passed to the command when clicked."
            },
            targetBlockId: {
                type: "string",
                description: "Block ID after which the button will be inserted. If omitted, uses the active block in the editor."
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
            return { error: `Command not found: '${commandId}'. Call list_capabilities to see available commands.` };
        }

        let targetBlockId = String(args.targetBlockId || "").trim();
        if (!targetBlockId) {
            const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
            const blockEl = findActiveBlock(activeProtyle);
            if (blockEl) {
                targetBlockId = blockEl.getAttribute("data-node-id") || "";
            }
        }

        if (!targetBlockId) {
            return { error: "No targetBlockId specified and no active block found in the editor." };
        }

        const label = String(args.label || def.name || commandId).trim();
        const param = args.param !== undefined ? String(args.param).trim() : undefined;
        const href = encodeBtnHref({ command: commandId, param: param || undefined });
        const markdown = `[⚡ ${label}](${href})`;

        const res = await post("/api/block/insertBlock", {
            previousID: targetBlockId,
            dataType: "markdown",
            data: markdown
        });
        const tx = Array.isArray(res) ? res : (res?.data || res);
        const createdBlockId = Array.isArray(tx) ? (tx[0]?.doOperations?.[0]?.id || "") : "";

        return {
            result: `Inserted command button '${label}' (${commandId}) below block '${targetBlockId}'.`,
            structuredContent: {
                success: true,
                commandId,
                label,
                href,
                createdBlockId
            }
        };
    }
};
