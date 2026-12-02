/**
 * agentic/agent-capabilities.ts
 *
 * 将 IndexOS Capabilities 注册到思源原生 Agent
 */

import type { Plugin } from "siyuan";
import { executeCommandCapability } from "./tools/execute-command";
import { applySupertagCapability } from "./tools/apply-supertag";
import { inspectContextCapability } from "./tools/inspect-context";
import { listCapabilitiesCapability } from "./tools/list-capabilities";
import { insertCommandButtonCapability } from "./tools/insert-command-button";
import { querySupertagBlocksCapability } from "./tools/query-supertag-blocks";

const CAPABILITIES = [
    listCapabilitiesCapability,
    inspectContextCapability,
    querySupertagBlocksCapability,
    executeCommandCapability,
    applySupertagCapability,
    insertCommandButtonCapability
];

export function registerAllAgentCapabilities(plugin: Plugin): void {
    if (typeof (plugin as any).addAgentCapability !== "function") {
        console.info("[IndexOS Agentic] Current SiYuan version does not support addAgentCapability. Skipping Agent Tool registration.");
        return;
    }

    let count = 0;
    for (const cap of CAPABILITIES) {
        try {
            (plugin as any).addAgentCapability({
                name: cap.name,
                title: cap.title,
                description: cap.description,
                inputSchema: cap.inputSchema,
                effects: cap.effects,
                handler: async (args: Record<string, unknown>, app?: any) => {
                    return await cap.handler(args, app);
                }
            });
            count++;
        } catch (err) {
            console.error(`[IndexOS Agentic] Failed to register capability '${cap.name}':`, err);
        }
    }

    console.info(`[IndexOS Agentic] Registered ${count} Agent capabilities to SiYuan Native Agent.`);
}
