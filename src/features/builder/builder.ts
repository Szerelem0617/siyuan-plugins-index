import { client } from "../../shared/api-client";
import { IBlockProcessor, ATTR_OUTLINE } from "./processor";

/**
 * 列表 ➔ 文末标题树构建器（仅负责 PUSH_TO_BOTTOM；子文档树构建已由 insert-moc/index/action.ts 的 buildDocsFromListFast 统一承担）
 */
export class ListProcessor {
    errors: string[] = [];
    ibp: IBlockProcessor;

    constructor() {
        this.ibp = new IBlockProcessor(this.errors);
    }

    async processRecursive(blockId: string, type: string, actionType: string, ctx: any = null) {
        if (!ctx) {
            ctx = { previousId: null, parentId: null, level: 1 };
        }

        if (type === "NodeListItem" || type === "i") {
            const resultId = await this.ibp.processSingleItem(blockId, actionType, ctx);
            if (resultId) ctx.previousId = resultId;

            const childCtx = {
                ...ctx,
                previousId: ctx.previousId,
                level: ctx.level + 1
            };

            const childrenRes = await client.sql({
                stmt: `SELECT id, type, subtype FROM blocks WHERE parent_id = '${blockId}' AND type = 'l' ORDER BY sort ASC`
            });
            const children = childrenRes.data || [];

            for (const child of children) {
                await this.processRecursive(child.id, "NodeList", actionType, childCtx);
                ctx.previousId = childCtx.previousId;
            }
            return resultId;
        } else if (type === "NodeList" || type === "l") {
            await this.processListBatch(blockId, actionType, { ...ctx });
        }
    }

    async processListBatch(blockId: string, actionType: string, ctx: any) {
        let children: any[] = [];
        try {
            const response = await fetch("/api/block/getChildBlocks", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ id: blockId })
            });
            const res = await response.json();
            if (res.code === 0 && res.data) {
                children = res.data;
            }
        } catch (e) {
            console.error("[Builder] Failed to get child blocks", e);
            return;
        }

        if (children.length === 0) return;

        const itemIds = children.map((c: any) => `'${c.id}'`).join(",");
        const [sourceItemsRes, sourceContentRes] = await Promise.all([
            client.sql({ stmt: `SELECT id, ial FROM blocks WHERE id IN (${itemIds})` }),
            client.sql({ stmt: `SELECT parent_id, id, markdown, content FROM blocks WHERE parent_id IN (${itemIds}) AND type='p'` })
        ]);

        const sourceMap = new Map();
        sourceItemsRes.data?.forEach((i: any) => sourceMap.set(i.id, i));

        const contentMap = new Map();
        sourceContentRes.data?.forEach((p: any) => {
            if (!contentMap.has(p.parent_id)) contentMap.set(p.parent_id, []);
            contentMap.get(p.parent_id).push(p);
        });

        const targetIds = new Set<string>();
        sourceItemsRes.data?.forEach((i: any) => {
            const ial = i.ial || "";
            const headingMatch = ial.match(new RegExp(`${ATTR_OUTLINE}="([^"]+)"`));
            if (headingMatch) targetIds.add(`'${headingMatch[1]}'`);
        });

        const targetMap = new Map();
        if (targetIds.size > 0) {
            const targetRes = await client.sql({
                stmt: `SELECT id, content FROM blocks WHERE id IN (${Array.from(targetIds).join(",")})`
            });
            targetRes.data?.forEach((t: any) => targetMap.set(t.id, t));
        }

        for (const child of children) {
            const sourceItem = sourceMap.get(child.id);
            const pBlocks = contentMap.get(child.id) || [];
            const core = this.ibp.parseItemContent(child.id, pBlocks);
            if (!core) continue;

            let headingTargetId: string | null = null;
            if (sourceItem?.ial) {
                const hM = sourceItem.ial.match(new RegExp(`${ATTR_OUTLINE}="([^"]+)"`));
                if (hM) headingTargetId = hM[1];
            }

            const headingTarget = headingTargetId ? targetMap.get(headingTargetId) : null;
            const needsUpdate = !headingTarget || !headingTarget.content.includes(core.syncMd);

            if (needsUpdate) {
                const resultId = await this.processRecursive(child.id, "NodeListItem", actionType, { ...ctx });
                if (resultId) ctx.previousId = resultId;
            } else {
                if (headingTarget) ctx.previousId = headingTarget.id;
                const childCtx = {
                    ...ctx,
                    previousId: ctx.previousId,
                    level: ctx.level + 1
                };
                const subListsRes = await client.sql({
                    stmt: `SELECT id, type, subtype FROM blocks WHERE parent_id = '${child.id}' AND type = 'l' ORDER BY sort ASC`
                });
                for (const subList of (subListsRes.data || [])) {
                    await this.processRecursive(subList.id, "NodeList", actionType, childCtx);
                    ctx.previousId = childCtx.previousId;
                }
            }
        }
    }
}
