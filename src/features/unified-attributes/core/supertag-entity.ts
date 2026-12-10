/**
 * supertag-entity.ts
 *
 * Supertag 统一领域实体模型与聚合装配器 (Unified Supertag Entity Model)
 *
 * 核心设计：
 * 1. Data Schema (数据能力)：100% 纯属性治理，主绑定 AV 数据库（二选一去重：优先专属 supertag- 库，次选外部业务库）。
 * 2. Commands (命令能力)：生命周期条件触发器 (tag_created 等)、虚拟悬浮按钮、交互命令。
 */

import { type SupertagCommand } from "../../command/registration";
import { BUILTIN_SUPERTAGS, getSeedSupertagRows, type SupertagScope } from "../../command/indexos/seed-data";
import { plugin } from "../../../shared/utils";
import { supertagBinder } from "./supertag-binder";
import { supertagAVProjector } from "../projection/supertag-av-projector";
import { parseConditionalString } from "./supertag-trigger";
import { fetchAllAVBlocks } from "../../sqlite/sqlite-data-fetcher";
import { getAttrFromIAL } from "../../../shared/utils";
import { hasSupertagSeedUpdate, getSupertagWidgetSync, type SupertagWidgetSpec } from "../../command/indexos/command-sqlite";

export interface SupertagColumnInfo {
    id: string;
    name: string;
    type: string;
}

export interface UnifiedSupertagDefinition {
    /** 标签唯一标识 (全小写，不带 #，如 "task") */
    typeName: string;
    /** 显示用标签名 (如 "#task") */
    displayName: string;
    /** 是否为系统内置 Supertag (如 task, project, note) */
    isBuiltin: boolean;
    /** 推荐状态是否已开启 (true: 启用; false: 禁用) */
    enabled: boolean;
    
    /** 是否已就绪 (已建立有效数据表绑定或拥有命令配置) */
    isReady: boolean;
    
    // ─── 数据库组件 (Database Component) ───
    /** 唯一主绑定的 AV 数据库 ID */
    selectedAvId: string;
    /** 主绑定的数据库名称 */
    selectedAvName: string;
    /** 是否存在重名数据库警告 */
    isDuplicateName: boolean;
    /** 匹配到的同名数据库数量 */
    matchedCount: number;
    /** 是否已拥有数据库 */
    hasDataSchema: boolean;
    /** 匹配到的所有 AV 数据库块列表 (支持重名数据库循环定位) */
    matchedAvBlocks?: Array<{ id: string; name: string; blockId: string }>;

    // ─── 命令组件 (Commands Component) ───
    /** 关联的命令与交互规则定义集合 */
    logicConfigs: SupertagCommand[];
    /** 是否拥有命令或触发规则 */
    hasBehavior: boolean;
    /** 解析出的有效触发规则数量 */
    rulesCount: number;
    /** 是否配置了虚拟按钮 (VirtualButton) */
    hasVirtualButton: boolean;
    /** 条件触发脚本原始内容 */
    conditionalScript?: string;
    /** 是否存在待同步的内置种子更新 */
    hasSeedUpdate?: boolean;
    /** 推荐适用范围：entity(实体) | both(通用) | block(捕捉) */
    scope: SupertagScope;
    /** 自定义排序权重 */
    sortOrder: number;
    /** 绑定的唯一行内展示组件配置 */
    widgetConfig?: SupertagWidgetSpec | null;
}

export interface SupertagDbRecord {
    rowId: string;
    typeTag: string;
    manual: string;
    auto: string;
    relatedAv: string;
    scope?: SupertagScope;
    sortOrder?: number;
    description?: string;
    widget?: string;
}

export const isIdLike = (str: string): boolean => {
    if (!str) return true;
    const s = str.trim().toLowerCase().replace(/^#+/, "");
    if (!s) return true;
    // 过滤多词/空格/换行/过长文本 (防止 DOM innerText 或段落内容被误当作标签)
    if (s.includes(" ") || s.includes("\n") || s.includes("\t") || s.length > 40) return true;
    return /^av[_\-]/i.test(s) || 
           /^\d{14}/.test(s) || 
           /^[a-z0-9]{14,}[_\-][a-z0-9]+$/i.test(s) ||
           /^unnamed/i.test(s) ||
           /^untitled/i.test(s) ||
           /^未命名/.test(s) ||
           /^新条目/.test(s) ||
           s === "新条目" ||
           s === "未命名" ||
           s === "untitled" ||
           s === "unnamed";
};

export const SYSTEM_EXCLUDED_SUPERTAGS = new Set(["commanddb", "command-db", "supertagdb", "supertag-db", "command", "supertag", "datadbs", "data-dbs", "新条目", "未命名", "untitled", "unnamed"]);

/**
 * 结构化获取 supertag-db 系统表中的所有 Supertag 记录 (单一真理源)
 */
export async function getSupertagDbRecords(): Promise<SupertagDbRecord[]> {
    const records: SupertagDbRecord[] = [];
    const SYSTEM_EXCLUDED = SYSTEM_EXCLUDED_SUPERTAGS;
    
    // 1. 优先从 SQLite 核心系统表 "supertag-db" (SQL-First 单一真理源) 查询
    try {
        const { initSystemTables } = await import("../../command/indexos/command-sqlite");
        await initSystemTables();

        const { getSqliteEngine } = await import("../../sqlite/sqlite-manager");
        const { db } = await getSqliteEngine();

        const sysCheck = db.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='supertag-db';`);
        if (sysCheck.length > 0 && sysCheck[0].values.length > 0) {
            const pragma = db.exec(`PRAGMA table_info("supertag-db");`);
            const cols = (pragma[0]?.values || []).map((v: any) => String(v[1]));
            const hasDesc = cols.includes("Description");
            const hasWidget = cols.includes("Widget");
            const rows = db.exec(`SELECT rowID, "主键", "Manual", "Auto", "Related av", "Scope", "SortOrder"${hasDesc ? ', "Description"' : ', ""'}${hasWidget ? ', "Widget"' : ', ""'} FROM "supertag-db";`);
            if (rows.length > 0 && rows[0].values.length > 0) {
                for (const r of rows[0].values) {
                    const rowId = String(r[0] || "");
                    const typeTag = String(r[1] || "").replace(/^#+/, "").trim().toLowerCase();
                    const manual = String(r[2] || "").trim();
                    const auto = String(r[3] || "").trim();
                    const relatedAv = String(r[4] || "").trim();
                    const rawScope = String(r[5] || "").trim();
                    const scope: SupertagScope = (rawScope === "block" || rawScope === "both" || rawScope === "entity")
                        ? rawScope
                        : "entity";
                    const sortOrder = Number(r[6] ?? 1000);
                    const description = String(r[7] || "").trim();
                    const widget = String(r[8] || "").trim();
                    if (typeTag && !isIdLike(typeTag) && !SYSTEM_EXCLUDED.has(typeTag)) {
                        records.push({ rowId, typeTag, manual, auto, relatedAv, scope, sortOrder, description, widget });
                    }
                }
                if (records.length > 0) {
                    return records;
                }
            }
        }
    } catch (e) {
        console.warn("[SupertagEntity] Failed to read supertag-db from SQLite:", e);
    }

    // 2. 初始预设状态：读取 seed-data.ts TS 常量种子 (单一真理源)
    const seedRows = getSeedSupertagRows();
    for (const seed of seedRows) {
        records.push({
            rowId: seed.rowID,
            typeTag: seed.supertag.toLowerCase().trim(),
            manual: (seed as any).manual || "",
            auto: (seed as any).auto || seed.conditional || "",
            relatedAv: ""
        });
    }

    return records;
}

/**
 * 聚合查询并返回系统中所有统一超级标签实体 (Unified Supertags)
 * 双核心真理源：1. supertag-db 系统表  2. 工作区中建立的所有 AV 数据库
 */
export async function getUnifiedSupertagList(): Promise<UnifiedSupertagDefinition[]> {
    await supertagBinder.ensureLoaded();
    const SYSTEM_EXCLUDED = SYSTEM_EXCLUDED_SUPERTAGS;

    // 1. 读取第一源：supertag-db 系统表（SQLite 未就绪时回退读取 seed-data.ts 常量）
    const supertagDbRecords = await getSupertagDbRecords();
    const recordsByTag = new Map<string, SupertagDbRecord>();
    const recordsByRowId = new Map<string, SupertagDbRecord>();

    for (const rec of supertagDbRecords) {
        if (!isIdLike(rec.typeTag) && !SYSTEM_EXCLUDED.has(rec.typeTag)) {
            recordsByTag.set(rec.typeTag, rec);
            if (rec.rowId) recordsByRowId.set(rec.rowId, rec);
        }
    }

    // 2. 读取第二源：扫描全库所有 AV 数据库 (排除 commanddb/supertagdb 等系统内建库)
    const avBlockMap = new Map<string, { blockId: string; name: string }>();
    const avBlocksByTag = new Map<string, Array<{ id: string; name: string; blockId: string }>>();

    try {
        const rawAvBlocks = await fetchAllAVBlocks();
        for (const b of rawAvBlocks) {
            const targetAvId = b.avId;
            if (!targetAvId || targetAvId === "Not Found") continue;
            avBlockMap.set(targetAvId, { blockId: b.blockId, name: b.name });

            const customTag = (getAttrFromIAL(b.ial, "custom-supertag-tag") || "").trim().toLowerCase().replace(/^#+/, "");
            const customRowId = (getAttrFromIAL(b.ial, "custom-supertag-id") || "").trim();
            const dbNameTag = (b.name || "").trim().toLowerCase().replace(/^#+/, "").replace(/^supertag-/i, "");

            let matchedTag = "";
            if (customTag && !isIdLike(customTag)) {
                matchedTag = customTag;
            }
            if (!matchedTag && customRowId) {
                const rec = recordsByRowId.get(customRowId);
                if (rec && !isIdLike(rec.typeTag)) matchedTag = rec.typeTag;
            }
            if (!matchedTag && dbNameTag && !isIdLike(dbNameTag) && dbNameTag !== "unnamed database" && dbNameTag !== "unnamed") {
                matchedTag = dbNameTag;
            }

            if (matchedTag && !isIdLike(matchedTag) && !SYSTEM_EXCLUDED.has(matchedTag)) {
                if (!avBlocksByTag.has(matchedTag)) avBlocksByTag.set(matchedTag, []);
                const list = avBlocksByTag.get(matchedTag)!;
                if (!list.some(item => item.id === targetAvId)) {
                    list.push({ id: targetAvId, name: b.name, blockId: b.blockId });
                }
            }
        }
    } catch (_) {}

    // 3. 聚合多源 Supertag 集合 (supertag-db + 工作区有效 AV 数据库 + 系统内置标准标签；Subtag 共用主标签，不单独开行)
    const allTagsSet = new Set<string>([
        ...Array.from(recordsByTag.keys()),
        ...Array.from(avBlocksByTag.keys()),
        ...Array.from(BUILTIN_SUPERTAGS)
    ]);

    let migrations: Record<string, any> = {};
    try {
        const loaded = await plugin?.loadData?.("indexos-migrations.json");
        if (loaded && typeof loaded === "object") migrations = loaded;
    } catch (_) {}
    const needPureDbReset = migrations.pureDbDisabledV3 !== true;
    const result: UnifiedSupertagDefinition[] = [];

    for (const cleanTag of Array.from(allTagsSet)) {
        if (!cleanTag || cleanTag.startsWith("__meta")) continue;

        const rec = recordsByTag.get(cleanTag);
        const tagMatchedDbs = avBlocksByTag.get(cleanTag) || [];

        // 解析绑定的数据库
        let selectedAvId = rec?.relatedAv || "";
        if (selectedAvId && !avBlockMap.has(selectedAvId)) {
            // 如果记录中的 relatedAv 在当前全库扫描中已不存在（幽灵ID），重置并尝试从活跃库中匹配
            selectedAvId = tagMatchedDbs.length > 0 ? tagMatchedDbs[0].id : "";
        } else if (!selectedAvId && tagMatchedDbs.length > 0) {
            selectedAvId = tagMatchedDbs[0].id;
        }

        const hasDataSchema = Boolean(selectedAvId);
        const isDuplicateName = tagMatchedDbs.length > 1;
        const matchedCount = tagMatchedDbs.length || (selectedAvId ? 1 : 0);
        const selectedAvName = avBlockMap.get(selectedAvId)?.name || (selectedAvId ? cleanTag : "");

        // 自动建立有效投影绑定 (仅内存注册，不写存储，严禁系统库)
        if (hasDataSchema && selectedAvId && !SYSTEM_EXCLUDED.has(cleanTag)) {
            supertagAVProjector.bindTagToAV(cleanTag, selectedAvId);
        }

        // 解析命令与条件脚本配置
        let rulesCount = 0;
        let hasVirtualButton = false;
        const conditionalScript = rec?.auto || "";
        if (conditionalScript) {
            try {
                const rules = parseConditionalString(conditionalScript);
                rulesCount = rules.length;
            } catch (_) {
                rulesCount = 1;
            }
        }

        if (rec?.manual) {
            try {
                const manualList = JSON.parse(rec.manual);
                if (Array.isArray(manualList) && manualList.some((m: any) => m.showInVirtualButton || m.uiLocation === "VirtualButton")) {
                    hasVirtualButton = true;
                }
            } catch (_) {}
        }

        const hasBehavior = Boolean(rec?.manual || rec?.auto);
        const isReady = hasDataSchema || hasBehavior;
        const isBuiltin = BUILTIN_SUPERTAGS.has(cleanTag);
        const pref = supertagBinder.getPref(cleanTag);
        // 纯数据库（非内置且无任何手动/自动命令规则）在更新后统一执行一次默认关闭；此后仅新发现未建标的纯库默认隐藏
        const isPureDatabase = !isBuiltin && !hasBehavior;
        const isDiscoveredAvOnly = !rec && !isBuiltin;
        let latestPref = pref;
        if (needPureDbReset && isPureDatabase && pref !== "disabled") {
            await supertagBinder.setPref(cleanTag, "disabled");
            latestPref = "disabled";
        }
        const isEnabled = isDiscoveredAvOnly ? latestPref === "enabled" : latestPref !== "disabled";

        const inferDefaultScope = (tag: string): SupertagScope => {
            if (["quote", "mistake", "question", "waiting", "idea"].includes(tag)) return "block";
            if (["task", "decision", "howto", "card"].includes(tag)) return "both";
            return "entity";
        };

        const scope: SupertagScope = rec?.scope || inferDefaultScope(cleanTag);
        const sortOrder = typeof rec?.sortOrder === "number" ? rec.sortOrder : 1000;
        const seedDesc = getSeedSupertagRows().find(s => s.supertag.toLowerCase() === cleanTag)?.description || "";
        const description = rec?.description || seedDesc;

        result.push({
            typeName: cleanTag,
            displayName: `#${cleanTag}`,
            description,
            isBuiltin: BUILTIN_SUPERTAGS.has(cleanTag),
            enabled: isEnabled,
            isReady,
            selectedAvId,
            selectedAvName,
            isDuplicateName,
            matchedCount,
            hasDataSchema,
            matchedAvBlocks: tagMatchedDbs,
            logicConfigs: [],
            hasBehavior,
            rulesCount,
            hasVirtualButton,
            conditionalScript,
            hasSeedUpdate: hasSupertagSeedUpdate(cleanTag),
            scope,
            sortOrder,
            widgetConfig: getSupertagWidgetSync(cleanTag)
        });
    }

    if (needPureDbReset) {
        try {
            await plugin?.saveData?.("indexos-migrations.json", { ...migrations, pureDbDisabledV3: true });
        } catch (_) {}
    }

    return result.sort((a, b) => {
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        if (a.isReady && !b.isReady) return -1;
        if (!a.isReady && b.isReady) return 1;
        if (a.isBuiltin && !b.isBuiltin) return -1;
        if (!a.isBuiltin && b.isBuiltin) return 1;
        return a.typeName.localeCompare(b.typeName);
    });
}
