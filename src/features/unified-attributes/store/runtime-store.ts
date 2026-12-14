/**
 * runtime-store.ts
 *
 * Layer 2 辅助运行时存储：统一托管后台自动化任务（background-tasks）与 AV 局部配置（av-config）。
 * 替代原 SQLite 中的 background-tasks 与 av-config-db 两张表，持久化至 indexos-runtime.json。
 */

import { PersistGate } from "../../command/store/persist-gate";
import type { ScheduledTask } from "../../command/background/background-scheduler";
import type { AvConfig, InheritanceRule } from "../../av/av-setting/types";

export interface RuntimeStorageSchema {
    version: 1;
    backgroundTasks: ScheduledTask[];
    avConfigs: AvConfig[];
    updatedAt: number;
}

type StoreListener = () => void;

export class RuntimeStore {
    private readonly storage = new PersistGate<RuntimeStorageSchema>("indexos-runtime.json", 150);
    private readonly tasks = new Map<string, ScheduledTask>();
    private readonly avConfigs = new Map<string, AvConfig>();
    private readonly listeners = new Set<StoreListener>();

    private initialized = false;
    private initPromise: Promise<void> | null = null;

    public async init(): Promise<void> {
        if (this.initialized) return;
        if (this.initPromise) return this.initPromise;

        this.initPromise = (async () => {
            const saved = await this.storage.load();
            this.tasks.clear();
            this.avConfigs.clear();

            if (saved && typeof saved === "object") {
                if (Array.isArray(saved.backgroundTasks)) {
                    for (const t of saved.backgroundTasks) {
                        if (t?.id) this.tasks.set(t.id, t);
                    }
                }
                if (Array.isArray(saved.avConfigs)) {
                    for (const cfg of saved.avConfigs) {
                        if (cfg?.avId) {
                            this.avConfigs.set(cfg.avId, {
                                avId: cfg.avId,
                                inheritanceRules: Array.isArray(cfg.inheritanceRules) ? cfg.inheritanceRules : [],
                                linkedListIds: Array.isArray(cfg.linkedListIds) ? cfg.linkedListIds : []
                            });
                        }
                    }
                }
            }

            this.initialized = true;
            this.emit();
        })();

        try {
            await this.initPromise;
        } finally {
            this.initPromise = null;
        }
    }

    // ─── 后台自动化任务 (Background Tasks) ───

    public getTasks(): ScheduledTask[] {
        return Array.from(this.tasks.values());
    }

    public getTask(id: string): ScheduledTask | undefined {
        return this.tasks.get(id);
    }

    public upsertTask(task: ScheduledTask): void {
        this.tasks.set(task.id, { ...task });
        this.schedulePersist();
        this.emit();
    }

    public patchTaskStatus(
        id: string,
        patch: Partial<Pick<ScheduledTask, "lastRunTime" | "nextRunTime" | "status" | "lastError">>
    ): void {
        const existing = this.tasks.get(id);
        if (!existing) return;
        this.tasks.set(id, { ...existing, ...patch });
        this.schedulePersist();
        this.emit();
    }

    public deleteTask(id: string): boolean {
        if (!this.tasks.delete(id)) return false;
        this.schedulePersist();
        this.emit();
        return true;
    }

    // ─── AV 局部配置 (AV Configs) ───

    public getAvConfig(avId: string): AvConfig {
        const clean = String(avId || "").trim();
        const existing = clean ? this.avConfigs.get(clean) : undefined;
        return existing
            ? { ...existing, inheritanceRules: [...existing.inheritanceRules], linkedListIds: [...existing.linkedListIds] }
            : { avId: clean, inheritanceRules: [], linkedListIds: [] };
    }

    public saveAvConfig(
        avId: string,
        partial: { inheritanceRules?: InheritanceRule[]; linkedListIds?: string[] }
    ): AvConfig {
        const clean = String(avId || "").trim();
        const current = this.getAvConfig(clean);
        const next: AvConfig = {
            avId: clean,
            inheritanceRules: partial.inheritanceRules !== undefined ? [...partial.inheritanceRules] : current.inheritanceRules,
            linkedListIds: partial.linkedListIds !== undefined ? [...partial.linkedListIds] : current.linkedListIds
        };
        if (clean) {
            this.avConfigs.set(clean, next);
            this.schedulePersist();
            this.emit();
        }
        return next;
    }

    public deleteAvConfig(avId: string): boolean {
        const clean = String(avId || "").trim();
        if (!clean || !this.avConfigs.delete(clean)) return false;
        this.schedulePersist();
        this.emit();
        return true;
    }

    public subscribe(listener: StoreListener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    public async flush(): Promise<void> {
        await this.storage.flush();
    }

    private schedulePersist(): void {
        this.storage.scheduleSave(() => ({
            version: 1,
            backgroundTasks: Array.from(this.tasks.values()),
            avConfigs: Array.from(this.avConfigs.values()),
            updatedAt: Date.now()
        }));
    }

    private emit(): void {
        for (const fn of this.listeners) {
            try {
                fn();
            } catch (err) {
                console.error("[RuntimeStore] listener error:", err);
            }
        }
    }
}

export const runtimeStore = new RuntimeStore();
