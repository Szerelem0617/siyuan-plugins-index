/**
 * agentic/tools/query-supertag-blocks.ts
 *
 * 暴露基于 Supertag 与块属性的只读结构化查询能力给思源原生 Agent
 */

import { post } from "../../../shared/api-client/request";
import { parseSupertags } from "../../unified-attributes/core/supertag-diff";
import { parsePhysicalAttrKey } from "../../unified-attributes/core/supertag-schema";
import { parseIALString } from "../../unified-attributes/projection/hot-table-engine";
import type { AgentCapabilityDefinition } from "../types";

export const querySupertagBlocksCapability: AgentCapabilityDefinition = {
    name: "query_supertag_blocks",
    title: "Query Supertag Blocks & Attributes",
    description: "Query SiYuan blocks or documents tagged with a specific IndexOS Supertag (e.g. 'task', 'project', 'source', 'card') along with their structured attributes. Useful for summarizing tasks, filtering by status/priority, or reviewing tagged knowledge.",
    inputSchema: {
        type: "object",
        properties: {
            tag: {
                type: "string",
                description: "The Supertag name to query (with or without '#', e.g. 'task')."
            },
            limit: {
                type: "number",
                description: "Maximum number of blocks to return (default 50, max 200)."
            }
        },
        required: ["tag"]
    },
    effects: {
        localRead: true
    },
    handler: async (args: Record<string, unknown>) => {
        const cleanTag = String(args.tag || "").replace(/^#+/, "").trim().toLowerCase();
        if (!cleanTag) {
            return { error: "Missing required parameter: tag" };
        }
        const limit = Math.max(1, Math.min(200, Number(args.limit) || 50));

        const res = await post("/api/query/sql", {
            stmt: `SELECT id, root_id, type, content, ial, updated FROM blocks WHERE ial LIKE '%custom-supertags%' ORDER BY updated DESC LIMIT 500`
        });
        const rows: any[] = Array.isArray(res) ? res : (res?.data || []);

        const matched: Array<{
            id: string;
            rootId: string;
            type: string;
            content: string;
            tags: string[];
            attributes: Record<string, string>;
            updated: string;
        }> = [];

        for (const row of rows) {
            const ialObj = parseIALString(row.ial || "");
            const tags = parseSupertags(ialObj["custom-supertags"] || "");
            const hasTag = tags.some(t => {
                const lt = t.toLowerCase();
                return lt === cleanTag || lt.startsWith(`${cleanTag}.`) || lt.startsWith(`${cleanTag}/`);
            });
            if (!hasTag) continue;

            const attributes: Record<string, string> = {};
            for (const [k, v] of Object.entries(ialObj)) {
                if (k === "custom-supertags") continue;
                const parsed = parsePhysicalAttrKey(k);
                if (parsed) {
                    const attrName = parsed.originalName || parsed.slug;
                    if (attrName) attributes[attrName] = v;
                }
            }

            matched.push({
                id: row.id,
                rootId: row.root_id,
                type: row.type,
                content: row.content || "",
                tags,
                attributes,
                updated: row.updated || ""
            });

            if (matched.length >= limit) break;
        }

        return {
            result: `Found ${matched.length} blocks tagged with #${cleanTag}.`,
            structuredContent: {
                tag: cleanTag,
                count: matched.length,
                blocks: matched
            }
        };
    }
};
