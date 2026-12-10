/**
 * supertag-listener.ts
 *
 * WebSocket 消息监听、原生标签自动迁移与事件防抖队列核心管理器 (SupertagMonitor)
 */

import { post } from "../../../shared/api-client/request";
import { scheduleRefreshVisibleProjectPills } from "./project-progress";
import { SUPERTAG_REGISTRY, globalSupertagsCache } from "../../command/registration";
import { getGlobalTypeConfigs } from "../../av/av-setting/db-config";
import { type TypeConfig } from "../../av/av-setting/types";
import { parseSupertags, diffSupertags, cleanTagString } from "./supertag-diff";
import { supertagBinder } from "./supertag-binder";
import { triggerConditionalCommands, dispatchScopeEvents, type TargetBlockInfo } from "./supertag-trigger";
import { SupertagRenderer } from "../renderer/SupertagRenderer";
import { commandRegistry } from "../../command/registry/command-registry";
import { encodeBtnHref } from "../../command/global-registration/inline-button";
import { supertagAVProjector } from "../projection/supertag-av-projector";
import { backgroundScheduler } from "../../command/background/background-scheduler";


export class SupertagMonitor {
    private dataRegistry: TypeConfig[] = [];
    private eventQueue: Map<string, any> = new Map();
    private createdQueue: Map<string, any> = new Map();
    private processedCreatedBlockIds: Set<string> = new Set();
    private queueTimer: any = null;
    private createdTimer: any = null;
    private isDrainingCreated = false;
    private plugin: any = null;
    private wsHandler: any = null;

    public init(plugin: any) {
        this.plugin = plugin;
        this.wsHandler = (event: any) => {
            const detail = event?.detail || event;
            const cmd = detail?.cmd;

            // 🌟 监听新建文档 / 子文档广播 (跨越编辑器 DOM 限制，感知文档树上的子文档生成)
            if (["create", "heading2doc", "li2doc", "createdailynote"].includes(cmd)) {
                if (detail?.data) {
                    void this.handleDocumentCreated(detail.data);
                }
            }

            if (cmd === "transactions" || cmd === "updateBlock" || cmd === "doOperations" || cmd === "setBlockAttrs" || cmd === "insertBlock") {
                const txList = Array.isArray(detail?.data) ? detail.data : [detail?.data];
                for (const tx of txList) {
                    const ops = tx?.doOperations || (Array.isArray(tx) ? tx : []);
                    if (Array.isArray(ops)) {
                        for (const op of ops) {
                            // 1. 捕获原生 AV 单元格编辑并反向回写到块属性
                            if (op.action === "updateAttrViewCell" || op.action === "updateAttrViewCells" || op.action === "setAttrViewCell") {
                                supertagAVProjector.handleAVCellUpdate(op);
                                continue;
                            }

                            const blockId = op.id || op.blockID || op.rowID || op.itemID;
                            if (blockId && typeof blockId === "string" && !blockId.includes("_col_")) {
                                const isInsertOp = op.action === "insert" || op.action === "insertBlock" || op.action === "append";
                                const isUpdateOp = op.action === "update";

                                if (isInsertOp) {
                                    const extracted = this.extractNewListItemsFromHtml(op.data, false);
                                    if (extracted.length > 0) {
                                        for (const item of extracted) {
                                            this.enqueueCreatedEvent(item.id, item.html, op.id);
                                        }
                                    } else {
                                        this.enqueueCreatedEvent(blockId, op.data || op.value || op, op.id);
                                    }
                                } else if (isUpdateOp && typeof op.data === "string" && op.data.includes('data-type="NodeListItem"')) {
                                    const extracted = this.extractNewListItemsFromHtml(op.data, true);
                                    if (extracted.length > 0) {
                                        for (const item of extracted) {
                                            this.enqueueCreatedEvent(item.id, item.html, op.id);
                                        }
                                    } else {
                                        this.enqueueBlockEvent(blockId, op.data || op.value || op, op.action, op.id);
                                    }
                                } else {
                                    this.enqueueBlockEvent(blockId, op.data || op.value || op, op.action, op.id);
                                }
                            }
                        }
                    } else if (tx?.id && typeof tx.id === "string" && !tx.id.includes("_col_")) {
                        this.enqueueBlockEvent(tx.id, tx, detail.cmd);
                    }
                }
            }
        };

        if (plugin?.eventBus) {
            plugin.eventBus.on("ws-main", this.wsHandler);
        }
    }

    public destroy() {
        if (this.plugin?.eventBus && this.wsHandler) {
            this.plugin.eventBus.off("ws-main", this.wsHandler);
            this.wsHandler = null;
        }
        if (this.queueTimer) {
            clearTimeout(this.queueTimer);
            this.queueTimer = null;
        }
        if (this.createdTimer) {
            clearTimeout(this.createdTimer);
            this.createdTimer = null;
        }
        this.processedCreatedBlockIds.clear();
    }

    public handleBlockUpdatedEvent(data: any) {
        if (!data || !data.id) return;
        const blockId = data.id;
        const action = data.action || data.type || "update";
        const opId = data.opId || data.operationId;

        this.enqueueBlockEvent(blockId, data.data || data, action, opId);
    }

    private isFreshBlockId(blockId: string, maxAgeMs = 10000): boolean {
        const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})-/.exec(blockId);
        if (!m) return false;
        const ts = new Date(
            Number(m[1]),
            Number(m[2]) - 1,
            Number(m[3]),
            Number(m[4]),
            Number(m[5]),
            Number(m[6])
        ).getTime();
        return Math.abs(Date.now() - ts) <= maxAgeMs;
    }

    private extractNewListItemsFromHtml(data: unknown, requireFreshId: boolean): Array<{ id: string; html: string }> {
        if (typeof data !== "string" || !data.includes('data-type="NodeListItem"')) {
            return [];
        }
        const tpl = document.createElement("template");
        tpl.innerHTML = data;
        const listItems = Array.from(tpl.content.querySelectorAll<HTMLElement>('[data-type="NodeListItem"][data-node-id]'));
        const results: Array<{ id: string; html: string }> = [];
        for (const li of listItems) {
            const liId = li.getAttribute("data-node-id");
            if (!liId || li.hasAttribute("custom-supertags") || this.processedCreatedBlockIds.has(liId)) {
                continue;
            }
            if (li.getAttribute("data-subtype") === "o" || li.getAttribute("data-subtype") === "t") {
                continue;
            }
            if (requireFreshId && !this.isFreshBlockId(liId, 15000)) {
                continue;
            }
            results.push({ id: liId, html: li.outerHTML });
        }
        return results;
    }

    private markCreatedProcessed(blockId: string) {
        this.processedCreatedBlockIds.add(blockId);
        if (this.processedCreatedBlockIds.size > 500) {
            const first = this.processedCreatedBlockIds.values().next().value;
            if (first) this.processedCreatedBlockIds.delete(first);
        }
    }

    private enqueueCreatedEvent(blockId: string, payload: any, opId?: string) {
        if (this.processedCreatedBlockIds.has(blockId) || this.createdQueue.has(blockId)) return;
        this.createdQueue.set(blockId, { payload, action: "insert", opId, timestamp: Date.now() });
        // 不重置已有定时器，避免连续快速回车/输入饿死先创建的项
        if (!this.createdTimer && !this.isDrainingCreated) {
            this.createdTimer = setTimeout(() => {
                this.createdTimer = null;
                void this.processCreatedQueue();
            }, 100);
        }
    }

    private async processCreatedQueue() {
        if (this.isDrainingCreated) return;
        this.isDrainingCreated = true;
        try {
            const { isSuppressedBlockId } = await import("../../command/dispatcher/tx-batcher");

            while (this.createdQueue.size > 0) {
                const queueToProcess = new Map(this.createdQueue);
                this.createdQueue.clear();

                for (const [blockId, eventData] of queueToProcess.entries()) {
                    await this.processBlockTagsDiff(blockId, eventData.payload, "insert", eventData.opId);
                    if (!isSuppressedBlockId(blockId)) {
                        await this.processBlockCreated(blockId);
                    }
                    this.markCreatedProcessed(blockId);
                }
            }
        } finally {
            this.isDrainingCreated = false;
            if (this.createdQueue.size > 0 && !this.createdTimer) {
                this.createdTimer = setTimeout(() => {
                    this.createdTimer = null;
                    void this.processCreatedQueue();
                }, 50);
            }
        }
    }

    private enqueueBlockEvent(blockId: string, payload: any, action?: string, opId?: string) {
        this.eventQueue.set(blockId, { payload, action, opId, timestamp: Date.now() });

        if (this.queueTimer) {
            clearTimeout(this.queueTimer);
        }

        this.queueTimer = setTimeout(() => {
            void this.processQueue();
        }, 300);
    }

    private async processQueue() {
        const queueToProcess = new Map(this.eventQueue);
        this.eventQueue.clear();

        for (const [blockId, eventData] of queueToProcess.entries()) {
            if (eventData.action === "delete") {
                globalSupertagsCache.delete(blockId);
                this.processedCreatedBlockIds.delete(blockId);
                continue;
            }

            await this.processBlockTagsDiff(blockId, eventData.payload, eventData.action, eventData.opId);
            await this.processBlockContentChanged(blockId);
        }
    }

    private isTagEnabled(tagName: string, _isLogicTag: boolean = false): boolean {
        const pref = supertagBinder.getPref(tagName);
        if (pref === "disabled") return false;
        if (pref && pref !== "enabled" && pref !== "auto") return true;
        return true;
    }

    public async processBlockTagsDiff(blockId: string, payload?: any, action?: string, opId?: string) {
        try {
            let newTagsSet: Set<string> | null = null;
            if (payload) {
                newTagsSet = this.extractTagsFromPayload(payload, action, opId);
            }

            if (newTagsSet === null) {
                const attrsRes = await post("/api/attr/getBlockAttrs", { id: blockId });
                const attrs = attrsRes?.data || attrsRes || {};
                const rawTags = attrs["custom-supertags"];
                newTagsSet = new Set(parseSupertags(rawTags));
            }

            const hasKnownHistory = globalSupertagsCache.has(blockId);
            const oldTagsSet = new Set<string>(globalSupertagsCache.get(blockId) || []);

            const { added, removed } = diffSupertags(oldTagsSet, newTagsSet);

            if (newTagsSet.size > 0) {
                globalSupertagsCache.set(blockId, Array.from(newTagsSet));
            } else {
                globalSupertagsCache.delete(blockId);
            }

            // 首次见到该块且非显式属性更新动作时，仅冷启动同步缓存，不误报为 tag_created
            const isAttrAction = action === "setAttrs" || action === "updateAttrs" || action === "setBlockAttrs";
            if (!hasKnownHistory && !isAttrAction) {
                return;
            }

            if (added.length === 0 && removed.length === 0) {
                return;
            }

            for (const tag of added) {
                await this.processNewTag(blockId, tag);
            }

            for (const tag of removed) {
                await this.processRemovedTag(blockId, tag);
            }
        } catch (err) {
            console.error("[Supertag] Failed to process block tags diff:", blockId, err);
        }
    }

    public async processNativeTags(blockId: string, content: string, _editorEl?: HTMLElement) {
        try {
            if (!content || !content.includes('data-type="tag"') && !content.includes('data-type="NodeTag"')) {
                return;
            }

            const tempDiv = document.createElement("div");
            tempDiv.innerHTML = content;

            const tagElements = tempDiv.querySelectorAll('[data-type="tag"], [data-type="NodeTag"]');
            if (tagElements.length === 0) {
                return;
            }

            const supertags = new Set<string>();
            SUPERTAG_REGISTRY.forEach(item => {
                const clean = cleanTagString(item.typeTag);
                if (clean) supertags.add(clean);
            });

            const tagsToMigrate: string[] = [];
            tagElements.forEach((el: any) => {
                const tagText = (el.textContent || "")
                    .replace(/#/g, '')
                    .replace(/[\u200B-\u200D\uFEFF]/g, '')
                    .trim()
                    .toLowerCase();
                if (supertags.has(tagText)) {
                    tagsToMigrate.push(tagText);
                    el.remove();
                }
            });

            if (tagsToMigrate.length === 0) {
                return;
            }

            const attrsRes = await post("/api/attr/getBlockAttrs", { id: blockId });
            const attrs = attrsRes?.data || attrsRes || {};
            const rawTags = attrs["custom-supertags"];
            const currentCustom = parseSupertags(rawTags);

            const updatedCustom = Array.from(new Set([...currentCustom, ...tagsToMigrate]));

            const blockDiv = tempDiv.firstElementChild as HTMLElement;
            if (blockDiv) {
                blockDiv.setAttribute("custom-supertags", JSON.stringify(updatedCustom));
            }

            await post("/api/attr/setBlockAttrs", {
                id: blockId,
                attrs: {
                    "custom-supertags": JSON.stringify(updatedCustom)
                }
            });

            const activeProtyle = (window as any).activeProtyleInstance;
            let blockInActiveEditor = false;

            if (activeProtyle?.element) {
                const liveBlock = activeProtyle.element.querySelector(`[data-node-id="${blockId}"]`);
                if (liveBlock) {
                    blockInActiveEditor = true;
                    liveBlock.setAttribute("custom-supertags", JSON.stringify(updatedCustom));
                    const liveTags = liveBlock.querySelectorAll('[data-type="tag"], [data-type="NodeTag"]');
                    liveTags.forEach((el: any) => {
                        const t = (el.textContent || "")
                            .replace(/#/g, '')
                            .replace(/[\u200B-\u200D\uFEFF]/g, '')
                            .trim()
                            .toLowerCase();
                        if (supertags.has(t)) el.remove();
                    });
                    SupertagRenderer.renderSingleBlockElement(liveBlock as HTMLElement);
                }
            }

            if (!blockInActiveEditor) {
                const newHTML = blockDiv ? blockDiv.outerHTML : tempDiv.innerHTML;
                try {
                    await post("/api/block/updateBlock", {
                        dataType: "dom",
                        data: newHTML,
                        id: blockId
                    });
                } catch (e) {
                    console.error("[Supertag] Native updateTransaction failed, falling back:", e);
                }
            }

            globalSupertagsCache.set(blockId, updatedCustom);

            for (const t of tagsToMigrate) {
                await this.processNewTag(blockId, t);
            }
        } catch (err) {
            console.error("[Supertag-Migration] Error during native tag auto migration:", err);
        }
    }

    private extractTagsFromPayload(payload: any, action?: string, _opId?: string): Set<string> | null {
        if (!payload) return null;
        if (action === "setAttrViewCell" || action === "updateAttrViewCell") {
            return null;
        }

        const tags = new Set<string>();
        let hasTagField = false;

        const customSupertags = payload["custom-supertags"] || payload?.attrs?.["custom-supertags"];
        if (customSupertags !== undefined) {
            hasTagField = true;
            parseSupertags(customSupertags).forEach(t => tags.add(cleanTagString(t)));
        }

        const ial = payload.ial || payload.data?.ial;
        if (ial && typeof ial === "string") {
            const match = ial.match(/custom-supertags="([^"]+)"/);
            if (match) {
                hasTagField = true;
                const unescaped = match[1].replace(/&quot;/g, '"');
                parseSupertags(unescaped).forEach(t => tags.add(cleanTagString(t)));
            }
        }

        const dom = payload.dom || payload.data?.dom;
        if (dom && typeof dom === "string") {
            const match = dom.match(/custom-supertags="([^"]+)"/);
            if (match) {
                hasTagField = true;
                const unescaped = match[1].replace(/&quot;/g, '"');
                parseSupertags(unescaped).forEach(t => tags.add(cleanTagString(t)));
            }
        }

        if (hasTagField) {
            return tags;
        }

        return null;
    }

    public async processNewTag(blockId: string, tag: string) {
        try {
            const cleanTag = cleanTagString(tag);
            if (!cleanTag) return;
            const rootTag = cleanTag.split(/[\.\/]/)[0];

            // 更新单一真相源缓存
            const curTags = new Set<string>(globalSupertagsCache.get(blockId) || []);
            curTags.add(cleanTag);
            globalSupertagsCache.set(blockId, Array.from(curTags));

            this.dataRegistry = await getGlobalTypeConfigs();

            const dataMatches = this.dataRegistry.filter(c => {
                const t = cleanTagString(c.typeName);
                return this.isTagEnabled(c.typeName) && (t === cleanTag || t === rootTag);
            });

            let targetConfig: TypeConfig | null = null;
            const prefAvId = supertagBinder.getPref(cleanTag) || supertagBinder.getPref(rootTag);

            if (prefAvId && prefAvId !== "disabled" && prefAvId !== "enabled") {
                targetConfig = this.dataRegistry.find(c => c.avId === prefAvId) || ({
                    typeName: rootTag,
                    avId: prefAvId,
                    avName: rootTag,
                    blockId: ""
                } as TypeConfig);
            } else if (dataMatches.length > 0) {
                targetConfig = dataMatches.find(m => Boolean(m.avId)) || dataMatches[0];
            }

            if (targetConfig) {
                await supertagBinder.applySupertag(blockId, cleanTag, targetConfig);
            }

            // 首次打标时若主标签尚未建库，后台静默按 rootTag 建库并同步 Schema 列
            if (!targetConfig?.avId && this.isTagEnabled(rootTag)) {
                void import("../projection/av-vault").then(m => m.ensureHostedDatabaseForTag(rootTag));
            }

            try {
                const { applyDbTagDefaults } = await import("../../av/av-setting/db-config");
                await applyDbTagDefaults(blockId, cleanTag, targetConfig?.avId);
            } catch (defErr) {
                console.warn("[Supertag] applyDbTagDefaults failed:", defErr);
            }

            await triggerConditionalCommands(blockId, cleanTag, "tag_created");
            await this.ensureCommandButtons(blockId, cleanTag);
            if (cleanTag === "task" || cleanTag === "project") {
                scheduleRefreshVisibleProjectPills();
            }
        } catch (e) {
            console.error("[Supertag] Failed to process new tag:", blockId, e);
        }
    }

    /**
     * 若该超标签配置了 Button 命令，在块下方新建一个段落块，内含命令按钮。
     * 通过块属性 custom-index-buttons 去重（已有按钮段落则跳过）。
     */
    private async ensureCommandButtons(blockId: string, tag: string) {
        const cleanTag = tag.replace(/^#/, "").trim().toLowerCase();
        const rootTag = cleanTag.split(/[\.\/]/)[0];
        const buttonEntries = SUPERTAG_REGISTRY.filter(l => {
            const t = l.typeTag.toLowerCase();
            return (t === cleanTag || t === rootTag) && l.uiLocation === "Button" && l.commandRef;
        });
        if (buttonEntries.length === 0) return;

        try {
            const attrsRes = await post("/api/attr/getBlockAttrs", { id: blockId });
            if (attrsRes?.data?.["custom-index-buttons"]) {
                return;
            }
        } catch { /* ignore */ }

        const buttonsMd = buttonEntries.map(e => {
            const cmdDef = commandRegistry.getCommand(e.commandRef);
            const label = cmdDef?.name || e.commandRef;
            const href = encodeBtnHref({ command: e.commandRef, param: e.inputMapping || undefined });
            return `[⚡ ${label}](${href})`;
        }).join(" ");

        const res = await post("/api/block/insertBlock", {
            previousID: blockId,
            dataType: "markdown",
            data: buttonsMd
        });
        const tx = Array.isArray(res) ? res : ((res as any)?.data || res);
        const newBlockId = Array.isArray(tx) ? tx[0]?.doOperations?.[0]?.id : (tx as any)?.id;
        if (newBlockId) {
            await post("/api/attr/setBlockAttrs", { id: blockId, attrs: { "custom-index-buttons": newBlockId } });
        }
    }

    public async processRemovedTag(blockId: string, tag: string) {
        try {
            const cleanTag = cleanTagString(tag);
            
            const cached = new Set<string>(globalSupertagsCache.get(blockId) || []);
            if (cached.delete(cleanTag)) {
                if (cached.size > 0) {
                    globalSupertagsCache.set(blockId, Array.from(cached));
                } else {
                    globalSupertagsCache.delete(blockId);
                }
            }

            // 从 Hot-SQLite 内存表中即时移除该块
            await supertagAVProjector.removeBlockFromVirtualTable(blockId, cleanTag);

            await triggerConditionalCommands(blockId, cleanTag, "tag_removed");
            if (cleanTag === "task" || cleanTag === "project") {
                scheduleRefreshVisibleProjectPills();
            }
        } catch (e) {
            console.error("[Supertag] Failed to process removed tag:", blockId, e);
        }
    }

    public emit(event: string, data: any) {
        if (event === "task_completed" && data?.blockId) {
            void this.processTaskCompleted(data.blockId);
        } else if (event === "tag_removed" && data?.blockId && data?.removedTag) {
            void this.processRemovedTag(data.blockId, data.removedTag);
        }
    }

    public async processTaskCompleted(blockId: string) {
        try {
            const attrsRes = await post("/api/attr/getBlockAttrs", { id: blockId });
            const attrs = attrsRes?.data || attrsRes || {};

            // 检查 #task 的 status 复选框字段是否更新为了 true
            const taskStatus = attrs["custom-tag--task--status"];
            if (String(taskStatus || "").trim().toLowerCase() !== "true") {
                return;
            }

            // 2. 提取当前块上挂载的超级标签列表
            const rawTags = attrs["custom-supertags"];
            const currentTags = parseSupertags(rawTags).map(t => cleanTagString(t)).filter(Boolean);

            if (currentTags.length === 0) {
                return;
            }

            // 3. 针对当前块上挂载的所有 Supertag 广播 task_completed 事件
            // 只有绑定了 task_completed (或 [任务完成时]) 条件的 Supertag 才会触发其动作
            for (const tag of currentTags) {
                await triggerConditionalCommands(blockId, tag, "task_completed");
            }

            // 4. 级联广播触发同文档或祖先树中监听了 task_completed 的组件 (如 #player 或 #project)
            await dispatchScopeEvents(blockId, "task_completed");
            scheduleRefreshVisibleProjectPills();
        } catch (e) {
            console.error("[Supertag] Failed to process task completed:", blockId, e);
        }
    }

    public async processBlockCreated(blockId: string) {
        try {
            // ⚡ 统一通过 dispatchScopeEvents 进行完备的作用域与过滤器级联分发
            await dispatchScopeEvents(blockId, "block_created");
        } catch (e) {
            console.error("[Supertag] Failed to process block created:", blockId, e);
        }
    }

    public async processBlockContentChanged(blockId: string) {
        try {
            // ⚡ 统一通过 dispatchScopeEvents 进行完备的作用域与过滤器级联分发
            await dispatchScopeEvents(blockId, "block_content_changed");
        } catch (e) {
            console.error("[Supertag] Failed to process block content changed:", blockId, e);
        }
    }

    /**
     * 响应思源文件树新建文档/子文档广播 (跨越编辑器 DOM 限制，感知文档树上的子文档生成)
     */
    public async handleDocumentCreated(data: any) {
        try {
            if (!data) return;
            const path = data.path;
            if (typeof path !== "string") return;

            const segments = path.split("/").filter(Boolean);
            const filename = segments.slice(-1)[0] || "";
            const docId = data.id || data.rootID || filename.replace(/\.sy$/i, "");
            const parentId = data.parentID || segments.slice(-2, -1)[0] || "";

            if (!docId) return;

            void backgroundScheduler.triggerEventTasks("doc_created", { block_id: docId, root_id: docId, id: docId, parent_id: parentId, path });

            // 构造完整的文档级别目标元数据 (零网络查询，100% 准确)
            const docTargetInfo: TargetBlockInfo = {
                id: docId,
                root_id: docId,
                parent_id: parentId,
                path: path,
                type: "d",
                subType: "d",
                markdown: "",
                tags: [],
                isList: false,
                isTodo: false,
                isHeading: false,
                isParagraph: false,
                isDoc: true,
                isAv: false,
                actualTargetId: docId,
                domEl: null
            };

            // ⚡ 派发 block_created 事件：
            // 若 parentId (父文档) 挂载了超级标签且配置了 [Scope: children / full_scope, Filter: doc] (或 all)，
            // 父文档将作为宿主捕获该事件，对新建的子文档自动执行绑定动作
            await dispatchScopeEvents(docId, "block_created", docTargetInfo);
        } catch (err) {
            console.error("[Supertag] 处理新建文档广播异常:", err);
        }
    }
}

export const supertagMonitor = new SupertagMonitor();
