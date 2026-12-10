/**
 * add-supertag.ts
 * 为指定块或页面添加超级标签 (Supertag) 命令 (universal)
 *
 * 核心架构：
 * 1. 读写思源自定义属性 `custom-supertags` (JSON 数组串如 ["task"])；
 * 2. 统一提取 targetBlockId，避免对思源原生普通标签 (`tags`) 的错误污染；
 * 3. 前端 DOM 自动设置属性并通知 SupertagRenderer 渲染 UI 胶囊；
 * 4. 必定联动广播触发 `tag_created` 事件钩子。
 */

import { post } from "../../../shared/api-client/request";
import type { CommandContext, DispatchResult } from "../dispatcher";
import { withTransactionBatcher } from "../dispatcher/tx-batcher";
import { triggerConditionalCommands } from "../../unified-attributes/core/supertag-trigger";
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

export async function triggerAddSupertag(
    resolvedParams: Record<string, unknown>,
    context: CommandContext
): Promise<DispatchResult> {
    const targetBlockId = normalizeListItemTarget(resolveTargetId(resolvedParams, context), context);
    const tagRaw = String(resolvedParams?.tag ?? "").trim();
    const cleanTag = tagRaw.replace(/^#/, "").trim();

    if (!targetBlockId) {
        return dispatchFailure("[AddSupertag] 缺少有效的目标块/页面 ID");
    }

    if (!cleanTag) {
        return dispatchFailure("[AddSupertag] 缺少有效超级标签名 (tag)");
    }

    try {
        // 1. 读取目标块的 custom-supertags（优先批处理器挂起属性 -> 活体内容块 DOM -> 后端 API）
        const liveTargetEl = resolveTargetElement(targetBlockId, context);
        let rawCustomTags = context?.txBatcher?.getPendingAttrs(targetBlockId)?.["custom-supertags"] || "";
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

        // 2. 追加新 Supertag（忽略大小写去重）
        let updated = false;
        if (!currentSupertags.some(t => t.toLowerCase() === cleanTag.toLowerCase())) {
            currentSupertags.push(cleanTag);
            updated = true;
        }

        const newRawCustomTags = serializeSupertags(currentSupertags);

        if (updated) {
            // A. 前端 DOM 属性更新与即时渲染
            const targetEl = resolveTargetElement(targetBlockId, context);

            if (targetEl) {
                targetEl.setAttribute("custom-supertags", newRawCustomTags);
                if (targetEl.classList.contains("protyle-title") || targetEl.closest(".protyle-title")) {
                    const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
                    const editorEl = (activeProtyle?.element || targetEl.closest(".protyle") || document.body) as HTMLElement;
                    await SupertagRenderer.renderDocumentTags(targetBlockId, editorEl);
                } else {
                    SupertagRenderer.renderSingleBlockElement(targetEl);
                }
            } else if (typeof document !== "undefined") {
                const docTitleEl = document.querySelector(".protyle-title") as HTMLElement | null;
                if (docTitleEl && (docTitleEl.getAttribute("data-node-id") === targetBlockId || !docTitleEl.getAttribute("data-node-id"))) {
                    docTitleEl.setAttribute("custom-supertags", newRawCustomTags);
                    const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
                    const editorEl = (activeProtyle?.element || document.querySelector(".protyle-content") || document.body) as HTMLElement;
                    await SupertagRenderer.renderDocumentTags(targetBlockId, editorEl);
                }
            }

            // B. 全局 Supertag 内存缓存同步（单一真相源，WS 回声 diff 天然为空）
            globalSupertagsCache.set(targetBlockId, currentSupertags);

            // C. 写入思源后端自定义属性 custom-supertags
            await withTransactionBatcher(context, async (batcher) => {
                batcher.addSetAttrs(targetBlockId, { "custom-supertags": newRawCustomTags });
            });

            // D. 应用数据库配置中的原标签 / 子标签 (subtag) 默认属性
            try {
                const { applyDbTagDefaults } = await import("../../av/av-setting/db-config");
                await applyDbTagDefaults(targetBlockId, cleanTag, context);
            } catch (defErr) {
                console.warn("[AddSupertag] applyDbTagDefaults failed:", defErr);
            }

            // E. 内存虚拟投影联动：若相关 Supertag 已建立虚拟投影，通知前端即时重绘
            try {
                const { supertagAVProjector } = await import("../../unified-attributes/projection/supertag-av-projector");
                const boundAvId = supertagAVProjector.getBoundAVId(cleanTag);
                if (boundAvId) {
                    supertagAVProjector.notifyFrontendToRerender(boundAvId, targetBlockId);
                }
            } catch (_) { }

            // E. 广播触发 tag_created 自动化条件钩子（透传外层 txBatcher，实现嵌套级联零冲突）
            await triggerConditionalCommands(targetBlockId, cleanTag, "tag_created", {
                targetBlockId,
                hostBlockId: targetBlockId,
                txBatcher: context?.txBatcher
            });

            // F. 兜底再同步一次实时 DOM（防止标签触发器或列表创建期间 DOM 节点被编辑器重绘替换）
            const finalEl = resolveTargetElement(targetBlockId, context);
            if (finalEl && !finalEl.classList.contains("protyle-title")) {
                finalEl.setAttribute("custom-supertags", newRawCustomTags);
                SupertagRenderer.renderSingleBlockElement(finalEl);
            }
        }

        return dispatchSuccess(`Applied supertag '#${cleanTag}' to block ${targetBlockId}`, {
            id: targetBlockId,
            tag: cleanTag
        });
    } catch (err: any) {
        console.error(`[AddSupertag] 添加超级标签失败 (${targetBlockId}):`, err);
        return dispatchFailure(`[AddSupertag] 添加超级标签失败 (${targetBlockId})`, err);
    }
}
