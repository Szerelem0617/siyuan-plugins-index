/**
 * supertag-binder.ts
 *
 * Supertag 数据库绑定与属性初始化挂载模块 (纯块属性 + 0 物理 AV 插入)
 *
 * 核心规则：
 * 1. 绑定数据库默认开启虚拟投影：setPref 时自动建立 Hot-SQLite 内存投影映射
 * 2. 打上 Supertag 时：
 *    - 绝不调用 addAttributeViewBlocks 往物理 .av/*.json 写入行；
 *    - 自动提取关联数据库的列结构，并为块挂载声明 custom-<tag>-<col>="" 空属性；
 *    - 内存 SQLite 虚拟投影表实时更新并刷新视图。
 */

import { post } from "../../../shared/api-client/request";
import { supertagAVProjector } from "../projection/supertag-av-projector";
import { showMessage } from "siyuan";
import { plugin } from "../../../shared/utils";
import type { TypeConfig } from "../../av/av-setting/types";

export interface SupertagPrefs {
    [tag: string]: string; // tag -> avId preference
}

export class SupertagBinder {
    private prefs: SupertagPrefs = {};
    private loadPromise: Promise<void> | null = null;

    constructor() {
        this.loadPromise = this.loadPrefs();
    }

    public async ensureLoaded(): Promise<void> {
        if (!this.loadPromise) {
            this.loadPromise = this.loadPrefs();
        }
        await this.loadPromise;
    }

    public async loadPrefs() {
        try {
            if (plugin && plugin.loadData) {
                const res = await plugin.loadData("supertag-prefs.json");
                if (res && typeof res === "object") {
                    this.prefs = res;
                }
            }
        } catch (_) {
            this.prefs = {};
        }
    }

    public async savePrefs() {
        try {
            if (plugin && plugin.saveData) {
                await plugin.saveData("supertag-prefs.json", this.prefs);
            }
        } catch (e) {
            console.error("[SupertagBinder] Failed to save supertag prefs:", e);
        }
    }

    public getPref(tag: string): string | undefined {
        return this.prefs[tag];
    }

    public findTagByAvId(avId: string): string | undefined {
        const cleanAvId = avId.trim();
        for (const [k, v] of Object.entries(this.prefs)) {
            if (v === cleanAvId && !k.startsWith("template:") && !k.startsWith("__meta:")) {
                return k;
            }
        }
        return undefined;
    }

    /**
     * 设置 Supertag 绑定的数据库偏好，并默认自动开启虚拟投影
     */
    public async setPref(tag: string, avId: string) {
        const cleanTag = tag.replace(/#/g, "").trim().toLowerCase();
        const cleanAvId = (avId || "").trim();

        if (this.prefs[cleanTag] === cleanAvId) {
            return;
        }

        this.prefs[cleanTag] = cleanAvId;
        await this.savePrefs();

        // 默认自动开启 Hot-SQLite 内存虚拟投影
        if (cleanAvId && cleanAvId !== "disabled" && cleanAvId !== "enabled") {
            try {
                await supertagAVProjector.projectSupertagToAV(cleanTag, cleanAvId);
            } catch (err) {
                console.warn(`[Supertag-Binder] 建立虚拟投影异常:`, err);
            }
        }
    }

    /**
     * 当块被赋予 Supertag 时：
     * 1. 100% 走 custom attr 挂载，不向物理 .av/*.json 写入任何行；
     * 2. 读取该数据库的所有列定义，将属性声明为 custom-<tag>-<col> = "" (blank 空属性语义)；
     *    - 英文列名: custom-<tag>-status
     *    - 中文/特殊列名: custom-<tag>-k-<keyId> (符合 Go 内核白名单且与原生列绑定)
     * 3. 内存 SQLite 投影视图即时同步 (0 延迟)。
     */
    public async applySupertag(blockId: string, cleanTag: string, config: TypeConfig) {
        if (!blockId || !cleanTag) return;
        const rootTag = cleanTag.split(/[\.\/]/)[0].toLowerCase();
        const avId = config?.avId || this.getPref(rootTag) || this.getPref(cleanTag);

        try {
            // 1. 确保该 Tag 与 AV 数据库的虚拟投影处于激活状态
            if (avId && !supertagAVProjector.isVirtualProjection(avId)) {
                await supertagAVProjector.projectSupertagToAV(rootTag, avId);
            }

            // 2. 获取块自身文本内容并即时同步到 SQLite 内存热表 (默认值写入由 applyDbTagDefaults 负责)
            let blockContent = "";
            try {
                const sqlRes = await post("/api/query/sql", { stmt: `SELECT content FROM blocks WHERE id = '${blockId}' LIMIT 1` });
                if (Array.isArray(sqlRes) && sqlRes.length > 0 && sqlRes[0].content) {
                    blockContent = sqlRes[0].content;
                }
                if (!blockContent) {
                    const blockRes = await post("/api/block/getBlockInfo", { id: blockId });
                    blockContent = blockRes?.content || blockRes?.title || "";
                }
            } catch (_) {}

            if (avId) {
                await supertagAVProjector.syncBlockToVirtualTable(blockId, rootTag, {}, blockContent);
                supertagAVProjector.notifyFrontendToRerender(avId, blockId);
            }

            showMessage(`✨ Supertag: 已挂载 #${cleanTag} 属性至文档块`);
        } catch (e) {
            console.error("[Supertag-Binder] 挂载 Supertag 属性失败:", e);
        }
    }
}

export const supertagBinder = new SupertagBinder();
