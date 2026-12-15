import { client } from "../../shared/api-client";
import { settings } from "../../core/settings";
import { normalizeInlineMd } from "../../shared/utils/doc-title-utils";

export const ATTR_OUTLINE = "custom-index-heading-id";
export const DEFAULT_OUTLINE_ICON = "🔖";

export class IBlockProcessor {
    errors: string[];

    constructor(errors: string[]) {
        this.errors = errors;
    }

    async processSingleItem(listItemId: string, _actionType: string, ctx: any) {
        const core = await this.getCoreContentInfo(listItemId);
        if (!core) return ctx.previousId;

        const containerAttrsRes = await client.getBlockAttrs({ id: core.containerId });
        const containerAttrs = containerAttrsRes.data || {};
        const result = await this.handlePushToBottom(core, containerAttrs, ctx);
        return result || ctx.previousId;
    }

    async handlePushToBottom(core: any, containerAttrs: any, ctx: any) {
        const contentToPush = core.syncMd || "Untitled";
        const prefix = "#".repeat(Math.min(ctx.level, 6));
        const titleContent = `${prefix} ${contentToPush}`;

        const coreAttrsRes = await client.getBlockAttrs({ id: core.contentId });
        const stylesToKeep = this.filterSystemAttrs(coreAttrsRes.data || {});
        let targetId = containerAttrs[ATTR_OUTLINE];
        const previousTargetId = ctx.previousId;

        let targetExists = false;
        if (targetId) {
            const checkRes = await client.sql({ stmt: `SELECT id FROM blocks WHERE id = '${targetId}' LIMIT 1` });
            targetExists = !!checkRes.data?.[0];
        }

        if (!targetId || !targetExists) {
            let r;
            if (previousTargetId) {
                r = await client.insertBlock({ previousID: previousTargetId, dataType: "markdown", data: titleContent });
            } else {
                const rootIdRes = await client.sql({ stmt: `SELECT root_id FROM blocks WHERE id = '${core.containerId}' LIMIT 1` });
                const rootId = rootIdRes.data?.[0]?.root_id;
                r = await client.appendBlock({ parentID: rootId, dataType: "markdown", data: titleContent });
            }

            targetId = r?.data?.[0]?.doOperations?.[0]?.id;
            if (targetId) {
                const promises = [
                    client.setBlockAttrs({ id: core.containerId, attrs: { [ATTR_OUTLINE]: targetId } })
                ];
                if (Object.keys(stylesToKeep).length > 0) {
                    promises.push(client.setBlockAttrs({ id: targetId, attrs: stylesToKeep }));
                }
                await Promise.all(promises);
            }
        } else {
            await client.updateBlock({ id: targetId, dataType: "markdown", data: titleContent });
            if (Object.keys(stylesToKeep).length > 0) {
                await client.setBlockAttrs({ id: targetId, attrs: stylesToKeep });
            }
        }

        const finalMd = this.constructListItemMarkdown(targetId, core.syncMd);
        const updatePromises = [
            client.updateBlock({ id: core.contentId, dataType: "markdown", data: finalMd })
        ];
        if (Object.keys(stylesToKeep).length > 0) {
            updatePromises.push(client.setBlockAttrs({ id: core.contentId, attrs: stylesToKeep }));
        }
        await Promise.all(updatePromises);

        return targetId;
    }

    constructListItemMarkdown(headingId: string, syncMd: string): string {
        const icon = settings.get("outlineIconChar") || DEFAULT_OUTLINE_ICON;
        const anchor = headingId ? `[${icon}](siyuan://blocks/${headingId})` : icon;
        return `${anchor} ${syncMd.trim()}`;
    }

    async getCoreContentInfo(listItemId: string) {
        const selfRes = await client.sql({ stmt: `SELECT type FROM blocks WHERE id = '${listItemId}' LIMIT 1` });
        if (!selfRes.data?.[0] || selfRes.data[0].type !== "i") return null;
        const childrenRes = await client.sql({
            stmt: `SELECT id, markdown, content FROM blocks WHERE parent_id = '${listItemId}' AND type = 'p' ORDER BY sort ASC`
        });
        return this.parseItemContent(listItemId, childrenRes.data || []);
    }

    parseItemContent(listItemId: string, children: any[]) {
        if (!children || children.length === 0) return null;

        const icon = settings.get("outlineIconChar") || DEFAULT_OUTLINE_ICON;
        let targetBlock = children.find((b: any) => b.content?.includes(icon) || b.markdown?.includes(icon));
        if (!targetBlock) targetBlock = children[0];
        if (!targetBlock) return null;

        const contentId = targetBlock.id;
        const md = targetBlock.markdown || "";
        const content = targetBlock.content || "";
        let tempMd = md.replace(/\{:[^}]+\}/g, "").trim();

        const sepLinkRegex = /^(?:.*?)\[[^\]]+\]\(siyuan:\/\/blocks\/[a-zA-Z0-9-]+\)\s*/u;
        if (sepLinkRegex.test(tempMd)) {
            tempMd = tempMd.replace(sepLinkRegex, "");
        }

        const syncMd = normalizeInlineMd(tempMd);
        return { containerId: listItemId, contentId, syncMd, markdown: md, content };
    }

    filterSystemAttrs(attrs: any) {
        const validAttrs: any = {};
        const whitelist = new Set(["style", "class"]);
        for (const [key, val] of Object.entries(attrs || {})) {
            if (whitelist.has(key)) validAttrs[key] = val;
        }
        return validAttrs;
    }
}
