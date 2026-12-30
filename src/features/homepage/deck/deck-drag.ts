/**
 * deck/deck-drag.ts
 * 主页卡片页签拖拽引擎：
 * - 全局单次拖拽会话状态（跨卡片合并 / 芯片拖出）；
 * - 捕获阶段监听 document dragover/drop，绘制视口级晶金落位线，精准插入到思源 Protyle 目标块上方/下方/左右栏。
 */

import { fetchSyncPost } from "siyuan";
import { getNativeDeckForTab, type ActiveDeckTabDrag, type DeckId, type DeckTabItem } from "./deck-types";

type ExternalDropSide = "before" | "after" | "left" | "right";

const OUTER_DROP_EDGE_PX = 14;

let currentTabDrag: ActiveDeckTabDrag | null = null;
let externalDragListenersBound = false;
let dragLineEl: HTMLDivElement | null = null;

function hideExternalDragVisuals(): void {
    if (dragLineEl) {
        dragLineEl.remove();
        dragLineEl = null;
    }
}

function renderExternalDropOverlay(targetEl: HTMLElement, side: ExternalDropSide): void {
    if (typeof document === "undefined" || !document.body) return;

    // 挂载在 document.body 的视口级晶金落位线（免疫主题 ::after 覆盖与 overflow 裁剪）
    if (!dragLineEl) {
        const line = document.createElement("div");
        line.className = "index-home-drop-line";
        document.body.appendChild(line);
        dragLineEl = line;
    }
    const r = targetEl.getBoundingClientRect();
    const isHorizontal = side === "before" || side === "after";
    dragLineEl.classList.toggle("is-horizontal", isHorizontal);
    dragLineEl.classList.toggle("is-vertical", !isHorizontal);
    if (side === "before") {
        dragLineEl.style.left = `${Math.round(r.left + 8)}px`;
        dragLineEl.style.top = `${Math.round(r.top - 7)}px`;
        dragLineEl.style.width = `${Math.max(24, Math.round(r.width - 16))}px`;
        dragLineEl.style.height = "2.5px";
    } else if (side === "after") {
        dragLineEl.style.left = `${Math.round(r.left + 8)}px`;
        dragLineEl.style.top = `${Math.round(r.bottom + 4)}px`;
        dragLineEl.style.width = `${Math.max(24, Math.round(r.width - 16))}px`;
        dragLineEl.style.height = "2.5px";
    } else if (side === "left") {
        dragLineEl.style.left = `${Math.round(r.left - 9)}px`;
        dragLineEl.style.top = `${Math.round(r.top + 8)}px`;
        dragLineEl.style.width = "2.5px";
        dragLineEl.style.height = `${Math.max(24, Math.round(r.height - 16))}px`;
    } else {
        dragLineEl.style.left = `${Math.round(r.right + 6)}px`;
        dragLineEl.style.top = `${Math.round(r.top + 8)}px`;
        dragLineEl.style.width = "2.5px";
        dragLineEl.style.height = `${Math.max(24, Math.round(r.height - 16))}px`;
    }
}

export function getActiveDeckTabDrag(): ActiveDeckTabDrag | null {
    return currentTabDrag;
}

export function clearExternalProtyleDropIndicator(): void {
    hideExternalDragVisuals();
    if (currentTabDrag) {
        currentTabDrag.externalDrop = null;
    }
}

function isInCardInternalZone(hitEl: HTMLElement | null, clientX: number, clientY: number): boolean {
    const hitPanel = hitEl?.closest<HTMLElement>(".focus-panel");
    if (!hitPanel) return false;
    if (hitEl?.closest(".tabs-bar-wrap")) return true;
    const pr = hitPanel.getBoundingClientRect();
    return (
        clientY >= pr.top + OUTER_DROP_EDGE_PX &&
        clientY <= pr.bottom - OUTER_DROP_EDGE_PX &&
        clientX >= pr.left + OUTER_DROP_EDGE_PX &&
        clientX <= pr.right - OUTER_DROP_EDGE_PX
    );
}

function resolveActiveProtyleForDrag(
    drag: ActiveDeckTabDrag,
    hitEl: HTMLElement | null
): HTMLElement | null {
    const hitProtyle = hitEl?.closest<HTMLElement>(".protyle:not(.protyle-lite-fragment)");
    if (hitProtyle && hitProtyle.getBoundingClientRect().height > 0) {
        return hitProtyle;
    }
    if (drag.sourceProtyleEl && drag.sourceProtyleEl.isConnected && drag.sourceProtyleEl.getBoundingClientRect().height > 0) {
        return drag.sourceProtyleEl;
    }
    const candidates = Array.from(document.querySelectorAll<HTMLElement>('.protyle[data-index-home="true"]'));
    return candidates.find(el => el.getBoundingClientRect().height > 0) || null;
}

function resolveClosestChildInVerticalContainer(
    container: HTMLElement,
    clientY: number
): { el: HTMLElement; blockId: string; side: "before" | "after" } | null {
    const children = Array.from(container.querySelectorAll<HTMLElement>(":scope > [data-node-id]"));
    let best: { el: HTMLElement; blockId: string; side: "before" | "after"; dist: number } | null = null;
    for (const blk of children) {
        const id = blk.getAttribute("data-node-id") || "";
        if (!id) continue;
        const rect = blk.getBoundingClientRect();
        if (rect.height <= 0) continue;
        const mid = rect.top + rect.height * 0.5;
        const dist = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : Math.abs(clientY - mid);
        if (!best || dist < best.dist) {
            best = { el: blk, blockId: id, side: clientY < mid ? "before" : "after", dist };
        }
    }
    return best ? { el: best.el, blockId: best.blockId, side: best.side } : null;
}

function resolveProtyleDropTarget(
    wysiwyg: HTMLElement,
    clientX: number,
    clientY: number,
    hitEl: HTMLElement | null
): { el: HTMLElement; blockId: string; side: ExternalDropSide } | null {
    const directBlock = hitEl?.closest<HTMLElement>('[data-node-id]:not(.protyle-wysiwyg)');
    if (directBlock && wysiwyg.contains(directBlock)) {
        const blockType = directBlock.getAttribute("data-type");
        const blockId = directBlock.getAttribute("data-node-id") || "";

        if (blockType !== "NodeSuperBlock" && blockId) {
            const parentSb = directBlock.parentElement?.classList.contains("sb") ? directBlock.parentElement : null;
            const isDirectColChild = parentSb?.getAttribute("data-sb-layout") === "col";
            const rect = directBlock.getBoundingClientRect();

            if (isDirectColChild && parentSb) {
                const colEdge = Math.min(48, rect.width * 0.25);
                if (clientX < rect.left + colEdge) {
                    return { el: directBlock, blockId, side: "left" };
                }
                if (clientX > rect.right - colEdge) {
                    return { el: directBlock, blockId, side: "right" };
                }
                const parentId = parentSb.getAttribute("data-node-id") || "";
                if (parentId) {
                    return {
                        el: parentSb,
                        blockId: parentId,
                        side: clientY < rect.top + rect.height * 0.5 ? "before" : "after"
                    };
                }
            }

            return {
                el: directBlock,
                blockId,
                side: clientY < rect.top + rect.height * 0.5 ? "before" : "after"
            };
        }

        if (blockType === "NodeSuperBlock" && blockId) {
            const layout = directBlock.getAttribute("data-sb-layout");
            const sbRect = directBlock.getBoundingClientRect();
            if (layout === "row") {
                return resolveClosestChildInVerticalContainer(directBlock, clientY);
            }
            if (layout === "col") {
                if (clientY < sbRect.top + OUTER_DROP_EDGE_PX) {
                    return { el: directBlock, blockId, side: "before" };
                }
                if (clientY > sbRect.bottom - OUTER_DROP_EDGE_PX) {
                    return { el: directBlock, blockId, side: "after" };
                }
                const cols = Array.from(directBlock.querySelectorAll<HTMLElement>(":scope > [data-node-id]"));
                let bestCol: { el: HTMLElement; id: string; side: "left" | "right"; dist: number } | null = null;
                for (const col of cols) {
                    const cid = col.getAttribute("data-node-id") || "";
                    if (!cid) continue;
                    const cr = col.getBoundingClientRect();
                    if (cr.width <= 0) continue;
                    const midX = cr.left + cr.width * 0.5;
                    const dist = clientX < cr.left ? cr.left - clientX : clientX > cr.right ? clientX - cr.right : Math.abs(clientX - midX);
                    if (!bestCol || dist < bestCol.dist) {
                        bestCol = { el: col, id: cid, side: clientX < midX ? "left" : "right", dist };
                    }
                }
                if (bestCol) {
                    return { el: bestCol.el, blockId: bestCol.id, side: bestCol.side };
                }
            }
        }
    }

    const topHit = resolveClosestChildInVerticalContainer(wysiwyg, clientY);
    if (topHit && topHit.el.getAttribute("data-type") === "NodeSuperBlock" && topHit.el.getAttribute("data-sb-layout") === "col") {
        const sbRect = topHit.el.getBoundingClientRect();
        if (clientY >= sbRect.top + OUTER_DROP_EDGE_PX && clientY <= sbRect.bottom - OUTER_DROP_EDGE_PX) {
            const cols = Array.from(topHit.el.querySelectorAll<HTMLElement>(":scope > [data-node-id]"));
            if (cols.length > 0 && clientX < sbRect.left) {
                const firstId = cols[0].getAttribute("data-node-id") || "";
                if (firstId) return { el: cols[0], blockId: firstId, side: "left" };
            }
            if (cols.length > 0 && clientX > sbRect.right) {
                const last = cols[cols.length - 1];
                const lastId = last.getAttribute("data-node-id") || "";
                if (lastId) return { el: last, blockId: lastId, side: "right" };
            }
        }
    }
    return topHit;
}

function handleDocumentDragOverCapture(ev: DragEvent): void {
    const drag = currentTabDrag;
    if (!drag) return;

    const hitEl = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null) || (ev.target as HTMLElement | null);
    const activeProtyle = resolveActiveProtyleForDrag(drag, hitEl);
    // 严格取直属正文编辑区，避免命中 .protyle-title 内嵌的隐藏 DocumentTitleEditor
    const activeWysiwyg =
        activeProtyle?.querySelector<HTMLElement>(":scope > .protyle-content > .protyle-wysiwyg") || null;

    if (!activeProtyle || !activeWysiwyg || isInCardInternalZone(hitEl, ev.clientX, ev.clientY)) {
        clearExternalProtyleDropIndicator();
        return;
    }

    const isLocked =
        activeProtyle.getAttribute("data-index-home-locked") === "true" ||
        activeWysiwyg.getAttribute("contenteditable") === "false";
    if (isLocked) {
        clearExternalProtyleDropIndicator();
        return;
    }

    const hit = resolveProtyleDropTarget(activeWysiwyg, ev.clientX, ev.clientY, hitEl);
    if (!hit) {
        clearExternalProtyleDropIndicator();
        return;
    }

    if (!drag.spawnOnly && drag.sourceTabCount <= 1 && hit.blockId === drag.sourceBlockId) {
        clearExternalProtyleDropIndicator();
        return;
    }

    drag.clearCardHover?.();
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.dataTransfer) {
        ev.dataTransfer.dropEffect = drag.spawnOnly ? "copy" : "move";
    }

    renderExternalDropOverlay(hit.el, hit.side);
    drag.externalDrop = {
        targetBlockId: hit.blockId,
        position: hit.side === "before" || hit.side === "left" ? "before" : "after"
    };
}

function handleDocumentDropCapture(ev: DragEvent): void {
    const drag = currentTabDrag;
    if (!drag || !drag.externalDrop) return;
    ev.preventDefault();
    ev.stopPropagation();
}

function bindExternalDragListeners(): void {
    if (externalDragListenersBound || typeof document === "undefined") return;
    externalDragListenersBound = true;
    document.addEventListener("dragover", handleDocumentDragOverCapture, true);
    document.addEventListener("drop", handleDocumentDropCapture, true);
}

function unbindExternalDragListeners(): void {
    if (!externalDragListenersBound || typeof document === "undefined") return;
    externalDragListenersBound = false;
    document.removeEventListener("dragover", handleDocumentDragOverCapture, true);
    document.removeEventListener("drop", handleDocumentDropCapture, true);
}

export function setActiveDeckTabDrag(next: ActiveDeckTabDrag | null): void {
    clearExternalProtyleDropIndicator();
    currentTabDrag = next;
    if (next) bindExternalDragListeners();
    else unbindExternalDragListeners();
}

export function computeDropSide(ev: DragEvent): "before" | "after" {
    const el = ev.currentTarget as HTMLElement | null;
    if (!el) return "after";
    const rect = el.getBoundingClientRect();
    return ev.clientX < rect.left + rect.width * 0.5 ? "before" : "after";
}

export function insertTabAtIndex(list: DeckTabItem[], item: DeckTabItem, index?: number | null): DeckTabItem[] {
    const next = [...list];
    const safeIdx = typeof index === "number" && index >= 0 && index <= next.length ? index : next.length;
    next.splice(safeIdx, 0, item);
    return next;
}

/** 将页签撕出到卡片外思源文档中（新建独立 Deck 块），仅在解锁态执行 */
export async function tearOffTabOutside(params: {
    tab: DeckTabItem;
    ev: DragEvent;
    isLocked: boolean;
    sourceBlockId: string;
    sourceDeckId: DeckId;
    pluginName: string;
    limit: number;
    panelEl: HTMLElement | null;
    externalDrop?: { targetBlockId: string; position: "before" | "after" } | null;
    removeTab?: () => Promise<void>;
}): Promise<void> {
    const { tab, ev, isLocked, sourceBlockId, sourceDeckId, pluginName, limit, panelEl, externalDrop, removeTab } = params;
    if (isLocked || !sourceBlockId || !panelEl) return;
    if (!externalDrop && ev.clientX === 0 && ev.clientY === 0) return;

    let targetId = externalDrop?.targetBlockId || "";
    let position: "before" | "after" = externalDrop?.position || "after";

    if (!targetId) {
        const rect = panelEl.getBoundingClientRect();
        const margin = 16;
        const outside =
            ev.clientX < rect.left - margin ||
            ev.clientX > rect.right + margin ||
            ev.clientY < rect.top - margin ||
            ev.clientY > rect.bottom + margin;
        if (!outside) return;
        targetId = sourceBlockId;
        position = ev.clientY < rect.top ? "before" : "after";
    }

    const targetDeckId = getNativeDeckForTab(tab.kind, sourceDeckId);
    const md = `;;;${pluginName}/${targetDeckId}\n${JSON.stringify({ tabs: [tab], limit })}\n;;;`;
    await fetchSyncPost("/api/block/insertBlock", {
        dataType: "markdown",
        data: md,
        ...(position === "before" ? { nextID: targetId } : { previousID: targetId })
    });
    if (removeTab) await removeTab();
}
