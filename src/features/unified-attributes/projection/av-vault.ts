import { openTab } from "siyuan";
import { post } from "../../../shared/api-client/request";
import { plugin } from "../../../shared/utils";
import { isDevInitSysEnabled } from "../../command/registration";

const VAULT_NOTEBOOK_NAME = "IndexOS_AV_Vault";
const VAULT_ROOT_ATTR = "custom-index-av-vault";
const VAULT_AV_ATTR = "custom-index-av-vault-av";
const VAULT_STYLE_ID = "indexos-av-vault-hide-style";

let cachedVaultRoot: { docId: string; box: string; hpath: string } | null = null;
let cachedVaultBoxId = "";
let inFlightVaultNotebook: Promise<string | null> | null = null;
let inFlightVaultRootDoc: Promise<{ docId: string; box: string; hpath: string } | null> | null = null;
const inFlightSubdocs = new Map<string, Promise<{ docId: string; blockId: string } | null>>();
const hostedDocIds = new Set<string>();
const hostedBlockIds = new Set<string>();

let rawFetch: typeof window.fetch | null = null;
let vaultFetchWrapper: typeof window.fetch | null = null;
let notebooksGuardInstalled = false;
let savedNotebooksDescriptor: PropertyDescriptor | undefined;
let rawNotebooks: any[] = [];

function isVaultNotebook(item: any): boolean {
    if (!item) return false;
    return Boolean((cachedVaultBoxId && item.id === cachedVaultBoxId) || item.name === VAULT_NOTEBOOK_NAME);
}

function filterVaultNotebooks<T>(list: T[]): T[] {
    return Array.isArray(list) ? list.filter(item => !isVaultNotebook(item)) : list;
}

async function postRaw(url: string, data: any) {
    const fetchFn = rawFetch || window.fetch;
    const response = await fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data)
    });
    const text = await response.text();
    if (!text) return {};
    const res = JSON.parse(text);
    if (res.code !== 0 && res.code !== undefined) throw new Error(`API Error ${res.code}: ${res.msg}`);
    return res.data || res;
}

function refreshFileTreeDock() {
    if (typeof window === "undefined") return;
    const siyuan = (window as any).siyuan;
    if (!Array.isArray(rawNotebooks) || rawNotebooks.length === 0) return;
    siyuan?.layout?.leftDock?.data?.file?.init?.(false);
    siyuan?.mobile?.docks?.file?.init?.(false);
}

function installNotebooksGuard() {
    if (notebooksGuardInstalled || typeof window === "undefined") return;
    const siyuan = (window as any).siyuan;
    if (!siyuan) return;

    savedNotebooksDescriptor = Object.getOwnPropertyDescriptor(siyuan, "notebooks");
    if (savedNotebooksDescriptor && savedNotebooksDescriptor.configurable === false) return;

    rawNotebooks = Array.isArray(siyuan.notebooks) ? siyuan.notebooks : [];
    const found = rawNotebooks.find(n => n?.name === VAULT_NOTEBOOK_NAME);
    if (found?.id) {
        cachedVaultBoxId = found.id;
    }

    Object.defineProperty(siyuan, "notebooks", {
        configurable: true,
        enumerable: true,
        get() {
            return filterVaultNotebooks(rawNotebooks);
        },
        set(value: any) {
            rawNotebooks = Array.isArray(value) ? value : [];
            const vaultItem = rawNotebooks.find(n => n?.name === VAULT_NOTEBOOK_NAME);
            if (vaultItem?.id) {
                cachedVaultBoxId = vaultItem.id;
            }
        }
    });
    notebooksGuardInstalled = true;
}

function uninstallNotebooksGuard() {
    if (!notebooksGuardInstalled || typeof window === "undefined") return;
    const siyuan = (window as any).siyuan;
    if (siyuan) {
        if (savedNotebooksDescriptor) {
            Object.defineProperty(siyuan, "notebooks", savedNotebooksDescriptor);
            if ("value" in savedNotebooksDescriptor) {
                siyuan.notebooks = rawNotebooks;
            }
        } else {
            delete siyuan.notebooks;
            siyuan.notebooks = rawNotebooks;
        }
    }
    notebooksGuardInstalled = false;
    savedNotebooksDescriptor = undefined;
}

function installVaultFetchHook() {
    if (vaultFetchWrapper || typeof window === "undefined") return;
    const prevFetch = window.fetch;
    rawFetch = prevFetch;

    vaultFetchWrapper = async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
        const url = typeof input === "string" ? input : (input instanceof Request ? input.url : input.toString());
        const isLsNotebooks = url.includes("/api/notebook/lsNotebooks");
        const isSearchDocs = !isLsNotebooks && url.includes("/api/filetree/searchDocs");
        if (!isLsNotebooks && !isSearchDocs) {
            return prevFetch.apply(this, arguments as any);
        }

        const resp = await prevFetch.apply(this, arguments as any);
        if (!resp.ok) return resp;

        const json = await resp.clone().json().catch(() => null);
        if (isLsNotebooks && json?.code === 0 && Array.isArray(json?.data?.notebooks)) {
            const vaultItem = json.data.notebooks.find((n: any) => n?.name === VAULT_NOTEBOOK_NAME);
            if (vaultItem?.id) {
                cachedVaultBoxId = vaultItem.id;
            }
            json.data.notebooks = filterVaultNotebooks(json.data.notebooks);
            return new Response(JSON.stringify(json), {
                status: resp.status,
                statusText: resp.statusText,
                headers: resp.headers
            });
        }

        if (isSearchDocs && json?.code === 0 && Array.isArray(json?.data) && cachedVaultBoxId) {
            json.data = json.data.filter((item: any) => item?.box !== cachedVaultBoxId);
            return new Response(JSON.stringify(json), {
                status: resp.status,
                statusText: resp.statusText,
                headers: resp.headers
            });
        }

        return resp;
    };

    window.fetch = vaultFetchWrapper;
}

function uninstallVaultFetchHook() {
    if (!vaultFetchWrapper || typeof window === "undefined") return;
    if (window.fetch === vaultFetchWrapper && rawFetch) {
        window.fetch = rawFetch;
    }
    vaultFetchWrapper = null;
    rawFetch = null;
}

export function isHostedAvContext(blockId?: string, docId?: string): boolean {
    if (blockId && hostedBlockIds.has(blockId)) return true;
    if (docId && hostedDocIds.has(docId)) return true;
    return false;
}

/**
 * 更新左侧文档树隐藏样式：仅针对插件专属托管笔记本（name === IndexOS_AV_Vault 的 boxId）
 */
function applyVaultHideStyle(boxId?: string) {
    if (typeof document === "undefined" || !boxId) return;
    let styleEl = document.getElementById(VAULT_STYLE_ID) as HTMLStyleElement | null;
    if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.id = VAULT_STYLE_ID;
        document.head.appendChild(styleEl);
    }
    const selectors = [
        `.file-tree__row[data-tree-key^="notebook:${boxId}"]`,
        `ul[data-url="${boxId}"]`,
        `.b3-list-item[data-url="${boxId}"]`
    ];
    styleEl.textContent = `${selectors.join(", ")} { display: none !important; }`;
}

async function setBlockAttrsWithRetry(id: string, attrs: Record<string, string>, maxRetries = 6): Promise<void> {
    for (let i = 0; i < maxRetries; i++) {
        try {
            await post("/api/attr/setBlockAttrs", { id, attrs });
            return;
        } catch (err: any) {
            const msg = String(err?.message || err || "");
            if (msg.includes("not ready") && i < maxRetries - 1) {
                await new Promise(r => setTimeout(r, 150));
                continue;
            }
            throw err;
        }
    }
}

/**
 * 确保插件专属托管笔记本存在且已打开（独立于用户笔记本，避免用户误删）
 * 内置并发单飞锁与 devMode 门禁，杜绝重复创建多个 IndexOS_AV_Vault 笔记本
 */
async function ensureVaultNotebook(): Promise<string | null> {
    if (!isDevInitSysEnabled()) return null;
    if (inFlightVaultNotebook) return inFlightVaultNotebook;

    const task = (async () => {
        const lsRes = await postRaw("/api/notebook/lsNotebooks", {});
        const notebooks: any[] = lsRes?.notebooks || lsRes?.data?.notebooks || [];
        const existing = notebooks.find(n => n?.name === VAULT_NOTEBOOK_NAME);
        if (existing?.id) {
            cachedVaultBoxId = existing.id;
            applyVaultHideStyle(existing.id);
            if (existing.closed) {
                await post("/api/notebook/openNotebook", { notebook: existing.id });
                await new Promise(r => setTimeout(r, 200));
            }
            return existing.id;
        }

        const createRes = await post("/api/notebook/createNotebook", { name: VAULT_NOTEBOOK_NAME });
        const createdBox = createRes?.notebook?.id || createRes?.data?.notebook?.id || createRes?.id || "";
        if (createdBox) {
            cachedVaultBoxId = createdBox;
            applyVaultHideStyle(createdBox);
            await new Promise(r => setTimeout(r, 250));
        }
        return createdBox || null;
    })();

    inFlightVaultNotebook = task;
    try {
        return await task;
    } finally {
        inFlightVaultNotebook = null;
    }
}

async function createDocWithMdRetry(payload: Record<string, any>, maxRetries = 8): Promise<string> {
    for (let i = 0; i < maxRetries; i++) {
        try {
            const res = await post("/api/filetree/createDocWithMd", payload);
            return typeof res === "string" ? res : (res?.data || "");
        } catch (err: any) {
            const msg = String(err?.message || err || "");
            if (msg.includes("not ready") && i < maxRetries - 1) {
                await new Promise(r => setTimeout(r, 200));
                continue;
            }
            throw err;
        }
    }
    return "";
}

/**
 * 初始化隐藏插件专属托管笔记本与根文档的文档树隐藏样式
 */
export async function initAvVaultTreeHider(): Promise<void> {
    if (!isDevInitSysEnabled()) return;
    installVaultFetchHook();
    installNotebooksGuard();
    if (cachedVaultBoxId) {
        refreshFileTreeDock();
    }

    try {
        const lsRes = await postRaw("/api/notebook/lsNotebooks", {});
        const notebooks: any[] = lsRes?.notebooks || lsRes?.data?.notebooks || [];
        if (notebooks.length > 0 && rawNotebooks.length === 0) {
            rawNotebooks = notebooks;
        }
        const vaultBox = notebooks.find(n => n?.name === VAULT_NOTEBOOK_NAME)?.id || "";
        if (!vaultBox) return;

        cachedVaultBoxId = vaultBox;
        applyVaultHideStyle(vaultBox);
        refreshFileTreeDock();

        const res = await post("/api/query/sql", {
            stmt: `SELECT id, box, hpath FROM blocks WHERE type = 'd' AND box = '${vaultBox}' AND ial LIKE '%${VAULT_ROOT_ATTR}="root"%' LIMIT 1`
        });
        const rows = Array.isArray(res) ? res : (res?.data || []);
        const rootRow = rows.length > 0 ? rows[0] : null;

        if (rootRow?.id) {
            cachedVaultRoot = {
                docId: rootRow.id,
                box: vaultBox,
                hpath: rootRow.hpath
            };
        }

        if (rootRow?.id) {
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
    uninstallNotebooksGuard();
    uninstallVaultFetchHook();
    refreshFileTreeDock();
    if (typeof document === "undefined") return;
    document.getElementById(VAULT_STYLE_ID)?.remove();
}

/**
 * 确保隐藏的系统托管根文档存在（位于插件专属笔记本 IndexOS_AV_Vault 内）
 */
async function ensureVaultRootDoc(): Promise<{ docId: string; box: string; hpath: string } | null> {
    if (!isDevInitSysEnabled()) return null;
    if (inFlightVaultRootDoc) return inFlightVaultRootDoc;

    const task = (async () => {
        const vaultBox = await ensureVaultNotebook();
        if (!vaultBox) return null;

        if (cachedVaultRoot && cachedVaultRoot.box === vaultBox) {
            applyVaultHideStyle(vaultBox);
            return cachedVaultRoot;
        }

        const res = await post("/api/query/sql", {
            stmt: `SELECT id, box, hpath FROM blocks WHERE type = 'd' AND box = '${vaultBox}' AND ial LIKE '%${VAULT_ROOT_ATTR}="root"%' LIMIT 1`
        });
        const rows = Array.isArray(res) ? res : (res?.data || []);
        if (rows.length > 0 && rows[0]?.id) {
            cachedVaultRoot = {
                docId: rows[0].id,
                box: vaultBox,
                hpath: rows[0].hpath
            };
            applyVaultHideStyle(vaultBox);
            return cachedVaultRoot;
        }

        const hpath = "/IndexOS_AV_Vault";
        const docId = await createDocWithMdRetry({
            notebook: vaultBox,
            path: hpath,
            markdown: ""
        });
        if (!docId) return null;

        await setBlockAttrsWithRetry(docId, { [VAULT_ROOT_ATTR]: "root" });

        cachedVaultRoot = { docId, box: vaultBox, hpath };
        applyVaultHideStyle(vaultBox);
        return cachedVaultRoot;
    })();

    inFlightVaultRootDoc = task;
    try {
        return await task;
    } finally {
        inFlightVaultRootDoc = null;
    }
}

/**
 * 为指定 avId 在隐藏系统根文档下确保存在一个独立的托管子文档（1 库 1 子文档，防误删 + 独立展示）
 */
export async function ensureHostedAvSubdoc(
    avId: string,
    title?: string
): Promise<{ docId: string; blockId: string } | null> {
    if (!isDevInitSysEnabled()) return null;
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
                subdocId = await createDocWithMdRetry({
                    notebook: root.box,
                    parentID: root.docId,
                    path: subPath,
                    markdown: ""
                });
                if (!subdocId) return null;

                await setBlockAttrsWithRetry(subdocId, { [VAULT_AV_ATTR]: cleanAvId });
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
export async function openHostedAvSubdoc(avId: string, title?: string, knownDocId?: string): Promise<boolean> {
    if (knownDocId && plugin?.app) {
        openTab({
            app: plugin.app,
            doc: {
                id: knownDocId
            }
        });
        return true;
    }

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
    if (!isDevInitSysEnabled()) return null;
    const cleanTag = (tagName || "").replace(/^#+/, "").trim();
    if (!cleanTag) return null;

    try {
        const root = await ensureVaultRootDoc();
        if (!root) return null;

        const cleanTitle = cleanTag.replace(/[\/\\:*?"<>|]/g, "_");
        const subPath = `${root.hpath}/${cleanTitle}`;
        const subdocId = await createDocWithMdRetry({
            notebook: root.box,
            parentID: root.docId,
            path: subPath,
            markdown: ""
        });
        if (!subdocId) return null;

        const newAvId = (window as any).Lute?.NewNodeID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
        const insertRes = await post("/api/block/appendBlock", {
            parentID: subdocId,
            dataType: "dom",
            data: `<div data-type="NodeAttributeView" data-av-id="${newAvId}" data-av-type="table"></div>`
        });
        const tx = Array.isArray(insertRes) ? insertRes : (insertRes?.data || insertRes);
        const blockId = Array.isArray(tx) ? (tx[0]?.doOperations?.[0]?.id || "") : "";

        // 触发内核初始化该 AV、命名为标签名，并清理思源默认自带的“单选”列
        const renderRes = await post("/api/av/renderAttributeView", { id: newAvId, page: 1, pageSize: 20 });
        const initCols: any[] = renderRes?.view?.columns || renderRes?.data?.view?.columns || [];
        const doOps: any[] = [{
            action: "setAttrViewName",
            id: newAvId,
            data: cleanTag
        }];
        for (const col of initCols) {
            if (col?.id && col.type === "select" && (col.name === "单选" || col.name === "Select")) {
                doOps.push({
                    action: "removeAttrViewCol",
                    id: col.id,
                    avID: newAvId,
                    blockID: blockId || newAvId,
                    removeDest: false
                });
            }
        }
        await post("/api/transactions", {
            app: "plugin-index",
            reqId: Date.now(),
            transactions: [{ doOperations: doOps }]
        });

        await setBlockAttrsWithRetry(subdocId, { [VAULT_AV_ATTR]: newAvId });
        if (blockId) {
            await setBlockAttrsWithRetry(blockId, { "custom-supertag-tag": cleanTag.toLowerCase() });
        }

        hostedDocIds.add(subdocId);
        if (blockId) hostedBlockIds.add(blockId);

        return { avId: newAvId, docId: subdocId, blockId: blockId || subdocId };
    } catch (e) {
        console.warn("[AVVault] 在隐藏托管库创建 AV 失败:", e);
        return null;
    }
}

const inFlightTagCreations = new Map<string, Promise<{ avId: string; docId: string; blockId: string } | null>>();

/**
 * 确保指定 Supertag 的主标签（rootTag）拥有可用的托管 AV 数据库；
 * 若尚未建立则在 IndexOS_AV_Vault 中静默建库、同步 Schema 列并激活虚拟投影。
 */
export async function ensureHostedDatabaseForTag(tagName: string): Promise<{ avId: string; docId: string; blockId: string } | null> {
    if (!isDevInitSysEnabled()) return null;
    const clean = (tagName || "").replace(/^#+/, "").trim().toLowerCase();
    const rootTag = clean.split(/[\.\/]/)[0];
    if (!rootTag) return null;

    if (inFlightTagCreations.has(rootTag)) {
        return inFlightTagCreations.get(rootTag)!;
    }

    const task = (async () => {
        try {
            const { ensureSupertagDatabase, getSupertagCommandSchema } = await import("../core/supertag-schema");
            const existingAvId = await ensureSupertagDatabase(rootTag);
            if (existingAvId) {
                return { avId: existingAvId, docId: "", blockId: "" };
            }

            const created = await createHostedAvForTag(rootTag);
            if (!created?.avId) return null;

            // 同步 supertag-db 中的 Schema 列与选项到新建物理 AV
            const schemaFields = await getSupertagCommandSchema(rootTag);
            if (schemaFields.length > 0) {
                const renderRes = await post("/api/av/renderAttributeView", { id: created.avId, page: 1, pageSize: 10 });
                const nativeCols: any[] = renderRes?.view?.columns || renderRes?.data?.view?.columns || [];
                const existingNames = new Set(nativeCols.map((c: any) => String(c.name || "").trim().toLowerCase()));
                let lastKeyID = nativeCols.length > 0 ? (nativeCols[nativeCols.length - 1]?.id || "") : "";

                for (const field of schemaFields) {
                    const colName = (field.label || field.slug || "").trim();
                    if (!colName || existingNames.has(colName.toLowerCase())) continue;

                    const keyType = ["select", "mSelect", "number", "date", "checkbox", "text"].includes(field.type)
                        ? field.type
                        : "text";
                    const newKeyID = (window as any).Lute?.NewNodeID?.() || `key_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
                    await post("/api/av/addAttributeViewKey", {
                        avID: created.avId,
                        keyID: newKeyID,
                        keyName: colName,
                        keyType,
                        keyIcon: "",
                        previousKeyID: lastKeyID
                    });
                    lastKeyID = newKeyID;

                    if ((keyType === "select" || keyType === "mSelect") && Array.isArray(field.options) && field.options.length > 0) {
                        await post("/api/transactions", {
                            reqId: Date.now(),
                            app: "plugin-index",
                            transactions: [{
                                doOperations: [{
                                    action: "updateAttrViewColOptions",
                                    avID: created.avId,
                                    id: newKeyID,
                                    data: field.options.map((o, idx) => ({
                                        id: o.id || `opt_${Date.now()}_${idx}`,
                                        name: o.name,
                                        color: o.color || String((idx % 8) + 1)
                                    }))
                                }]
                            }]
                        });
                    }
                }
            }

            // 持久化绑定到 supertag-db、supertagBinder 与虚拟投影
            try {
                const { getSqliteEngine } = await import("../../sqlite/sqlite-manager");
                const { saveMetaToStorage } = await import("../../command/indexos/command-sqlite");
                const { db } = await getSqliteEngine();
                db.run(
                    `UPDATE "supertag-db" SET "Related av" = ?, _updated = ? WHERE lower("主键") = ?;`,
                    [created.avId, Date.now(), rootTag]
                );
                await saveMetaToStorage();
            } catch {}

            const { supertagBinder } = await import("../core/supertag-binder");
            const { supertagAVProjector } = await import("./supertag-av-projector");
            await supertagBinder.setPref(rootTag, created.avId);
            await supertagAVProjector.projectSupertagToAV(rootTag, created.avId);

            return created;
        } catch (e) {
            console.warn(`[AVVault] 静默建库失败 (${rootTag}):`, e);
            return null;
        } finally {
            inFlightTagCreations.delete(rootTag);
        }
    })();

    inFlightTagCreations.set(rootTag, task);
    return task;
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
