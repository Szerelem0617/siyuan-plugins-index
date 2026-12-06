import { showMessage, confirm } from "siyuan";

export interface FetchInterceptorHandler {
    isVirtualProjection: (avId: string, blockId?: string) => boolean;
    generateVirtualIAVFromSQLite: (avId: string, page?: number, pageSize?: number, nativeAvData?: any) => Promise<any | null>;
    handleAVCellUpdate: (operation: any) => Promise<void>;
}

let isHookInstalled = false;
let originalFetch: typeof window.fetch | null = null;

/** 仅拦截物理行增删/移动操作；视图切换 (setAttrViewBlockView) 与筛选排序等配置操作直接透传 */
const PHYSICAL_ROW_ACTIONS = new Set([
    "insertAttrViewBlock",
    "removeAttrViewBlock",
    "duplicateAttrViewRow",
    "duplicateAttrViewSubtree",
    "sortAttrViewRow",
    "replaceAttrViewBlock",
    "reparentAttrViewItems",
    "promoteAttrViewItems"
]);

/**
 * 安装 window.fetch 拦截器网关
 */
export function installFetchInterceptor(handler: FetchInterceptorHandler) {
    if (isHookInstalled || typeof window === "undefined") return;
    isHookInstalled = true;
    originalFetch = window.fetch;

    window.fetch = async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
        if (!originalFetch) return fetch(input, init);
        const url = typeof input === "string" ? input : (input instanceof Request ? input.url : input.toString());

        // Fast Pass-Through: 99.9% 的常规请求零开销直通
        const isRenderAv = url.includes("/api/av/renderAttributeView");
        const isTx = !isRenderAv && url.includes("/api/transactions");
        if (!isRenderAv && !isTx) {
            return originalFetch.apply(this, arguments as any);
        }

        try {
            // 1. 拦截虚拟 AV 渲染请求 -> 从热 SQLite 表合成虚拟 IAV (异常时透明降级走原生)
            if (isRenderAv) {
                let reqBody: any = null;
                if (typeof init?.body === "string") {
                    try { reqBody = JSON.parse(init.body); } catch (_) { }
                } else if (init?.body && typeof init.body === "object") {
                    reqBody = init.body;
                }

                const avId = reqBody?.id || reqBody?.avID;
                const reqBlockId = reqBody?.blockID;
                if (avId && handler.isVirtualProjection(avId, reqBlockId)) {
                    const page = typeof reqBody?.page === "number" ? reqBody.page : 1;
                    const pageSize = typeof reqBody?.pageSize === "number" ? reqBody.pageSize : 50;

                    // 透传请求真实 AV 获取原生 Schema & View 骨架（保留真实 keyID、views、filters、sorts、groups 等）
                    let nativeAvData: any = null;
                    let nativeJson: any = null;
                    try {
                        const nativeResp = await originalFetch.apply(this, arguments as any);
                        if (nativeResp.ok) {
                            nativeJson = await nativeResp.json();
                            if (nativeJson?.code === 0 && nativeJson?.data) {
                                nativeAvData = nativeJson.data;
                            }
                        }
                    } catch (_) { }

                    const virtualData = await handler.generateVirtualIAVFromSQLite(avId, page, pageSize, nativeAvData);
                    if (virtualData) {
                        return new Response(JSON.stringify({
                            code: 0,
                            msg: "",
                            data: virtualData
                        }), {
                            status: 200,
                            headers: { "Content-Type": "application/json" }
                        });
                    }

                    if (nativeJson) {
                        return new Response(JSON.stringify(nativeJson), {
                            status: 200,
                            headers: { "Content-Type": "application/json" }
                        });
                    }
                }
            }

            // 2. 拦截虚拟 AV 的操作事务 (单元格编辑写回 + 列结构透传 + 行操作保护)
            if (isTx) {
                let reqBody: any = null;
                if (typeof init?.body === "string") {
                    reqBody = JSON.parse(init.body);
                } else if (init?.body && typeof init.body === "object") {
                    reqBody = init.body;
                }

                const txs = reqBody?.transactions || [];
                let hasVirtualAvOp = false;
                const colModifiedAvIds = new Set<string>();
                const colRenames: Array<{ avId: string; keyId: string; newName: string; oldName?: string }> = [];
                const colDeletes: Array<{ avId: string; keyId: string; colName?: string }> = [];
                const createdBlockIds: string[] = [];

                for (const tx of txs) {
                    const ops = tx?.doOperations || [];
                    const undoOps = tx?.undoOperations || [];
                    const isFoldTx = ops.some((o: any) => o.action === "foldHeading" || o.action === "unfoldHeading");

                    for (const op of ops) {
                        if (op.action === "updateAttrViewCol" && op.avID && op.id && op.name) {
                            const undoOp = undoOps.find((u: any) => u.action === "updateAttrViewCol" && u.id === op.id);
                            colRenames.push({
                                avId: op.avID,
                                keyId: op.id,
                                newName: op.name,
                                oldName: undoOp?.name
                            });
                        } else if (op.action === "removeAttrViewCol" && op.avID && op.id) {
                            const undoOp = undoOps.find((u: any) => u.action === "addAttrViewCol" && u.id === op.id);
                            colDeletes.push({
                                avId: op.avID,
                                keyId: op.id,
                                colName: undoOp?.name
                            });
                        }
                        if (op.avID && handler.isVirtualProjection(op.avID, op.blockID)) {
                            if (op.action === "updateAttrViewCell" || op.action === "updateAttrViewCells" || op.action === "setAttrViewCell") {
                                hasVirtualAvOp = true;
                                await handler.handleAVCellUpdate(op);
                            } else if (op.action?.includes("Col")) {
                                // 列结构变更透传给原生落盘，记录 avID 在响应后因果重绘
                                colModifiedAvIds.add(op.avID);
                            } else if (PHYSICAL_ROW_ACTIONS.has(op.action)) {
                                hasVirtualAvOp = true;
                                showMessage("🏷️ 当前为标签数据视图，为笔记块打上标签即可自动呈现在此；如需管理行结构，请切换到原生数据", 4000, "info");
                            }
                        } else if (!isFoldTx && op.action === "insert" && op.id && typeof op.id === "string" && !op.avID) {
                            createdBlockIds.push(op.id);
                        } else if (!isFoldTx && op.action === "update" && typeof op.data === "string" && !op.avID && op.data.includes('data-type="NodeList"')) {
                            // 仅当段落/块被转化或粘贴为 NodeList 容器时才视为新建列表，避免普通在列表内打字的 update 误触发
                            const liMatches = op.data.matchAll(/data-type="NodeListItem"[^>]*data-node-id="([^"]+)"|data-node-id="([^"]+)"[^>]*data-type="NodeListItem"/g);
                            let matchedAny = false;
                            for (const m of liMatches) {
                                const liId = m[1] || m[2];
                                if (liId) {
                                    createdBlockIds.push(liId);
                                    matchedAny = true;
                                }
                            }
                            if (!matchedAny && op.id && typeof op.id === "string") {
                                createdBlockIds.push(op.id);
                            }
                        }
                    }
                }

                if (hasVirtualAvOp) {
                    return new Response(JSON.stringify({
                        code: 0,
                        msg: "",
                        data: txs.map((t: any) => ({ doOperations: t.doOperations || [] }))
                    }), {
                        status: 200,
                        headers: { "Content-Type": "application/json" }
                    });
                }

                if (colDeletes.length > 0) {
                    const { supertagAVProjector } = await import("./supertag-av-projector");
                    const boundDeletes = colDeletes.filter(d => supertagAVProjector.getBoundTag(d.avId));
                    if (boundDeletes.length > 0) {
                        const colLabel = boundDeletes.map(d => d.colName || d.keyId).join("、");
                        const confirmed = await new Promise<boolean>((resolve) => {
                            confirm(
                                "确认删除数据库列",
                                `删除列「${colLabel}」将同时移除所有关联笔记块上的对应属性，确定继续吗？`,
                                () => resolve(true),
                                () => resolve(false)
                            );
                        });
                        if (!confirmed) {
                            for (const d of boundDeletes) {
                                supertagAVProjector.notifyFrontendToRerender(d.avId);
                            }
                            return new Response(JSON.stringify({
                                code: 0,
                                msg: "",
                                data: txs.map((t: any) => ({ doOperations: t.doOperations || [] }))
                            }), {
                                status: 200,
                                headers: { "Content-Type": "application/json" }
                            });
                        }
                        for (const d of boundDeletes) {
                            const resolvedName = await supertagAVProjector.prepareAVColDelete(d.avId, d.keyId, d.colName);
                            if (resolvedName && !d.colName) d.colName = resolvedName;
                        }
                    }
                }

                if (colModifiedAvIds.size > 0 || colRenames.length > 0 || colDeletes.length > 0 || createdBlockIds.length > 0) {
                    const response = await originalFetch.apply(this, arguments as any);
                    if (response.ok) {
                        if (colRenames.length > 0) {
                            const { supertagAVProjector } = await import("./supertag-av-projector");
                            for (const r of colRenames) {
                                await supertagAVProjector.handleAVColRename(r.avId, r.keyId, r.newName, r.oldName);
                            }
                        }
                        if (colDeletes.length > 0) {
                            const { supertagAVProjector } = await import("./supertag-av-projector");
                            for (const d of colDeletes) {
                                await supertagAVProjector.handleAVColDelete(d.avId, d.keyId, d.colName);
                            }
                        }
                        if (colModifiedAvIds.size > 0) {
                            const { supertagAVProjector } = await import("./supertag-av-projector");
                            for (const avId of colModifiedAvIds) {
                                supertagAVProjector.notifyFrontendToRerender(avId);
                            }
                        }
                        if (createdBlockIds.length > 0) {
                            void (async () => {
                                try {
                                    const { isSuppressedBlockId } = await import("../../command/dispatcher/tx-batcher");
                                    const externalIds = createdBlockIds.filter(id => !isSuppressedBlockId(id));
                                    if (externalIds.length === 0) return;

                                    const { SUPERTAG_REGISTRY } = await import("../../command/registration");
                                    if (SUPERTAG_REGISTRY.length === 0) {
                                        return;
                                    }
                                    const { dispatchScopeEvents } = await import("../core/supertag-trigger");
                                    for (const blockId of externalIds) {
                                        await dispatchScopeEvents(blockId, "block_created");
                                    }
                                } catch (err) {
                                    console.error("[FetchInterceptor] 分发新建块事件异常:", err);
                                }
                            })();
                        }
                    }
                    return response;
                }
            }
        } catch (err) {
            console.error(`[FetchInterceptor] 虚拟投影网关异常，降级为原生请求:`, err);
        }

        return originalFetch.apply(this, arguments as any);
    };
}

/**
 * 卸载 window.fetch 拦截器网关并恢复原生 fetch
 */
export function uninstallFetchInterceptor() {
    if (!isHookInstalled || typeof window === "undefined") return;
    if (originalFetch) {
        window.fetch = originalFetch;
        originalFetch = null;
    }
    isHookInstalled = false;
}

