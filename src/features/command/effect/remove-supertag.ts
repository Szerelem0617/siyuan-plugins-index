/**
 * remove-supertag.ts
 * 为指定块或页面移除超级标签 (Supertag) 命令 (universal)
 *
 * 核心架构：
 * 1. 读写思源自定义属性 `custom-supertags`，安全剔除指定标签；
 * 2. 多态支持：普通块或文档标题 (.protyle-title)；
 * 3. 前端 DOM 自动更新属性并通知 SupertagRenderer 移除 UI 胶囊；
 * 4. 必定联动广播触发 `tag_removed` 事件钩子与 `block_attribute_changed` 事件。
 */

import { post } from "../../../shared/api-client/request";
import type { CommandContext, DispatchResult } from "../dispatcher";
import { withTransactionBatcher } from "../dispatcher/tx-batcher";
import { triggerConditionalCommands, dispatchScopeEvents } from "../../unified-attributes/core/supertag-trigger";
import { parseSupertags, serializeSupertags } from "../../unified-attributes/core/supertag-diff";
import { globalSupertagsCache } from "../registration";
import { SupertagRenderer } from "../../unified-attributes/renderer/SupertagRenderer";
import {
    resolveTargetId,
    normalizeListItemTarget,
    resolveTargetElement,
    dispatchSuccess,
    dispatchFailure
} from "../utils/command-helpers";

export async function triggerRemoveSupertag(
    resolvedParams: Record<string, unknown>,
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx = context || { blockEl: null as any, protyleEl: null, vars: {} };
    const targetBlockId = normalizeListItemTarget(resolveTargetId(resolvedParams, ctx), ctx);

    const tagRaw = String(resolvedParams?.tag ?? "").trim();
    const cleanTag = tagRaw.replace(/^#/, "").trim();

    if (!targetBlockId) {
        return dispatchFailure("[RemoveSupertag] 缺少有效的目标块/页面 ID");
    }

    if (!cleanTag) {
        return dispatchFailure("[RemoveSupertag] 缺少有效超级标签名 (tag)");
    }

    try {
        // 1. 读取目标块的块属性中的 custom-supertags
        const attrsRes = await post("/api/attr/getBlockAttrs", { id: targetBlockId });
        const attrs = attrsRes?.data || attrsRes || {};
        const rawCustomTags = attrs["custom-supertags"] || "";
        const currentSupertags = parseSupertags(rawCustomTags);

        // 2. 移除目标 Supertag（忽略大小写匹配）
        const originalLen = currentSupertags.length;
        const remainingSupertags = currentSupertags.filter(t => t.toLowerCase() !== cleanTag.toLowerCase());

        if (remainingSupertags.length !== originalLen) {
            const newRawCustomTags = remainingSupertags.length > 0 ? serializeSupertags(remainingSupertags) : "";

            // A. 前端 DOM 属性更新与即时渲染 (普通块或页面标题)
            const targetEl = resolveTargetElement(targetBlockId, ctx);
            if (targetEl) {
                if (newRawCustomTags) {
                    targetEl.setAttribute("custom-supertags", newRawCustomTags);
                } else {
                    targetEl.removeAttribute("custom-supertags");
                }
                if (targetEl.classList.contains("protyle-title") || targetEl.closest(".protyle-title")) {
                    const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
                    const editorEl = (activeProtyle?.element || targetEl.closest(".protyle") || document.body) as HTMLElement;
                    await SupertagRenderer.renderDocumentTags(targetBlockId, editorEl);
                } else {
                    SupertagRenderer.renderSingleBlockElement(targetEl);
                }
            }

            // B. 持久化存储至思源底层数据库（支持批处理事务）
            await withTransactionBatcher(ctx, async (batcher) => {
                batcher.addSetAttrs(targetBlockId, { "custom-supertags": newRawCustomTags });
            });

            // C. 同步更新内存全局缓存
            globalSupertagsCache.set(targetBlockId, remainingSupertags);

            // D. 触发标签移除事件 (tag_removed) 与属性变动事件
            await triggerConditionalCommands(targetBlockId, cleanTag, "tag_removed", {
                targetBlockId,
                hostBlockId: targetBlockId,
                txBatcher: ctx.txBatcher
            });

            await dispatchScopeEvents(targetBlockId, "block_attribute_changed");
        }

        return dispatchSuccess(`Removed supertag '#${cleanTag}' from block ${targetBlockId}`, {
            id: targetBlockId,
            tag: cleanTag
        });
    } catch (err: any) {
        console.error(`[RemoveSupertag] 移除超级标签失败 (${targetBlockId}):`, err);
        return dispatchFailure(`[RemoveSupertag] 移除超级标签失败 (${targetBlockId})`, err);
    }
}
