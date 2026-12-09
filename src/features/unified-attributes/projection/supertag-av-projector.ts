/**
 * supertag-av-projector.ts
 *
 * Supertag ➔ 思源原生 AV (Attribute View) 纯热 SQLite 数据库投影与双向同步引擎 (Facade 统一门面)
 *
 * 模块架构分工：
 * - types.ts: 类型定义与元数据注册表
 * - fetch-interceptor.ts: window.fetch 渲染与事务拦截网关
 * - iav-builder.ts: 思源原生标准 IAV 协议组装
 * - hot-table-engine.ts: proj_xxx 内存热表 SQL 驱动与实体/属性同步
 * - rerender-dispatcher.ts: 活动 Protyle 编辑器就地局部重绘与 WebSocket 广播调度
 */

import { getSqliteEngine } from "../../sqlite/sqlite-manager";
import { post } from "../../../shared/api-client/request";
import { showMessage } from "siyuan";
import { type VirtualAVBinding } from "./types";
import { buildVirtualIAVFromSQL, buildEmptyIAV } from "./iav-builder";
import { applyAvFilters, applyAvSorts, buildKeyToColMap } from "./view-query-helper";
import { notifyFrontendToRerender } from "./rerender-dispatcher";
import {
    projectSupertagToSQLite,
    syncBlockToSQLite,
    removeBlockFromSQLite,
    handleCellUpdateInSQLite,
    renameColumnInSQLiteAndBlocks,
    dropHotTableColumnOnly,
    deleteColumnInSQLiteAndBlocks,
    dropHotTable
} from "./hot-table-engine";
import { installFetchInterceptor, uninstallFetchInterceptor } from "./fetch-interceptor";
import { isDevInitSysEnabled } from "../../command/registration";
import { isHostedAvContext } from "./av-vault";

export { type VirtualAVBinding };

const SYSTEM_EXCLUDED_TAGS = new Set(["commanddb", "command-db", "supertagdb", "supertag-db", "command", "supertag", "db", "datadbs", "data-dbs"]);

function isSystemDatabase(_avId: string, tagName?: string): boolean {
    if (tagName && SYSTEM_EXCLUDED_TAGS.has(tagName.toLowerCase().trim().replace(/^#+/, ""))) return true;
    return false;
}

import type { IVirtualAvDriver } from "../../../core/contracts";

export class SupertagAVProjector implements IVirtualAvDriver {
    private static instance: SupertagAVProjector | null = null;
    /** 记录虚拟投影绑定关系: avId -> VirtualAVBinding */
    private bindings = new Map<string, VirtualAVBinding>();
    /** 记录 Supertag -> avId 映射 */
    private tagToAvMap = new Map<string, string>();
    /** 记录用户切换的投影视图模式: avId -> boolean (true: 投影视图, false: 物理数据视图) */
    private projectionModes = new Map<string, boolean>();
    /** 记录真实 AV 的 keyID -> 属性 slug 映射: avId -> (keyId -> attrSlug) */
    private avKeyToAttrMap = new Map<string, Map<string, string>>();
    /** 防止同一缺失列重复向真实 AV 发送 addAttributeViewKey */
    private syncingCols = new Set<string>();
    /** 记录刚删除的列，防止渲染竞态期间 syncMissingColumnsToRealAV 将其补回最右侧 */
    private recentlyDeletedCols = new Map<string, number>();
    /** 防回环互锁 */
    private isSyncing = false;

    public static getInstance(): SupertagAVProjector {
        if (!SupertagAVProjector.instance) {
            SupertagAVProjector.instance = new SupertagAVProjector();
            SupertagAVProjector.instance.loadPersistedBindings();
        }
        return SupertagAVProjector.instance;
    }

    /**
     * 安装 window.fetch 拦截网关
     */
    public installFetchHook() {
        if (!isDevInitSysEnabled()) return;
        installFetchInterceptor({
            isVirtualProjection: (avId, blockId) => this.isVirtualProjection(avId, blockId),
            generateVirtualIAVFromSQLite: (avId, page, pageSize, nativeAvData) => this.generateVirtualIAVFromSQLite(avId, page, pageSize, nativeAvData),
            handleAVCellUpdate: (op) => this.handleAVCellUpdate(op)
        });
    }

    /**
     * 卸载 window.fetch 拦截网关
     */
    public uninstallFetchHook() {
        uninstallFetchInterceptor();
    }

    public isVirtualProjection(avId: string, blockId?: string): boolean {
        if (!isDevInitSysEnabled()) return false;
        const cleanId = (avId || "").trim();
        if (!cleanId || isSystemDatabase(cleanId)) return false;
        if (!this.bindings.has(cleanId)) return false;
        const boundTag = this.bindings.get(cleanId)?.tagName;
        if (isSystemDatabase(cleanId, boundTag)) return false;

        // 若用户显式切换过模式，优先遵循用户选择（原数据库也允许切到标签数据）
        if (this.projectionModes.has(cleanId)) {
            return Boolean(this.projectionModes.get(cleanId));
        }

        // 未显式切换时：托管库默认开启标签数据；原生文档默认保持原生数据
        const activeDocId = (typeof window !== "undefined")
            ? ((window as any).activeProtyleInstance?.block?.rootID || (window as any).siyuan?.ws?.protyle?.block?.rootID)
            : undefined;
        return blockId
            ? isHostedAvContext(blockId)
            : isHostedAvContext(undefined, activeDocId);
    }

    /** IVirtualAvDriver: isVirtual */
    public isVirtual(avId: string): boolean {
        return this.isVirtualProjection(avId);
    }

    /** IVirtualAvDriver: renderView */
    public async renderView(avId: string, page?: number, pageSize?: number): Promise<any | null> {
        return this.generateVirtualIAVFromSQLite(avId, page, pageSize);
    }

    /** IVirtualAvDriver: updateCell */
    public async updateCell(operation: any): Promise<void> {
        return this.handleAVCellUpdate(operation);
    }

    public isProjectionActive(avId: string): boolean {
        return this.isVirtualProjection(avId);
    }

    /**
     * 切换 AV 模式：原始数据库 ⇄ 虚拟投影
     */
    public async toggleProjectionMode(avId: string, customTag?: string, blockId?: string): Promise<boolean> {
        const cleanId = (avId || "").trim();
        if (isSystemDatabase(cleanId, customTag)) {
            showMessage("⚠️ 系统内部数据库严禁开启虚拟投影", 3000, "error");
            return false;
        }
        const currentActive = this.isVirtualProjection(cleanId, blockId);
        const nextState = !currentActive;

        const boundTag = customTag || this.getBoundTag(cleanId) || "";

        this.projectionModes.set(cleanId, nextState);
        this.persistBindings();

        if (nextState) {
            if (boundTag) {
                await this.projectSupertagToAV(boundTag, cleanId);
            }
            this.notifyFrontendToRerender(cleanId);
            showMessage(`⚡ 已切换到 #${boundTag || "Supertag"} 标签数据`);
        } else {
            this.notifyFrontendToRerender(cleanId);
            showMessage(`📁 已切换到原生数据`);
        }

        return nextState;
    }

    /**
     * 建立 Tag 与 AV 的内存绑定映射
     */
    public bindTagToAV(tagName: string, avId: string) {
        if (!isDevInitSysEnabled()) return;
        const cleanTag = tagName.replace(/^#/, "").trim();
        const cleanAvId = avId.trim();
        if (!cleanAvId || isSystemDatabase(cleanAvId, cleanTag)) {
            // 严格清理对系统库的任何错误绑定
            if (this.bindings.has(cleanAvId)) {
                this.bindings.delete(cleanAvId);
                this.projectionModes.delete(cleanAvId);
                this.tagToAvMap.delete(cleanTag);
                this.persistBindings();
            }
            return;
        }
        const tableName = "proj_" + cleanAvId.replace(/[^a-zA-Z0-9_]/g, "_");
        if (!this.bindings.has(cleanAvId)) {
            this.bindings.set(cleanAvId, {
                tagName: cleanTag,
                tableName,
                attrNames: [],
                createdAt: Date.now()
            });
            this.tagToAvMap.set(cleanTag, cleanAvId);
            this.persistBindings();
            void import("./av-vault").then(({ ensureHostedAvSubdoc }) =>
                ensureHostedAvSubdoc(cleanAvId, cleanTag)
            );
        }
    }

    public getBoundTag(avId: string): string | undefined {
        return this.bindings.get(avId.trim())?.tagName;
    }

    public getBinding(avId: string): VirtualAVBinding | undefined {
        return this.bindings.get(avId.trim());
    }

    public getBoundAv(tagName: string): string | undefined {
        const clean = tagName.replace(/^#/, "").trim();
        const root = clean.split(/[\.\/]/)[0].toLowerCase();
        return this.tagToAvMap.get(clean) || this.tagToAvMap.get(root);
    }

    public getBoundAVId(tagName: string): string | undefined {
        return this.getBoundAv(tagName);
    }

    /**
     * 将单个块的属性实时同步/插入到 SQLite 内存虚拟投影热表中
     */
    public async syncBlockToVirtualTable(blockId: string, tagName: string, customAttrs: Record<string, string>, blockContent?: string) {
        const cleanTag = tagName.replace(/^#/, "").trim();
        const rootTag = cleanTag.split(/[\.\/]/)[0].toLowerCase();
        const avId = this.tagToAvMap.get(cleanTag) || this.tagToAvMap.get(rootTag);
        if (!avId) return;
        const binding = this.bindings.get(avId);
        if (!binding) return;

        await syncBlockToSQLite(binding, avId, blockId, tagName, customAttrs, blockContent);
    }

    /**
     * 当块被移除 Supertag 时，实时从内存热表中删除该行
     */
    public async removeBlockFromVirtualTable(blockId: string, tagName: string) {
        const cleanTag = tagName.replace(/^#/, "").trim();
        const rootTag = cleanTag.split(/[\.\/]/)[0].toLowerCase();
        const avId = this.tagToAvMap.get(cleanTag) || this.tagToAvMap.get(rootTag);
        if (!avId) return;
        const binding = this.bindings.get(avId);
        if (!binding) return;

        await removeBlockFromSQLite(binding, blockId);
    }

    /**
     * 从思源全库拉取打标块，初始化/重构 SQLite 热表
     */
    public async projectSupertagToAV(tagName: string, avId: string): Promise<{ success: boolean; rowCount: number; attrNames: string[]; message?: string }> {
        const cleanTag = tagName.replace(/^#/, "").trim();
        const cleanAvId = avId.trim();

        this.bindTagToAV(cleanTag, cleanAvId);
        const binding = this.bindings.get(cleanAvId)!;

        return await projectSupertagToSQLite(cleanTag, cleanAvId, binding);
    }

    /**
     * 关闭/解绑虚拟投影
     */
    public async unbindTagFromAV(avId: string): Promise<void> {
        const cleanAvId = avId.trim();
        const binding = this.bindings.get(cleanAvId);
        if (!binding) return;

        await dropHotTable(binding.tableName);

        this.bindings.delete(cleanAvId);
        this.tagToAvMap.delete(binding.tagName);
        this.persistBindings();

        this.notifyFrontendToRerender(cleanAvId, binding.blockId);
        showMessage("✓ 已关闭虚拟投影，恢复为普通数据库视图");
    }

    /**
     * 从热 SQLite 表组装 IAV 协议 (支持真·流式分页，优先透传真实 AV 骨架与 keyID)
     */
    public async generateVirtualIAVFromSQLite(avId: string, page = 1, pageSize = 50, nativeAvData?: any): Promise<any | null> {
        const binding = this.bindings.get(avId);
        if (!binding) return null;

        try {
            const { db } = await getSqliteEngine();

            // 检查表是否存在，若因重启导致内存表不存在则自动重构
            const tableCheck = db.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='${binding.tableName}';`);
            if (!tableCheck || tableCheck.length === 0 || tableCheck[0].values.length === 0) {
                await this.projectSupertagToAV(binding.tagName, avId);
            }

            const keyToAttrMap = new Map<string, string>();

            // 1. 查询总行数
            let totalCount = 0;
            const countRes = db.exec(`SELECT count(*) FROM "${binding.tableName}";`);
            if (countRes && countRes.length > 0 && countRes[0].values.length > 0) {
                totalCount = Number(countRes[0].values[0][0]) || 0;
            }

            if (totalCount === 0) {
                const emptyIav = buildEmptyIAV(avId, binding.tagName, binding.attrNames, page, pageSize, nativeAvData, keyToAttrMap);
                this.avKeyToAttrMap.set(avId, keyToAttrMap);
                return emptyIav;
            }

            // 2. 加载 schema 并执行筛选/排序/分页
            const { getSupertagSchema } = await import("../core/supertag-schema");
            const schema = await getSupertagSchema(binding.tagName);

            const safePage = Math.max(1, page);
            const safePageSize = Math.max(1, Math.min(200, pageSize));
            const offset = (safePage - 1) * safePageSize;

            const filters = nativeAvData?.view?.filters;
            const sorts = nativeAvData?.view?.sorts;
            const hasViewQuery = (Array.isArray(filters) && filters.length > 0) || (Array.isArray(sorts) && sorts.length > 0);

            let queryCols: string[] = [];
            let queryRows: any[][] = [];

            if (hasViewQuery) {
                const fullRes = db.exec(`SELECT * FROM "${binding.tableName}" ORDER BY _updated DESC;`);
                if (!fullRes || fullRes.length === 0 || fullRes[0].values.length === 0) {
                    const emptyIav = buildEmptyIAV(avId, binding.tagName, binding.attrNames, safePage, safePageSize, nativeAvData, keyToAttrMap);
                    this.avKeyToAttrMap.set(avId, keyToAttrMap);
                    return emptyIav;
                }
                queryCols = fullRes[0].columns;
                const nativeCols: any[] = Array.isArray(nativeAvData?.view?.columns) ? nativeAvData.view.columns : [];
                const keyToColMap = buildKeyToColMap(nativeCols, queryCols, schema);

                const filtered = applyAvFilters(queryCols, fullRes[0].values, filters, keyToColMap);
                const sorted = applyAvSorts(queryCols, filtered, sorts, keyToColMap);
                totalCount = sorted.length;
                queryRows = sorted.slice(offset, offset + safePageSize);
            } else {
                const res = db.exec(`SELECT * FROM "${binding.tableName}" ORDER BY _updated DESC LIMIT ${safePageSize} OFFSET ${offset};`);
                if (!res || res.length === 0 || res[0].values.length === 0) {
                    const emptyIav = buildEmptyIAV(avId, binding.tagName, binding.attrNames, safePage, safePageSize, nativeAvData, keyToAttrMap);
                    this.avKeyToAttrMap.set(avId, keyToAttrMap);
                    return emptyIav;
                }
                queryCols = res[0].columns;
                queryRows = res[0].values;
            }

            const missingNativeCols: Array<{ attr: string; name: string; type: string }> = [];

            const iavData = buildVirtualIAVFromSQL(
                avId,
                binding.tagName,
                binding.tableName,
                queryCols,
                queryRows,
                db,
                schema,
                totalCount,
                safePage,
                safePageSize,
                nativeAvData,
                keyToAttrMap,
                missingNativeCols
            );
            this.avKeyToAttrMap.set(avId, keyToAttrMap);

            if (nativeAvData?.view && missingNativeCols.length > 0) {
                void this.syncMissingColumnsToRealAV(avId, nativeAvData, missingNativeCols);
            }

            return iavData;
        } catch (err) {
            console.error(`[SupertagAVProjector] generateVirtualIAVFromSQLite 异常:`, err);
            return null;
        }
    }

    /**
     * 将虚拟投影检测到的新增专属列自动补齐到真实 AV，使其获得真实 keyID 并支持持久化视图配置
     */
    private async syncMissingColumnsToRealAV(
        avId: string,
        nativeAvData: any,
        missingCols: Array<{ attr: string; name: string; type: string }>
    ): Promise<void> {
        const now = Date.now();
        const pending = missingCols.filter(col => {
            const key = `${avId}:${col.attr.toLowerCase()}`;
            const delExp = this.recentlyDeletedCols.get(key);
            if (delExp && now < delExp) return false;
            return !this.syncingCols.has(key);
        });
        if (pending.length === 0) return;

        for (const col of pending) {
            this.syncingCols.add(`${avId}:${col.attr.toLowerCase()}`);
        }

        try {
            const nativeCols: any[] = Array.isArray(nativeAvData?.view?.columns) ? nativeAvData.view.columns : [];
            let lastKeyID = nativeCols.length > 0 ? (nativeCols[nativeCols.length - 1]?.id || "") : "";
            let addedAny = false;

            for (const col of pending) {
                const keyType = ["select", "mSelect", "number", "date", "checkbox", "text"].includes(col.type)
                    ? col.type
                    : "text";
                const newKeyID = (window as any).Lute?.NewNodeID?.() || `key_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
                await post("/api/av/addAttributeViewKey", {
                    avID: avId,
                    keyID: newKeyID,
                    keyName: col.name,
                    keyType,
                    keyIcon: "",
                    previousKeyID: lastKeyID
                });
                lastKeyID = newKeyID;
                addedAny = true;
            }

            if (addedAny) {
                this.notifyFrontendToRerender(avId);
            }
        } catch (err) {
            console.warn("[SupertagAVProjector] 自动同步缺失列到真实 AV 失败:", err);
        }
    }

    /**
     * AV 列改名后，同步迁移历史块属性与 SQLite 热表列名
     */
    public async handleAVColRename(avId: string, keyId: string, newName: string, oldNameHint?: string): Promise<void> {
        const cleanAvId = (avId || "").trim();
        const binding = this.bindings.get(cleanAvId);
        if (!binding) return;

        const keyMap = this.avKeyToAttrMap.get(cleanAvId);
        const oldName = (keyMap?.get(keyId) || oldNameHint || "").trim();
        const cleanNew = (newName || "").trim();
        if (!oldName || !cleanNew || oldName === cleanNew || oldName === "__block__") return;

        const migratedCount = await renameColumnInSQLiteAndBlocks(binding, oldName, cleanNew);
        if (keyMap) {
            keyMap.set(keyId, cleanNew);
        }
        this.persistBindings();

        if (migratedCount > 0) {
            showMessage(`✓ 列「${oldName}」已改名为「${cleanNew}」，并同步迁移 ${migratedCount} 个历史块属性`, 3000, "info");
        }
        this.notifyFrontendToRerender(cleanAvId);
    }

    /**
     * 在删除列请求发出前预先锁定并清理热表，防止渲染竞态将刚删的列自动补回最右侧
     */
    public async prepareAVColDelete(avId: string, keyId: string, colNameHint?: string): Promise<string> {
        const cleanAvId = (avId || "").trim();
        const binding = this.bindings.get(cleanAvId);
        const keyMap = this.avKeyToAttrMap.get(cleanAvId);
        const colName = (keyMap?.get(keyId) || colNameHint || "").trim();
        if (!colName || colName === "__block__") return "";

        this.recentlyDeletedCols.set(`${cleanAvId}:${colName.toLowerCase()}`, Date.now() + 15000);
        if (keyMap) keyMap.delete(keyId);
        if (binding) {
            await dropHotTableColumnOnly(binding, colName);
            this.persistBindings();
        }
        return colName;
    }

    /**
     * AV 列删除后，批量移除所有块上对应属性并同步清理 SQLite 热表
     */
    public async handleAVColDelete(avId: string, keyId: string, colNameHint?: string): Promise<void> {
        const cleanAvId = (avId || "").trim();
        const binding = this.bindings.get(cleanAvId);
        if (!binding) return;

        const keyMap = this.avKeyToAttrMap.get(cleanAvId);
        const colName = (keyMap?.get(keyId) || colNameHint || "").trim();
        if (!colName || colName === "__block__") return;

        this.recentlyDeletedCols.set(`${cleanAvId}:${colName.toLowerCase()}`, Date.now() + 15000);
        const removedCount = await deleteColumnInSQLiteAndBlocks(binding, colName);
        if (keyMap) {
            keyMap.delete(keyId);
        }
        this.persistBindings();

        if (removedCount > 0) {
            showMessage(`🗑️ 已删除列「${colName}」，并清理 ${removedCount} 个块属性`, 3000, "info");
        }
        this.notifyFrontendToRerender(cleanAvId);
    }

    /**
     * 单元格反向编辑
     */
    public async handleAVCellUpdate(operation: any): Promise<void> {
        if (!operation || this.isSyncing) return;
        const avId = operation.avID || operation.avId;
        const binding = this.bindings.get(avId);
        if (!binding) return;

        try {
            this.isSyncing = true;
            await handleCellUpdateInSQLite(binding, operation, this.avKeyToAttrMap.get(avId));
        } finally {
            this.isSyncing = false;
        }
    }

    /**
     * 通知当前前端编辑器即时重绘指定 AV 块
     */
    public notifyFrontendToRerender(avId: string, blockId?: string) {
        notifyFrontendToRerender(avId, blockId);
    }

    private persistBindings() {
        try {
            const obj: Record<string, VirtualAVBinding> = {};
            for (const [k, v] of this.bindings.entries()) {
                obj[k] = v;
            }
            localStorage.setItem("indexos_virtual_av_sql_bindings", JSON.stringify(obj));

            const modesObj: Record<string, boolean> = {};
            for (const [k, v] of this.projectionModes.entries()) {
                modesObj[k] = v;
            }
            localStorage.setItem("indexos_av_projection_modes", JSON.stringify(modesObj));
        } catch (e) { }
    }

    private loadPersistedBindings() {
        try {
            const raw = localStorage.getItem("indexos_virtual_av_sql_bindings");
            if (raw) {
                const obj = JSON.parse(raw);
                for (const [k, v] of Object.entries(obj)) {
                    const binding = v as VirtualAVBinding;
                    if (isSystemDatabase(k, binding.tagName)) continue;
                    this.bindings.set(k, binding);
                    this.tagToAvMap.set(binding.tagName, k);
                }
            }

            const rawModes = localStorage.getItem("indexos_av_projection_modes");
            if (rawModes) {
                const modesObj = JSON.parse(rawModes);
                for (const [k, v] of Object.entries(modesObj)) {
                    if (isSystemDatabase(k)) continue;
                    this.projectionModes.set(k, Boolean(v));
                }
            }
        } catch (e) { }
    }
}

export const supertagAVProjector = SupertagAVProjector.getInstance();
