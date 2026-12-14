/**
 * command-store.ts
 *
 * Layer 1 · 统一命令层单一真理源（Single Source of Truth）。
 * 替代原 sys_registry_db + command-db + COMMAND_BINDINGS + localStorage 四头分裂存储：
 * 1. 严格 1 ID = 1 CommandEntity（彻底移除原 Layer 2 的 -1/-2 派生分身概念）；
 * 2. 内置命令（builtin/*.json）静态契约始终来自代码，仅将用户增量差异（overrides）落盘至
 *    indexos-commands.json，热升级零冲突、彻底淘汰 _seedHash；
 * 3. 用户自定义命令（user.*）与复合命令（composite.*）完整存放在 indexos-commands.json，
 *    天然跟随思源 data/storage 跨设备同步。
 */

import commandsData from "../registry/builtin";
import type {
    CommandCategory,
    CommandConstraints,
    CommandMeta,
    CommandSourceType,
    CommandTier,
    DispatchConfig,
    ParamSchema
} from "../registry/command-registry";
import { PersistGate } from "./persist-gate";

export interface CommandEntity {
    /** 全局唯一主键：index.* | user.* | composite.* | plugin.* */
    id: string;
    source: CommandSourceType;
    tier: CommandTier;
    params: ParamSchema[];
    outputs: ParamSchema[];
    constraints: CommandConstraints;
    dispatch: DispatchConfig;
    meta: CommandMeta;
    prompt?: string;

    // ─── 用户态可变配置（UI 与调度器直接消费，无需跨表拼装） ───
    enabled: boolean;
    name: string;
    description: string;
    category: CommandCategory;
    sortOrder: number;
    defaultInput: Record<string, any>;
    defaultOutput: Record<string, string>;
    compositeScript?: string;
}

export interface CommandOverride {
    enabled?: boolean;
    name?: string;
    description?: string;
    category?: CommandCategory;
    sortOrder?: number;
    defaultInput?: Record<string, any>;
    defaultOutput?: Record<string, string>;
}

export interface CustomCommandRecord {
    id: string;
    source: "user" | "composite";
    name: string;
    description: string;
    category: CommandCategory;
    sortOrder: number;
    enabled: boolean;
    params: ParamSchema[];
    outputs: ParamSchema[];
    constraints: CommandConstraints;
    dispatch: Omit<DispatchConfig, "executor">;
    meta: CommandMeta;
    prompt?: string;
    defaultInput: Record<string, any>;
    defaultOutput: Record<string, string>;
    compositeScript?: string;
}

export interface CommandsStorageSchema {
    version: 1;
    overrides: Record<string, CommandOverride>;
    customCommands: CustomCommandRecord[];
    updatedAt: number;
}

type StoreListener = () => void;

export function normalizeCommandCategory(raw?: string): CommandCategory {
    if (raw === "content" || raw === "attribute" || raw === "view") return raw;
    if (raw === "interactive" || raw === "interaction" || raw === "ui") return "view";
    return "content";
}

function parseJsonObject<T extends Record<string, any>>(raw: unknown): T {
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        return { ...(raw as T) };
    }
    if (typeof raw === "string" && raw.trim()) {
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                return parsed as T;
            }
        } catch {
            // ignore invalid string
        }
    }
    return {} as T;
}

export class CommandStore {
    private readonly storage = new PersistGate<CommandsStorageSchema>("indexos-commands.json", 150);
    private readonly entities = new Map<string, CommandEntity>();
    private readonly builtinDefaults = new Map<string, CommandEntity>();
    private readonly overrides = new Map<string, CommandOverride>();
    private readonly executors = new Map<string, DispatchConfig["executor"]>();
    private readonly listeners = new Set<StoreListener>();

    private activeCache: CommandEntity[] | null = null;
    private allCache: CommandEntity[] | null = null;
    private initialized = false;
    private initPromise: Promise<void> | null = null;

    constructor() {
        this.loadBuiltinsSync();
    }

    /** 同步载入代码内置命令契约（确保冷启动首帧即可读取内置定义） */
    private loadBuiltinsSync(): void {
        const list: any[] = (commandsData as any).commands || [];
        list.forEach((raw, idx) => {
            if (!raw?.id) return;
            const tier: CommandTier = raw.meta?.tier === "core" ? "core" : "library";
            const category = normalizeCommandCategory(raw.meta?.category);
            const seed = Array.isArray(raw.seeds) ? raw.seeds[0] : raw.seed;
            const defaultInput = parseJsonObject<Record<string, any>>(seed?.inputMapping || seed?.paramMapping);
            const defaultOutput = parseJsonObject<Record<string, string>>(seed?.outputMapping);

            const base: CommandEntity = {
                id: raw.id,
                source: "builtin",
                tier,
                params: Array.isArray(raw.params) ? raw.params : [],
                outputs: Array.isArray(raw.outputs) ? raw.outputs : [],
                constraints: {
                    environment: raw.constraints?.environment || "universal",
                    targetScope: raw.constraints?.targetScope || "any",
                    comment: raw.constraints?.comment
                },
                dispatch: {
                    ...(raw.dispatch || { method: "custom" }),
                    executor: this.executors.get(raw.id)
                },
                meta: {
                    contextNeed: raw.meta?.contextNeed || "none",
                    category,
                    source: "builtin",
                    tier,
                    domain: raw.meta?.domain,
                    scope: raw.meta?.scope,
                    icon: raw.meta?.icon
                },
                enabled: tier === "core",
                name: seed?.label || raw.name || raw.id,
                description: raw.description || "",
                category,
                sortOrder: (idx + 1) * 10,
                defaultInput,
                defaultOutput
            };

            this.builtinDefaults.set(base.id, base);
            this.entities.set(base.id, { ...base, dispatch: { ...base.dispatch } });
        });
        this.invalidateCaches();
    }

    /** 异步从 indexos-commands.json 水合用户稀疏覆盖与自建/复合命令 */
    public async init(): Promise<void> {
        if (this.initialized) return;
        if (this.initPromise) return this.initPromise;

        this.initPromise = (async () => {
            const saved = await this.storage.load();
            if (saved && typeof saved === "object") {
                // 1. 应用内置命令稀疏覆盖
                if (saved.overrides && typeof saved.overrides === "object") {
                    for (const [id, ov] of Object.entries(saved.overrides)) {
                        if (!ov || typeof ov !== "object") continue;
                        const base = this.builtinDefaults.get(id);
                        if (!base) continue;
                        this.overrides.set(id, { ...ov });
                        this.entities.set(id, this.mergeBuiltinWithOverride(base, ov));
                    }
                }
                // 2. 载入用户自定义与复合命令
                if (Array.isArray(saved.customCommands)) {
                    for (const rec of saved.customCommands) {
                        if (!rec?.id) continue;
                        this.entities.set(rec.id, this.hydrateCustomRecord(rec));
                    }
                }
            }
            this.initialized = true;
            this.invalidateCaches();
            this.emit();
        })();

        try {
            await this.initPromise;
        } finally {
            this.initPromise = null;
        }
    }

    private mergeBuiltinWithOverride(base: CommandEntity, ov: CommandOverride): CommandEntity {
        const category = ov.category ? normalizeCommandCategory(ov.category) : base.category;
        return {
            ...base,
            dispatch: {
                ...base.dispatch,
                executor: this.executors.get(base.id) ?? base.dispatch.executor
            },
            meta: {
                ...base.meta,
                category
            },
            enabled: ov.enabled !== undefined ? Boolean(ov.enabled) : base.enabled,
            name: ov.name !== undefined && ov.name.trim() ? ov.name.trim() : base.name,
            description: ov.description !== undefined ? ov.description : base.description,
            category,
            sortOrder: ov.sortOrder !== undefined ? ov.sortOrder : base.sortOrder,
            defaultInput: ov.defaultInput !== undefined ? { ...ov.defaultInput } : { ...base.defaultInput },
            defaultOutput: ov.defaultOutput !== undefined ? { ...ov.defaultOutput } : { ...base.defaultOutput }
        };
    }

    private hydrateCustomRecord(rec: CustomCommandRecord): CommandEntity {
        const category = normalizeCommandCategory(rec.category || rec.meta?.category);
        return {
            id: rec.id,
            source: rec.source,
            tier: "core",
            params: Array.isArray(rec.params) ? rec.params : [],
            outputs: Array.isArray(rec.outputs) ? rec.outputs : [],
            constraints: rec.constraints || { environment: "universal", targetScope: "any" },
            dispatch: {
                ...(rec.dispatch || { method: "custom" }),
                executor: this.executors.get(rec.id)
            },
            meta: {
                ...(rec.meta || { contextNeed: "none", source: rec.source }),
                category,
                source: rec.source
            },
            enabled: rec.enabled !== false,
            name: rec.name || rec.id,
            description: rec.description || "",
            category,
            sortOrder: typeof rec.sortOrder === "number" ? rec.sortOrder : 1000,
            defaultInput: parseJsonObject<Record<string, any>>(rec.defaultInput),
            defaultOutput: parseJsonObject<Record<string, string>>(rec.defaultOutput),
            prompt: rec.prompt,
            compositeScript: rec.compositeScript
        };
    }

    /** 绑定内存执行器函数（内置或复合命令动态执行器） */
    public bindExecutor(id: string, executor: DispatchConfig["executor"]): void {
        this.executors.set(id, executor);
        const existing = this.entities.get(id);
        if (existing) {
            existing.dispatch.executor = executor;
        }
        const base = this.builtinDefaults.get(id);
        if (base) {
            base.dispatch.executor = executor;
        }
    }

    /** 动态注册第三方插件命令（仅驻留内存，不写入用户持久化文件） */
    public registerPluginCommand(entity: Omit<CommandEntity, "source" | "enabled" | "sortOrder" | "defaultInput" | "defaultOutput"> & {
        sortOrder?: number;
        defaultInput?: Record<string, any>;
        defaultOutput?: Record<string, string>;
    }): void {
        const category = normalizeCommandCategory(entity.category || entity.meta?.category);
        const full: CommandEntity = {
            ...entity,
            source: "plugin",
            enabled: true,
            category,
            sortOrder: entity.sortOrder ?? 900,
            defaultInput: entity.defaultInput ? { ...entity.defaultInput } : {},
            defaultOutput: entity.defaultOutput ? { ...entity.defaultOutput } : {}
        };
        if (full.dispatch.executor) {
            this.executors.set(full.id, full.dispatch.executor);
        }
        this.entities.set(full.id, full);
        this.invalidateCaches();
        this.emit();
    }

    public unregisterPlugin(pluginName: string): void {
        let changed = false;
        for (const [id, entity] of this.entities) {
            if (entity.source === "plugin" && entity.meta.plugin === pluginName) {
                this.entities.delete(id);
                this.executors.delete(id);
                changed = true;
            }
        }
        if (changed) {
            this.invalidateCaches();
            this.emit();
        }
    }

    // ─── 只读 O(1) / 缓存查询 API ───

    public get(id: string): CommandEntity | undefined {
        if (!id) return undefined;
        return this.entities.get(id);
    }

    public has(id: string): boolean {
        return Boolean(id) && this.entities.has(id);
    }

    /** 获取全部命令（含未启用的 library 命令，按 sortOrder 升序） */
    public getAll(): CommandEntity[] {
        if (!this.allCache) {
            this.allCache = Array.from(this.entities.values()).sort((a, b) => a.sortOrder - b.sortOrder);
        }
        return this.allCache;
    }

    /** 获取当前已启用的命令（工作台 / ;; / UI 入口统一数据源） */
    public getActive(): CommandEntity[] {
        if (!this.activeCache) {
            this.activeCache = this.getAll().filter(c => c.enabled);
        }
        return this.activeCache;
    }

    public getSchedulable(): CommandEntity[] {
        return this.getActive().filter(c => c.constraints.environment === "universal");
    }

    public findByNameOrId(idOrName: string): CommandEntity | undefined {
        if (!idOrName) return undefined;
        const direct = this.entities.get(idOrName);
        if (direct) return direct;
        const lower = idOrName.toLowerCase();
        for (const item of this.entities.values()) {
            if (item.name.toLowerCase() === lower) return item;
        }
        for (const item of this.entities.values()) {
            if (item.name.toLowerCase().includes(lower)) return item;
        }
        return undefined;
    }

    // ─── 写穿变更 API（同步更新内存 + 广播事件 + 150ms 防抖落盘） ───

    public setEnabled(id: string, enabled: boolean): boolean {
        const entity = this.entities.get(id);
        if (!entity) return false;
        if (entity.enabled === enabled) return true;
        return this.updateCommand(id, { enabled });
    }

    public updateCommand(id: string, patch: CommandOverride): boolean {
        const entity = this.entities.get(id);
        if (!entity) return false;

        if (entity.source === "builtin") {
            const base = this.builtinDefaults.get(id)!;
            const nextOv: CommandOverride = { ...(this.overrides.get(id) || {}), ...patch };
            this.pruneDefaultOverrideFields(base, nextOv);
            if (Object.keys(nextOv).length === 0) {
                this.overrides.delete(id);
                this.entities.set(id, { ...base, dispatch: { ...base.dispatch, executor: this.executors.get(id) } });
            } else {
                this.overrides.set(id, nextOv);
                this.entities.set(id, this.mergeBuiltinWithOverride(base, nextOv));
            }
        } else {
            const nextCategory = patch.category ? normalizeCommandCategory(patch.category) : entity.category;
            this.entities.set(id, {
                ...entity,
                enabled: patch.enabled !== undefined ? patch.enabled : entity.enabled,
                name: patch.name !== undefined && patch.name.trim() ? patch.name.trim() : entity.name,
                description: patch.description !== undefined ? patch.description : entity.description,
                category: nextCategory,
                meta: { ...entity.meta, category: nextCategory },
                sortOrder: patch.sortOrder !== undefined ? patch.sortOrder : entity.sortOrder,
                defaultInput: patch.defaultInput !== undefined ? { ...patch.defaultInput } : entity.defaultInput,
                defaultOutput: patch.defaultOutput !== undefined ? { ...patch.defaultOutput } : entity.defaultOutput
            });
        }

        this.invalidateCaches();
        this.schedulePersist();
        this.emit();
        return true;
    }

    public updateLayout(items: Array<{ id: string; category: CommandCategory; sortOrder: number }>): void {
        let changed = false;
        for (const item of items) {
            const entity = this.entities.get(item.id);
            if (!entity) continue;
            const category = normalizeCommandCategory(item.category);
            if (entity.category === category && entity.sortOrder === item.sortOrder) continue;

            if (entity.source === "builtin") {
                const base = this.builtinDefaults.get(item.id)!;
                const nextOv: CommandOverride = {
                    ...(this.overrides.get(item.id) || {}),
                    category,
                    sortOrder: item.sortOrder
                };
                this.pruneDefaultOverrideFields(base, nextOv);
                if (Object.keys(nextOv).length === 0) this.overrides.delete(item.id);
                else this.overrides.set(item.id, nextOv);
                this.entities.set(item.id, this.mergeBuiltinWithOverride(base, nextOv));
            } else {
                entity.category = category;
                entity.meta.category = category;
                entity.sortOrder = item.sortOrder;
            }
            changed = true;
        }
        if (changed) {
            this.invalidateCaches();
            this.schedulePersist();
            this.emit();
        }
    }

    public upsertCustomCommand(record: CustomCommandRecord, executor?: DispatchConfig["executor"]): CommandEntity {
        if (executor) {
            this.executors.set(record.id, executor);
        }
        const entity = this.hydrateCustomRecord(record);
        this.entities.set(entity.id, entity);
        this.invalidateCaches();
        this.schedulePersist();
        this.emit();
        return entity;
    }

    public deleteCommand(id: string): boolean {
        const entity = this.entities.get(id);
        if (!entity) return false;

        if (entity.source === "builtin") {
            // 内置核心命令不可删除；扩展库命令执行“移出工作台（禁用）”
            if (entity.tier === "core") return false;
            return this.setEnabled(id, false);
        }

        this.entities.delete(id);
        this.executors.delete(id);
        this.invalidateCaches();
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

    private pruneDefaultOverrideFields(base: CommandEntity, ov: CommandOverride): void {
        if (ov.enabled === base.enabled) delete ov.enabled;
        if (ov.name === base.name) delete ov.name;
        if (ov.description === base.description) delete ov.description;
        if (ov.category === base.category) delete ov.category;
        if (ov.sortOrder === base.sortOrder) delete ov.sortOrder;
    }

    private buildSnapshot(): CommandsStorageSchema {
        const overridesObj: Record<string, CommandOverride> = {};
        for (const [id, ov] of this.overrides.entries()) {
            if (Object.keys(ov).length > 0) {
                overridesObj[id] = ov;
            }
        }
        const customCommands: CustomCommandRecord[] = [];
        for (const entity of this.entities.values()) {
            if (entity.source !== "user" && entity.source !== "composite") continue;
            const { executor: _ignored, ...serializableDispatch } = entity.dispatch;
            customCommands.push({
                id: entity.id,
                source: entity.source,
                name: entity.name,
                description: entity.description,
                category: entity.category,
                sortOrder: entity.sortOrder,
                enabled: entity.enabled,
                params: entity.params,
                outputs: entity.outputs,
                constraints: entity.constraints,
                dispatch: serializableDispatch,
                meta: entity.meta,
                defaultInput: entity.defaultInput,
                defaultOutput: entity.defaultOutput,
                prompt: entity.prompt,
                compositeScript: entity.compositeScript
            });
        }
        return {
            version: 1,
            overrides: overridesObj,
            customCommands,
            updatedAt: Date.now()
        };
    }

    private schedulePersist(): void {
        this.storage.scheduleSave(() => this.buildSnapshot());
    }

    private invalidateCaches(): void {
        this.activeCache = null;
        this.allCache = null;
    }

    private emit(): void {
        for (const fn of this.listeners) {
            try {
                fn();
            } catch (err) {
                console.error("[CommandStore] listener error:", err);
            }
        }
    }
}

export const commandStore = new CommandStore();
