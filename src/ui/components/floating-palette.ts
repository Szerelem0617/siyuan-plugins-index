/**
 * floating-palette.ts
 * 统一的编辑器内浮层快捷面板控制器（供 ;; 命令面板 与 @ Supertag 面板共用）
 *
 * 封装：
 * - 编辑器光标触发词检测（含 IME 输入法组合态保护）
 * - 统一的 2D 卡片网格面板 UI 与视口防溢出定位
 * - 4 向键盘导航（↑↓←→ / Enter / Esc）
 * - 点击面板外部（含编辑器其他区域）自动收起
 * - 触发词及搜索词精准清理
 */

export interface PaletteCardItem {
    id: string;
    title: string;
    desc: string;
    icon?: string;
    dimmed?: boolean;
    meta?: any;
}

export interface PaletteSection {
    title: string;
    badge?: string;
    items: PaletteCardItem[];
}

export interface FloatingPaletteOptions {
    id: string;
    triggers: string[];
    headerTitle: string;
    emptyText: string;
    gridCols?: number;
    stopOnSpace?: boolean;
    persistent?: boolean;
    onRender: (
        query: string,
        ctx: { triggerTextNode: Text | null; range: Range | null; protyle: any }
    ) => Promise<PaletteSection[]> | PaletteSection[];
    onSelect: (
        item: PaletteCardItem,
        helpers: { deleteTrigger: () => void; close: () => void; triggerTextNode: Text | null; protyle: any }
    ) => void | Promise<void>;
}

function escapeHtml(str: string): string {
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export class FloatingPalette {
    private opts: FloatingPaletteOptions;
    private paletteEl: HTMLElement | null = null;
    private isOpen = false;
    private listenersAttached = false;
    private triggerTextNode: Text | null = null;
    private activeProtyle: any = null;
    private displayedItems: PaletteCardItem[] = [];
    private renderSeq = 0;
    private isComposing = false;
    private lastCompositionEndTime = 0;
    private dismissedTrigger: { node: Text; pos: number } | null = null;
    private anchorEl: HTMLElement | null = null;
    private onCloseCallback: (() => void) | null = null;

    constructor(options: FloatingPaletteOptions) {
        this.opts = options;
    }

    public init(): void {
        this.ensureEl();
        if (this.listenersAttached) return;
        document.addEventListener("compositionstart", this.onCompositionStart, true);
        document.addEventListener("compositionupdate", this.onCompositionUpdate, true);
        document.addEventListener("compositionend", this.onCompositionEnd, true);
        document.addEventListener("input", this.onEditorInput, true);
        document.addEventListener("keydown", this.onEditorKeydown, true);
        document.addEventListener("mousedown", this.onOutsideClick, true);
        this.listenersAttached = true;
    }

    public destroy(): void {
        if (this.listenersAttached) {
            document.removeEventListener("compositionstart", this.onCompositionStart, true);
            document.removeEventListener("compositionupdate", this.onCompositionUpdate, true);
            document.removeEventListener("compositionend", this.onCompositionEnd, true);
            document.removeEventListener("input", this.onEditorInput, true);
            document.removeEventListener("keydown", this.onEditorKeydown, true);
            document.removeEventListener("mousedown", this.onOutsideClick, true);
            this.listenersAttached = false;
        }
        this.close();
        if (this.paletteEl) {
            this.paletteEl.remove();
            this.paletteEl = null;
        }
        this.isComposing = false;
    }

    public isOpened(): boolean {
        return this.isOpen;
    }

    public async openAtAnchor(anchorEl: HTMLElement, onClose?: () => void): Promise<void> {
        this.init();
        this.triggerTextNode = null;
        this.dismissedTrigger = null;
        this.activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle || null;
        this.anchorEl = anchorEl;
        this.onCloseCallback = onClose || null;
        await this.open("", anchorEl.getBoundingClientRect());
    }

    public close = (): void => {
        if (this.paletteEl) {
            this.paletteEl.classList.add("fn__none");
            this.paletteEl.innerHTML = "";
        }
        this.isOpen = false;
        this.triggerTextNode = null;
        this.displayedItems = [];
        this.anchorEl = null;
        const cb = this.onCloseCallback;
        this.onCloseCallback = null;
        if (cb) cb();
    };

    private ensureEl(): HTMLElement {
        if (!this.paletteEl) {
            const el = document.createElement("div");
            el.className = `protyle-hint indexos-weak-floating-panel${this.opts.persistent ? " indexos-persistent-cmd-palette" : ""} fn__none`;
            el.id = this.opts.id;
            el.setAttribute("data-close", "false");
            el.style.cssText = "position:fixed;z-index:9999;width:720px;max-width:92vw;max-height:min(420px,50vh);overflow-y:auto;background:var(--indexos-bg-base);border:1px solid var(--indexos-border-light);border-radius:6px;box-shadow:0 16px 48px rgba(0,0,0,0.18), 0 0 12px var(--indexos-accent-glow);padding:0;";
            document.body.appendChild(el);

            el.addEventListener("mousedown", (e) => {
                e.preventDefault();
                e.stopPropagation();
                const btn = (e.target as HTMLElement).closest("button[data-palette-id]") as HTMLElement | null;
                if (btn) {
                    this.selectById(btn.getAttribute("data-palette-id"));
                }
            });

            this.paletteEl = el;
        }
        return this.paletteEl;
    }

    private onCompositionStart = (): void => {
        this.isComposing = true;
    };

    private onCompositionUpdate = (): void => {
        this.isComposing = true;
    };

    private onCompositionEnd = (e: CompositionEvent): void => {
        this.isComposing = false;
        this.lastCompositionEndTime = Date.now();
        this.onEditorInput(e);
    };

    private findTriggerInText(textBefore: string): { pos: number; len: number } | null {
        let bestPos = -1;
        let bestLen = 0;
        for (const trig of this.opts.triggers) {
            const pos = textBefore.lastIndexOf(trig);
            if (pos > bestPos) {
                bestPos = pos;
                bestLen = trig.length;
            }
        }
        return bestPos === -1 ? null : { pos: bestPos, len: bestLen };
    }

    private onEditorInput = (e: Event): void => {
        if (this.opts.triggers.length === 0) return;
        if (this.isComposing || (e as InputEvent)?.isComposing) return;
        const target = e.target as HTMLElement | null;
        if (!target || !target.closest) return;
        if (!target.closest(".protyle-wysiwyg") && !target.closest(".protyle-title")) return;

        const protyleEl = target.closest(".protyle");
        if (protyleEl && (window as any).activeProtyleInstance?.element === protyleEl) {
            this.activeProtyle = (window as any).activeProtyleInstance;
        } else {
            this.activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle || null;
        }

        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) {
            if (this.isOpen) this.close();
            return;
        }

        const range = sel.getRangeAt(0);
        if (range.startContainer.nodeType !== Node.TEXT_NODE) {
            if (this.isOpen) this.close();
            return;
        }

        const textNode = range.startContainer as Text;
        const textBefore = (textNode.textContent || "").substring(0, range.startOffset);
        const hit = this.findTriggerInText(textBefore);

        if (hit) {
            if (this.dismissedTrigger && this.dismissedTrigger.node === textNode && this.dismissedTrigger.pos === hit.pos) {
                if (this.isOpen) this.close();
                return;
            }
            const query = textBefore.substring(hit.pos + hit.len);
            if (query.includes("\n") || (this.opts.stopOnSpace !== false && /\s/.test(query)) || query.length > 32) {
                if (this.isOpen) this.close();
                return;
            }
            this.dismissedTrigger = null;
            this.triggerTextNode = textNode;
            void this.open(query, range);
        } else {
            this.dismissedTrigger = null;
            if (this.isOpen) this.close();
        }
    };

    private onEditorKeydown = (e: KeyboardEvent): void => {
        if (!this.isOpen) return;

        // 防止刚结束中文选词敲的 Enter 直接误触发选中
        if (e.key === "Enter" && Date.now() - this.lastCompositionEndTime < 80) {
            return;
        }

        if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            this.dismissCurrentTrigger();
            return;
        }
        if (this.opts.persistent) return;
        if (e.key === " " && this.opts.triggers.length > 0 && this.opts.stopOnSpace !== false) {
            this.dismissCurrentTrigger();
            return;
        }
        if (e.key === "ArrowDown") {
            e.preventDefault();
            e.stopPropagation();
            this.navigateVertical(1);
            return;
        }
        if (e.key === "ArrowUp") {
            e.preventDefault();
            e.stopPropagation();
            this.navigateVertical(-1);
            return;
        }
        if (e.key === "ArrowRight") {
            e.preventDefault();
            e.stopPropagation();
            this.navigateHorizontal(1);
            return;
        }
        if (e.key === "ArrowLeft") {
            e.preventDefault();
            e.stopPropagation();
            this.navigateHorizontal(-1);
            return;
        }
        if (e.key === "Enter") {
            const focused = this.paletteEl?.querySelector("button.b3-list-item--focus") as HTMLElement | null;
            if (focused) {
                e.preventDefault();
                e.stopPropagation();
                this.selectById(focused.getAttribute("data-palette-id"));
            } else {
                this.close();
            }
        }
    };

    private onOutsideClick = (e: MouseEvent): void => {
        if (!this.isOpen || !this.paletteEl) return;
        if (this.opts.persistent) return;
        if (this.anchorEl && this.anchorEl.contains(e.target as Node)) return;
        if (!this.paletteEl.contains(e.target as Node)) {
            this.close();
        }
    };

    private async open(query: string, target: Range | DOMRect): Promise<void> {
        const seq = ++this.renderSeq;
        this.isOpen = true;
        const el = this.ensureEl();

        const sections = await this.opts.onRender(query, {
            triggerTextNode: this.triggerTextNode,
            range: target instanceof Range ? target : null,
            protyle: this.activeProtyle
        });

        if (seq !== this.renderSeq || !this.isOpen) return;

        const validSections = sections.filter(s => s.items.length > 0);
        this.displayedItems = validSections.flatMap(s => s.items);

        if (this.displayedItems.length === 0) {
            el.innerHTML = `<div style="padding: 12px; font-family: ui-monospace, monospace; font-size: 12px; color: var(--indexos-text-muted); text-align: center;">${escapeHtml(this.opts.emptyText)}</div>`;
            this.reposition(target);
            return;
        }

        const header = `<div style="padding: 8px 12px 6px; font-family: ui-monospace, monospace; font-size: 11px; font-weight: 600; color: var(--indexos-text-muted); border-bottom: 1px solid var(--indexos-border-light); display: flex; justify-content: space-between; align-items: center; text-transform: uppercase; letter-spacing: 0.08em; background: var(--indexos-bg-surface);">
            <span>${escapeHtml(this.opts.headerTitle)}</span>
            <span style="font-size: 10px; opacity: 0.7; font-weight: normal;">${this.opts.persistent ? "点击执行  Esc / 按钮关闭" : "↑↓←→ 导航  Enter 执行  Esc 关闭"}</span>
        </div>`;

        let globalIdx = 0;
        const sectionsHtml = validSections.map(sec => {
            const cardsHtml = sec.items.map(item => {
                const isFirst = globalIdx === 0;
                globalIdx++;
                const iconId = item.icon || "iconPlay";
                const dimStyle = item.dimmed ? ' style="opacity:0.45;"' : "";
                return `
                    <button class="indexos-palette-card${isFirst ? " b3-list-item--focus" : ""}"
                            data-palette-id="${escapeHtml(item.id)}"
                            title="${escapeHtml(item.title)}"${dimStyle}>
                        <svg class="card-icon"><use xlink:href="#${escapeHtml(iconId)}"></use></svg>
                        <div class="card-body">
                            <div class="card-title">${escapeHtml(item.title)}</div>
                            <div class="card-desc">${escapeHtml(item.desc)}</div>
                        </div>
                    </button>
                `;
            }).join("");
            return `
                <div style="padding: 6px 10px 2px; font-size: 11px; font-weight: 600; color: var(--indexos-text-muted); display: flex; align-items: center; justify-content: space-between;">
                    <span>${escapeHtml(sec.title)}</span>
                    <span style="font-size: 10px; opacity: 0.7;">${sec.items.length}</span>
                </div>
                <div class="indexos-palette-grid">${cardsHtml}</div>
            `;
        }).join("");

        el.innerHTML = header + sectionsHtml;
        this.reposition(target);
    }

    private dismissCurrentTrigger(): void {
        if (this.triggerTextNode) {
            const sel = window.getSelection();
            if (sel && sel.rangeCount > 0) {
                const range = sel.getRangeAt(0);
                if (range.startContainer === this.triggerTextNode) {
                    const textBefore = (this.triggerTextNode.textContent || "").substring(0, range.startOffset);
                    const hit = this.findTriggerInText(textBefore);
                    if (hit) {
                        this.dismissedTrigger = { node: this.triggerTextNode, pos: hit.pos };
                    }
                }
            }
        }
        this.close();
    }

    private setFocusedItem(items: HTMLElement[], currentIdx: number, nextIdx: number): void {
        items[currentIdx]?.classList.remove("b3-list-item--focus");
        items[nextIdx].classList.add("b3-list-item--focus");
        items[nextIdx].scrollIntoView({ block: "nearest" });
    }

    private navigateHorizontal(delta: number): void {
        if (!this.paletteEl) return;
        const items = Array.from(this.paletteEl.querySelectorAll("button[data-palette-id]")) as HTMLElement[];
        if (items.length === 0) return;
        const currentIdx = Math.max(0, items.findIndex(el => el.classList.contains("b3-list-item--focus")));
        let nextIdx = currentIdx + delta;
        if (nextIdx < 0) nextIdx = items.length - 1;
        if (nextIdx >= items.length) nextIdx = 0;
        this.setFocusedItem(items, currentIdx, nextIdx);
    }

    private navigateVertical(dir: 1 | -1): void {
        if (!this.paletteEl) return;
        const items = Array.from(this.paletteEl.querySelectorAll("button[data-palette-id]")) as HTMLElement[];
        if (items.length === 0) return;
        const currentIdx = Math.max(0, items.findIndex(el => el.classList.contains("b3-list-item--focus")));
        const currentEl = items[currentIdx];
        const currentRect = currentEl.getBoundingClientRect();
        const currentCenterX = currentRect.left + currentRect.width / 2;

        // 按实际渲染的视觉行（top 坐标误差 8px 内）分组，避免跨分组缺口行时索引乱跳
        const rows: { top: number; els: HTMLElement[] }[] = [];
        for (const el of items) {
            const top = el.getBoundingClientRect().top;
            const row = rows.find(r => Math.abs(r.top - top) < 8);
            if (row) row.els.push(el);
            else rows.push({ top, els: [el] });
        }

        const currentRowIdx = rows.findIndex(r => r.els.includes(currentEl));
        if (currentRowIdx === -1 || rows.length <= 1) return;

        const targetRowIdx = (currentRowIdx + dir + rows.length) % rows.length;
        const targetRow = rows[targetRowIdx].els;
        let bestEl = targetRow[0];
        let bestDist = Infinity;
        for (const el of targetRow) {
            const r = el.getBoundingClientRect();
            const dist = Math.abs((r.left + r.width / 2) - currentCenterX);
            if (dist < bestDist) {
                bestDist = dist;
                bestEl = el;
            }
        }
        const nextIdx = items.indexOf(bestEl);
        if (nextIdx !== -1) {
            this.setFocusedItem(items, currentIdx, nextIdx);
        }
    }

    private reposition(target: Range | DOMRect): void {
        if (!this.paletteEl) return;
        const rect = target instanceof Range ? target.getBoundingClientRect() : target;
        const viewportH = window.innerHeight;
        const viewportW = window.innerWidth;

        let top = rect.bottom + 4;
        let left = rect.left;

        this.paletteEl.style.visibility = "hidden";
        this.paletteEl.classList.remove("fn__none");
        const elH = this.paletteEl.offsetHeight;
        const elW = this.paletteEl.offsetWidth;
        this.paletteEl.style.visibility = "";

        if (top + elH > viewportH - 8) {
            top = rect.top - elH - 4;
        }
        if (left + elW > viewportW - 8) {
            left = viewportW - elW - 8;
        }

        this.paletteEl.style.top = `${Math.max(8, top)}px`;
        this.paletteEl.style.left = `${Math.max(8, left)}px`;
    }

    private deleteTrigger = (): void => {
        if (!this.triggerTextNode) return;
        try {
            const text = this.triggerTextNode.textContent || "";
            const sel = window.getSelection();
            if (!sel || sel.rangeCount === 0) return;
            const range = sel.getRangeAt(0);
            const curOffset = range.startOffset;

            const textBefore = text.substring(0, curOffset);
            const hit = this.findTriggerInText(textBefore);
            if (!hit) return;

            const delRange = document.createRange();
            delRange.setStart(this.triggerTextNode, hit.pos);
            delRange.setEnd(this.triggerTextNode, curOffset);
            delRange.deleteContents();

            const newRange = document.createRange();
            newRange.setStart(this.triggerTextNode, hit.pos);
            newRange.collapse(true);
            sel.removeAllRanges();
            sel.addRange(newRange);
        } catch (e) {
            console.warn(`[${this.opts.id}] deleteTrigger failed:`, e);
        }
    };

    private selectById(itemId: string | null): void {
        if (!itemId) return;
        const item = this.displayedItems.find(i => i.id === itemId);
        if (!item) return;
        void this.opts.onSelect(item, {
            deleteTrigger: this.deleteTrigger,
            close: this.close,
            triggerTextNode: this.triggerTextNode,
            protyle: this.activeProtyle
        });
    }
}
