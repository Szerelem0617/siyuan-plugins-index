/**
 * persist-gate.ts
 *
 * 通用内存写穿（Write-Through）+ 防抖串行落盘持久化内核。
 * 用于替代原 sql.js + indexos-meta.json 的双重往返存储，确保：
 * 1. 业务写操作同步更新内存（0ms UI 延迟）；
 * 2. 150ms 防抖合并高频写入（如拖拽排序、连续编辑），并经串行队列避免并发乱序覆盖；
 * 3. 插件卸载或关闭开发者模式时通过 flushAllStores() 立即强制刷盘；
 * 4. 拒绝静默吞错：读取损坏数据时显式报错暴露问题。
 */

import { plugin } from "../../../shared/utils";

const activeGates = new Set<PersistGate<any>>();

export class PersistGate<T> {
    private readonly storageKey: string;
    private readonly debounceMs: number;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private pendingGetter: (() => T) | null = null;
    private writeQueue: Promise<void> = Promise.resolve();

    constructor(storageKey: string, debounceMs = 150) {
        this.storageKey = storageKey;
        this.debounceMs = debounceMs;
        activeGates.add(this);
    }

    /** 从思源插件私有存储读取 JSON（不存在返回 null，损坏则显式抛错） */
    public async load(): Promise<T | null> {
        if (!plugin || typeof plugin.loadData !== "function") return null;
        const raw = await plugin.loadData(this.storageKey);
        if (raw === undefined || raw === null || raw === "") return null;
        if (typeof raw === "string") {
            return JSON.parse(raw) as T;
        }
        return raw as T;
    }

    /** 调度一次防抖异步落盘（高频调用自动合并为最后一次快照） */
    public scheduleSave(getSnapshot: () => T): void {
        this.pendingGetter = getSnapshot;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.timer = null;
            void this.flush();
        }, this.debounceMs);
    }

    /** 立即刷盘并等待串行写队列完成 */
    public async flush(): Promise<void> {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        const getter = this.pendingGetter;
        this.pendingGetter = null;
        if (!getter) {
            await this.writeQueue;
            return;
        }
        const snapshot = getter();
        this.writeQueue = this.writeQueue
            .then(async () => {
                if (!plugin || typeof plugin.saveData !== "function") return;
                await plugin.saveData(this.storageKey, snapshot);
            })
            .catch((err) => {
                console.error(`[PersistGate:${this.storageKey}] 持久化保存失败:`, err);
            });
        await this.writeQueue;
    }

    public hasPending(): boolean {
        return this.pendingGetter !== null || this.timer !== null;
    }
}

/** 强制刷盘所有已注册的内存 Store（用于 onunload / disableDevFeatures） */
export async function flushAllStores(): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const gate of activeGates) {
        if (gate.hasPending()) {
            tasks.push(gate.flush());
        }
    }
    if (tasks.length > 0) {
        await Promise.all(tasks);
    }
}

/** 轻量确定性 FNV-1a 哈希（用于检测内置 Supertag 种子更新） */
export function computeFnv1aHash(payload: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < payload.length; i++) {
        hash ^= payload.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}
