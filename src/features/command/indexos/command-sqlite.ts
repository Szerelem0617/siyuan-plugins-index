import { getSqliteEngine, saveDatabaseToDisk } from "../../sqlite/sqlite-manager";
import commandsData from "../registry/builtin";
import { getSeedCommandRows, getSeedSupertagRows } from "./seed-data";
import { plugin } from "../../../shared/utils";

const TABLE_REGISTRY = "sys_registry_db";
const TABLE_COMMANDS = "command-db";
const TABLE_SUPERTAGS = "supertag-db";
const TABLE_BACKGROUND = "background-tasks";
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

function hashSupertagRow(r: { supertag: string; manual: string; auto: string; schema: string }): string {
    return computeSeedHash(JSON.stringify({
        supertag: r.supertag || "",
        manual: r.manual || "",
        auto: r.auto || "",
        schema: r.schema || "[]"
    }));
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
        _seedHash TEXT DEFAULT '',
        _updated INTEGER
    );`);

    try {
        const pragma = db.exec(`PRAGMA table_info("${TABLE_COMMANDS}");`);
        const cols = (pragma[0]?.values || []).map((v: any) => String(v[1]));
        if (!cols.includes("Composite")) {
            db.run(`ALTER TABLE "${TABLE_COMMANDS}" ADD COLUMN "Composite" TEXT DEFAULT '';`);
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
        _seedHash TEXT DEFAULT '',
        _updated INTEGER
    );`);

    try {
        const pragma = db.exec(`PRAGMA table_info("${TABLE_SUPERTAGS}");`);
        const cols = (pragma[0]?.values || []).map((v: any) => String(v[1]));
        if (!cols.includes("Schema")) {
            db.run(`ALTER TABLE "${TABLE_SUPERTAGS}" ADD COLUMN "Schema" TEXT DEFAULT '[]';`);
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
                    seedHash: String(raw.seedHash || ""),
                    _updated: Number(raw._updated || Date.now())
                };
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

                    if (normalized.seedHash && normalized.seedHash === currentHash && latestHash !== currentHash) {
                        mergedCmds.push(seedNorm);
                        metaNeedsPersist = true;
                        continue;
                    }
                    if (!normalized.seedHash && latestHash === currentHash) {
                        normalized.seedHash = latestHash;
                        metaNeedsPersist = true;
                    } else if (latestHash !== currentHash) {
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

        const insCmd = db.prepare(`INSERT OR REPLACE INTO "${TABLE_COMMANDS}" (rowID, "主键", "Command ID", "Input", "Output", "Composite", _seedHash, _updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const r of mergedCmds) {
            insCmd.run([r.rowID, r.label, r.commandID, r.inputMapping, r.outputMapping, r.composite, r.seedHash, r._updated]);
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
                const normalized = {
                    rowID: String(raw.rowID || ""),
                    supertag: String(raw.supertag || raw["主键"] || ""),
                    manual: String(raw.manual || raw["Manual"] || ""),
                    auto: String(raw.auto || raw["Auto"] || ""),
                    relatedAv: String(raw.relatedAv || raw["Related av"] || ""),
                    schema: String(raw.schema || raw["Schema"] || "[]"),
                    seedHash: String(raw.seedHash || ""),
                    _updated: Number(raw._updated || Date.now())
                };
                const currentHash = hashSupertagRow(normalized);
                const seed = seedTagMap.get(normalized.rowID);

                if (seed) {
                    const seedNorm = {
                        rowID: seed.rowID,
                        supertag: seed.supertag,
                        manual: seed.manual || "",
                        auto: seed.auto || seed.conditional || "",
                        relatedAv: normalized.relatedAv,
                        schema: seed.schema || "[]",
                        seedHash: "",
                        _updated: Date.now()
                    };
                    const latestHash = hashSupertagRow(seedNorm);
                    seedNorm.seedHash = latestHash;
                    seedTagMap.delete(normalized.rowID);

                    if (normalized.seedHash && normalized.seedHash === currentHash && latestHash !== currentHash) {
                        mergedTags.push(seedNorm);
                        metaNeedsPersist = true;
                        continue;
                    }
                    if (!normalized.seedHash && latestHash === currentHash) {
                        normalized.seedHash = latestHash;
                        metaNeedsPersist = true;
                    } else if (latestHash !== currentHash) {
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
                    seedHash: "",
                    _updated: Date.now()
                };
                seedNorm.seedHash = hashSupertagRow(seedNorm);
                mergedTags.push(seedNorm);
            }
        }

        const insTag = db.prepare(`INSERT OR REPLACE INTO "${TABLE_SUPERTAGS}" (rowID, "主键", "Manual", "Auto", "Related av", "Schema", _seedHash, _updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const r of mergedTags) {
            insTag.run([r.rowID, r.supertag, r.manual, r.auto, r.relatedAv, r.schema, r.seedHash, r._updated]);
        }
        insTag.free();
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
        const cmdRes = db.exec(`SELECT rowID, "主键", "Command ID", "Input", "Output", "Composite", _seedHash, _updated FROM "${TABLE_COMMANDS}"`);
        const tagRes = db.exec(`SELECT rowID, "主键", "Manual", "Auto", "Related av", "Schema", _seedHash, _updated FROM "${TABLE_SUPERTAGS}"`);
        const bgRes = db.exec(`SELECT rowID, name, enabled, triggerType, triggerConfig, commandIds, commandParams, lastRunTime, lastStatus, lastError, _updated FROM "${TABLE_BACKGROUND}"`);

        const commands = (cmdRes[0]?.values || []).map((v: any[]) => ({
            rowID: String(v[0] || ""),
            label: String(v[1] || ""),
            commandID: String(v[2] || ""),
            inputMapping: String(v[3] || "{}"),
            outputMapping: String(v[4] || "{}"),
            composite: String(v[5] || ""),
            seedHash: String(v[6] || ""),
            _updated: Number(v[7] || Date.now())
        }));

        const supertags = (tagRes[0]?.values || []).map((v: any[]) => ({
            rowID: String(v[0] || ""),
            supertag: String(v[1] || ""),
            manual: String(v[2] || ""),
            auto: String(v[3] || ""),
            relatedAv: String(v[4] || ""),
            schema: String(v[5] || "[]"),
            seedHash: String(v[6] || ""),
            _updated: Number(v[7] || Date.now())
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

        if (plugin?.saveData) {
            await plugin.saveData(STORAGE_KEY, { commands, supertags, backgroundTasks, version: "2.0.0", updatedAt: Date.now() });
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
        seedHash: "",
        _updated: Date.now()
    };
    seedNorm.seedHash = hashSupertagRow(seedNorm);

    const stmt = db.prepare(`INSERT OR REPLACE INTO "${TABLE_SUPERTAGS}" (rowID, "主键", "Manual", "Auto", "Related av", "Schema", _seedHash, _updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    stmt.run([seedNorm.rowID, seedNorm.supertag, seedNorm.manual, seedNorm.auto, seedNorm.relatedAv, seedNorm.schema, seedNorm.seedHash, seedNorm._updated]);
    stmt.free();

    pendingSupertagUpdates.delete(cleanTag);
    await saveMetaToStorage();

    const { refreshSupertagRegistry } = await import("../utils/sync-service");
    await refreshSupertagRegistry();
    return true;
}

/**
 * Returns the table names for other modules to use.
 */
export function getSystemTableNames() {
    return {
        registry: TABLE_REGISTRY,
        commands: TABLE_COMMANDS,
        supertags: TABLE_SUPERTAGS,
        backgroundTasks: TABLE_BACKGROUND
    };
}
