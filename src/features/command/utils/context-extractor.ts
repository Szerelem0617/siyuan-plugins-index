/**
 * context-extractor.ts
 *
 * Decouples Siyuan-specific DOM parsing, API calls, and SQLite database extraction
 * from the template rendering logic.
 */

import type { CommandContext } from "../command-dispatcher";
import { post } from "../../../shared/api-client/request";

/**
 * Gets the block ID from the current context.
 */
export function getBlockId(context: CommandContext): string {
    if (!context) return "";

    // 1. 从 context.vars 显式缓存中提取 (优先 target_id / block_id / id)
    if (context.vars?.target_id) return String(context.vars.target_id);
    if (context.vars?.block_id) return String(context.vars.block_id);
    if (context.vars?.id) return String(context.vars.id);
    if (context.vars?.root_id) return String(context.vars.root_id);

    // 2. 从 DOM 节点 data-node-id / data-id 提取
    if (context.blockEl) {
        // 如果触发元素是标题行或在标题行内，直接读取标题行的 data-node-id，严禁向下选择普通子块
        const titleEl = context.blockEl.classList?.contains("protyle-title")
            ? context.blockEl
            : (context.blockEl.closest?.(".protyle-title") as HTMLElement | null);
        if (titleEl) {
            const titleId = titleEl.getAttribute("data-node-id") || titleEl.getAttribute("data-id");
            if (titleId) return titleId;
        }

        const nodeId = context.blockEl.getAttribute("data-node-id") || context.blockEl.getAttribute("data-id");
        if (nodeId) return nodeId;
    }

    // 3. 从全局活动编辑器 Protyle 实例降级提取
    const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
    const docId = activeProtyle?.block?.id || activeProtyle?.blockId;
    if (docId) return String(docId);

    return "";
}

export interface CapturedSelectionContext {
    text: string;
    range: Range | null;
    blockEl: HTMLElement | null;
    protyleEl: HTMLElement | null;
}

/**
 * 统一捕获当前编辑器选区与宿主块上下文（供快捷键与选中工具栏共用）
 */
export function captureSelectionContext(protyle?: any): CapturedSelectionContext {
    const sel = typeof window !== "undefined" ? window.getSelection() : null;
    const liveRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    const rawRange: Range | null = protyle?.toolbar?.range
        || (liveRange ? liveRange : null);
    const range = rawRange ? rawRange.cloneRange() : null;

    const text = range && !range.collapsed
        ? range.toString().replace(/\u200B/g, "").trim()
        : "";

    let blockEl: HTMLElement | null = null;
    if (range) {
        const container = range.startContainer;
        const startEl = container.nodeType === Node.ELEMENT_NODE
            ? (container as HTMLElement)
            : container.parentElement;
        if (startEl) {
            const titleEl = startEl.closest(".protyle-title") as HTMLElement | null;
            if (titleEl) {
                if (!titleEl.getAttribute("data-node-id") && (protyle?.block?.rootID || protyle?.block?.id)) {
                    titleEl.setAttribute("data-node-id", protyle.block.rootID || protyle.block.id);
                }
                blockEl = titleEl;
            } else {
                blockEl = startEl.closest("[data-node-id]") as HTMLElement | null;
                if (blockEl && blockEl.getAttribute("data-type") === "NodeParagraph") {
                    const parentLi = blockEl.closest('[data-type="NodeListItem"]') as HTMLElement | null;
                    if (parentLi) blockEl = parentLi;
                }
            }
        }
    }

    const protyleEl = (protyle?.element as HTMLElement | null)
        || (blockEl?.closest(".protyle") as HTMLElement | null)
        || null;

    return { text, range, blockEl, protyleEl };
}

/**
 * 获取当前 Protyle 编辑器中光标所在的活跃块元素
 */
export function findActiveBlock(protyle: any): HTMLElement | null {
    if (!protyle) return null;
    const selection = window.getSelection();
    // 优先使用实时选区，避免从正文块切到文档标题时被陈旧的 protyle.toolbar.range 误导到别的块
    const liveRange = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    const range = (liveRange && protyle.element?.contains(liveRange.startContainer))
        ? liveRange
        : (protyle.toolbar?.range || liveRange);
    if (!range) return null;

    let node: Node | null = range.startContainer;
    const titleEl = (node instanceof Element ? node : node.parentElement)?.closest?.(".protyle-title") as HTMLElement | null;
    if (titleEl) {
        if (!titleEl.getAttribute("data-node-id") && (protyle.block?.rootID || protyle.block?.id)) {
            titleEl.setAttribute("data-node-id", protyle.block.rootID || protyle.block.id);
        }
        if (titleEl.getAttribute("data-node-id")) {
            return titleEl;
        }
    }

    while (node && node !== protyle.wysiwyg?.element) {
        if (node.nodeType === 1) {
            const el = node as HTMLElement;
            if (el.getAttribute("data-node-id") && el.getAttribute("data-type")) {
                return el;
            }
        }
        node = node.parentNode;
    }
    return null;
}

/**
 * Retrieves the parent block ID and the root document block ID for a given block ID.
 */
export async function getParentIdAndRootId(blockId: string): Promise<{ parentId: string; rootId: string }> {
    if (!blockId) {
        return { parentId: "", rootId: "" };
    }
    try {
        const res = await post("/api/block/getBlockBreadcrumb", { id: blockId });
        const crumbs: any[] = res.data ?? [];
        const rootId = crumbs[0]?.id ?? "";
        const parentId = crumbs.length > 1 ? crumbs[crumbs.length - 2]?.id : rootId;
        return { parentId, rootId };
    } catch (err) {
        console.error("[ContextExtractor] Error getting block breadcrumbs:", err);
        return { parentId: "", rootId: "" };
    }
}

/**
 * Retrieves custom attributes for a given block ID.
 */
export async function getBlockAttrs(blockId: string): Promise<Record<string, string>> {
    if (!blockId) {
        return {};
    }
    try {
        const res = await post("/api/attr/getBlockAttrs", { id: blockId });
        return (res?.data || res || {}) as Record<string, string>;
    } catch (err) {
        console.error("[ContextExtractor] Error getting block attributes:", err);
        return {};
    }
}

/**
 * 解析块的业务属性（Layer 3 块级 custom-* 属性，作为命令模板参数池来源）
 */
export async function resolveLayer4Params(blockId: string, _supertag?: string): Promise<Record<string, string>> {
    const params: Record<string, string> = {};
    if (!blockId) return params;

    try {
        const attrs = await getBlockAttrs(blockId);
        for (const [k, v] of Object.entries(attrs)) {
            if (k.startsWith("custom-")) {
                const cleanKey = k.replace(/^custom-/, "");
                params[k] = String(v);
                params[cleanKey] = String(v);
            }
        }
    } catch (e) {
        console.error("[Layer4Params] Error resolving block attrs:", e);
    }

    return params;
}
