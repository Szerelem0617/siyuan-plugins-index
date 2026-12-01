import { post } from "../../../shared/api-client/request";
import { showMessage } from "siyuan";
import { supertagMonitor } from "../core/supertag-listener";
import { globalSupertagsCache, SUPERTAG_REGISTRY, getLayer2CommandDisplayName, isDevInitSysEnabled } from "../../command/registration";
import { parseSupertags, serializeSupertags } from "../core/supertag-diff";
import { evaluateCondition } from "../core/condition-evaluator";
import { dispatchCommand } from "../../command/command-dispatcher";
import { commandRegistry } from "../../command/registry/command-registry";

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
                        if (block.classList.contains("protyle-title")) {
                            const docId = block.getAttribute("data-node-id");
                            const editorEl = block.closest(".protyle") as HTMLElement | null;
                            if (docId && editorEl) {
                                void this.renderDocumentTags(docId, editorEl);
                            }
                        } else {
                            this.renderSingleBlockElement(block);
                        }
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
        document.querySelectorAll(".indexos-supertag-container, .indexos-supertag-pill, .indexos-supertag-wrapper").forEach(el => el.remove());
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
     * Query and render tags on the document level (just below the protyle-title).
     */
    public static async renderDocumentTags(docId: string, editorEl: HTMLElement) {
        try {
            const titleEl = (editorEl?.classList?.contains("protyle-title") 
                ? editorEl 
                : editorEl?.querySelector?.(".protyle-title")) as HTMLElement || document.querySelector(".protyle-title") as HTMLElement;
            if (!titleEl) return;

            // Ensure targetDocId matches actual page document node ID
            const pageDocId = titleEl.getAttribute("data-node-id");
            const targetDocId = pageDocId || docId;
            if (!targetDocId) return;

            // Query page attributes
            const attrsRes = await post("/api/attr/getBlockAttrs", { id: targetDocId });
            const attrs = attrsRes?.data || attrsRes || {};
            const rawTags = attrs["custom-supertags"];
            const tags = parseSupertags(rawTags);
            globalSupertagsCache.set(targetDocId, tags);

            const taskStatus = attrs["custom-task"] || attrs["custom-index-task"] || attrs["custom-task-status"];
            const isTask = Boolean(taskStatus);

            // Find or create document tags container
            let container = titleEl.querySelector(".index-doc-supertags") as HTMLElement;
            if (container) {
                container.innerHTML = "";
            } else {
                container = document.createElement("div");
                container.className = "index-doc-supertags";
                container.setAttribute("contenteditable", "false");
                container.style.cssText = "display: flex; flex-wrap: wrap; gap: 6px; padding: 4px 8px; margin-top: 10px; border-bottom: 1px dashed var(--indexos-border-light); flex-shrink: 0; min-height: 24px; align-items: center;";
                titleEl.appendChild(container);
            }

            if (tags.length === 0 && !isTask) {
                container.style.display = "none";
                return;
            }

            container.style.display = "flex";

            if (isTask) {
                const checkboxPill = this.createCheckboxPill(targetDocId, taskStatus, editorEl);
                container.appendChild(checkboxPill);
            }

            tags.forEach(tag => {
                const pill = this.createTagPill(tag, async () => {
                    await this.removeTagFromBlock(targetDocId, tag, "doc", editorEl);
                }, false);
                container.appendChild(pill);

                // 挂载文档级 Supertag 的虚拟按钮
                this.renderVirtualButtonsForTag(targetDocId, tag, titleEl, editorEl, container);
            });
        } catch (e) {
            console.error("[SupertagRenderer] Failed to render document tags:", e);
        }
    }

    /**
     * Render tags on a single block DOM element.
     */
    public static renderSingleBlockElement(blockEl: HTMLElement) {
        if (!blockEl || !blockEl.getAttribute) return;
        
        // 跳过页面标题节点（页面文档级别的标签与 Task 由 renderDocumentTags 统一在标题下方挂载，避免右上角重复渲染）
        if (blockEl.classList.contains("protyle-title") || blockEl.closest(".protyle-title")) {
            return;
        }

        const blockId = blockEl.getAttribute("data-node-id");
        if (!blockId) return;

        const editorEl = blockEl.closest(".protyle-wysiwyg") as HTMLElement || document.body;
        let rawTags = blockEl.getAttribute("custom-supertags") || "";
        let taskStatus = blockEl.getAttribute("custom-task") || blockEl.getAttribute("custom-index-task") || blockEl.getAttribute("custom-task-status") || "";

        // 🌟 列表项双向属性穿透：若列表项与其子段落属性存在分离，双向聚合
        const parentLi = blockEl.closest('[data-type="NodeListItem"]') as HTMLElement | null;
        if (parentLi && parentLi !== blockEl) {
            if (!rawTags) rawTags = parentLi.getAttribute("custom-supertags") || "";
            if (!taskStatus) taskStatus = parentLi.getAttribute("custom-task") || parentLi.getAttribute("custom-index-task") || parentLi.getAttribute("custom-task-status") || "";
        }
        const childPara = blockEl.querySelector('.p[data-node-id]') as HTMLElement | null;
        if (childPara) {
            if (!rawTags) rawTags = childPara.getAttribute("custom-supertags") || "";
            if (!taskStatus) taskStatus = childPara.getAttribute("custom-task") || childPara.getAttribute("custom-index-task") || childPara.getAttribute("custom-task-status") || "";
        }

        const tags = parseSupertags(rawTags);
        const cleanTagList = tags.map(t => t.replace(/^#/, "").trim().toLowerCase());

        // 🌟 列表项规范化：若当前是 NodeListItem 内部的直属段落且父级 NodeListItem 挂载了标签/任务，统一以父级 NodeListItem 作为交互操作目标 ID
        const canonicalBlockId = (parentLi && parentLi !== blockEl && (parentLi.getAttribute("custom-supertags") || parentLi.getAttribute("custom-task")))
            ? (parentLi.getAttribute("data-node-id") || blockId)
            : blockId;

        // 🌟 核心状态机自愈：拥有 task 超级标签时，若尚未被显式赋值，默认就绪为 pending
        if (cleanTagList.includes("task") && !taskStatus) {
            taskStatus = "pending";
        }

        const isTask = Boolean(taskStatus);

        let attrEl = blockEl.querySelector(".protyle-attr") as HTMLElement;
        if (!attrEl) {
            attrEl = document.createElement("div");
            attrEl.className = "protyle-attr";
            attrEl.setAttribute("contenteditable", "false");
            blockEl.appendChild(attrEl);
        }

        let container = attrEl.querySelector(".index-block-meta-container") as HTMLElement;
        
        if (tags.length === 0 && !isTask) {
            if (container) container.remove();
            return;
        }

        const vBtnConfigs = SUPERTAG_REGISTRY.filter(r => r.uiLocation === "VirtualButton" && cleanTagList.includes(r.typeTag.toLowerCase()));
        const vBtnSig = vBtnConfigs.map(v => `${v.commandRef}:${v.condition || ''}:${v.buttonLabel || ''}`).join(";");
        const renderedKey = `${tags.join(",")}|${taskStatus || ""}|${vBtnSig}`;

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

        tags.forEach(tag => {
            const pill = this.createTagPill(tag, async () => {
                await this.removeTagFromBlock(canonicalBlockId, tag, "block", editorEl);
            }, true);
            container.appendChild(pill);

            // 渲染该 Supertag 绑定的 Virtual Button (虚拟悬浮按钮)
            this.renderVirtualButtonsForTag(canonicalBlockId, tag, blockEl, editorEl, container);
        });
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
        const vEntries = SUPERTAG_REGISTRY.filter(l =>
            l.typeTag.toLowerCase() === cleanTag && l.uiLocation === "VirtualButton" && l.commandRef
        );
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
        const blocks = editorEl.querySelectorAll("[custom-supertags], [custom-task], [custom-index-task]");
        blocks.forEach((block: any) => {
            this.renderSingleBlockElement(block);
        });
    }

    private static createCheckboxPill(blockId: string, status: string, editorEl: HTMLElement): HTMLElement {
        const pill = document.createElement("div");
        pill.className = "index-task-checkbox-pill indexos-supertag-chip";
        
        const isCompleted = status === "completed";
        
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
            } catch (err) {
                console.error("[SupertagRenderer] Failed to toggle virtual task status:", err);
                showMessage("更新任务状态失败", 3000, "error");
            }
        };

        pill.addEventListener("click", toggleTask);
        return pill;
    }

    private static createTagPill(tagName: string, onRemove: () => Promise<void>, isSmall: boolean = false): HTMLElement {
        const pill = document.createElement("div");
        pill.className = "index-supertag-pill indexos-supertag-chip";
        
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
            cursor: default;
            transition: all 0.15s ease-in-out;
            margin-right: 4px;
            user-select: none;
            box-sizing: border-box;
        `;

        const labelSpan = document.createElement("span");
        labelSpan.style.cssText = "display: inline-flex; align-items: center; gap: 2px;";
        labelSpan.innerHTML = `<span style="opacity: 0.7;">#</span>${this.escapeHtml(tagName)}`;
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
