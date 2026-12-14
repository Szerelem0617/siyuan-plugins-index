/**
 * supertag-store.ts
 *
 * Layer 2 · 超级标签单一真理源（Single Source of Truth）+ O(1) 倒排索引引擎。
 * 替代原 supertag-db SQLite 表 + supertagBinder 双处存储：
 * 1. 所有字段（schema / defaults / widget / rules）以强类型对象树驻留内存与 indexos-supertags.json，
 *    彻底消除 SQL TEXT 二次 JSON.parse 开销；
 * 2. 实时维护 3 张 O(1) 同步内存索引（byName / byAvId / byTrigger），行内胶囊渲染与事件触发器零延迟读取；
 * 3. 内置种子支持增量提示（hasSeedUpdate / applySeedUpdate），升级时保留用户已绑定的 AV 与排序。
 */

import { getSeedSupertagRows, type SeedSupertagRow, type SupertagScope } from "../../command/indexos/seed-data";
import { parseSupertagRules, type SupertagRule, type SupertagRuleTrigger } from "../../command/utils/supertag-rules";
import { PersistGate, computeFnv1aHash } from "../../command/store/persist-gate";
import type { SupertagFieldSchema } from "../core/supertag-schema";
import type { TagDefaultRule } from "../../av/av-setting/types";

export type AggregateFieldType = "checkbox" | "number" | "select" | "date" | "text";
export type AggregateOp = "progress" | "sum" | "avg" | "count" | "due";

export interface SupertagAggregateSpec {
    attr: string;
    fieldType: AggregateFieldType;
    op: AggregateOp;
}

export interface SupertagWidgetSpec {
    type: "attr_pill" | "checkbox" | "progress_checklist";
    attr: string;
    fieldType?: AggregateFieldType;
    op?: AggregateOp;
    aggregateDraft?: SupertagAggregateSpec;
}

export interface SupertagEntity {
    /** 规范化主键：小写、无 #（如 "task", "project"） */
    name: string;
    enabled: boolean;
    isBuiltin: boolean;
    scope: SupertagScope;
    sortOrder: number;
    description: string;
    relatedAvId: string;
    schema: SupertagFieldSchema[];
    defaults: TagDefaultRule[];
    widget: SupertagWidgetSpec | null;
    rules: SupertagRule[];
    seedHash?: string;
    updatedAt: number;
}

export interface SupertagTriggerIndexEntry {
    tagName: string;
    rule: SupertagRule;
}

export interface SupertagsStorageSchema {
    version: 1;
    tags: SupertagEntity[];
    updatedAt: number;
}

type StoreListener = () => void;

export function normalizeTagName(raw: string): string {
    return String(raw || "")
        .replace(/\\/g, "")
        .replace(/^#+/, "")
        .split("|")[0]
        .split("(")[0]
        .trim()
        .toLowerCase();
}

function parseJsonArray<T>(raw: unknown): T[] {
    if (Array.isArray(raw)) return raw as T[];
    if (typeof raw === "string" && raw.trim()) {
        try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) return parsed as T[];
        } catch {
            // ignore invalid seed/string
        }
    }
    return [];
}

function parseWidget(raw: unknown): SupertagWidgetSpec | null {
    if (!raw) return null;
    const obj = typeof raw === "string"
        ? (() => { try { return JSON.parse(raw); } catch { return null; } })()
        : raw;
    if (!obj || typeof obj !== "object") return null;
    const draft = (obj as any).aggregateDraft && typeof (obj as any).aggregateDraft === "object"
        ? {
            attr: String((obj as any).aggregateDraft.attr || "").trim(),
            fieldType: ((obj as any).aggregateDraft.fieldType || "checkbox") as AggregateFieldType,
            op: ((obj as any).aggregateDraft.op || "progress") as AggregateOp
        }
        : undefined;
    if (!(obj as any).type && !draft?.attr) return null;
    return {
        type: (obj as any).type || "attr_pill",
        attr: String((obj as any).attr || "").trim(),
        fieldType: (obj as any).fieldType,
        op: (obj as any).op,
        aggregateDraft: draft
    };
}

function hashSeedSupertag(entity: Pick<SupertagEntity, "rules" | "schema" | "defaults" | "widget" | "scope" | "description">): string {
    return computeFnv1aHash(JSON.stringify({
        rules: entity.rules,
        schema: entity.schema,
        defaults: entity.defaults,
        widget: entity.widget,
        scope: entity.scope,
        description: entity.description
    }));
}

function seedRowToEntity(seed: SeedSupertagRow, idx: number): SupertagEntity {
    const name = normalizeTagName(seed.supertag);
    const rules = parseSupertagRules(seed.rules || "");
    const schema = parseJsonArray<SupertagFieldSchema>(seed.schema);
    const defaults = parseJsonArray<TagDefaultRule>(seed.defaults);
    const widget = parseWidget(seed.widget);
    const scope: SupertagScope = seed.scope || "entity";
    const description = seed.description || "";
    const entity: SupertagEntity = {
        name,
        enabled: true,
        isBuiltin: true,
        scope,
        sortOrder: seed.sortOrder ?? (idx + 1) * 10,
        description,
        relatedAvId: "",
        schema,
        defaults,
        widget,
        rules,
        updatedAt: Date.now()
    };
    entity.seedHash = hashSeedSupertag(entity);
    return entity;
}

export class SupertagStore {
    private readonly storage = new PersistGate<SupertagsStorageSchema>("indexos-supertags.json", 150);

    // ─── O(1) 主表与倒排索引 ───
    private readonly byName = new Map<string, SupertagEntity>();
    private readonly byAvId = new Map<string, string>();
    private readonly byTrigger = new Map<SupertagRuleTrigger, SupertagTriggerIndexEntry[]>();
    private readonly pinnedActionByTag = new Map<string, SupertagRule>();
    private readonly pendingSeedUpdates = new Set<string>();
    private readonly listeners = new Set<StoreListener>();

    private sortedCache: SupertagEntity[] | null = null;
    private initialized = false;
    private initPromise: Promise<void> | null = null;

    public async init(): Promise<void> {
        if (this.initialized) return;
        if (this.initPromise) return this.initPromise;

        this.initPromise = (async () => {
            const seedRows = getSeedSupertagRows();
            const seedMap = new Map<string, SupertagEntity>();
            seedRows.forEach((row, idx) => {
                const entity = seedRowToEntity(row, idx);
                if (entity.name) seedMap.set(entity.name, entity);
            });

            const saved = await this.storage.load();
            let needsPersist = false;

            this.byName.clear();
            this.pendingSeedUpdates.clear();

            if (saved && Array.isArray(saved.tags) && saved.tags.length > 0) {
                for (const raw of saved.tags) {
                    const name = normalizeTagName(raw?.name);
                    if (!name) continue;
                    const seed = seedMap.get(name);
                    const entity: SupertagEntity = {
                        name,
                        enabled: raw.enabled !== false,
                        isBuiltin: Boolean(seed),
                        scope: raw.scope || seed?.scope || "entity",
                        sortOrder: typeof raw.sortOrder === "number" ? raw.sortOrder : (seed?.sortOrder ?? 1000),
                        description: raw.description ?? seed?.description ?? "",
                        relatedAvId: String(raw.relatedAvId || "").trim(),
                        schema: Array.isArray(raw.schema) ? raw.schema : [],
                        defaults: Array.isArray(raw.defaults) ? raw.defaults : [],
                        widget: parseWidget(raw.widget),
                        rules: Array.isArray(raw.rules) ? raw.rules : [],
                        seedHash: raw.seedHash,
                        updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now()
                    };

                    if (seed) {
                        seedMap.delete(name);
                        const currentHash = hashSeedSupertag(entity);
                        const latestHash = seed.seedHash!;
                        if (!entity.seedHash || (entity.seedHash === currentHash && latestHash !== currentHash)) {
                            // 用户未定制过内置规则：静默升级到最新内置种子，保留用户的 AV 绑定、启用状态与排序
                            this.byName.set(name, {
                                ...seed,
                                enabled: entity.enabled,
                                relatedAvId: entity.relatedAvId,
                                sortOrder: entity.sortOrder,
                                updatedAt: Date.now()
                            });
                            needsPersist = true;
                            continue;
                        }
                        if (entity.seedHash !== latestHash && currentHash !== latestHash) {
                            this.pendingSeedUpdates.add(name);
                        }
                    }

                    this.byName.set(name, entity);
                }

                // 补齐新增的内置种子标签
                for (const [name, seed] of seedMap.entries()) {
                    this.byName.set(name, seed);
                    needsPersist = true;
                }
            } else {
                // 首次启动：全量载入内置种子
                for (const [name, seed] of seedMap.entries()) {
                    this.byName.set(name, seed);
                }
                needsPersist = true;
            }

            this.initialized = true;
            this.rebuildIndices();
            if (needsPersist) this.schedulePersist();
            this.emit();
        })();

        try {
            await this.initPromise;
        } finally {
            this.initPromise = null;
        }
    }

    // ─── 同步 O(1) 读取 API ───

    public get(tagName: string): SupertagEntity | undefined {
        const clean = normalizeTagName(tagName);
        return clean ? this.byName.get(clean) : undefined;
    }

    public has(tagName: string): boolean {
        const clean = normalizeTagName(tagName);
        return Boolean(clean) && this.byName.has(clean);
    }

    public getAll(): SupertagEntity[] {
        if (!this.sortedCache) {
            this.sortedCache = Array.from(this.byName.values()).sort((a, b) => a.sortOrder - b.sortOrder);
        }
        return this.sortedCache;
    }

    public getEnabled(): SupertagEntity[] {
        return this.getAll().filter(t => t.enabled);
    }

    public getSchema(tagName: string): SupertagFieldSchema[] {
        return this.get(tagName)?.schema || [];
    }

    public getWidget(tagName: string): SupertagWidgetSpec | null {
        return this.get(tagName)?.widget || null;
    }

    public getRules(tagName: string): SupertagRule[] {
        return this.get(tagName)?.rules || [];
    }

    public getDefaults(tagName: string): TagDefaultRule[] {
        return this.get(tagName)?.defaults || [];
    }

    public getTagByAvId(avId: string): string | undefined {
        const clean = String(avId || "").trim();
        return clean ? this.byAvId.get(clean) : undefined;
    }

    /** O(1) 获取某类事件（如 tag_created / block_created / manual）关联的全部规则 */
    public getRulesByTrigger(trigger: SupertagRuleTrigger, tagName?: string): SupertagTriggerIndexEntry[] {
        const list = this.byTrigger.get(trigger) || [];
        if (!tagName) return list;
        const clean = normalizeTagName(tagName);
        return list.filter(entry => entry.tagName === clean);
    }

    public getPinnedAction(tagName: string): SupertagRule | undefined {
        const clean = normalizeTagName(tagName);
        return clean ? this.pinnedActionByTag.get(clean) : undefined;
    }

    public hasSeedUpdate(tagName: string): boolean {
        return this.pendingSeedUpdates.has(normalizeTagName(tagName));
    }

    // ─── 写穿变更 API ───

    public ensure(tagName: string, defaults?: Partial<Omit<SupertagEntity, "name">>): SupertagEntity {
        const clean = normalizeTagName(tagName);
        if (!clean) throw new Error("[SupertagStore] Invalid empty tagName");
        const existing = this.byName.get(clean);
        if (existing) return existing;

        const created: SupertagEntity = {
            name: clean,
            enabled: defaults?.enabled ?? true,
            isBuiltin: defaults?.isBuiltin ?? false,
            scope: defaults?.scope ?? "entity",
            sortOrder: defaults?.sortOrder ?? (this.byName.size + 1) * 10,
            description: defaults?.description ?? "",
            relatedAvId: defaults?.relatedAvId ?? "",
            schema: defaults?.schema ?? [],
            defaults: defaults?.defaults ?? [],
            widget: defaults?.widget ?? null,
            rules: defaults?.rules ?? [],
            updatedAt: Date.now()
        };
        this.byName.set(clean, created);
        this.commitMutation();
        return created;
    }

    public update(tagName: string, patch: Partial<Omit<SupertagEntity, "name">>): SupertagEntity {
        const base = this.ensure(tagName);
        const next: SupertagEntity = {
            ...base,
            ...patch,
            name: base.name,
            updatedAt: Date.now()
        };
        this.byName.set(base.name, next);
        this.commitMutation();
        return next;
    }

    public setEnabled(tagName: string, enabled: boolean): void {
        this.update(tagName, { enabled });
    }

    public setRelatedAv(tagName: string, relatedAvId: string): void {
        this.update(tagName, { relatedAvId: String(relatedAvId || "").trim() });
    }

    public setSchema(tagName: string, schema: SupertagFieldSchema[]): void {
        this.update(tagName, { schema: [...schema] });
    }

    public setRules(tagName: string, rules: SupertagRule[]): void {
        this.update(tagName, { rules: [...rules] });
    }

    public setWidget(tagName: string, widget: SupertagWidgetSpec | null): void {
        this.update(tagName, { widget });
    }

    public setDefaults(tagName: string, defaults: TagDefaultRule[], relatedAvId?: string): void {
        const patch: Partial<SupertagEntity> = { defaults: [...defaults] };
        if (relatedAvId !== undefined) patch.relatedAvId = relatedAvId.trim();
        this.update(tagName, patch);
    }

    public updateLayout(items: Array<{ tagName: string; scope: SupertagScope; sortOrder: number }>): void {
        let changed = false;
        for (const item of items) {
            const entity = this.get(item.tagName);
            if (!entity) continue;
            if (entity.scope === item.scope && entity.sortOrder === item.sortOrder) continue;
            entity.scope = item.scope;
            entity.sortOrder = item.sortOrder;
            entity.updatedAt = Date.now();
            changed = true;
        }
        if (changed) this.commitMutation();
    }

    public applySeedUpdate(tagName: string): boolean {
        const clean = normalizeTagName(tagName);
        const seedRows = getSeedSupertagRows();
        const idx = seedRows.findIndex(r => normalizeTagName(r.supertag) === clean);
        if (idx === -1) return false;

        const seed = seedRowToEntity(seedRows[idx], idx);
        const existing = this.byName.get(clean);
        this.byName.set(clean, {
            ...seed,
            enabled: existing ? existing.enabled : true,
            relatedAvId: existing ? existing.relatedAvId : "",
            sortOrder: existing ? existing.sortOrder : seed.sortOrder,
            updatedAt: Date.now()
        });
        this.pendingSeedUpdates.delete(clean);
        this.commitMutation();
        return true;
    }

    public delete(tagName: string): boolean {
        const clean = normalizeTagName(tagName);
        if (!clean || !this.byName.has(clean)) return false;
        this.byName.delete(clean);
        this.pendingSeedUpdates.delete(clean);
        this.commitMutation();
        return true;
    }

    public subscribe(listener: StoreListener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    public async flush(): Promise<void> {
        await this.storage.flush();
    }

    private commitMutation(): void {
        this.rebuildIndices();
        this.schedulePersist();
        this.emit();
    }

    private rebuildIndices(): void {
        this.sortedCache = null;
        this.byAvId.clear();
        this.byTrigger.clear();
        this.pinnedActionByTag.clear();

        for (const entity of this.byName.values()) {
            if (entity.relatedAvId) {
                this.byAvId.set(entity.relatedAvId, entity.name);
            }
            for (const rule of entity.rules) {
                const triggers = Array.isArray(rule.triggers) && rule.triggers.length > 0
                    ? rule.triggers
                    : (["manual"] as SupertagRuleTrigger[]);
                for (const trig of triggers) {
                    let bucket = this.byTrigger.get(trig);
                    if (!bucket) {
                        bucket = [];
                        this.byTrigger.set(trig, bucket);
                    }
                    bucket.push({ tagName: entity.name, rule });
                }
                if (rule.pinToTag && !this.pinnedActionByTag.has(entity.name)) {
                    this.pinnedActionByTag.set(entity.name, rule);
                }
            }
        }
    }

    private schedulePersist(): void {
        this.storage.scheduleSave(() => ({
            version: 1,
            tags: this.getAll(),
            updatedAt: Date.now()
        }));
    }

    private emit(): void {
        for (const fn of this.listeners) {
            try {
                fn();
            } catch (err) {
                console.error("[SupertagStore] listener error:", err);
            }
        }
    }
}

export const supertagStore = new SupertagStore();
