import { post } from "../../../shared/api-client/request";
import { showMessage } from "siyuan";
import { supertagMonitor } from "../core/supertag-listener";
import {
    getDisplayWidgetForSupertag,
    resolveWidgetItems,
    isWidgetValueDone,
    toggleWidgetItemStatus,
    updateWidgetItemAttr,
    resolveFieldSchemaFromBlock,
    detectRatingSelectKind,
    type DisplayWidgetConfig
} from "./display-widget";
import {
    openInlineSelectPopover,
    openInlineDatePopover,
    openInlineNumberPopover
} from "./widget-popover";
import { globalSupertagsCache, SUPERTAG_REGISTRY, getLayer2CommandDisplayName, isDevInitSysEnabled } from "../../command/registration";
import { parseSupertags, serializeSupertags } from "../core/supertag-diff";
import { parsePhysicalAttrKey } from "../core/supertag-schema";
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
    private static badgeRefreshHandler: ((e: Event) => void) | null = null;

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
                } else if (m.type === "childList" && m.addedNodes.length > 0) {
                    m.addedNodes.forEach((node) => {
                        if (node instanceof HTMLElement) {
                            if (node.hasAttribute("custom-supertags")) {
                                hasCustomChange = true;
                                pendingBlocks.add(node);
                            } else if (node.classList.contains("protyle-wysiwyg") || node.classList.contains("protyle-title")) {
                                hasCustomChange = true;
                            }
                            node.querySelectorAll?.("[custom-supertags]").forEach((child) => {
                                hasCustomChange = true;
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
                window.dispatchEvent(new CustomEvent("index-widget-refresh"));
            }, 120);
        };
        window.addEventListener("indexos:tx-flushed", this.txFlushedHandler);

        this.badgeRefreshHandler = (e: Event) => {
            const customEvent = e as CustomEvent<{ tagName?: string }>;
            if (!customEvent?.detail?.tagName) return;
            document.querySelectorAll<HTMLElement>(".protyle:not(.fn__none)").forEach(protyleEl => {
                const titleEl = protyleEl.querySelector(".protyle-title[data-node-id]") as HTMLElement | null;
                if (titleEl) this.renderSingleBlockElement(titleEl);
                const wysiwygEl = protyleEl.querySelector(".protyle-wysiwyg") as HTMLElement | null;
                if (wysiwygEl) this.renderBlockTags(wysiwygEl);
            });
        };
        window.addEventListener("index-widget-refresh", this.badgeRefreshHandler);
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
        if (this.badgeRefreshHandler) {
            window.removeEventListener("index-widget-refresh", this.badgeRefreshHandler);
            this.badgeRefreshHandler = null;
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
        const tags = parseSupertags(rawTags);
        const cleanTagList = tags.map(t => t.replace(/^#/, "").trim().toLowerCase());
        const canonicalBlockId = blockId;

        const customWidgets = cleanTagList
            .map(t => getDisplayWidgetForSupertag(t))
            .filter((w): w is DisplayWidgetConfig => w !== null);

        let attrEl = blockEl.querySelector(":scope > .protyle-attr") as HTMLElement;
        if (!attrEl) {
            attrEl = document.createElement("div");
            attrEl.className = "protyle-attr";
            attrEl.setAttribute("contenteditable", "false");
            blockEl.appendChild(attrEl);
        }

        let container = attrEl.querySelector(".index-block-meta-container") as HTMLElement;
        
        if (tags.length === 0) {
            if (container) container.remove();
            if (attrEl.style.opacity === "1") attrEl.style.opacity = "";
            return;
        }
        attrEl.style.opacity = "1";

        const effectiveTagSet = new Set(cleanTagList.flatMap(t => [t, t.split(/[\.\/]/)[0]]));
        const vBtnConfigs = SUPERTAG_REGISTRY.filter(r => r.uiLocation === "VirtualButton" && effectiveTagSet.has(r.typeTag.toLowerCase()));
        const vBtnSig = vBtnConfigs.map(v => `${v.commandRef}:${v.condition || ''}:${v.buttonLabel || ''}`).join(";");
        const widgetSig = customWidgets.map(w => {
            const val = blockEl.getAttribute(w.statusAttr) || "";
            return `${w.key || w.id}:${w.inlineMode}:${w.sourceType}:${val}`;
        }).join(";");
        const renderedKey = `${tags.join(",")}|${vBtnSig}|${widgetSig}`;

        if (container && container.getAttribute("data-rendered-key") === renderedKey) {
            return;
        }

        const sel = typeof window !== "undefined" ? window.getSelection() : null;
        const activeRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
        const shouldRestoreCaret = Boolean(
            activeRange &&
            blockEl.contains(activeRange.startContainer) &&
            !attrEl.contains(activeRange.startContainer)
        );
        const savedCaretRange = shouldRestoreCaret && activeRange ? activeRange.cloneRange() : null;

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

        const openPopover = (anchor: HTMLElement) => {
            openBlockPropertyPopover(canonicalBlockId, anchor, (_id, rawKey, val) => {
                if (val) blockEl.setAttribute(rawKey, val);
                else blockEl.removeAttribute(rawKey);
                this.renderSingleBlockElement(blockEl);
            });
        };

        tags.forEach(tag => {
            const tagWidget = getDisplayWidgetForSupertag(tag);
            const inlineWidgetEl = tagWidget
                ? this.createEmbeddedWidgetEl(canonicalBlockId, blockEl, editorEl, tagWidget, openPopover)
                : undefined;
            const allowPopover = !isDocTitle || tagWidget?.inlineMode === "progress";
            const pill = this.createTagPill(
                tag,
                async () => {
                    await this.removeTagFromBlock(canonicalBlockId, tag, isDocTitle ? "doc" : "block", editorEl);
                },
                true,
                allowPopover ? (el) => openPopover(el) : undefined,
                inlineWidgetEl
            );
            container.appendChild(pill);

            // 渲染该 Supertag 绑定的 Virtual Button (虚拟悬浮按钮)
            this.renderVirtualButtonsForTag(canonicalBlockId, tag, blockEl, editorEl, container);
        });

        if (savedCaretRange && sel) {
            const currentRange = sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
            const caretLost = !currentRange || !blockEl.contains(currentRange.startContainer);
            if (caretLost && savedCaretRange.startContainer.isConnected) {
                sel.removeAllRanges();
                sel.addRange(savedCaretRange);
            }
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
        const blocks = wysiwygEl.querySelectorAll("[custom-supertags]");
        blocks.forEach((block: any) => {
            this.renderSingleBlockElement(block);
        });
    }

    private static formatDateBadge(dateStr: string): { label: string; isOverdue: boolean; isToday: boolean } {
        if (!dateStr) return { label: "📅 设置日期", isOverdue: false, isToday: false };
        const parsed = new Date(`${dateStr}T00:00:00`);
        if (isNaN(parsed.getTime())) return { label: `📅 ${dateStr}`, isOverdue: false, isToday: false };
        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const diffDays = Math.round((parsed.getTime() - today.getTime()) / 86400000);
        if (diffDays === 0) return { label: "📅 今天", isOverdue: false, isToday: true };
        if (diffDays > 0) return { label: `📅 剩 ${diffDays} 天`, isOverdue: false, isToday: false };
        return { label: `⚠ 逾期 ${Math.abs(diffDays)} 天`, isOverdue: true, isToday: false };
    }

    private static createEmbeddedWidgetEl(
        blockId: string,
        blockEl: HTMLElement,
        editorEl: HTMLElement,
        config: DisplayWidgetConfig,
        openTagPopover: (anchor: HTMLElement) => void
    ): HTMLElement {
        if (config.inlineMode === "checkbox") {
            const status = blockEl.getAttribute(config.statusAttr) || "";
            const isCompleted = isWidgetValueDone(status);
            const btn = document.createElement("span");
            btn.className = "index-tag-inline-checkbox";
            btn.textContent = isCompleted ? "☑" : "☐";
            btn.title = isCompleted ? "已完成（点击取消）" : "待办（点击完成）";
            btn.style.cssText = `
                display: inline-flex;
                align-items: center;
                justify-content: center;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI Symbol", sans-serif;
                font-size: 13px;
                line-height: 1;
                height: 13px;
                padding: 0 2px;
                transform: translateY(-0.5px);
                cursor: pointer;
                color: ${isCompleted ? "var(--indexos-accent-primary)" : "var(--indexos-text-muted)"};
            `;
            btn.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); });
            btn.addEventListener("click", async (e) => {
                e.preventDefault();
                e.stopPropagation();
                const nextDone = !isCompleted;
                await toggleWidgetItemStatus(blockId, config, nextDone);
                if (nextDone && config.statusAttr === "custom-tag--task--status") {
                    await supertagMonitor.processTaskCompleted(blockId);
                }
                const titleNodeAfter = editorEl?.querySelector?.(".protyle-title");
                if (titleNodeAfter && titleNodeAfter.getAttribute("data-node-id") === blockId) {
                    await SupertagRenderer.renderDocumentTags(blockId, editorEl);
                } else {
                    SupertagRenderer.renderSingleBlockElement(blockEl);
                }
            });
            return btn;
        }
        return this.createCustomWidgetPill(blockId, blockEl, config, openTagPopover);
    }

    private static createCustomWidgetPill(
        blockId: string,
        blockEl: HTMLElement,
        config: DisplayWidgetConfig,
        openTagPopover?: (anchor: HTMLElement) => void
    ): HTMLElement {
        const pill = document.createElement("span");
        pill.className = "index-tag-inline-widget";
        pill.style.cssText = `
            display: inline-flex;
            align-items: center;
            gap: 2px;
            padding: 0 2px;
            border-radius: 3px;
            background: transparent;
            color: var(--indexos-accent-badge-text);
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI Symbol", sans-serif;
            font-weight: 600;
            font-size: 11px;
            line-height: 1;
            cursor: pointer;
            user-select: none;
        `;

        // 0. auto_pill：根据 Supertag Schema 字段类型自动分派渲染
        if (config.inlineMode === "auto_pill") {
            const attrKey = config.statusAttr.startsWith("custom-") ? config.statusAttr : `custom-${config.statusAttr}`;
            const shortName = parsePhysicalAttrKey(attrKey).originalName || attrKey.replace(/^custom-/, "");
            pill.textContent = blockEl.getAttribute(attrKey) || shortName;
            queueMicrotask(async () => {
                if (!pill.isConnected) return;
                const schema = await resolveFieldSchemaFromBlock(blockEl, attrKey, config.targetTag);
                if (!pill.isConnected) return;
                if (schema?.type === "checkbox") {
                    const editorEl = (blockEl.closest(".protyle") || blockEl.closest(".protyle-wysiwyg") || document.body) as HTMLElement;
                    const resolvedCheckbox = this.createEmbeddedWidgetEl(
                        blockId,
                        blockEl,
                        editorEl,
                        { ...config, inlineMode: "checkbox" },
                        openTagPopover || (() => {})
                    );
                    pill.replaceWith(resolvedCheckbox);
                    return;
                }
                const detectedMode = schema?.type === "mSelect"
                    ? "mselect_pills"
                    : schema?.type === "date"
                        ? "date_badge"
                        : schema?.type === "number"
                            ? "number_pill"
                            : detectRatingSelectKind(schema)
                                ? "rating"
                                : "select_pill";
                const resolvedPill = this.createCustomWidgetPill(blockId, blockEl, {
                    ...config,
                    inlineMode: detectedMode
                }, openTagPopover);
                pill.replaceWith(resolvedPill);
            });
            return pill;
        }

        // 1. 单选 / 多选下拉胶囊
        if (config.inlineMode === "select_pill" || config.inlineMode === "mselect_pills") {
            const attrKey = config.statusAttr.startsWith("custom-") ? config.statusAttr : `custom-${config.statusAttr}`;
            const shortName = parsePhysicalAttrKey(attrKey).originalName || attrKey.replace(/^custom-/, "");
            const isMulti = config.inlineMode === "mselect_pills";
            const renderAttr = (val: string) => {
                const clean = (val || "").trim();
                pill.textContent = clean || (config.title || shortName);
                pill.style.opacity = clean ? "1" : "0.65";
                pill.title = `点击选择 ${shortName}`;
            };
            renderAttr(blockEl.getAttribute(attrKey) || "");
            pill.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); });
            pill.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                void openInlineSelectPopover(pill, blockId, blockEl, attrKey, isMulti, renderAttr);
            });
            return pill;
        }

        // 2. 日期倒计时 / 逾期警示胶囊
        if (config.inlineMode === "date_badge") {
            const attrKey = config.statusAttr.startsWith("custom-") ? config.statusAttr : `custom-${config.statusAttr}`;
            const renderDate = (val: string) => {
                const info = this.formatDateBadge(val);
                pill.textContent = info.label;
                pill.style.backgroundColor = info.isOverdue
                    ? "rgba(220, 38, 38, 0.12)"
                    : info.isToday
                        ? "rgba(217, 119, 6, 0.14)"
                        : "var(--indexos-accent-badge-bg)";
                pill.style.color = info.isOverdue
                    ? "#DC2626"
                    : info.isToday
                        ? "#D97706"
                        : "var(--indexos-accent-badge-text)";
                pill.title = val ? `目标日期: ${val}（点击修改）` : "点击设置日期";
            };
            renderDate(blockEl.getAttribute(attrKey) || "");
            pill.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); });
            pill.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                openInlineDatePopover(pill, blockId, blockEl, attrKey, renderDate);
            });
            return pill;
        }

        // 3. 数值展示胶囊 (number_pill)
        if (config.inlineMode === "number_pill") {
            const attrKey = config.statusAttr.startsWith("custom-") ? config.statusAttr : `custom-${config.statusAttr}`;
            const shortName = parsePhysicalAttrKey(attrKey).originalName || attrKey.replace(/^custom-/, "");
            const renderNumber = (val: string) => {
                const clean = (val || "").trim();
                pill.textContent = clean ? `${shortName}: ${clean}` : shortName;
                pill.style.opacity = clean ? "1" : "0.65";
                pill.title = clean ? `${shortName}: ${clean}（点击修改）` : `点击设置 ${shortName}`;
            };
            renderNumber(blockEl.getAttribute(attrKey) || "");
            pill.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); });
            pill.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                openInlineNumberPopover(pill, blockId, blockEl, attrKey, renderNumber);
            });
            return pill;
        }

        // 4. 星级评分胶囊 (仅用于 1~5 / 1~5⭐ 选项的 select 字段)
        if (config.inlineMode === "rating") {
            const attrKey = config.statusAttr.startsWith("custom-") ? config.statusAttr : `custom-${config.statusAttr}`;
            let ratingKind: "numeric" | "stars" = "numeric";
            const parseScore = (raw: string) => {
                const trimmed = (raw || "").trim();
                const starMatches = trimmed.match(/⭐/g);
                if (starMatches) return Math.min(5, starMatches.length);
                const num = Number(trimmed);
                return !isNaN(num) && num >= 0 ? Math.min(5, Math.round(num)) : 0;
            };
            const renderStars = (score: number) => {
                pill.innerHTML = "";
                for (let i = 1; i <= 5; i++) {
                    const star = document.createElement("span");
                    star.textContent = i <= score ? "★" : "☆";
                    star.style.cssText = `display: inline-flex; align-items: center; justify-content: center; height: 13px; transform: translateY(-0.5px); cursor: pointer; font-size: 13px; line-height: 1; color: ${i <= score ? "var(--indexos-detached-gold, #D9A74A)" : "rgba(40, 81, 127, 0.4)"}; ${i <= score ? "filter: drop-shadow(0 0 1px rgba(217, 167, 74, 0.45));" : ""}`;
                    star.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); });
                    star.addEventListener("click", async (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const nextScore = score === i ? 0 : i;
                        const nextVal = nextScore > 0
                            ? (ratingKind === "stars" ? "⭐".repeat(nextScore) : String(nextScore))
                            : "";
                        await updateWidgetItemAttr(blockId, attrKey, nextVal);
                        renderStars(nextScore);
                    });
                    pill.appendChild(star);
                }
                pill.title = score > 0 ? `评分: ${score}/5` : "点击评分";
            };
            renderStars(parseScore(blockEl.getAttribute(attrKey) || ""));
            queueMicrotask(async () => {
                const schema = await resolveFieldSchemaFromBlock(blockEl, attrKey, config.targetTag);
                const detected = detectRatingSelectKind(schema);
                if (detected) ratingKind = detected;
            });
            return pill;
        }

        // 5. 聚合型行内展示：progress / sum / avg / count / due (点击打开融合了清单的超级标签属性面板)
        const renderProgressHtml = (percent: number) => `
            <span style="display:inline-flex;align-items:center;width:36px;height:5px;border-radius:999px;background:rgba(40,81,127,0.18);overflow:hidden;">
                <span style="width:${percent}%;height:100%;border-radius:999px;background:var(--indexos-accent-primary,#28517F);transition:width 0.2s ease;"></span>
            </span>
        `;

        const op = config.aggregateOp || "progress";
        if (op === "progress") {
            pill.innerHTML = renderProgressHtml(0);
        } else {
            pill.textContent = "…";
        }

        const refresh = async () => {
            if (!blockEl.isConnected) return;
            const [items, targetSchema] = await Promise.all([
                resolveWidgetItems(config, blockId, blockEl),
                resolveFieldSchemaFromBlock(blockEl, config.statusAttr, config.targetTag)
            ]);
            if (!pill.isConnected) return;

            if (targetSchema && config.aggregateFieldType && targetSchema.type !== config.aggregateFieldType) {
                pill.textContent = "⚠ 类型不匹配";
                pill.style.color = "#DC2626";
                pill.title = `配置预期类型为 ${config.aggregateFieldType}，实际字段类型为 ${targetSchema.type}`;
                return;
            }
            pill.style.color = "var(--indexos-accent-badge-text)";

            const total = items.length;
            if (op === "progress") {
                const done = items.filter(i => i.isDone).length;
                const percent = total > 0 ? Math.round((done / total) * 100) : 0;
                pill.innerHTML = renderProgressHtml(percent);
                pill.title = `已完成 ${done} / 共 ${total} 项 (${percent}%)，点击展开清单`;
            } else if (op === "sum" || op === "avg") {
                const nums = items
                    .map(i => Number((i.status || "").replace(/[^\d.-]/g, "")))
                    .filter(n => !isNaN(n) && iStatusFinite(n));
                const sumVal = nums.reduce((a, b) => a + b, 0);
                if (op === "sum") {
                    const formatted = Number.isInteger(sumVal) ? String(sumVal) : sumVal.toFixed(1);
                    pill.textContent = `Σ ${formatted}`;
                    pill.title = `合计 ${formatted}（共 ${nums.length} 条有效数值）`;
                } else {
                    const avgVal = nums.length > 0 ? (sumVal / nums.length).toFixed(1) : "0";
                    pill.textContent = `≈ ${avgVal}`;
                    pill.title = `均值 ${avgVal}（共 ${nums.length} 条有效数值）`;
                }
            } else if (op === "due") {
                let overdueCount = 0;
                let nearestDays: number | null = null;
                const today = new Date();
                today.setHours(0, 0, 0, 0);
                for (const item of items) {
                    const raw = (item.status || "").trim();
                    if (!raw) continue;
                    const d = new Date(raw.slice(0, 10) + "T00:00:00");
                    if (isNaN(d.getTime())) continue;
                    const diff = Math.round((d.getTime() - today.getTime()) / 86400000);
                    if (diff < 0) overdueCount++;
                    if (nearestDays === null || diff < nearestDays) nearestDays = diff;
                }
                if (overdueCount > 0) {
                    pill.textContent = `⚠ ${overdueCount}逾期`;
                    pill.style.color = "#DC2626";
                } else if (nearestDays !== null) {
                    pill.textContent = nearestDays === 0 ? "📅 今日" : `📅 剩${nearestDays}天`;
                } else {
                    pill.textContent = `${total} 项`;
                }
                pill.title = `共 ${total} 项关联条目，点击展开清单`;
            } else {
                pill.textContent = `${total} 项`;
                pill.title = `共 ${total} 项关联条目，点击展开清单`;
            }
        };
        const iStatusFinite = (n: number) => Number.isFinite(n);
        queueMicrotask(() => void refresh());

        const onRefreshEvent = () => {
            if (!pill.isConnected) {
                window.removeEventListener("index-widget-refresh", onRefreshEvent);
                return;
            }
            void refresh();
        };
        window.addEventListener("index-widget-refresh", onRefreshEvent);

        pill.addEventListener("mousedown", (e) => {
            e.preventDefault();
            e.stopPropagation();
        });
        pill.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            const hostPill = (pill.closest(".index-supertag-pill") as HTMLElement) || pill;
            openTagPopover?.(hostPill);
        });
        return pill;
    }

    private static createTagPill(
        tagName: string,
        onRemove: () => Promise<void>,
        isSmall: boolean = false,
        onClick?: (el: HTMLElement) => void,
        embeddedWidget?: HTMLElement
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

        if (embeddedWidget) {
            pill.appendChild(embeddedWidget);
        }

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
