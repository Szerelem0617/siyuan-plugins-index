/**
 * dispatcher/tx-batcher.ts
 *
 * 思源内核事务批处理器 (TransactionBatcher)：
 * 1. 收集多步脚本 / 复合命令中的写原语 (insert, update, delete, setAttrs, addFlashcards, removeFlashcards)，
 *    最终通过单次 /api/transactions 原子落盘，消除并发修改同一 .sy 文件导致的 "source changed during operation"。
 * 2. 维护 pendingAttrsMap（Read-Your-Own-Writes），确保前一步写入的属性可被同事务内后续步骤立即读取。
 * 3. 维护内部自发事务块 ID 短时防重集合（Echo Suppression），防止 fetch-interceptor 二次触发级联冲突。
 */

import { post } from "../../../shared/api-client/request";

export interface SiYuanTxOperation {
    action: "insert" | "update" | "delete" | "setAttrs" | "addFlashcards" | "removeFlashcards" | string;
    id?: string;
    data?: string;
    parentID?: string;
    previousID?: string;
    nextID?: string;
    deckID?: string;
    blockIDs?: string[];
}

const SUPPRESSED_TTL_MS = 3000;
const suppressedBlockIds = new Map<string, number>();

export function markInternalBlockIds(ids: string[]) {
    const now = Date.now();
    if (suppressedBlockIds.size > 200) {
        for (const [k, exp] of suppressedBlockIds.entries()) {
            if (now >= exp) suppressedBlockIds.delete(k);
        }
    }
    for (const id of ids) {
        if (id) suppressedBlockIds.set(id, now + SUPPRESSED_TTL_MS);
    }
}

export function isSuppressedBlockId(id: string): boolean {
    if (!id) return false;
    const exp = suppressedBlockIds.get(id);
    if (!exp) return false;
    if (Date.now() >= exp) {
        suppressedBlockIds.delete(id);
        return false;
    }
    return true;
}

/** 生成思源标准 14位时间戳-7位随机 ID */
export function generateSiyuanNodeId(): string {
    const luteGlobal = (window as any).Lute;
    if (luteGlobal && typeof luteGlobal.NewNodeID === "function") {
        return luteGlobal.NewNodeID();
    }
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    let rand = "";
    for (let i = 0; i < 7; i++) {
        rand += chars[Math.floor(Math.random() * chars.length)];
    }
    return `${ts}-${rand}`;
}

/** 使用思源内置 Lute 将 Markdown 转为标准 BlockDOM HTML，并提取首/末顶层块 ID */
export function markdownToBlockDOM(markdown: string): { dom: string; domRootId: string; firstId: string; lastId: string } {
    const luteGlobal = (window as any).Lute;
    let dom = "";
    if (luteGlobal && typeof luteGlobal.New === "function") {
        const lute = luteGlobal.New();
        lute.SetProtyleWYSIWYG(true);
        lute.SetBlockRef(true);
        lute.SetKramdownIAL(true);
        lute.SetTextMark(true);
        lute.SetHTMLTag2TextMark(true);
        lute.SetFileAnnotationRef(true);
        lute.SetTag(true);
        lute.SetSuperBlock(true);
        lute.SetCallout(true);
        lute.SetMark(true);
        lute.SetSup(true);
        lute.SetSub(true);
        lute.SetInlineMath(true);
        lute.SetDataTask(true);
        lute.SetGFMStrikethrough(true);
        dom = lute.Md2BlockDOM(markdown);
    }

    if (!dom || typeof document === "undefined") {
        const fallbackId = generateSiyuanNodeId();
        const escaped = markdown.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        return {
            dom: `<div data-node-id="${fallbackId}" data-type="NodeParagraph" class="p"><div contenteditable="true" spellcheck="false">${escaped}</div><div class="protyle-attr" contenteditable="false">\u200B</div></div>`,
            domRootId: fallbackId,
            firstId: fallbackId,
            lastId: fallbackId
        };
    }

    return extractBlockDomIds(dom);
}

/** 从已渲染的 BlockDOM HTML 提取首/末顶层块 ID（以及无 ID 时自动补全） */
export function extractBlockDomIds(domHtml: string): { dom: string; domRootId: string; firstId: string; lastId: string } {
    const tpl = document.createElement("template");
    tpl.innerHTML = domHtml.trim();
    const topNodes = Array.from(tpl.content.children) as HTMLElement[];

    for (const el of topNodes) {
        if (!el.getAttribute("data-node-id")) {
            el.setAttribute("data-node-id", generateSiyuanNodeId());
        }
    }

    const domRootId = topNodes[0]?.getAttribute("data-node-id") || generateSiyuanNodeId();
    let firstId = domRootId;
    let lastId = topNodes[topNodes.length - 1]?.getAttribute("data-node-id") || firstId;

    // 若插入的是单条列表（NodeList 包裹单个 NodeListItem），语义出参优先指向 NodeListItem
    if (topNodes.length === 1 && topNodes[0]?.getAttribute("data-type") === "NodeList") {
        const items = topNodes[0].querySelectorAll(':scope > [data-type="NodeListItem"]');
        if (items.length === 1) {
            const liId = items[0].getAttribute("data-node-id");
            if (liId) {
                firstId = liId;
                lastId = liId;
            }
        }
    }

    return { dom: tpl.innerHTML, domRootId, firstId, lastId };
}

export class TransactionBatcher {
    private operations: SiYuanTxOperation[] = [];
    private pendingAttrs = new Map<string, Record<string, string>>();
    private anchorIdForWarmup = "";
    private suppressEcho: boolean;

    constructor(options?: { suppressEcho?: boolean }) {
        this.suppressEcho = Boolean(options?.suppressEcho);
    }

    public hasPending(): boolean {
        return this.operations.length > 0;
    }

    public addOperation(op: SiYuanTxOperation, anchorId?: string) {
        this.operations.push(op);
        if (anchorId && !this.anchorIdForWarmup) {
            this.anchorIdForWarmup = anchorId;
        }
        // 仅脚本/复合批处理才抑制自身事务回流，避免独立手动插入命令无法触发 block_created 级联
        if (this.suppressEcho) {
            if (op.id) {
                markInternalBlockIds([op.id]);
            }
            if (op.blockIDs && op.blockIDs.length > 0) {
                markInternalBlockIds(op.blockIDs);
            }
        }
    }

    public addSetAttrs(blockId: string, attrs: Record<string, string>) {
        if (!blockId || !attrs || Object.keys(attrs).length === 0) return;
        const current = this.pendingAttrs.get(blockId) || {};
        this.pendingAttrs.set(blockId, { ...current, ...attrs });
        this.addOperation({
            action: "setAttrs",
            id: blockId,
            data: JSON.stringify(attrs)
        }, blockId);
    }

    public getPendingAttrs(blockId: string): Record<string, string> {
        return this.pendingAttrs.get(blockId) || {};
    }

    public async flush(): Promise<void> {
        if (this.operations.length === 0) return;

        // 将挂起在 pendingAttrs 中的自定义属性预先注入同批次 insert 的 BlockDOM 中，确保 Protyle 首帧渲染即带出胶囊
        if (this.pendingAttrs.size > 0 && typeof document !== "undefined") {
            for (const op of this.operations) {
                if (op.action === "insert" && typeof op.data === "string" && op.data.includes("data-node-id=")) {
                    const tpl = document.createElement("template");
                    tpl.innerHTML = op.data;
                    let mutated = false;
                    for (const [targetId, attrs] of this.pendingAttrs.entries()) {
                        const el = tpl.content.querySelector(`[data-node-id="${targetId}"]`) as HTMLElement | null;
                        if (el) {
                            for (const [k, v] of Object.entries(attrs)) {
                                if (v) el.setAttribute(k, v);
                                else el.removeAttribute(k);
                            }
                            mutated = true;
                        }
                    }
                    if (mutated) {
                        op.data = tpl.innerHTML;
                    }
                }
            }
        }

        const opsToSend = [...this.operations];
        const warmupId = this.anchorIdForWarmup;
        this.operations = [];
        this.pendingAttrs.clear();
        this.anchorIdForWarmup = "";

        const appId = (window as any).siyuan?.ws?.app?.appId || "siyuan";
        const sessionId = (window as any).siyuan?.ws?.app?.sessionId || "";
        const payload = {
            session: sessionId,
            app: appId,
            reqId: Date.now(),
            transactions: [{ doOperations: opsToSend }]
        };

        try {
            await post("/api/transactions", payload);
        } catch (err: any) {
            const msg = String(err?.message || err);
            if ((msg.includes("tree not found") || msg.includes("not found")) && warmupId) {
                await post("/api/block/getBlockInfo", { id: warmupId });
                await post("/api/transactions", { ...payload, reqId: Date.now() });
            } else if (msg.includes("source changed during operation")) {
                await new Promise(resolve => setTimeout(resolve, 120));
                await post("/api/transactions", { ...payload, reqId: Date.now() });
            } else {
                throw err;
            }
        }

        // 通知前端订阅者事务已落盘（纯事件解耦，不直接反向依赖 UI 渲染层）
        if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("indexos:tx-flushed", {
                detail: { count: opsToSend.length }
            }));
        }
    }
}

/** 统一批处理执行包装：若上下文已有外层 txBatcher 则复用，否则创建独立事务并在结束后自动原子提交 */
export async function withTransactionBatcher<T>(
    context: { txBatcher?: TransactionBatcher } | undefined | null,
    fn: (batcher: TransactionBatcher) => Promise<T>
): Promise<T> {
    const activeBatcher = context?.txBatcher;
    const localBatcher = activeBatcher ? null : new TransactionBatcher();
    const batcher = activeBatcher || localBatcher!;
    const result = await fn(batcher);
    if (localBatcher) {
        await localBatcher.flush();
    }
    return result;
}
