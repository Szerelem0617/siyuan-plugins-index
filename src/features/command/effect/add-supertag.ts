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
import { triggerConditionalCommands } from "../../unified-attributes/core/supertag-trigger";
import { parseSupertags, serializeSupertags } from "../../unified-attributes/core/supertag-diff";
import { globalSupertagsCache } from "../registration";
import { SupertagRenderer } from "../../unified-attributes/renderer/SupertagRenderer";
import {
    resolveTargetId,
    resolveTargetElement,
    dispatchSuccess,
    dispatchFailure
} from "../utils/command-helpers";

export async function triggerAddSupertag(
    resolvedParams: Record<string, unknown>,
    context: CommandContext
): Promise<DispatchResult> {
    const targetBlockId = resolveTargetId(resolvedParams, context);
    const tagRaw = String(resolvedParams?.tag ?? "").trim();
    const cleanTag = tagRaw.replace(/^#/, "").trim();

    if (!targetBlockId) {
        return dispatchFailure("[AddSupertag] 缺少有效的目标块/页面 ID");
    }

    if (!cleanTag) {
        return dispatchFailure("[AddSupertag] 缺少有效超级标签名 (tag)");
    }

    try {
        // 1. 读取目标块的块属性中的 custom-supertags
        const attrsRes = await post("/api/attr/getBlockAttrs", { id: targetBlockId });
        const attrs = attrsRes?.data || attrsRes || {};
        const rawCustomTags = attrs["custom-supertags"] || "";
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
            let siblingId: string | null = null;

            if (targetEl) {
                targetEl.setAttribute("custom-supertags", newRawCustomTags);
                if (targetEl.classList.contains("protyle-title") || targetEl.closest(".protyle-title")) {
                    const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
                    const editorEl = (activeProtyle?.element || targetEl.closest(".protyle") || document.body) as HTMLElement;
                    await SupertagRenderer.renderDocumentTags(targetBlockId, editorEl);
                } else {
                    SupertagRenderer.renderSingleBlockElement(targetEl);

                    // 若是列表项容器，将属性同时同步给其内部段落
                    const childPara = targetEl.querySelector('.p[data-node-id]') as HTMLElement | null;
                    if (childPara) {
                        childPara.setAttribute("custom-supertags", newRawCustomTags);
                        SupertagRenderer.renderSingleBlockElement(childPara);
                        siblingId = childPara.getAttribute("data-node-id");
                    }
                    // 若是内部段落，同步给其外层列表项容器
                    const parentLi = targetEl.closest('.li[data-node-id]') as HTMLElement | null;
                    if (parentLi) {
                        parentLi.setAttribute("custom-supertags", newRawCustomTags);
                        SupertagRenderer.renderSingleBlockElement(parentLi);
                        siblingId = parentLi.getAttribute("data-node-id");
                    }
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

            // B. 全局 Supertag 内存缓存同步
            globalSupertagsCache.set(targetBlockId, currentSupertags);

            // C. 写入思源后端自定义属性 custom-supertags (若内核缓存未就绪则预热后再写)
            try {
                await post("/api/attr/setBlockAttrs", {
                    id: targetBlockId,
                    attrs: {
                        "custom-supertags": newRawCustomTags
                    }
                });
            } catch (setErr: any) {
                if (String(setErr?.message || setErr).includes("tree not found")) {
                    // 内核缓存冷启动探针：先拉取一次块信息预热索引，再执行重试
                    try {
                        await post("/api/block/getBlockInfo", { id: targetBlockId });
                        await post("/api/attr/setBlockAttrs", {
                            id: targetBlockId,
                            attrs: { "custom-supertags": newRawCustomTags }
                        });
                    } catch (_) {
                        throw setErr;
                    }
                } else {
                    throw setErr;
                }
            }

            if (siblingId && siblingId !== targetBlockId) {
                globalSupertagsCache.set(siblingId, currentSupertags);
                try {
                    await post("/api/attr/setBlockAttrs", {
                        id: siblingId,
                        attrs: { "custom-supertags": newRawCustomTags }
                    });
                } catch (_) {}
            }

            // D. 内存虚拟投影联动：若相关 Supertag 已建立虚拟投影，通知前端即时重绘
            try {
                const { supertagAVProjector } = await import("../../unified-attributes/projection/supertag-av-projector");
                const boundAvId = supertagAVProjector.getBoundAVId(cleanTag);
                if (boundAvId) {
                    supertagAVProjector.notifyFrontendToRerender(boundAvId, targetBlockId);
                }
            } catch (_) {}

            // E. 广播触发 tag_created 自动化条件钩子
            await triggerConditionalCommands(targetBlockId, cleanTag, "tag_created", {
                targetBlockId,
                hostBlockId: targetBlockId
            });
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
