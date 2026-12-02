import { openTab } from "siyuan";
import { post } from "../../../shared/api-client/request";
import { plugin } from "../../../shared/utils";

const VAULT_ROOT_ATTR = "custom-index-av-vault";
const VAULT_AV_ATTR = "custom-index-av-vault-av";
const VAULT_STYLE_ID = "indexos-av-vault-hide-style";

let cachedVaultRoot: { docId: string; box: string; hpath: string } | null = null;
const inFlightSubdocs = new Map<string, Promise<{ docId: string; blockId: string } | null>>();
const hostedDocIds = new Set<string>();
const hostedBlockIds = new Set<string>();

export function isHostedAvContext(blockId?: string, docId?: string): boolean {
    if (blockId && hostedBlockIds.has(blockId)) return true;
    if (docId && hostedDocIds.has(docId)) return true;
    return false;
}

/**
 * 更新左侧文档树隐藏样式：隐藏系统托管根文档及其子文档树节点
 */
function applyVaultHideStyle(rootDocId: string) {
    if (typeof document === "undefined" || !rootDocId) return;
    let styleEl = document.getElementById(VAULT_STYLE_ID) as HTMLStyleElement | null;
    if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.id = VAULT_STYLE_ID;
        document.head.appendChild(styleEl);
    }
    styleEl.textContent = `
        .b3-list-item[data-node-id="${rootDocId}"],
        .b3-list-item[data-node-id="${rootDocId}"] + ul {
            display: none !important;
        }
    `;
}

/**
 * 初始化隐藏托管根文档的文档树隐藏样式
 */
export async function initAvVaultTreeHider(): Promise<void> {
    try {
        const res = await post("/api/query/sql", {
            stmt: `SELECT id, box, hpath FROM blocks WHERE type = 'd' AND ial LIKE '%${VAULT_ROOT_ATTR}="root"%' LIMIT 1`
        });
        const rows = Array.isArray(res) ? res : (res?.data || []);
        if (rows.length > 0 && rows[0]?.id) {
            cachedVaultRoot = {
                docId: rows[0].id,
                box: rows[0].box,
                hpath: rows[0].hpath
            };
            applyVaultHideStyle(rows[0].id);

            const subRes = await post("/api/query/sql", {
                stmt: `SELECT id FROM blocks WHERE type = 'd' AND ial LIKE '%${VAULT_AV_ATTR}=%'`
            });
            const subRows = Array.isArray(subRes) ? subRes : (subRes?.data || []);
            for (const r of subRows) {
                if (r?.id) hostedDocIds.add(r.id);
            }
            const avRes = await post("/api/query/sql", {
                stmt: `SELECT id, root_id FROM blocks WHERE type = 'av' AND root_id IN (SELECT id FROM blocks WHERE type = 'd' AND ial LIKE '%${VAULT_AV_ATTR}=%')`
            });
            const avRows = Array.isArray(avRes) ? avRes : (avRes?.data || []);
            for (const r of avRows) {
                if (r?.id) hostedBlockIds.add(r.id);
                if (r?.root_id) hostedDocIds.add(r.root_id);
            }
        }
    } catch (_) { }
}

export function destroyAvVaultTreeHider(): void {
    if (typeof document === "undefined") return;
    document.getElementById(VAULT_STYLE_ID)?.remove();
}

/**
 * 确保隐藏的系统托管根文档存在（位于笔记本顶层，深度为 1）
 */
async function ensureVaultRootDoc(): Promise<{ docId: string; box: string; hpath: string } | null> {
    if (cachedVaultRoot) {
        applyVaultHideStyle(cachedVaultRoot.docId);
        return cachedVaultRoot;
    }

    const res = await post("/api/query/sql", {
        stmt: `SELECT id, box, hpath FROM blocks WHERE type = 'd' AND ial LIKE '%${VAULT_ROOT_ATTR}="root"%' LIMIT 1`
    });
    const rows = Array.isArray(res) ? res : (res?.data || []);
    if (rows.length > 0 && rows[0]?.id) {
        cachedVaultRoot = {
            docId: rows[0].id,
            box: rows[0].box,
            hpath: rows[0].hpath
        };
        applyVaultHideStyle(cachedVaultRoot.docId);
        return cachedVaultRoot;
    }

    const lsRes = await post("/api/notebook/lsNotebooks", {});
    const notebooks: any[] = lsRes?.notebooks || lsRes?.data?.notebooks || [];
    const targetBox = notebooks.find(n => !n.closed)?.id;
    if (!targetBox) return null;

    const hpath = "/IndexOS_AV_Vault";
    const createdId = await post("/api/filetree/createDocWithMd", {
        notebook: targetBox,
        path: hpath,
        markdown: ""
    });
    const docId = typeof createdId === "string" ? createdId : (createdId?.data || "");
    if (!docId) return null;

    await post("/api/attr/setBlockAttrs", {
        id: docId,
        attrs: { [VAULT_ROOT_ATTR]: "root" }
    });

    cachedVaultRoot = { docId, box: targetBox, hpath };
    applyVaultHideStyle(docId);
    return cachedVaultRoot;
}

/**
 * 为指定 avId 在隐藏系统根文档下确保存在一个独立的托管子文档（1 库 1 子文档，防误删 + 独立展示）
 */
export async function ensureHostedAvSubdoc(
    avId: string,
    title?: string
): Promise<{ docId: string; blockId: string } | null> {
    const cleanAvId = (avId || "").trim();
    if (!cleanAvId) return null;

    if (inFlightSubdocs.has(cleanAvId)) {
        return inFlightSubdocs.get(cleanAvId)!;
    }

    const task = (async () => {
        try {
            // 1. 检查是否已有该 AV 的托管子文档
            const docRes = await post("/api/query/sql", {
                stmt: `SELECT id FROM blocks WHERE type = 'd' AND ial LIKE '%${VAULT_AV_ATTR}="${cleanAvId}"%' LIMIT 1`
            });
            const docRows = Array.isArray(docRes) ? docRes : (docRes?.data || []);
            let subdocId = docRows.length > 0 ? docRows[0].id : "";

            if (subdocId) {
                hostedDocIds.add(subdocId);
                const avBlockRes = await post("/api/query/sql", {
                    stmt: `SELECT id FROM blocks WHERE root_id = '${subdocId}' AND type = 'av' LIMIT 1`
                });
                const avBlockRows = Array.isArray(avBlockRes) ? avBlockRes : (avBlockRes?.data || []);
                if (avBlockRows.length > 0) {
                    hostedBlockIds.add(avBlockRows[0].id);
                    return { docId: subdocId, blockId: avBlockRows[0].id };
                }
            }

            // 2. 创建托管子文档
            const root = await ensureVaultRootDoc();
            if (!root) return null;

            if (!subdocId) {
                const cleanTitle = (title || cleanAvId).replace(/[\/\\:*?"<>|]/g, "_").trim();
                const subPath = `${root.hpath}/${cleanTitle}`;
                const createdId = await post("/api/filetree/createDocWithMd", {
                    notebook: root.box,
                    path: subPath,
                    markdown: ""
                });
                subdocId = typeof createdId === "string" ? createdId : (createdId?.data || "");
                if (!subdocId) return null;

                await post("/api/attr/setBlockAttrs", {
                    id: subdocId,
                    attrs: { [VAULT_AV_ATTR]: cleanAvId }
                });
            }

            // 3. 在托管子文档中插入引用该 avId 的唯一 AV 块
            const insertRes = await post("/api/block/appendBlock", {
                parentID: subdocId,
                dataType: "dom",
                data: `<div data-type="NodeAttributeView" data-av-id="${cleanAvId}" data-av-type="table"></div>`
            });
            const tx = Array.isArray(insertRes) ? insertRes : (insertRes?.data || insertRes);
            const blockId = Array.isArray(tx) ? (tx[0]?.doOperations?.[0]?.id || "") : "";
            hostedDocIds.add(subdocId);
            if (blockId) hostedBlockIds.add(blockId);

            return { docId: subdocId, blockId: blockId || subdocId };
        } catch (e) {
            console.warn("[AVVault] 创建或获取托管子文档失败:", e);
            return null;
        } finally {
            inFlightSubdocs.delete(cleanAvId);
        }
    })();

    inFlightSubdocs.set(cleanAvId, task);
    return task;
}

/**
 * 打开指定 AV 的独立托管子文档（页面内仅展示该数据库）
 */
export async function openHostedAvSubdoc(avId: string, title?: string): Promise<boolean> {
    const hosted = await ensureHostedAvSubdoc(avId, title);
    if (!hosted || !plugin?.app) return false;

    openTab({
        app: plugin.app,
        doc: {
            id: hosted.docId
        }
    });
    return true;
}

/**
 * 在隐藏托管库中直接为 Supertag 创建独立子文档与全新真实 AV（无需当前打开编辑器）
 */
export async function createHostedAvForTag(tagName: string): Promise<{ avId: string; docId: string; blockId: string } | null> {
    const cleanTag = (tagName || "").replace(/^#+/, "").trim();
    if (!cleanTag) return null;

    try {
        const root = await ensureVaultRootDoc();
        if (!root) return null;

        const cleanTitle = cleanTag.replace(/[\/\\:*?"<>|]/g, "_");
        const subPath = `${root.hpath}/${cleanTitle}`;
        const createdId = await post("/api/filetree/createDocWithMd", {
            notebook: root.box,
            path: subPath,
            markdown: ""
        });
        const subdocId = typeof createdId === "string" ? createdId : (createdId?.data || "");
        if (!subdocId) return null;

        const newAvId = (window as any).Lute?.NewNodeID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
        const insertRes = await post("/api/block/appendBlock", {
            parentID: subdocId,
            dataType: "dom",
            data: `<div data-type="NodeAttributeView" data-av-id="${newAvId}" data-av-type="table"></div>`
        });
        const tx = Array.isArray(insertRes) ? insertRes : (insertRes?.data || insertRes);
        const blockId = Array.isArray(tx) ? (tx[0]?.doOperations?.[0]?.id || "") : "";

        // 触发内核初始化该 AV 并命名为标签名
        await post("/api/av/renderAttributeView", { id: newAvId, page: 1, pageSize: 20 });
        await post("/api/transactions", {
            app: "plugin-index",
            reqId: Date.now(),
            transactions: [{
                doOperations: [{
                    action: "setAttrViewName",
                    id: newAvId,
                    data: cleanTag
                }]
            }]
        });

        await post("/api/attr/setBlockAttrs", {
            id: subdocId,
            attrs: { [VAULT_AV_ATTR]: newAvId }
        });

        hostedDocIds.add(subdocId);
        if (blockId) hostedBlockIds.add(blockId);

        return { avId: newAvId, docId: subdocId, blockId: blockId || subdocId };
    } catch (e) {
        console.warn("[AVVault] 在隐藏托管库创建 AV 失败:", e);
        return null;
    }
}

/**
 * 检查指定 avId 是否在用户普通笔记中存在外部实体数据库块（排除隐藏托管库自身）
 */
export async function hasExternalAvBlock(avId: string): Promise<boolean> {
    const cleanAvId = (avId || "").trim();
    if (!cleanAvId) return false;

    try {
        const res = await post("/api/query/sql", {
            stmt: `SELECT id, root_id FROM blocks WHERE type = 'av' AND (markdown LIKE '%${cleanAvId}%' OR ial LIKE '%${cleanAvId}%') AND root_id NOT IN (SELECT id FROM blocks WHERE type = 'd' AND ial LIKE '%${VAULT_AV_ATTR}=%') LIMIT 1`
        });
        const rows = Array.isArray(res) ? res : (res?.data || []);
        return rows.length > 0;
    } catch (_) {
        return true; // 查询异常时保守视为存在外部库，避免误删
    }
}

/**
 * 删除隐藏托管库中指定 avId 对应的托管子文档
 */
export async function deleteHostedAvSubdoc(avId: string): Promise<void> {
    const cleanAvId = (avId || "").trim();
    if (!cleanAvId) return;

    try {
        const docRes = await post("/api/query/sql", {
            stmt: `SELECT id FROM blocks WHERE type = 'd' AND ial LIKE '%${VAULT_AV_ATTR}="${cleanAvId}"%'`
        });
        const docRows = Array.isArray(docRes) ? docRes : (docRes?.data || []);
        for (const r of docRows) {
            if (!r?.id) continue;
            const avRes = await post("/api/query/sql", {
                stmt: `SELECT id FROM blocks WHERE root_id = '${r.id}' AND type = 'av'`
            });
            const avRows = Array.isArray(avRes) ? avRes : (avRes?.data || []);
            for (const av of avRows) {
                if (av?.id) hostedBlockIds.delete(av.id);
            }
            await post("/api/filetree/removeDocByID", { id: r.id });
            hostedDocIds.delete(r.id);
        }
    } catch (e) {
        console.warn("[AVVault] 删除托管子文档失败:", e);
    }
}
