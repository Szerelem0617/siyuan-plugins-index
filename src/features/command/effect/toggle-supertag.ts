/**
 * toggle-supertag.ts
 * 为指定块或页面添加、移除或切换超级标签 (Supertag) 命令 (universal)
 */

import { showMessage } from "siyuan";
import { post } from "../../../shared/api-client/request";
import type { CommandContext, DispatchResult } from "../dispatcher";
import { withTransactionBatcher } from "../dispatcher/tx-batcher";
import { triggerConditionalCommands, dispatchScopeEvents } from "../../unified-attributes/core/trigger";
import { findConflictingDescendantDocAncestor } from "../../unified-attributes/core/trigger/descendant-doc-guard";
import { parseSupertags, serializeSupertags, upsertSupertagInFamily } from "../../unified-attributes/core/supertag-diff";
import { globalSupertagsCache } from "../registration";
import { SupertagRenderer } from "../../unified-attributes/renderer/SupertagRenderer";
import {
    resolveTargetId,
    normalizeListItemTarget,
    resolveTargetElement,
    dispatchSuccess,
    dispatchFailure
} from "../utils/command-helpers";

async function syncTargetDomAndRender(
    targetBlockId: string,
    newRawCustomTags: string,
    context: CommandContext
): Promise<void> {
    const syncEl = (el: HTMLElement) => {
        if (newRawCustomTags) el.setAttribute("custom-supertags", newRawCustomTags);
        else el.removeAttribute("custom-supertags");
        SupertagRenderer.renderSingleBlockElement(el);
    };

    const targetEl = resolveTargetElement(targetBlockId, context);
    if (targetEl) {
        syncEl(targetEl);
        return;
    }

    if (typeof document !== "undefined") {
        const docTitleEl = document.querySelector(".protyle:not(.fn__none) .protyle-title") as HTMLElement | null;
        if (docTitleEl && (docTitleEl.getAttribute("data-node-id") === targetBlockId || !docTitleEl.getAttribute("data-node-id"))) {
            if (!docTitleEl.getAttribute("data-node-id")) {
                docTitleEl.setAttribute("data-node-id", targetBlockId);
            }
            syncEl(docTitleEl);
        }
    }
}

async function notifyVirtualProjector(cleanTag: string, targetBlockId: string): Promise<void> {
    try {
        const { supertagAVProjector } = await import("../../unified-attributes/projection/supertag-av-projector");
        const boundAvId = supertagAVProjector.getBoundAVId(cleanTag);
        if (boundAvId) {
            supertagAVProjector.notifyFrontendToRerender(boundAvId, targetBlockId);
        }
    } catch (_) { }
}

export async function triggerToggleSupertag(
    resolvedParams: Record<string, unknown>,
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx = context || { blockEl: null as any, protyleEl: null, vars: {} };
    const targetBlockId = normalizeListItemTarget(resolveTargetId(resolvedParams, ctx), ctx);
    const cleanTag = String(resolvedParams?.tag ?? "").trim().replace(/^#/, "").trim();
    const action = String(resolvedParams?.action ?? "toggle").trim().toLowerCase();

    if (!targetBlockId) {
        return dispatchFailure("[ToggleSupertag] 缺少有效的目标块/页面 ID");
    }
    if (!cleanTag) {
        return dispatchFailure("[ToggleSupertag] 缺少有效超级标签名 (tag)");
    }
    if (action !== "toggle" && action !== "add" && action !== "remove") {
        return dispatchFailure(`[ToggleSupertag] 不支持的 action: ${action}`);
    }

    try {
        // 1. 读取当前 custom-supertags（优先批处理器挂起属性 -> 活体内容块 DOM -> 后端 API）
        const liveTargetEl = resolveTargetElement(targetBlockId, ctx);
        let rawCustomTags = ctx.txBatcher?.getPendingAttrs(targetBlockId)?.["custom-supertags"] || "";
        if (!rawCustomTags) {
            if (liveTargetEl && liveTargetEl.isConnected && !liveTargetEl.classList.contains("protyle-title") && !liveTargetEl.closest(".protyle-title")) {
                rawCustomTags = liveTargetEl.getAttribute("custom-supertags") || "";
            } else {
                const attrsRes = await post("/api/attr/getBlockAttrs", { id: targetBlockId });
                const attrs = attrsRes?.data || attrsRes || {};
                rawCustomTags = attrs["custom-supertags"] || "";
            }
        }

        const currentSupertags = parseSupertags(rawCustomTags);
        const hasTag = currentSupertags.some(t => t.toLowerCase() === cleanTag.toLowerCase());
        const shouldAdd = action === "add" || (action === "toggle" && !hasTag);
        const shouldRemove = action === "remove" || (action === "toggle" && hasTag);

        if (shouldAdd && !hasTag) {
            const conflict = await findConflictingDescendantDocAncestor(targetBlockId, cleanTag);
            if (conflict) {
                const msg = `禁止添加 #${cleanTag}：祖先文档已存在子孙文档监听根标签 #${conflict.ancestorTag}`;
                showMessage(`⚠️ ${msg}`, 4000, "error");
                return dispatchFailure(`[ToggleSupertag] ${msg}`);
            }

            const { nextTags: nextSupertags, replacedTags } = upsertSupertagInFamily(currentSupertags, cleanTag);
            const newRawCustomTags = serializeSupertags(nextSupertags);

            await syncTargetDomAndRender(targetBlockId, newRawCustomTags, ctx);
            globalSupertagsCache.set(targetBlockId, nextSupertags);

            await withTransactionBatcher(ctx, async (batcher) => {
                batcher.addSetAttrs(targetBlockId, { "custom-supertags": newRawCustomTags });
            });

            try {
                const { applyDbTagDefaults } = await import("../../av/av-setting/db-config");
                await applyDbTagDefaults(targetBlockId, cleanTag, ctx);
            } catch (defErr) {
                console.warn("[ToggleSupertag] applyDbTagDefaults failed:", defErr);
            }

            await notifyVirtualProjector(cleanTag, targetBlockId);

            await triggerConditionalCommands(targetBlockId, cleanTag, "tag_created", {
                targetBlockId,
                hostBlockId: targetBlockId,
                txBatcher: ctx.txBatcher,
                replacedTags
            });

            // 兜底再同步一次实时 DOM（防止标签触发器期间 DOM 节点被编辑器重绘替换）
            const finalEl = resolveTargetElement(targetBlockId, ctx);
            if (finalEl && !finalEl.classList.contains("protyle-title")) {
                finalEl.setAttribute("custom-supertags", newRawCustomTags);
                SupertagRenderer.renderSingleBlockElement(finalEl);
            }

            return dispatchSuccess(`Applied supertag '#${cleanTag}' to block ${targetBlockId}`, {
                id: targetBlockId,
                tag: cleanTag,
                supertags: newRawCustomTags,
                hasTag: "true"
            });
        }

        if (shouldRemove && hasTag) {
            const remainingSupertags = currentSupertags.filter(t => t.toLowerCase() !== cleanTag.toLowerCase());
            const newRawCustomTags = remainingSupertags.length > 0 ? serializeSupertags(remainingSupertags) : "";

            await syncTargetDomAndRender(targetBlockId, newRawCustomTags, ctx);

            await withTransactionBatcher(ctx, async (batcher) => {
                batcher.addSetAttrs(targetBlockId, { "custom-supertags": newRawCustomTags });
            });

            if (remainingSupertags.length > 0) {
                globalSupertagsCache.set(targetBlockId, remainingSupertags);
            } else {
                globalSupertagsCache.delete(targetBlockId);
            }

            await notifyVirtualProjector(cleanTag, targetBlockId);

            await triggerConditionalCommands(targetBlockId, cleanTag, "tag_removed", {
                targetBlockId,
                hostBlockId: targetBlockId,
                txBatcher: ctx.txBatcher
            });

            await dispatchScopeEvents(targetBlockId, "block_attribute_changed");

            return dispatchSuccess(`Removed supertag '#${cleanTag}' from block ${targetBlockId}`, {
                id: targetBlockId,
                tag: cleanTag,
                supertags: newRawCustomTags,
                hasTag: "false"
            });
        }

        return dispatchSuccess(`Supertag '#${cleanTag}' unchanged on block ${targetBlockId}`, {
            id: targetBlockId,
            tag: cleanTag,
            supertags: serializeSupertags(currentSupertags),
            hasTag: String(hasTag)
        });
    } catch (err: any) {
        console.error(`[ToggleSupertag] 操作超级标签失败 (${targetBlockId}):`, err);
        return dispatchFailure(`[ToggleSupertag] 操作超级标签失败 (${targetBlockId})`, err);
    }
}
