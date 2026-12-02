/**
 * agentic/tools/list-capabilities.ts
 *
 * 动态向思源原生 Agent 暴露当前注册的所有命令（含自定义复合命令）与 Supertag Schema 目录
 */

import { commandRegistry } from "../../command/registry/command-registry";
import { getUnifiedSupertagList } from "../../unified-attributes/core/supertag-entity";
import { getSupertagSchema } from "../../unified-attributes/core/supertag-schema";
import type { AgentCapabilityDefinition } from "../types";

export const listCapabilitiesCapability: AgentCapabilityDefinition = {
    name: "list_capabilities",
    title: "List IndexOS Commands & Supertags",
    description: "Discover all currently available IndexOS commands (including user-defined composite commands) with their parameter schemas, as well as all enabled Supertags and their attribute fields. Always call this before guessing command IDs, composite command IDs, or Supertag attribute names.",
    inputSchema: {
        type: "object",
        properties: {
            includeDisabled: {
                type: "boolean",
                description: "Whether to include disabled Supertags. Defaults to false."
            }
        }
    },
    effects: {
        localRead: true
    },
    handler: async (args: Record<string, unknown>) => {
        const includeDisabled = Boolean(args.includeDisabled);

        const commands = commandRegistry.getAllCommands().map(c => ({
            id: c.id,
            name: c.name,
            description: c.description || "",
            category: c.meta?.category || "custom",
            source: c.meta?.source || "builtin",
            params: (c.params || []).map(p => ({
                key: p.key,
                type: p.type,
                default: p.default,
                description: p.description || ""
            }))
        }));

        const allTags = await getUnifiedSupertagList();
        const filteredTags = includeDisabled ? allTags : allTags.filter(t => t.enabled);

        const supertags = await Promise.all(
            filteredTags.map(async t => {
                let fields: Array<{ name: string; type: string; options?: string[] }> = [];
                try {
                    const schema = await getSupertagSchema(t.typeName);
                    fields = schema.map(f => ({
                        name: f.label || f.slug,
                        type: f.type,
                        options: f.options?.map(o => o.name).filter(Boolean)
                    }));
                } catch (_) {}

                return {
                    tag: t.typeName,
                    enabled: t.enabled,
                    hasDatabase: t.hasDataSchema,
                    hasCommands: t.hasBehavior,
                    fields
                };
            })
        );

        return {
            result: `Found ${commands.length} commands and ${supertags.length} supertags.`,
            structuredContent: {
                commands,
                supertags
            }
        };
    }
};
