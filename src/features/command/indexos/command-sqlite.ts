import { getSqliteEngine, saveDatabaseToDisk } from "../../sqlite/sqlite-manager";
import commandsData from "../registry/builtin";
import { getSeedCommandRows, getSeedSupertagRows, type SupertagScope } from "./seed-data";
import type { CommandCategory } from "../registry/command-registry";
import { plugin } from "../../../shared/utils";
import type { TagDefaultRule, InheritanceRule, AvConfig } from "../../av/av-setting/types";

const TABLE_REGISTRY = "sys_registry_db";
const TABLE_COMMANDS = "command-db";
const TABLE_SUPERTAGS = "supertag-db";
const TABLE_BACKGROUND = "background-tasks";
const TABLE_AV_CONFIGS = "av-config-db";
const STORAGE_KEY = "indexos-meta.json";

const pendingCommandUpdates = new Set<string>();
const pendingSupertagUpdates = new Set<string>();

/** 轻量确定性 FNV-1a 哈希，用于判断内置种子是否被用户定制过 */
function computeSeedHash(payload: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < payload.length; i++) {
        hash ^= payload.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

function hashCommandRow(r: { label: string; commandID: string; inputMapping: string; outputMapping: string }): string {
    return computeSeedHash(JSON.stringify({
        label: r.label || "",
        commandID: r.commandID || "",
        inputMapping: r.inputMapping || "{}",
        outputMapping: r.outputMapping || "{}"
    }));
}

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

const supertagWidgetCache = new Map<string, SupertagWidgetSpec | null>();

function parseWidgetJson(raw: unknown): SupertagWidgetSpec | null {
    const str = String(raw || "").trim();
    if (!str) return null;
    try {
        const parsed = JSON.parse(str);
        if (!parsed || typeof parsed !== "object") return null;
        const draft = parsed.aggregateDraft && typeof parsed.aggregateDraft === "object"
            ? {
                attr: String(parsed.aggregateDraft.attr || "").trim(),
                fieldType: (parsed.aggregateDraft.fieldType || "checkbox") as AggregateFieldType,
                op: (parsed.aggregateDraft.op || "progress") as AggregateOp
            }
            : undefined;
        if (!parsed.type && !draft?.attr) return null;
        return {
            type: parsed.type || "attr_pill",
            attr: String(parsed.attr || "").trim(),
            fieldType: parsed.fieldType,
            op: parsed.op,
            aggregateDraft: draft
        };
    } catch {
        return null;
    }
}

export function getSupertagWidgetSync(tagName: string): SupertagWidgetSpec | null {
    const clean = (tagName || "").replace(/^#+/, "").trim().toLowerCase().split(/[\.\/]/)[0];
    if (!clean) return null;
    return supertagWidgetCache.get(clean) || null;
}

function hashSupertagRow(r: { supertag: string; manual: string; auto: string; schema: string; defaults?: string; widget?: string }): string {
    const payload: Record<string, string> = {
        supertag: r.supertag || "",
        manual: r.manual || "",
        auto: r.auto || "",
        schema: r.schema || "[]"
    };
    if (r.defaults && r.defaults !== "[]") {
        payload.defaults = r.defaults;
    }
    if (r.widget) {
        payload.widget = r.widget;
    }
    return computeSeedHash(JSON.stringify(payload));
}

/**
 * ⚡ IndexOS SQL-First 统一元数据底座
 *
 * 1. sys_registry_db: Layer 1 命令定义的 SQLite 查询缓存/镜像。
 * 2. command-db: Layer 2 命令绑定表，直接在 SQLite 内存就绪，并与插件 storage 保持双向持久化。
 * 3. supertag-db: Layer 3 超级标签绑定表，直接在 SQLite 内存就绪，并与插件 storage 保持双向持久化。
 *
 * 核心特性：内存 SQLite 启动即具备完整可用状态，所有通过界面进行的增删改均可直接生效并持久化。
 */
let initSystemTablesPromise: Promise<void> | null = null;

export async function initSystemTables(): Promise<void> {
    if (initSystemTablesPromise) return initSystemTablesPromise;

    initSystemTablesPromise = (async () => {
        const { db } = await getSqliteEngine();

    // 1. Layer 1 注册表
    db.run(`CREATE TABLE IF NOT EXISTS ${TABLE_REGISTRY} (
        id TEXT PRIMARY KEY,
        name TEXT,
        description TEXT,
        dispatch TEXT,
        params TEXT,
        constraints TEXT,
        meta TEXT
    );`);

    try {
        db.run(`DELETE FROM ${TABLE_REGISTRY} WHERE meta LIKE '%builtin%' OR meta IS NULL`);
    } catch (_) { /* ignore */ }

    const stmt = db.prepare(`INSERT OR REPLACE INTO ${TABLE_REGISTRY} (id, name, description, dispatch, params, constraints, meta) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const cmd of (commandsData as any).commands) {
        stmt.run([
            cmd.id,
            cmd.name,
            cmd.description || "",
            JSON.stringify(cmd.dispatch),
            JSON.stringify(cmd.params),
            JSON.stringify(cmd.constraints),
            JSON.stringify(cmd.meta)
        ]);
    }
    stmt.free();

    // 2. Layer 2 命令分身表 (command-db)
    db.run(`CREATE TABLE IF NOT EXISTS "${TABLE_COMMANDS}" (
        rowID TEXT PRIMARY KEY,
        "主键" TEXT,
        "Command ID" TEXT,
        "Input" TEXT,
        "Output" TEXT,
        "Composite" TEXT DEFAULT '',
        "Category" TEXT DEFAULT '',
        "SortOrder" INTEGER DEFAULT 1000,
        "Description" TEXT DEFAULT '',
        _seedHash TEXT DEFAULT '',
        _updated INTEGER
    );`);

    try {
        const pragma = db.exec(`PRAGMA table_info("${TABLE_COMMANDS}");`);
        const cols = (pragma[0]?.values || []).map((v: any) => String(v[1]));
        if (!cols.includes("Composite")) {
            db.run(`ALTER TABLE "${TABLE_COMMANDS}" ADD COLUMN "Composite" TEXT DEFAULT '';`);
        }
        if (!cols.includes("Category")) {
            db.run(`ALTER TABLE "${TABLE_COMMANDS}" ADD COLUMN "Category" TEXT DEFAULT '';`);
        }
        if (!cols.includes("SortOrder")) {
            db.run(`ALTER TABLE "${TABLE_COMMANDS}" ADD COLUMN "SortOrder" INTEGER DEFAULT 1000;`);
        }
        if (!cols.includes("Description")) {
            db.run(`ALTER TABLE "${TABLE_COMMANDS}" ADD COLUMN "Description" TEXT DEFAULT '';`);
        }
        if (!cols.includes("_seedHash")) {
            db.run(`ALTER TABLE "${TABLE_COMMANDS}" ADD COLUMN _seedHash TEXT DEFAULT '';`);
        }
    } catch (_) {}

    // 3. Layer 3 超级标签绑定表 (supertag-db)
    db.run(`CREATE TABLE IF NOT EXISTS "${TABLE_SUPERTAGS}" (
        rowID TEXT PRIMARY KEY,
        "主键" TEXT,
        "Manual" TEXT,
        "Auto" TEXT,
        "Related av" TEXT,
        "Schema" TEXT DEFAULT '[]',
        "Defaults" TEXT DEFAULT '[]',
        "Scope" TEXT DEFAULT 'entity',
        "SortOrder" INTEGER DEFAULT 1000,
        "Description" TEXT DEFAULT '',
        "Widget" TEXT DEFAULT '',
        _seedHash TEXT DEFAULT '',
        _updated INTEGER
    );`);

    try {
        const pragma = db.exec(`PRAGMA table_info("${TABLE_SUPERTAGS}");`);
        const cols = (pragma[0]?.values || []).map((v: any) => String(v[1]));
        if (!cols.includes("Schema")) {
            db.run(`ALTER TABLE "${TABLE_SUPERTAGS}" ADD COLUMN "Schema" TEXT DEFAULT '[]';`);
        }
        if (!cols.includes("Defaults")) {
            db.run(`ALTER TABLE "${TABLE_SUPERTAGS}" ADD COLUMN "Defaults" TEXT DEFAULT '[]';`);
        }
        if (!cols.includes("Scope")) {
            db.run(`ALTER TABLE "${TABLE_SUPERTAGS}" ADD COLUMN "Scope" TEXT DEFAULT 'entity';`);
        }
        if (!cols.includes("SortOrder")) {
            db.run(`ALTER TABLE "${TABLE_SUPERTAGS}" ADD COLUMN "SortOrder" INTEGER DEFAULT 1000;`);
        }
        if (!cols.includes("Description")) {
            db.run(`ALTER TABLE "${TABLE_SUPERTAGS}" ADD COLUMN "Description" TEXT DEFAULT '';`);
        }
        if (!cols.includes("Widget")) {
            db.run(`ALTER TABLE "${TABLE_SUPERTAGS}" ADD COLUMN "Widget" TEXT DEFAULT '';`);
        }
        if (!cols.includes("_seedHash")) {
            db.run(`ALTER TABLE "${TABLE_SUPERTAGS}" ADD COLUMN _seedHash TEXT DEFAULT '';`);
        }
    } catch (_) {}

    // 3.5 Layer 4 后台自动化任务表 (background-tasks)
    db.run(`CREATE TABLE IF NOT EXISTS "${TABLE_BACKGROUND}" (
        rowID TEXT PRIMARY KEY,
        name TEXT,
        enabled INTEGER DEFAULT 1,
        triggerType TEXT,
        triggerConfig TEXT,
        commandIds TEXT,
        commandParams TEXT,
        lastRunTime INTEGER DEFAULT 0,
        lastStatus TEXT DEFAULT 'idle',
        lastError TEXT DEFAULT '',
        _updated INTEGER
    );`);

    // 3.6 AV 数据库局部配置表 (av-config-db：仅存大纲联动与继承规则，按 avId 索引)
    db.run(`CREATE TABLE IF NOT EXISTS "${TABLE_AV_CONFIGS}" (
        avId TEXT PRIMARY KEY,
        inheritanceRules TEXT DEFAULT '[]',
        linkedListIds TEXT DEFAULT '[]',
        _updated INTEGER
    );`);

    // 4. 尝试从本地插件持久化配置 (indexos-meta.json) 载入数据
    let loadedMeta: any = null;
    try {
        if (plugin?.loadData) {
            loadedMeta = await plugin.loadData(STORAGE_KEY);
        }
    } catch (e) {
        console.warn("[SystemTables] Failed to load meta from plugin storage:", e);
    }

    let metaNeedsPersist = false;

    // 填充 command-db (支持 seedHash 静默合并)
    const cmdCountRes = db.exec(`SELECT count(*) FROM "${TABLE_COMMANDS}"`);
    const cmdCount = cmdCountRes[0]?.values[0]?.[0] || 0;
    if (cmdCount === 0) {
        const seedCmdMap = new Map(getSeedCommandRows().map(s => [s.rowID, s]));
        const mergedCmds: any[] = [];

        if (loadedMeta?.commands && Array.isArray(loadedMeta.commands) && loadedMeta.commands.length > 0) {
            for (const raw of loadedMeta.commands) {
                const normalized = {
                    rowID: String(raw.rowID || ""),
                    label: String(raw.label || raw["主键"] || ""),
                    commandID: String(raw.commandID || raw["Command ID"] || ""),
                    inputMapping: String(raw.inputMapping || raw["Input"] || "{}"),
                    outputMapping: String(raw.outputMapping || raw["Output"] || "{}"),
                    composite: String(raw.composite || raw["Composite"] || ""),
                    category: String(raw.category || raw["Category"] || ""),
                    sortOrder: typeof raw.sortOrder === "number" ? raw.sortOrder : Number(raw["SortOrder"] ?? 1000),
                    description: String(raw.description || raw["Description"] || ""),
                    seedHash: String(raw.seedHash || ""),
                    _updated: Number(raw._updated || Date.now())
                };
                if (normalized.commandID === "index.addSupertag" || normalized.commandID === "index.removeSupertag") {
                    metaNeedsPersist = true;
                    continue;
                }
                const currentHash = hashCommandRow(normalized);
                const seed = seedCmdMap.get(normalized.rowID);

                if (seed) {
                    const seedNorm = {
                        rowID: seed.rowID,
                        label: seed.label,
                        commandID: seed.commandID,
                        inputMapping: seed.inputMapping || "{}",
                        outputMapping: seed.outputMapping || "{}",
                        composite: (seed as any).composite || "",
                        seedHash: "",
                        _updated: Date.now()
                    };
                    const latestHash = hashCommandRow(seedNorm);
                    seedNorm.seedHash = latestHash;
                    seedCmdMap.delete(normalized.rowID);

                    if (!normalized.seedHash || (normalized.seedHash === currentHash && latestHash !== currentHash)) {
                        mergedCmds.push({
                            ...seedNorm,
                            category: normalized.category,
                            sortOrder: normalized.sortOrder,
                            description: normalized.description
                        });
                        metaNeedsPersist = true;
                        continue;
                    }
                    if (normalized.seedHash !== currentHash && normalized.seedHash !== latestHash) {
                        pendingCommandUpdates.add(normalized.rowID);
                    }
                    mergedCmds.push(normalized);
                } else {
                    // 若是未定制过的旧版官方种子被移出 core，则静默清理；用户自建或已定制的保留
                    if (normalized.seedHash && normalized.seedHash === currentHash) {
                        metaNeedsPersist = true;
                        continue;
                    }
                    mergedCmds.push(normalized);
                }
            }
            for (const seed of seedCmdMap.values()) {
                const seedNorm = {
                    rowID: seed.rowID,
                    label: seed.label,
                    commandID: seed.commandID,
                    inputMapping: seed.inputMapping || "{}",
                    outputMapping: seed.outputMapping || "{}",
                    composite: (seed as any).composite || "",
                    seedHash: "",
                    _updated: Date.now()
                };
                seedNorm.seedHash = hashCommandRow(seedNorm);
                mergedCmds.push(seedNorm);
                metaNeedsPersist = true;
            }
        } else {
            for (const seed of seedCmdMap.values()) {
                const seedNorm = {
                    rowID: seed.rowID,
                    label: seed.label,
                    commandID: seed.commandID,
                    inputMapping: seed.inputMapping || "{}",
                    outputMapping: seed.outputMapping || "{}",
                    composite: (seed as any).composite || "",
                    seedHash: "",
                    _updated: Date.now()
                };
                seedNorm.seedHash = hashCommandRow(seedNorm);
                mergedCmds.push(seedNorm);
            }
        }

        const insCmd = db.prepare(`INSERT OR REPLACE INTO "${TABLE_COMMANDS}" (rowID, "主键", "Command ID", "Input", "Output", "Composite", "Category", "SortOrder", "Description", _seedHash, _updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const r of mergedCmds) {
            insCmd.run([r.rowID, r.label, r.commandID, r.inputMapping, r.outputMapping, r.composite, r.category || "", Number(r.sortOrder ?? 1000), r.description || "", r.seedHash, r._updated]);
        }
        insCmd.free();
    }

    // 填充 supertag-db (支持 seedHash 静默合并，保留用户 relatedAv 与定制内容)
    const tagCountRes = db.exec(`SELECT count(*) FROM "${TABLE_SUPERTAGS}"`);
    const tagCount = tagCountRes[0]?.values[0]?.[0] || 0;
    if (tagCount === 0) {
        const seedTagMap = new Map(getSeedSupertagRows().map(s => [s.rowID, s]));
        const mergedTags: any[] = [];

        if (loadedMeta?.supertags && Array.isArray(loadedMeta.supertags) && loadedMeta.supertags.length > 0) {
            for (const raw of loadedMeta.supertags) {
                const seed = seedTagMap.get(raw.rowID);
                const normalized = {
                    rowID: String(raw.rowID || ""),
                    supertag: String(raw.supertag || raw["主键"] || ""),
                    manual: String(raw.manual || raw["Manual"] || ""),
                    auto: String(raw.auto || raw["Auto"] || ""),
                    relatedAv: String(raw.relatedAv || raw["Related av"] || ""),
                    schema: String(raw.schema || raw["Schema"] || "[]"),
                    defaults: String(raw.defaults || raw["Defaults"] || "[]"),
                    scope: (raw.scope || raw["Scope"] || seed?.scope || "entity") as SupertagScope,
                    sortOrder: Number(raw.sortOrder ?? raw["SortOrder"] ?? seed?.sortOrder ?? 1000),
                    description: String(raw.description || raw["Description"] || seed?.description || ""),
                    widget: String(raw.widget || raw["Widget"] || ""),
                    seedHash: String(raw.seedHash || ""),
                    _updated: Number(raw._updated || Date.now())
                };
                const currentHash = hashSupertagRow(normalized);

                if (seed) {
                    const seedNorm = {
                        rowID: seed.rowID,
                        supertag: seed.supertag,
                        manual: seed.manual || "",
                        auto: seed.auto || seed.conditional || "",
                        relatedAv: normalized.relatedAv,
                        schema: seed.schema || "[]",
                        defaults: seed.defaults || "[]",
                        scope: normalized.scope,
                        sortOrder: normalized.sortOrder,
                        description: normalized.description || seed.description || "",
                        widget: seed.widget || "",
                        seedHash: "",
                        _updated: Date.now()
                    };
                    const latestHash = hashSupertagRow(seedNorm);
                    seedNorm.seedHash = latestHash;
                    seedTagMap.delete(normalized.rowID);

                    if (!normalized.seedHash || (normalized.seedHash === currentHash && latestHash !== currentHash)) {
                        mergedTags.push(seedNorm);
                        metaNeedsPersist = true;
                        continue;
                    }
                    if (normalized.seedHash !== currentHash && normalized.seedHash !== latestHash) {
                        pendingSupertagUpdates.add(normalized.supertag.trim().toLowerCase());
                    }
                    mergedTags.push(normalized);
                } else {
                    if (normalized.seedHash && normalized.seedHash === currentHash) {
                        metaNeedsPersist = true;
                        continue;
                    }
                    mergedTags.push(normalized);
                }
            }
            for (const seed of seedTagMap.values()) {
                const seedNorm = {
                    rowID: seed.rowID,
                    supertag: seed.supertag,
                    manual: seed.manual || "",
                    auto: seed.auto || seed.conditional || "",
                    relatedAv: "",
                    schema: seed.schema || "[]",
                    defaults: seed.defaults || "[]",
                    scope: (seed.scope || "entity") as SupertagScope,
                    sortOrder: seed.sortOrder ?? 1000,
                    description: seed.description || "",
                    widget: seed.widget || "",
                    seedHash: "",
                    _updated: Date.now()
                };
                seedNorm.seedHash = hashSupertagRow(seedNorm);
                mergedTags.push(seedNorm);
                metaNeedsPersist = true;
            }
        } else {
            for (const seed of seedTagMap.values()) {
                const seedNorm = {
                    rowID: seed.rowID,
                    supertag: seed.supertag,
                    manual: seed.manual || "",
                    auto: seed.auto || seed.conditional || "",
                    relatedAv: "",
                    schema: seed.schema || "[]",
                    defaults: seed.defaults || "[]",
                    scope: (seed.scope || "entity") as SupertagScope,
                    sortOrder: seed.sortOrder ?? 1000,
                    description: seed.description || "",
                    widget: seed.widget || "",
                    seedHash: "",
                    _updated: Date.now()
                };
                seedNorm.seedHash = hashSupertagRow(seedNorm);
                mergedTags.push(seedNorm);
            }
        }

        const insTag = db.prepare(`INSERT OR REPLACE INTO "${TABLE_SUPERTAGS}" (rowID, "主键", "Manual", "Auto", "Related av", "Schema", "Defaults", "Scope", "SortOrder", "Description", "Widget", _seedHash, _updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const r of mergedTags) {
            insTag.run([r.rowID, r.supertag, r.manual, r.auto, r.relatedAv, r.schema, r.defaults, r.scope, r.sortOrder, r.description || "", r.widget || "", r.seedHash, r._updated]);
            const cleanT = String(r.supertag || "").replace(/^#+/, "").trim().toLowerCase();
            if (cleanT) supertagWidgetCache.set(cleanT, parseWidgetJson(r.widget));
        }
        insTag.free();
    } else {
        const widgetRows = db.exec(`SELECT "主键", "Widget" FROM "${TABLE_SUPERTAGS}"`);
        for (const row of (widgetRows[0]?.values || [])) {
            const cleanT = String(row[0] || "").replace(/^#+/, "").trim().toLowerCase();
            if (cleanT) supertagWidgetCache.set(cleanT, parseWidgetJson(row[1]));
        }
    }

    // 填充 background-tasks
    const bgCountRes = db.exec(`SELECT count(*) FROM "${TABLE_BACKGROUND}"`);
    const bgCount = bgCountRes[0]?.values[0]?.[0] || 0;
    if (bgCount === 0 && loadedMeta?.backgroundTasks && Array.isArray(loadedMeta.backgroundTasks) && loadedMeta.backgroundTasks.length > 0) {
        const insBg = db.prepare(`INSERT OR REPLACE INTO "${TABLE_BACKGROUND}" (rowID, name, enabled, triggerType, triggerConfig, commandIds, commandParams, lastRunTime, lastStatus, lastError, _updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const r of loadedMeta.backgroundTasks) {
            insBg.run([
                r.rowID || r.id,
                r.name || "",
                r.enabled === false || r.enabled === 0 ? 0 : 1,
                r.triggerType || "cron",
                typeof r.triggerConfig === "string" ? r.triggerConfig : JSON.stringify(r.triggerConfig || {}),
                typeof r.commandIds === "string" ? r.commandIds : JSON.stringify(r.commandIds || []),
                typeof r.commandParams === "string" ? r.commandParams : JSON.stringify(r.commandParams || {}),
                Number(r.lastRunTime || 0),
                String(r.lastStatus || "idle"),
                String(r.lastError || ""),
                Number(r._updated || Date.now())
            ]);
        }
        insBg.free();
    }

    // 填充 av-config-db
    const avCfgCountRes = db.exec(`SELECT count(*) FROM "${TABLE_AV_CONFIGS}"`);
    const avCfgCount = avCfgCountRes[0]?.values[0]?.[0] || 0;
    if (avCfgCount === 0 && loadedMeta?.avConfigs && Array.isArray(loadedMeta.avConfigs) && loadedMeta.avConfigs.length > 0) {
        const insAv = db.prepare(`INSERT OR REPLACE INTO "${TABLE_AV_CONFIGS}" (avId, inheritanceRules, linkedListIds, _updated) VALUES (?, ?, ?, ?)`);
        for (const r of loadedMeta.avConfigs) {
            if (!r.avId) continue;
            insAv.run([
                String(r.avId),
                typeof r.inheritanceRules === "string" ? r.inheritanceRules : JSON.stringify(r.inheritanceRules || []),
                typeof r.linkedListIds === "string" ? r.linkedListIds : JSON.stringify(r.linkedListIds || []),
                Number(r._updated || Date.now())
            ]);
        }
        insAv.free();
    }

    if (metaNeedsPersist) {
        await saveMetaToStorage();
    } else {
        await saveDatabaseToDisk();
    }
    })();

    return initSystemTablesPromise;
}

/**
 * 将当前 SQLite 内存中的 command-db 与 supertag-db 状态持久化到插件 Storage
 */
export async function saveMetaToStorage() {
    try {
        const { db } = await getSqliteEngine();
        const cmdRes = db.exec(`SELECT rowID, "主键", "Command ID", "Input", "Output", "Composite", "Category", "SortOrder", "Description", _seedHash, _updated FROM "${TABLE_COMMANDS}"`);
        const tagRes = db.exec(`SELECT rowID, "主键", "Manual", "Auto", "Related av", "Schema", "Defaults", "Scope", "SortOrder", "Description", "Widget", _seedHash, _updated FROM "${TABLE_SUPERTAGS}"`);
        const bgRes = db.exec(`SELECT rowID, name, enabled, triggerType, triggerConfig, commandIds, commandParams, lastRunTime, lastStatus, lastError, _updated FROM "${TABLE_BACKGROUND}"`);
        const avCfgRes = db.exec(`SELECT avId, inheritanceRules, linkedListIds, _updated FROM "${TABLE_AV_CONFIGS}"`);

        const commands = (cmdRes[0]?.values || []).map((v: any[]) => ({
            rowID: String(v[0] || ""),
            label: String(v[1] || ""),
            commandID: String(v[2] || ""),
            inputMapping: String(v[3] || "{}"),
            outputMapping: String(v[4] || "{}"),
            composite: String(v[5] || ""),
            category: String(v[6] || ""),
            sortOrder: Number(v[7] ?? 1000),
            description: String(v[8] || ""),
            seedHash: String(v[9] || ""),
            _updated: Number(v[10] || Date.now())
        }));

        const supertags = (tagRes[0]?.values || []).map((v: any[]) => ({
            rowID: String(v[0] || ""),
            supertag: String(v[1] || ""),
            manual: String(v[2] || ""),
            auto: String(v[3] || ""),
            relatedAv: String(v[4] || ""),
            schema: String(v[5] || "[]"),
            defaults: String(v[6] || "[]"),
            scope: (v[7] || "entity") as SupertagScope,
            sortOrder: Number(v[8] ?? 1000),
            description: String(v[9] || ""),
            widget: String(v[10] || ""),
            seedHash: String(v[11] || ""),
            _updated: Number(v[12] || Date.now())
        }));

        const backgroundTasks = (bgRes[0]?.values || []).map((v: any[]) => ({
            rowID: String(v[0] || ""),
            name: String(v[1] || ""),
            enabled: Number(v[2]) !== 0,
            triggerType: String(v[3] || "cron"),
            triggerConfig: String(v[4] || "{}"),
            commandIds: String(v[5] || "[]"),
            commandParams: String(v[6] || "{}"),
            lastRunTime: Number(v[7] || 0),
            lastStatus: String(v[8] || "idle"),
            lastError: String(v[9] || ""),
            _updated: Number(v[10] || Date.now())
        }));

        const avConfigs = (avCfgRes[0]?.values || []).map((v: any[]) => {
            let inheritanceRules: InheritanceRule[] = [];
            let linkedListIds: string[] = [];
            try { inheritanceRules = JSON.parse(String(v[1] || "[]")); } catch {}
            try { linkedListIds = JSON.parse(String(v[2] || "[]")); } catch {}
            return {
                avId: String(v[0] || ""),
                inheritanceRules: Array.isArray(inheritanceRules) ? inheritanceRules : [],
                linkedListIds: Array.isArray(linkedListIds) ? linkedListIds : [],
                _updated: Number(v[3] || Date.now())
            };
        });

        if (plugin?.saveData) {
            await plugin.saveData(STORAGE_KEY, { commands, supertags, backgroundTasks, avConfigs, version: "2.0.0", updatedAt: Date.now() });
        }
        await saveDatabaseToDisk();
    } catch (err) {
        console.error("[SystemTables] Failed to save meta to storage:", err);
    }
}

export function hasCommandSeedUpdate(rowID: string): boolean {
    return pendingCommandUpdates.has(rowID);
}

export function hasSupertagSeedUpdate(tagName: string): boolean {
    return pendingSupertagUpdates.has(tagName.replace(/^#/, "").trim().toLowerCase());
}

export async function applySupertagSeedUpdate(tagName: string): Promise<boolean> {
    const cleanTag = tagName.replace(/^#/, "").trim().toLowerCase();
    const seed = getSeedSupertagRows().find(r => r.supertag.toLowerCase() === cleanTag);
    if (!seed) return false;

    const { db } = await getSqliteEngine();
    let relatedAv = "";
    try {
        const res = db.exec(`SELECT "Related av" FROM "${TABLE_SUPERTAGS}" WHERE rowID = '${seed.rowID}' OR lower("主键") = '${cleanTag}' LIMIT 1`);
        if (res?.[0]?.values?.[0]?.[0]) {
            relatedAv = String(res[0].values[0][0]);
        }
    } catch {}

    const seedNorm = {
        rowID: seed.rowID,
        supertag: seed.supertag,
        manual: seed.manual || "",
        auto: seed.auto || seed.conditional || "",
        relatedAv,
        schema: seed.schema || "[]",
        defaults: seed.defaults || "[]",
        widget: seed.widget || "",
        seedHash: "",
        _updated: Date.now()
    };
    seedNorm.seedHash = hashSupertagRow(seedNorm);

    const stmt = db.prepare(`INSERT OR REPLACE INTO "${TABLE_SUPERTAGS}" (rowID, "主键", "Manual", "Auto", "Related av", "Schema", "Defaults", "Widget", _seedHash, _updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    stmt.run([seedNorm.rowID, seedNorm.supertag, seedNorm.manual, seedNorm.auto, seedNorm.relatedAv, seedNorm.schema, seedNorm.defaults, seedNorm.widget, seedNorm.seedHash, seedNorm._updated]);
    stmt.free();
    supertagWidgetCache.set(cleanTag, parseWidgetJson(seedNorm.widget));

    pendingSupertagUpdates.delete(cleanTag);
    await saveMetaToStorage();

    const { refreshSupertagRegistry } = await import("../utils/sync-service");
    await refreshSupertagRegistry();
    return true;
}

/** 读取指定 Supertag 的默认属性值与 Subtag 规则 */
export async function getSupertagDefaults(tagName: string): Promise<TagDefaultRule[]> {
    const cleanTag = tagName.replace(/^#+/, "").trim().toLowerCase();
    if (!cleanTag) return [];
    await initSystemTables();
    const { db } = await getSqliteEngine();
    const res = db.exec(
        `SELECT "Defaults" FROM "${TABLE_SUPERTAGS}" WHERE lower("主键") = ? OR lower("主键") = ? LIMIT 1`,
        [cleanTag, `#${cleanTag}`]
    );
    const raw = res?.[0]?.values?.[0]?.[0];
    if (!raw) return [];
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed : [];
}

/** 保存指定 Supertag 的默认属性值与 Subtag 规则到 supertag-db */
export async function saveSupertagDefaults(tagName: string, rules: TagDefaultRule[], relatedAv?: string): Promise<void> {
    const cleanTag = tagName.replace(/^#+/, "").trim().toLowerCase();
    if (!cleanTag) return;
    await initSystemTables();
    const { db } = await getSqliteEngine();
    const json = JSON.stringify(rules || []);
    const now = Date.now();

    const existing = db.exec(
        `SELECT rowID FROM "${TABLE_SUPERTAGS}" WHERE lower("主键") = ? OR lower("主键") = ? LIMIT 1`,
        [cleanTag, `#${cleanTag}`]
    );
    if (existing?.[0]?.values?.length) {
        if (relatedAv) {
            db.run(
                `UPDATE "${TABLE_SUPERTAGS}" SET "Defaults" = ?, "Related av" = ?, _updated = ? WHERE lower("主键") = ? OR lower("主键") = ?`,
                [json, relatedAv, now, cleanTag, `#${cleanTag}`]
            );
        } else {
            db.run(
                `UPDATE "${TABLE_SUPERTAGS}" SET "Defaults" = ?, _updated = ? WHERE lower("主键") = ? OR lower("主键") = ?`,
                [json, now, cleanTag, `#${cleanTag}`]
            );
        }
    } else {
        db.run(
            `INSERT INTO "${TABLE_SUPERTAGS}" (rowID, "主键", "Manual", "Auto", "Related av", "Schema", "Defaults", _seedHash, _updated) VALUES (?, ?, '', '', ?, '[]', ?, '', ?)`,
            [`tag_${now}_${cleanTag}`, cleanTag, relatedAv || "", json, now]
        );
    }
    await saveMetaToStorage();
}

/** 批量读取所有 Supertag 的 Defaults 规则（用于解析 Subtag 列表） */
export async function getAllSupertagDefaultsMap(): Promise<Map<string, { relatedAv: string; rules: TagDefaultRule[] }>> {
    await initSystemTables();
    const { db } = await getSqliteEngine();
    const res = db.exec(`SELECT "主键", "Related av", "Defaults" FROM "${TABLE_SUPERTAGS}"`);
    const map = new Map<string, { relatedAv: string; rules: TagDefaultRule[] }>();
    for (const row of res?.[0]?.values || []) {
        const tag = String(row[0] || "").replace(/^#+/, "").trim().toLowerCase();
        if (!tag) continue;
        const relatedAv = String(row[1] || "").trim();
        let rules: TagDefaultRule[] = [];
        try {
            const parsed = JSON.parse(String(row[2] || "[]"));
            if (Array.isArray(parsed)) rules = parsed;
        } catch {}
        map.set(tag, { relatedAv, rules });
    }
    return map;
}

/** 读取指定 AV 数据库的局部联动配置（大纲继承规则 & 关联列表 ID） */
export async function getAvConfig(avId: string): Promise<AvConfig> {
    const cleanAvId = (avId || "").trim();
    if (!cleanAvId) return { avId: "", inheritanceRules: [], linkedListIds: [] };
    await initSystemTables();
    const { db } = await getSqliteEngine();
    const res = db.exec(
        `SELECT inheritanceRules, linkedListIds FROM "${TABLE_AV_CONFIGS}" WHERE avId = ? LIMIT 1`,
        [cleanAvId]
    );
    if (!res?.[0]?.values?.length) {
        return { avId: cleanAvId, inheritanceRules: [], linkedListIds: [] };
    }
    const row = res[0].values[0];
    let inheritanceRules: InheritanceRule[] = [];
    let linkedListIds: string[] = [];
    try { inheritanceRules = JSON.parse(String(row[0] || "[]")); } catch {}
    try { linkedListIds = JSON.parse(String(row[1] || "[]")); } catch {}
    return {
        avId: cleanAvId,
        inheritanceRules: Array.isArray(inheritanceRules) ? inheritanceRules : [],
        linkedListIds: Array.isArray(linkedListIds) ? linkedListIds : []
    };
}

/** 保存指定 AV 数据库的局部联动配置到 av-config-db */
export async function saveAvConfig(
    avId: string,
    patch: { inheritanceRules?: InheritanceRule[]; linkedListIds?: string[] }
): Promise<AvConfig> {
    const cleanAvId = (avId || "").trim();
    if (!cleanAvId) return { avId: "", inheritanceRules: [], linkedListIds: [] };
    const current = await getAvConfig(cleanAvId);
    const next: AvConfig = {
        avId: cleanAvId,
        inheritanceRules: patch.inheritanceRules !== undefined ? patch.inheritanceRules : current.inheritanceRules,
        linkedListIds: patch.linkedListIds !== undefined ? patch.linkedListIds : current.linkedListIds
    };
    const { db } = await getSqliteEngine();
    db.run(
        `INSERT OR REPLACE INTO "${TABLE_AV_CONFIGS}" (avId, inheritanceRules, linkedListIds, _updated) VALUES (?, ?, ?, ?)`,
        [cleanAvId, JSON.stringify(next.inheritanceRules), JSON.stringify(next.linkedListIds), Date.now()]
    );
    await saveMetaToStorage();
    return next;
}

/** 批量更新 Supertag 的推荐分类 (Scope) 与排序权重 (SortOrder) */
export async function updateSupertagLayout(
    updates: Array<{ tagName: string; scope: SupertagScope; sortOrder: number }>
): Promise<void> {
    if (!Array.isArray(updates) || updates.length === 0) return;
    await initSystemTables();
    const { db } = await getSqliteEngine();
    const now = Date.now();

    for (const item of updates) {
        const cleanTag = (item.tagName || "").replace(/^#+/, "").trim().toLowerCase();
        if (!cleanTag) continue;
        const existing = db.exec(
            `SELECT rowID FROM "${TABLE_SUPERTAGS}" WHERE lower("主键") = ? OR lower("主键") = ? LIMIT 1`,
            [cleanTag, `#${cleanTag}`]
        );
        if (existing?.[0]?.values?.length) {
            db.run(
                `UPDATE "${TABLE_SUPERTAGS}" SET "Scope" = ?, "SortOrder" = ?, _updated = ? WHERE lower("主键") = ? OR lower("主键") = ?`,
                [item.scope, item.sortOrder, now, cleanTag, `#${cleanTag}`]
            );
        } else {
            db.run(
                `INSERT INTO "${TABLE_SUPERTAGS}" (rowID, "主键", "Manual", "Auto", "Related av", "Schema", "Defaults", "Scope", "SortOrder", _seedHash, _updated) VALUES (?, ?, '', '', '', '[]', '[]', ?, ?, '', ?)`,
                [`tag_${now}_${cleanTag}`, cleanTag, item.scope, item.sortOrder, now]
            );
        }
    }
    await saveMetaToStorage();
}

export function normalizeCommandCategory(raw?: string): CommandCategory {
    if (raw === "attribute") return "attribute";
    if (raw === "view") return "view";
    return "content";
}

export async function getCommandLayoutMap(): Promise<Map<string, { category: CommandCategory; sortOrder: number }>> {
    await initSystemTables();
    const { db } = await getSqliteEngine();
    const res = db.exec(`SELECT rowID, "Command ID", "Category", "SortOrder" FROM "${TABLE_COMMANDS}"`);
    const map = new Map<string, { category: CommandCategory; sortOrder: number }>();
    for (const v of (res[0]?.values || [])) {
        const rowId = String(v[0] || "").trim();
        const cmdId = String(v[1] || "").trim();
        const rawCat = String(v[2] || "").trim();
        const sortOrder = Number(v[3] ?? 1000);
        if (!rawCat && sortOrder === 1000) continue;
        const entry = {
            category: rawCat ? normalizeCommandCategory(rawCat) : ("" as any),
            sortOrder
        };
        if (cmdId) map.set(cmdId.toLowerCase(), entry);
        if (rowId) map.set(rowId.toLowerCase(), entry);
    }
    return map;
}

/** 批量更新命令的展示分类 (Category) 与排序权重 (SortOrder) */
export async function updateCommandLayout(
    updates: Array<{ commandId: string; category: CommandCategory; sortOrder: number }>
): Promise<void> {
    if (!Array.isArray(updates) || updates.length === 0) return;
    await initSystemTables();
    const { db } = await getSqliteEngine();
    const now = Date.now();

    for (const item of updates) {
        const cleanId = (item.commandId || "").trim().toLowerCase();
        if (!cleanId) continue;
        const existing = db.exec(
            `SELECT rowID FROM "${TABLE_COMMANDS}" WHERE lower("Command ID") = ? OR lower(rowID) = ? LIMIT 1`,
            [cleanId, cleanId]
        );
        if (existing?.[0]?.values?.length) {
            db.run(
                `UPDATE "${TABLE_COMMANDS}" SET "Category" = ?, "SortOrder" = ?, _updated = ? WHERE lower("Command ID") = ? OR lower(rowID) = ?`,
                [item.category, item.sortOrder, now, cleanId, cleanId]
            );
        }
    }
    await saveMetaToStorage();
}

export async function saveSupertagWidget(
    tagName: string,
    widget: SupertagWidgetSpec | null
): Promise<void> {
    const cleanTag = (tagName || "").replace(/^#+/, "").trim().toLowerCase().split(/[\.\/]/)[0];
    if (!cleanTag) return;

    await initSystemTables();
    const { db } = await getSqliteEngine();
    const widgetJson = widget ? JSON.stringify(widget) : "";
    const now = Date.now();

    const res = db.exec(
        `SELECT rowID FROM "${TABLE_SUPERTAGS}" WHERE lower("主键") = ? OR lower("主键") = ? LIMIT 1`,
        [cleanTag, `#${cleanTag}`]
    );
    if (res?.[0]?.values?.length) {
        db.run(
            `UPDATE "${TABLE_SUPERTAGS}" SET "Widget" = ?, _updated = ? WHERE lower("主键") = ? OR lower("主键") = ?`,
            [widgetJson, now, cleanTag, `#${cleanTag}`]
        );
    } else {
        const rowID = `tag_${now}_${cleanTag}`;
        db.run(
            `INSERT INTO "${TABLE_SUPERTAGS}" (rowID, "主键", "Manual", "Auto", "Related av", "Schema", "Defaults", "Scope", "SortOrder", "Description", "Widget", _seedHash, _updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [rowID, cleanTag, "", "", "", "[]", "[]", "entity", 1000, "", widgetJson, "", now]
        );
    }

    supertagWidgetCache.set(cleanTag, widget);
    await saveMetaToStorage();
}

/**
 * Returns the table names for other modules to use.
 */
export function getSystemTableNames() {
    return {
        registry: TABLE_REGISTRY,
        commands: TABLE_COMMANDS,
        supertags: TABLE_SUPERTAGS,
        backgroundTasks: TABLE_BACKGROUND,
        avConfigs: TABLE_AV_CONFIGS
    };
}
