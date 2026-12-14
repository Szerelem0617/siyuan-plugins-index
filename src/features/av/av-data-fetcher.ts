import { client } from "../../shared/api-client";
import { post } from "../../shared/api-client/request";
import { getAttrFromIAL } from "../../shared/utils";

export async function fetchAllAVBlocks() {
    try {
        const sql = "SELECT id, root_id, ial, name FROM blocks WHERE type = 'av' LIMIT 500";
        const res = await client.sql({ stmt: sql });
        const blocks = res.data || [];

        const rootIds = Array.from(new Set(blocks.map((b: any) => b.root_id).filter(Boolean)));
        const docTitleMap = new Map<string, string>();
        if (rootIds.length > 0) {
            try {
                const rootSql = `SELECT id, content FROM blocks WHERE id IN ('${rootIds.join("','")}')`;
                const rootRes = await client.sql({ stmt: rootSql });
                (rootRes.data || []).forEach((r: any) => {
                    if (r.id && r.content) {
                        docTitleMap.set(r.id, r.content.trim());
                    }
                });
            } catch (_) {}
        }

        const fetchPromises = blocks.map(async (block) => {
            let avId = getAttrFromIAL(block.ial, "custom-av-id");
            if (!avId) {
                const domRes = await client.getBlockDOM({ id: block.id });
                if (domRes.data && domRes.data.dom) {
                    const match = domRes.data.dom.match(/data-av-id="([^"]+)"/);
                    if (match) avId = match[1];
                }
            }
            if (!avId) avId = block.id;

            const isIdLike = (str: string) => !str || /^av_\d{14}/i.test(str) || /^\d{14}-[a-z0-9]{7}$/i.test(str);
            let realName = "";

            if (avId) {
                try {
                    const avConfig = await post("/api/av/getAttributeView", { id: avId });
                    const cand = avConfig?.name || (avConfig?.av ? avConfig.av.name : "");
                    if (cand && !isIdLike(cand) && cand !== "Unnamed Database" && cand !== "Unnamed") {
                        realName = cand.trim();
                    }
                } catch {}
            }

            if (!realName) {
                const ialName = getAttrFromIAL(block.ial, "custom-av-name") || getAttrFromIAL(block.ial, "name") || block.name;
                if (ialName && !isIdLike(ialName) && ialName !== "Unnamed Database" && ialName !== "Unnamed") {
                    realName = ialName.trim();
                }
            }

            if (!realName) {
                const docTitle = docTitleMap.get(block.root_id);
                if (docTitle && !isIdLike(docTitle) && docTitle !== "Unnamed Database" && docTitle !== "Unnamed") {
                    realName = docTitle.trim();
                }
            }

            if (!realName) realName = "Unnamed Database";

            return {
                blockId: block.id,
                rootId: block.root_id,
                avId: avId || block.id,
                name: realName,
                ial: block.ial
            };
        });

        return await Promise.all(fetchPromises);
    } catch (e) {
        console.error("[AV-Fetcher] Failed", e);
        return [];
    }
}
