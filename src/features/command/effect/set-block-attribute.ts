/**
 * effect/set-block-attribute.ts
 *
 * 统一设置/更新块属性 (Upsert 模式：无则自动挂载创建，有则更新覆写)
 * 支持单次设置多个属性键值对 (支持多行 key: value 形式、JSON 格式或对象格式)。
 * 智能适配 Supertag 命名空间：
 * 1. 在 Supertag 上下文触发时，默认自动打上前缀；
 * 2. 支持使用 {{supertag}} 或 {{tag}} 进行模板插值；
 * 3. 支持使用 global. 前缀 (如 global.status) 显式逃逸打全局跨标签共享属性；
 * 4. 自动同步虚拟投影并触发前端即时无感重绘。
 */

import { post } from "../../../shared/api-client/request";
import { getPhysicalAttrKey } from "../../unified-attributes/core/supertag-schema";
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
 * 4-Stage 属性键解析流水线 (Resolution Pipeline)
 */
export async function resolveTargetAttributeKey(
    rawKey: string,
    rawValue: any,
    contextTag?: string
): Promise<{ physicalKey: string; isNative: boolean; isScoped: boolean; targetTag?: string }> {
    const trimmed = rawKey.trim();

    // ── Stage 0: 物理原键直通 (杜绝二次套娃) ──
    if (trimmed.startsWith("custom-tag--") || trimmed.startsWith("custom-b32-")) {
        const { parsePhysicalAttrKey } = await import("../../unified-attributes/core/supertag-schema");
        const parsed = parsePhysicalAttrKey(trimmed);
        return { physicalKey: trimmed, isNative: false, isScoped: Boolean(parsed?.tag), targetTag: parsed?.tag };
    }
    if (trimmed.startsWith("custom-")) {
        return { physicalKey: trimmed, isNative: false, isScoped: false };
    }

    // ── Stage 1: 原生内置特权字段 ──
    const NATIVE_FIELDS = new Set(["bookmark", "name", "alias", "memo"]);
    if (NATIVE_FIELDS.has(trimmed.toLowerCase())) {
        return { physicalKey: trimmed.toLowerCase(), isNative: true, isScoped: false };
    }

    // ── Stage 2: 显式全局逃逸 (global.prop 或 global-prop) ──
    if (/^global[.-]/i.test(trimmed)) {
        const bareProp = trimmed.replace(/^global[.-]/i, "").trim();
        const physicalKey = getPhysicalAttrKey("", bareProp);
        return { physicalKey, isNative: false, isScoped: false };
    }

async function findExistingSupertagFieldKey(tag: string, prop: string): Promise<string | null> {
    const cleanTag = tag.replace(/^#+/, "").trim().toLowerCase();
    const cleanProp = prop.trim().toLowerCase();
    if (!cleanTag || !cleanProp) return null;

    const { getSupertagSchema } = await import("../../unified-attributes/core/supertag-schema");
    const schema = await getSupertagSchema(cleanTag);
    const matched = schema.find(
        f => f.slug.trim().toLowerCase() === cleanProp || f.label.trim().toLowerCase() === cleanProp
    );
    if (!matched) return null;
    return getPhysicalAttrKey(cleanTag, matched.slug);
}

    // ── Stage 3: 显式跨标签指定 (如 project.deadline) ──
    const dotIndex = trimmed.indexOf(".");
    if (dotIndex > 0) {
        const explicitTag = trimmed.slice(0, dotIndex).replace(/^#+/, "").trim().toLowerCase();
        const explicitProp = trimmed.slice(dotIndex + 1).trim();
        if (explicitTag && explicitProp && explicitTag !== "global") {
            const physicalKey = await findExistingSupertagFieldKey(explicitTag, explicitProp);
            if (!physicalKey) {
                return { physicalKey: "", isNative: false, isScoped: true, targetTag: explicitTag, missingField: explicitProp };
            }
            return { physicalKey, isNative: false, isScoped: true, targetTag: explicitTag };
        }
    }

    // ── Stage 4: 缺省裸字段多态决议（仅更新已定义字段，不自动创建） ──
    const cleanContextTag = (contextTag || "").replace(/^#+/, "").trim().toLowerCase();
    if (cleanContextTag) {
        const physicalKey = await findExistingSupertagFieldKey(cleanContextTag, trimmed);
        if (!physicalKey) {
            return { physicalKey: "", isNative: false, isScoped: true, targetTag: cleanContextTag, missingField: trimmed };
        }
        return { physicalKey, isNative: false, isScoped: true, targetTag: cleanContextTag };
    }

    const physicalKey = getPhysicalAttrKey("", trimmed);
    return { physicalKey, isNative: false, isScoped: false };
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
