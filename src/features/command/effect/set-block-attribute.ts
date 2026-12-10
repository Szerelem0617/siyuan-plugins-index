/**
 * effect/set-block-attribute.ts
 *
 * 统一设置/更新块属性 (Upsert 模式：无则自动挂载创建，有则更新覆写)
 * 支持单次设置多个属性键值对 (支持多行 key: value 形式、JSON 格式或对象格式)。
 * 智能适配 Supertag 命名空间：
 * 1. 在 Supertag 上下文触发时，默认自动定位到当前标签 Schema 字段；
 * 2. 支持使用 {{supertag}} 或 {{tag}} 进行模板插值；
 * 3. 支持使用 tag.field 前缀 (如 task.status) 跨标签更新字段；
 * 4. 自动同步虚拟投影并触发前端即时无感重绘。
 */

import { post } from "../../../shared/api-client/request";
import { resolveAttrKey, type AttrKeyResolveResult } from "../../unified-attributes/core/attr-key-resolver";
import { MANAGED_ITEMS_ATTR, addManagedItems } from "../../unified-attributes/core/project-progress";
import type { CommandContext, DispatchResult } from "../dispatcher";
import { withTransactionBatcher } from "../dispatcher/tx-batcher";
import {
    resolveTargetId,
    normalizeListItemTarget,
    resolveTargetElement,
    dispatchSuccess,
    dispatchFailure
} from "../utils/command-helpers";

/**
 * 属性键解析代理（统一复用 attr-key-resolver 网关）
 */
export async function resolveTargetAttributeKey(
    rawKey: string,
    _rawValue: any,
    contextTag?: string
): Promise<AttrKeyResolveResult> {
    return await resolveAttrKey(rawKey, { contextTag, requireSchema: true });
}

/**
 * 解析各种格式的属性输入 (键值对文本、JSON、对象、历史单键值对)
 */
function extractAttributeMap(params: Record<string, any>): Record<string, any> {
    const attrsMap: Record<string, any> = {};

    if (params?.attrs !== undefined && params?.attrs !== null) {
        const rawAttrs = params.attrs;
        if (typeof rawAttrs === "object") {
            Object.assign(attrsMap, rawAttrs);
        } else if (typeof rawAttrs === "string") {
            const trimmed = rawAttrs.trim();
            if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
                try {
                    const parsed = JSON.parse(trimmed);
                    if (typeof parsed === "object" && parsed !== null) {
                        Object.assign(attrsMap, parsed);
                    }
                } catch {
                    parseKeyValueLines(trimmed, attrsMap);
                }
            } else {
                parseKeyValueLines(trimmed, attrsMap);
            }
        }
    }

    if (params?.attrName) {
        const k = String(params.attrName).trim();
        const v = params.attrValue !== undefined ? params.attrValue : "";
        if (k) {
            attrsMap[k] = v;
        }
    }

    if (Object.keys(attrsMap).length === 0) {
        const ignoredKeys = new Set(["id", "targetId", "actualCommandId", "_currentAttrName", "targetScope", "supertag"]);
        for (const [k, v] of Object.entries(params)) {
            if (!ignoredKeys.has(k) && !k.startsWith("_") && v !== undefined) {
                attrsMap[k] = v;
            }
        }
    }

    return attrsMap;
}

function parseKeyValueLines(text: string, out: Record<string, any>) {
    const lines = text.split(/[\r\n]+/);
    for (const line of lines) {
        const trimmedLine = line.trim();
        if (!trimmedLine || trimmedLine.startsWith("#") || trimmedLine.startsWith("//")) continue;

        const colonIdx = trimmedLine.indexOf(":");
        const equalIdx = trimmedLine.indexOf("=");
        const splitIdx = colonIdx !== -1 ? colonIdx : equalIdx;

        if (splitIdx !== -1) {
            const k = trimmedLine.slice(0, splitIdx).trim();
            const v = trimmedLine.slice(splitIdx + 1).trim();
            if (k) {
                out[k] = v;
            }
        } else {
            out[trimmedLine] = "";
        }
    }
}

export async function updateBlockAttribute(
    params: { id?: string; attrs?: any; attrName?: string; attrValue?: string; [key: string]: any },
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx = context || { blockEl: null as any, protyleEl: null, vars: {} };
    const rawId = normalizeListItemTarget(resolveTargetId(params, ctx), ctx);

    if (!rawId) {
        return dispatchFailure("[UpdateBlockAttribute] 缺少必要的目标块 ID (id)");
    }

    const rawAttrsMap = extractAttributeMap(params);
    if (Object.keys(rawAttrsMap).length === 0) {
        return dispatchFailure("[UpdateBlockAttribute] 缺少要更新的属性 (attrs)");
    }

    try {
        const contextTag = ((ctx as any).supertag || params?.supertag || "").replace(/^#+/, "").trim().toLowerCase();

        const finalAttrs: Record<string, string> = {};
        const affectedTags = new Set<string>();
        const missingFields: string[] = [];

        for (const [rawK, rawV] of Object.entries(rawAttrsMap)) {
            const resolution = await resolveTargetAttributeKey(rawK, rawV, contextTag) as any;
            if (resolution.missingField) {
                missingFields.push(`#${resolution.targetTag}.${resolution.missingField}`);
                continue;
            }
            if (!resolution.physicalKey) continue;
            if (resolution.physicalKey === MANAGED_ITEMS_ATTR) {
                const rawStr = rawV !== undefined && rawV !== null ? String(rawV).trim() : "";
                if (rawStr) {
                    await addManagedItems(rawId, rawStr.split(/[,，\s]+/), ctx);
                } else {
                    finalAttrs[MANAGED_ITEMS_ATTR] = "";
                }
                continue;
            }
            finalAttrs[resolution.physicalKey] = rawV !== undefined && rawV !== null ? String(rawV) : "";
            if (resolution.targetTag) {
                affectedTags.add(resolution.targetTag);
            }
        }

        if (missingFields.length > 0) {
            const { showMessage } = await import("siyuan");
            showMessage(`⚠️ 未定义字段 ${missingFields.join("、")}，请先在数据库或标签设置中创建`, 3500, "info");
        }

        if (Object.keys(finalAttrs).length === 0) {
            return dispatchSuccess(`No updatable fields applied for ${rawId}`, { id: rawId });
        }

        await withTransactionBatcher(ctx, async (batcher) => {
            batcher.addSetAttrs(rawId, finalAttrs);
        });

        // 即时 DOM 同步与通用组件渲染触发
        const liveBlockEl = resolveTargetElement(rawId, ctx);
        if (liveBlockEl) {
            for (const [cleanAttrName, rawVal] of Object.entries(finalAttrs)) {
                if (rawVal) {
                    liveBlockEl.setAttribute(cleanAttrName, rawVal);
                } else {
                    liveBlockEl.removeAttribute(cleanAttrName);
                }
            }

            try {
                const { SupertagRenderer } = await import("../../unified-attributes/renderer/SupertagRenderer");
                if (liveBlockEl.classList.contains("protyle-title") || liveBlockEl.closest(".protyle-title")) {
                    const editorEl = (liveBlockEl.closest(".protyle") || document.querySelector(".protyle")) as HTMLElement;
                    await SupertagRenderer.renderDocumentTags(rawId, editorEl);
                } else {
                    SupertagRenderer.renderSingleBlockElement(liveBlockEl);
                }
            } catch (_) {}
        }

        // 内存虚拟投影联动：若相关 Supertag 已建立虚拟投影，通知前端即时重绘
        for (const tag of affectedTags) {
            try {
                const { supertagAVProjector } = await import("../../unified-attributes/projection/supertag-av-projector");
                const boundAvId = supertagAVProjector.getBoundAVId(tag);
                if (boundAvId) {
                    supertagAVProjector.notifyFrontendToRerender(boundAvId, rawId);
                }
            } catch (_) {}
        }

        return dispatchSuccess(`Set attributes on block ${rawId}: ${Object.keys(finalAttrs).join(", ")}`, {
            value: finalAttrs,
            id: rawId
        });
    } catch (err: any) {
        console.error(`[SetBlockAttribute] 设置属性失败 (${rawId}):`, err);
        return dispatchFailure(`[SetBlockAttribute] 设置属性失败 (${rawId})`, err);
    }
}
