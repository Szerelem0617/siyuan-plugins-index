/**
 * agentic/types.ts
 *
 * IndexOS Agentic 架构类型定义与能力契约
 */

export interface AgentCapabilityResult {
    result?: string;
    structuredContent?: unknown;
    error?: string;
}

export interface AgentCapabilityEffects {
    localRead?: boolean;
    localWrite?: boolean;
    dataEgress?: boolean;
    externalCost?: boolean;
}

export interface AgentCapabilityDefinition {
    name: string;
    title?: string;
    description: string;
    inputSchema: Record<string, unknown>;
    outputSchema?: Record<string, unknown>;
    effects?: AgentCapabilityEffects;
    handler: (args: Record<string, unknown>, app?: any) => Promise<AgentCapabilityResult>;
}
