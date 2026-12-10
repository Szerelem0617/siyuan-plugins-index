import { post } from "../../../shared/api-client/request";
import { showMessage } from "siyuan";
import { supertagMonitor } from "../core/supertag-listener";
import { syncAndRenderProjectPill, scheduleRefreshVisibleProjectPills } from "../core/project-progress";
import {
    BUILTIN_DISPLAY_WIDGETS,
    parseWidgetConfigFromBlock,
    resolveWidgetItems,
    isWidgetValueDone,
    type DisplayWidgetConfig
} from "./display-widget";
import { openWidgetChecklistPopover } from "./widget-popover";
import { globalSupertagsCache, SUPERTAG_REGISTRY, getLayer2CommandDisplayName, isDevInitSysEnabled } from "../../command/registration";
import { parseSupertags, serializeSupertags } from "../core/supertag-diff";
import { evaluateCondition } from "../core/condition-evaluator";
import { dispatchCommand } from "../../command/command-dispatcher";
import { commandRegistry } from "../../command/registry/command-registry";
import {
    syncPagePropertyPanel,
    openBlockPropertyPopover,
    closeBlockPropertyPopover
} from "./inline-property-panel";

export class SupertagRenderer {
    private static isObserverInit = false;
    private static observer: MutationObserver | null = null;
    private static txFlushedHandler: (() => void) | null = null;

    /**
     * 初始化前端 MutationObserver 监听器。
     * 当 DOM 节点变动或 custom-supertags / custom-index-task 属性改变时，
     * 自动在前端实时挂载渲染 Supertag 胶囊药丸，无需后端轮询或复杂 API 调用。
     */
    public static initAutoObserver() {
        if (!isDevInitSysEnabled()) {
            this.destroyAutoObserver();
            return;
        }
        if (this.isObserverInit) return;
        this.isObserverInit = true;

        let timer: any = null;
        const pendingBlocks = new Set<HTMLElement>();

        this.observer = new MutationObserver((mutations) => {
            if (!isDevInitSysEnabled()) {
                this.destroyAutoObserver();
                return;
            }
            let hasCustomChange = false;

            for (const m of mutations) {
                if (m.type === "attributes") {
                    const attr = m.attributeName || "";
                    if (attr.startsWith("custom-")) {
                        hasCustomChange = true;
                        const block = (m.target as HTMLElement)?.closest('[data-node-id]') as HTMLElement | null;
                        if (block) pendingBlocks.add(block);
                    }
                } else if (m.type === "childList" && (m.addedNodes.length > 0 || m.removedNodes.length > 0)) {
                    hasCustomChange = true;
                    m.addedNodes.forEach((node) => {
                        if (node instanceof HTMLElement) {
                            if (node.hasAttribute("custom-supertags") || node.hasAttribute("custom-task") || node.hasAttribute("custom-index-task")) {
                                pendingBlocks.add(node);
                            }
                            node.querySelectorAll?.("[custom-supertags], [custom-task], [custom-index-task]").forEach((child) => {
                                pendingBlocks.add(child as HTMLElement);
                            });
                        }
                    });
                }
            }

            if (!hasCustomChange) return;

            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                if (pendingBlocks.size > 0) {
                    pendingBlocks.forEach(block => {
                        this.renderSingleBlockElement(block);
                    });
                    pendingBlocks.clear();
                } else {
                    const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
                    const editorEl = activeProtyle?.element || document.querySelector(".protyle-content") || document.body;
                    if (editorEl) {
                        this.renderBlockTags(editorEl as HTMLElement);
                    }
                }
            }, 30);
        });

        this.observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true
        });

        // 订阅事务落盘事件，在 Protyle 完成异步 DOM 补丁后做一次轻量兜底渲染
        this.txFlushedHandler = () => {
            setTimeout(() => {
                const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
                const editorEl = activeProtyle?.element || document.querySelector(".protyle:not(.fn__none) .protyle-wysiwyg");
                if (editorEl) {
                    this.renderBlockTags(editorEl as HTMLElement);
                }
            }, 120);
        };
        window.addEventListener("indexos:tx-flushed", this.txFlushedHandler);
    }

    /**
     * 停止监听器并清除界面所有 Supertag 胶囊药丸
     */
    public static destroyAutoObserver() {
        if (this.observer) {
            this.observer.disconnect();
            this.observer = null;
        }
        if (this.txFlushedHandler) {
            window.removeEventListener("indexos:tx-flushed", this.txFlushedHandler);
            this.txFlushedHandler = null;
        }
        this.isObserverInit = false;
        this.clearAllPills();
    }

    /**
     * 清理页面上所有 Supertag 相关的 DOM 元素
     */
    public static clearAllPills() {
        closeBlockPropertyPopover();
        document.querySelectorAll(".indexos-supertag-container, .indexos-supertag-pill, .indexos-supertag-wrapper, .index-doc-supertags, .index-block-meta-container, .indexos-page-property-panel").forEach(el => el.remove());
    }

    /**
     * Scan the editor and render tags for the page and its blocks.
     */
    public static async render(protyle: any) {
        if (!isDevInitSysEnabled()) {
            this.clearAllPills();
            return;
        }
        if (!protyle || !protyle.element) return;
        const docId = protyle.block?.id || protyle.blockId;
        if (!docId) return;

        // 1. Render document-level tags (below the document title)
        await this.renderDocumentTags(docId, protyle.element);

        // 2. Render block-level tags for all blocks in the editor
        this.renderBlockTags(protyle.element);
    }

    /**
     * Sync document-level attributes onto .protyle-title and render tags at top-right via renderSingleBlockElement.
     */
    public static async renderDocumentTags(docId: string, editorEl: HTMLElement) {
        try {
            const titleEl = (editorEl?.classList?.contains("protyle-title") 
                ? editorEl 
                : editorEl?.querySelector?.(".protyle-title")) as HTMLElement || document.querySelector(".protyle-title") as HTMLElement;
            if (!titleEl) return;

            // 清理历史版本遗留的标题下方容器
            titleEl.querySelector(".index-doc-supertags")?.remove();

            const pageDocId = titleEl.getAttribute("data-node-id");
            const targetDocId = pageDocId || docId;
            if (!targetDocId) return;

            if (!pageDocId) {
                titleEl.setAttribute("data-node-id", targetDocId);
            }

            const attrsRes = await post("/api/attr/getBlockAttrs", { id: targetDocId });
            const attrs = attrsRes?.data || attrsRes || {};
            const rawTags = attrs["custom-supertags"] || "";
            const tags = parseSupertags(rawTags);
            globalSupertagsCache.set(targetDocId, tags);

            if (rawTags) titleEl.setAttribute("custom-supertags", rawTags);
            else titleEl.removeAttribute("custom-supertags");

            const taskStatus = attrs["custom-task"] || attrs["custom-index-task"] || attrs["custom-task-status"] || "";
            if (taskStatus) titleEl.setAttribute("custom-task", taskStatus);
            else titleEl.removeAttribute("custom-task");

            this.renderSingleBlockElement(titleEl);
            syncPagePropertyPanel(targetDocId, titleEl, tags, (_id, rawKey, val) => {
                if (val) titleEl.setAttribute(rawKey, val);
                else titleEl.removeAttribute(rawKey);
            });
        } catch (e) {
            console.error("[SupertagRenderer] Failed to render document tags:", e);
        }
    }

    /**
     * Render tags on a single block or document title DOM element (unified top-right .protyle-attr).
     */
    public static renderSingleBlockElement(blockEl: HTMLElement) {
        if (!blockEl || !blockEl.getAttribute) return;

        const isDocTitle = blockEl.classList.contains("protyle-title");
        if (!isDocTitle && blockEl.closest(".protyle-title")) {
            return;
        }

        const blockId = blockEl.getAttribute("data-node-id");
        if (!blockId) return;

        const editorEl = (isDocTitle
            ? (blockEl.closest(".protyle") as HTMLElement)
            : (blockEl.closest(".protyle-wysiwyg") as HTMLElement)) || document.body;
        const rawTags = blockEl.getAttribute("custom-supertags") || "";
        let taskStatus = blockEl.getAttribute("custom-task") || blockEl.getAttribute("custom-index-task") || blockEl.getAttribute("custom-task-status") || "";

        const tags = parseSupertags(rawTags);
        const cleanTagList = tags.map(t => t.replace(/^#/, "").trim().toLowerCase());
        const canonicalBlockId = blockId;

        // 🌟 核心状态机自愈：拥有 task 超级标签时，若尚未被显式赋值，默认就绪为 pending
        if (cleanTagList.includes("task") && !taskStatus) {
            taskStatus = "pending";
        }

        const customWidget = parseWidgetConfigFromBlock(blockEl);
        const isTask = Boolean(taskStatus) || customWidget?.inlineMode === "checkbox";

        let attrEl = blockEl.querySelector(".protyle-attr") as HTMLElement;
        if (!attrEl) {
            attrEl = document.createElement("div");
            attrEl.className = "protyle-attr";
            attrEl.setAttribute("contenteditable", "false");
            blockEl.appendChild(attrEl);
        }

        let container = attrEl.querySelector(".index-block-meta-container") as HTMLElement;
        
        if (tags.length === 0 && !isTask && !customWidget) {
            if (container) container.remove();
            return;
        }

        const effectiveTagSet = new Set(cleanTagList.flatMap(t => [t, t.split(/[\.\/]/)[0]]));
        const vBtnConfigs = SUPERTAG_REGISTRY.filter(r => r.uiLocation === "VirtualButton" && effectiveTagSet.has(r.typeTag.toLowerCase()));
        const vBtnSig = vBtnConfigs.map(v => `${v.commandRef}:${v.condition || ''}:${v.buttonLabel || ''}`).join(";");
        const widgetSig = customWidget ? `${customWidget.id}:${customWidget.inlineMode}:${customWidget.sourceType}` : "";
        const renderedKey = `${tags.join(",")}|${taskStatus || ""}|${vBtnSig}|${widgetSig}`;

        if (container && container.getAttribute("data-rendered-key") === renderedKey) {
            return;
        }

        if (container) {
            container.innerHTML = "";
            container.setAttribute("data-rendered-key", renderedKey);
        } else {
            container = document.createElement("div");
            container.className = "index-block-meta-container";
            container.setAttribute("data-rendered-key", renderedKey);
            container.style.cssText = "display: inline-flex; align-items: center; gap: 4px; margin-right: 4px; vertical-align: middle;";
            
            if (attrEl.firstChild) {
                attrEl.insertBefore(container, attrEl.firstChild);
            } else {
                attrEl.appendChild(container);
            }
        }

        if (isTask && taskStatus) {
            const checkboxPill = this.createCheckboxPill(canonicalBlockId, taskStatus, editorEl);
            container.appendChild(checkboxPill);
        }

        const openPopover = (anchor: HTMLElement) => {
            openBlockPropertyPopover(canonicalBlockId, anchor, (_id, rawKey, val) => {
                if (val) blockEl.setAttribute(rawKey, val);
                else blockEl.removeAttribute(rawKey);
                this.renderSingleBlockElement(blockEl);
            });
        };

        tags.forEach(tag => {
            const cleanTag = tag.replace(/^#/, "").trim().toLowerCase();
            const pill = this.createTagPill(
                tag,
                async () => {
                    await this.removeTagFromBlock(canonicalBlockId, tag, isDocTitle ? "doc" : "block", editorEl);
                },
                true,
                isDocTitle ? undefined : (el) => openPopover(el)
            );
            container.appendChild(pill);

            if (cleanTag === "project" && customWidget && customWidget.inlineMode !== "none") {
                void syncAndRenderProjectPill(canonicalBlockId, blockEl, pill).then(() => {
                    const badge = pill.querySelector(".index-project-progress-badge") as HTMLElement | null;
                    if (badge && customWidget.popoverMode === "checklist" && !badge.dataset.popoverBound) {
                        badge.dataset.popoverBound = "1";
                        badge.style.cursor = "pointer";
                        badge.addEventListener("mousedown", (e) => {
                            e.preventDefault();
                            e.stopPropagation();
                        });
                        badge.addEventListener("click", (e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            void openWidgetChecklistPopover(badge, customWidget, canonicalBlockId, blockEl, () => {
                                void syncAndRenderProjectPill(canonicalBlockId, blockEl, pill);
                            });
                        });
                    }
                });
            }

            // 渲染该 Supertag 绑定的 Virtual Button (虚拟悬浮按钮)
            this.renderVirtualButtonsForTag(canonicalBlockId, tag, blockEl, editorEl, container);
        });

        // 独立客制化展示组件（非 #project 胶囊内置，如自定义 SQL 汇总组件）
        if (customWidget && customWidget.inlineMode !== "checkbox" && customWidget.inlineMode !== "none" && !cleanTagList.includes("project")) {
            const customPill = this.createCustomWidgetPill(canonicalBlockId, blockEl, customWidget);
            container.appendChild(customPill);
        }

        if (cleanTagList.includes("task")) {
            scheduleRefreshVisibleProjectPills();
        }
    }

    /**
     * 根据 Block Filter 条件动态挂载 Virtual Button (虚拟悬浮按钮)
     */
    private static renderVirtualButtonsForTag(
        blockId: string,
        tag: string,
        blockEl: HTMLElement,
        editorEl: HTMLElement,
        container: HTMLElement
    ) {
        const cleanTag = tag.replace(/^#/, "").trim().toLowerCase();
        const rootTag = cleanTag.split(/[\.\/]/)[0];
        const vEntries = SUPERTAG_REGISTRY.filter(l => {
            const t = l.typeTag.toLowerCase();
            return (t === cleanTag || t === rootTag) && l.uiLocation === "VirtualButton" && l.commandRef;
        });
        if (vEntries.length === 0) return;

        // 收集块属性
        const attrs: Record<string, string> = {};
        for (let i = 0; i < blockEl.attributes.length; i++) {
            const attr = blockEl.attributes[i];
            if (attr.name.startsWith("custom-") || attr.name.startsWith("data-") || attr.name === "updated") {
                attrs[attr.name] = attr.value;
            }
        }
        const blockContent = blockEl.textContent || "";

        for (const entry of vEntries) {
            const cond = entry.condition || entry.blockFilter;
            const isMatch = evaluateCondition(cond, {
                id: blockId,
                attrs,
                content: blockContent
            });

            if (isMatch) {
                const vBtn = this.createVirtualButtonPill(blockId, entry, blockEl, editorEl);
                container.appendChild(vBtn);
            }
        }
    }

    private static createVirtualButtonPill(
        blockId: string,
        entry: any,
        blockEl: HTMLElement,
        editorEl: HTMLElement
    ): HTMLElement {
        const cmdDef = commandRegistry.getCommand(entry.commandRef);
        const displayName = entry.buttonLabel || entry.methodName || getLayer2CommandDisplayName(entry.commandRef, cmdDef?.name);

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "indexos-virtual-button indexos-btn-inline";
        btn.style.cssText = `
            display: inline-flex;
            align-items: center;
            gap: 3px;
            padding: 1px 7px;
            height: 18px;
            font-size: 10px;
            font-weight: 600;
            line-height: 16px;
            box-sizing: border-box;
            vertical-align: middle;
        `;
        btn.innerHTML = `<span>⚡</span><span>${displayName}</span>`;
        btn.title = `虚拟按钮 [${displayName}] (满足条件动态悬浮)`;

        btn.addEventListener("click", async (e) => {
            e.preventDefault();
            e.stopPropagation();
            try {
                btn.style.opacity = "0.5";
                const ctx = { blockEl, protyleEl: editorEl, vars: { block_id: blockId } };
                await dispatchCommand(entry.commandRef, entry.inputMapping || "", ctx as any);
                // 触发重新渲染
                setTimeout(() => {
                    SupertagRenderer.renderBlockTags(editorEl);
                }, 100);
            } catch (err: any) {
                showMessage(`执行虚拟按钮失败: ${err?.message || err}`, 3000, "error");
            } finally {
                btn.style.opacity = "1";
            }
        });

        return btn;
    }

    /**
     * Scan the DOM for blocks carrying `custom-supertags`, `custom-task` or `custom-index-task` and render inline pills.
     */
    public static renderBlockTags(editorEl: HTMLElement) {
        const wysiwygEl = editorEl.classList?.contains("protyle-wysiwyg")
            ? editorEl
            : (editorEl.querySelector?.(".protyle-wysiwyg") as HTMLElement | null) || editorEl;
        const blocks = wysiwygEl.querySelectorAll("[custom-supertags], [custom-task], [custom-index-task], [custom-index-widget]");
        blocks.forEach((block: any) => {
            this.renderSingleBlockElement(block);
        });
    }

    private static createCustomWidgetPill(blockId: string, blockEl: HTMLElement, config: DisplayWidgetConfig): HTMLElement {
        const pill = document.createElement("div");
        pill.className = "index-custom-widget-pill indexos-supertag-chip";
        pill.style.cssText = `
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 0px 6px;
            border-radius: 3px;
            background-color: var(--indexos-accent-badge-bg);
            border: 1px solid var(--indexos-border-light);
            color: var(--indexos-accent-badge-text);
            font-family: ui-monospace, monospace;
            font-weight: 600;
            font-size: 10px;
            line-height: 1.2;
            cursor: ${config.popoverMode === "checklist" ? "pointer" : "default"};
            user-select: none;
        `;
        pill.textContent = `${config.title || "汇总"} …`;

        const refresh = async () => {
            const items = await resolveWidgetItems(config, blockId, blockEl);
            if (!pill.isConnected) return;
            const total = items.length;
            const done = items.filter(i => i.isDone).length;
            const percent = total > 0 ? Math.round((done / total) * 100) : 0;
            pill.textContent = config.inlineMode === "count"
                ? `${config.title || "汇总"} ${total}`
                : `${config.title || "汇总"} ${done}/${total} · ${percent}%`;
        };
        void refresh();

        if (config.popoverMode === "checklist") {
            pill.addEventListener("mousedown", (e) => {
                e.preventDefault();
                e.stopPropagation();
            });
            pill.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                void openWidgetChecklistPopover(pill, config, blockId, blockEl, () => void refresh());
            });
        }
        return pill;
    }

    private static createCheckboxPill(blockId: string, status: string, editorEl: HTMLElement): HTMLElement {
        const pill = document.createElement("div");
        pill.className = "index-task-checkbox-pill indexos-supertag-chip";
        const taskConfig = BUILTIN_DISPLAY_WIDGETS.task;
        const isCompleted = isWidgetValueDone(status, taskConfig.doneValues);
        
        pill.style.cssText = `
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 1px 8px;
            border-radius: 3px;
            background-color: ${isCompleted ? "var(--indexos-accent-badge-bg)" : "var(--indexos-bg-container)"};
            border: 1px solid var(--indexos-border-light);
            color: ${isCompleted ? "var(--indexos-accent-primary)" : "var(--indexos-text-muted)"};
            font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
            font-weight: 600;
            font-size: 10px;
            height: 18px;
            line-height: 16px;
            cursor: pointer;
            transition: all 0.15s ease-in-out;
            user-select: none;
            vertical-align: middle;
            box-sizing: border-box;
        `;
        
        pill.innerText = isCompleted ? "☑ 完成" : "☐ 待办";

        const toggleTask = async (e: Event) => {
            e.preventDefault();
            e.stopPropagation();
            const newStatus = isCompleted ? "pending" : "completed";

            try {
                // Update DOM immediately for instant UI feedback with safe null-checks
                const titleNode = editorEl?.querySelector?.(".protyle-title");
                let pairedBlockId: string | null = null;

                if (titleNode && titleNode.getAttribute("data-node-id") === blockId) {
                    titleNode.setAttribute("custom-task", newStatus);
                } else {
                    const node = (editorEl?.querySelector?.(`[data-node-id="${blockId}"]`) || document.querySelector(`[data-node-id="${blockId}"]`)) as HTMLElement | null;
                    if (node) {
                        node.setAttribute("custom-task", newStatus);
                        // 列表项与直属段落双向同步 custom-task，防止 MutationObserver 用旧属性回写覆盖
                        const childPara = node.getAttribute("data-type") === "NodeListItem"
                            ? (node.querySelector(':scope > .p[data-node-id], .p[data-node-id]') as HTMLElement | null)
                            : null;
                        if (childPara && (childPara.hasAttribute("custom-task") || childPara.hasAttribute("custom-supertags"))) {
                            childPara.setAttribute("custom-task", newStatus);
                            pairedBlockId = childPara.getAttribute("data-node-id");
                        }
                        const parentLi = node.closest('[data-type="NodeListItem"]') as HTMLElement | null;
                        if (parentLi && parentLi !== node) {
                            parentLi.setAttribute("custom-task", newStatus);
                            pairedBlockId = parentLi.getAttribute("data-node-id");
                        }
                    }
                }

                // Update backend attribute
                await post("/api/attr/setBlockAttrs", {
                    id: blockId,
                    attrs: {
                        "custom-task": newStatus
                    }
                });
                if (pairedBlockId && pairedBlockId !== blockId) {
                    await post("/api/attr/setBlockAttrs", {
                        id: pairedBlockId,
                        attrs: {
                            "custom-task": newStatus
                        }
                    });
                }

                // Trigger task completed event if transitioned to completed
                if (newStatus === "completed") {
                    await supertagMonitor.processTaskCompleted(blockId);
                }

                // Re-render
                const titleNodeAfter = editorEl?.querySelector?.(".protyle-title");
                if (titleNodeAfter && titleNodeAfter.getAttribute("data-node-id") === blockId) {
                    await SupertagRenderer.renderDocumentTags(blockId, editorEl);
                } else {
                    const block = (editorEl?.querySelector?.(`[data-node-id="${blockId}"]`) || document.querySelector(`[data-node-id="${blockId}"]`)) as HTMLElement;
                    if (block) SupertagRenderer.renderSingleBlockElement(block);
                }
                scheduleRefreshVisibleProjectPills();
            } catch (err) {
                console.error("[SupertagRenderer] Failed to toggle virtual task status:", err);
                showMessage("更新任务状态失败", 3000, "error");
            }
        };

        pill.addEventListener("click", toggleTask);
        return pill;
    }

    private static createTagPill(
        tagName: string,
        onRemove: () => Promise<void>,
        isSmall: boolean = false,
        onClick?: (el: HTMLElement) => void
    ): HTMLElement {
        const pill = document.createElement("div");
        pill.className = "index-supertag-pill indexos-supertag-chip";
        pill.setAttribute("data-supertag", tagName.replace(/^#/, "").trim().toLowerCase());
        
        pill.style.cssText = `
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: ${isSmall ? "0px 6px" : "2px 8px"};
            border-radius: 3px;
            background-color: var(--indexos-accent-badge-bg);
            border: 1px solid var(--indexos-border-light);
            color: var(--indexos-accent-badge-text);
            font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
            font-weight: 600;
            font-size: ${isSmall ? "10px" : "11px"};
            line-height: 1.2;
            cursor: ${onClick ? "pointer" : "default"};
            transition: all 0.15s ease-in-out;
            margin-right: 4px;
            user-select: none;
            box-sizing: border-box;
        `;

        const labelSpan = document.createElement("span");
        labelSpan.style.cssText = "display: inline-flex; align-items: center; gap: 2px;";
        labelSpan.innerHTML = `<span style="opacity: 0.7;">#</span>${this.escapeHtml(tagName)}`;
        if (onClick) {
            labelSpan.title = `点击编辑 #${tagName} 属性`;
            labelSpan.addEventListener("mousedown", (e) => e.stopPropagation());
            labelSpan.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                onClick(pill);
            });
        }
        pill.appendChild(labelSpan);

        const closeBtn = document.createElement("span");
        closeBtn.className = "index-supertag-pill-close";
        closeBtn.innerHTML = "&times;";
        closeBtn.style.cssText = `
            display: inline-flex;
            align-items: center;
            justify-content: center;
            margin-left: 2px;
            font-size: 12px;
            line-height: 1;
            width: 12px;
            height: 12px;
            border-radius: 50%;
            cursor: pointer;
            opacity: 0.6;
            transition: all 0.15s ease;
        `;
        
        closeBtn.addEventListener("mouseenter", () => {
            closeBtn.style.opacity = "1";
            closeBtn.style.backgroundColor = "rgba(220, 38, 38, 0.2)";
            closeBtn.style.color = "#DC2626";
        });
        closeBtn.addEventListener("mouseleave", () => {
            closeBtn.style.opacity = "0.6";
            closeBtn.style.backgroundColor = "transparent";
            closeBtn.style.color = "inherit";
        });

        closeBtn.addEventListener("click", async (e) => {
            e.preventDefault();
            e.stopPropagation();
            await onRemove();
        });

        pill.appendChild(closeBtn);
        return pill;
    }

    private static async removeTagFromBlock(blockId: string, tagToRemove: string, scope: "doc" | "block", editorEl: HTMLElement) {
        try {
            const attrsRes = await post("/api/attr/getBlockAttrs", { id: blockId });
            const attrs = attrsRes?.data || attrsRes || {};
            const rawTags = attrs["custom-supertags"] || "";
            const currentTags = parseSupertags(rawTags);

            const newTags = currentTags.filter(t => t.toLowerCase() !== tagToRemove.toLowerCase());
            const newRawValue = serializeSupertags(newTags);

            // Update DOM attribute
            if (scope === "doc") {
                const titleEl = editorEl.querySelector(".protyle-title");
                if (newRawValue) {
                    titleEl?.setAttribute("custom-supertags", newRawValue);
                } else {
                    titleEl?.removeAttribute("custom-supertags");
                }
            } else {
                const blockEl = editorEl.querySelector(`[data-node-id="${blockId}"]`);
                if (newRawValue) {
                    blockEl?.setAttribute("custom-supertags", newRawValue);
                } else {
                    blockEl?.removeAttribute("custom-supertags");
                }
            }

            // Update Backend
            await post("/api/attr/setBlockAttrs", {
                id: blockId,
                attrs: {
                    "custom-supertags": newRawValue
                }
            });

            // Trigger Supertag Removed Event
            supertagMonitor.emit("tag_removed", { blockId, removedTag: tagToRemove });

            // Re-render
            if (scope === "doc") {
                await this.renderDocumentTags(blockId, editorEl);
            } else {
                const blockEl = editorEl.querySelector(`[data-node-id="${blockId}"]`) as HTMLElement;
                if (blockEl) this.renderSingleBlockElement(blockEl);
            }

            showMessage(`已移除标签 #${tagToRemove}`, 2000, "info");
        } catch (err) {
            console.error("[SupertagRenderer] Failed to remove tag from block:", err);
            showMessage("移除标签失败", 3000, "error");
        }
    }

    private static escapeHtml(str: string): string {
        return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    }
}
