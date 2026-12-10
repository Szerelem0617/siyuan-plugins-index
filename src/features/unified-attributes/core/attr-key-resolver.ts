/**
 * attr-key-resolver.ts
 *
 * IndexOS 统一属性键解析与读写网关：
 * 统一规范用户在命令入参、展示组件、条件断言与脚本变量中的属性写法：
 * - 原生内置：bookmark / name / alias / memo
 * - 物理原键：custom-*
 * - 显式标签：<tag>.<field>
 * - 裸字段名：<field>（有标签上下文时优先匹配该标签 Schema，否则为 custom-<field>）
 */

import {
    getPhysicalAttrKey,
    getSupertagSchema,
    parsePhysicalAttrKey
} from "./supertag-schema";

export interface AttrKeyResolveOptions {
    contextTag?: string;
    candidateTags?: string[];
    requireSchema?: boolean;
}

export interface AttrKeyResolveResult {
    physicalKey: string;
    isNative: boolean;
    isScoped: boolean;
    targetTag?: string;
    missingField?: string;
}

const NATIVE_FIELDS = new Set(["bookmark", "name", "alias", "memo"]);

function normalizeTag(raw?: string): string {
    return (raw || "").replace(/^#+/, "").trim().toLowerCase().split(/[\.\/]/)[0];
}

async function findSchemaFieldSlug(tag: string, prop: string): Promise<string | null> {
    const cleanTag = normalizeTag(tag);
    const cleanProp = prop.trim().toLowerCase();
    if (!cleanTag || !cleanProp) return null;

    const schema = await getSupertagSchema(cleanTag);
    const matched = schema.find(
        f => f.slug.trim().toLowerCase() === cleanProp || f.label.trim().toLowerCase() === cleanProp
    );
    return matched ? matched.slug : null;
}

/**
 * 统一异步解析用户输入属性名为物理键
 */
export async function resolveAttrKey(
    rawKey: string,
    options: AttrKeyResolveOptions = {}
): Promise<AttrKeyResolveResult> {
    const trimmed = (rawKey || "").trim();
    if (!trimmed) {
        return { physicalKey: "", isNative: false, isScoped: false };
    }

    // Stage 0: 物理原键直通
    if (trimmed.startsWith("custom-")) {
        const parsed = parsePhysicalAttrKey(trimmed);
        return {
            physicalKey: trimmed,
            isNative: false,
            isScoped: Boolean(parsed?.tag),
            targetTag: parsed?.tag || undefined
        };
    }

    // Stage 1: 原生内置字段
    const lower = trimmed.toLowerCase();
    if (NATIVE_FIELDS.has(lower)) {
        return { physicalKey: lower, isNative: true, isScoped: false };
    }

    // Stage 2: 显式标签属性 (tag.field)
    const dotIndex = trimmed.indexOf(".");
    if (dotIndex > 0) {
        const explicitTag = normalizeTag(trimmed.slice(0, dotIndex));
        const explicitProp = trimmed.slice(dotIndex + 1).trim();
        if (explicitTag && explicitProp) {
            const matchedSlug = await findSchemaFieldSlug(explicitTag, explicitProp);
            if (options.requireSchema && !matchedSlug) {
                return { physicalKey: "", isNative: false, isScoped: true, targetTag: explicitTag, missingField: explicitProp };
            }
            return {
                physicalKey: getPhysicalAttrKey(explicitTag, matchedSlug || explicitProp),
                isNative: false,
                isScoped: true,
                targetTag: explicitTag
            };
        }
    }

    // Stage 3: 裸字段名 (按 contextTag / candidateTags 查找)
    const tagList = Array.from(new Set(
        [options.contextTag, ...(options.candidateTags || [])].map(normalizeTag).filter(Boolean)
    ));
    for (const tag of tagList) {
        const matchedSlug = await findSchemaFieldSlug(tag, trimmed);
        if (matchedSlug) {
            return {
                physicalKey: getPhysicalAttrKey(tag, matchedSlug),
                isNative: false,
                isScoped: true,
                targetTag: tag
            };
        }
    }

    const primaryContextTag = normalizeTag(options.contextTag);
    if (options.requireSchema && primaryContextTag) {
        return {
            physicalKey: "",
            isNative: false,
            isScoped: true,
            targetTag: primaryContextTag,
            missingField: trimmed
        };
    }

    return {
        physicalKey: getPhysicalAttrKey("", trimmed),
        isNative: false,
        isScoped: false
    };
}

/**
 * 同步从块属性映射中按统一规范读取属性值（供条件表达式求值使用）
 */
export function resolveAttrValueFromMap(
    attrs: Record<string, any>,
    rawKey: string,
    contextTags: string[] = []
): string {
    if (!attrs || !rawKey) return "";
    const cleanKey = rawKey.trim();
    if (!cleanKey) return "";

    if (attrs[cleanKey] !== undefined) return String(attrs[cleanKey]);

    const lower = cleanKey.toLowerCase();
    if (NATIVE_FIELDS.has(lower)) {
        return attrs[lower] !== undefined ? String(attrs[lower]) : "";
    }

    const dotIndex = cleanKey.indexOf(".");
    if (dotIndex > 0 && !cleanKey.startsWith("custom-")) {
        const explicitTag = normalizeTag(cleanKey.slice(0, dotIndex));
        const explicitProp = cleanKey.slice(dotIndex + 1).trim();
        if (explicitTag && explicitProp) {
            const pKey = getPhysicalAttrKey(explicitTag, explicitProp);
            if (attrs[pKey] !== undefined) return String(attrs[pKey]);
        }
    }

    const cleanTags = contextTags.map(normalizeTag).filter(Boolean);
    for (const tag of cleanTags) {
        const pKey = getPhysicalAttrKey(tag, cleanKey);
        if (attrs[pKey] !== undefined) return String(attrs[pKey]);
    }

    const globalKey = getPhysicalAttrKey("", cleanKey);
    if (attrs[globalKey] !== undefined) return String(attrs[globalKey]);

    const strippedLower = cleanKey.replace(/^custom-/, "").toLowerCase();
    for (const [k, v] of Object.entries(attrs)) {
        if (!k.startsWith("custom-") || k === "custom-supertags" || k === "custom-index-badgeitems") continue;
        const parsed = parsePhysicalAttrKey(k);
        if (parsed.originalName.toLowerCase() === strippedLower) {
            return String(v ?? "");
        }
    }

    return "";
}

/**
 * 将块属性映射按统一规范展开写入执行器变量池（支持 {{var.status}}、{{var.task.status}}、{{var.global.note}}）
 */
export function expandAttrsToVars(
    attrs: Record<string, any>,
    pipelineVars: Record<string, any>,
    contextTags: string[] = []
): void {
    if (!attrs || typeof attrs !== "object") return;
    const cleanContextSet = new Set(contextTags.map(normalizeTag).filter(Boolean));

    for (const [k, v] of Object.entries(attrs)) {
        pipelineVars[k] = v;
        if (!k.startsWith("custom-") || k === "custom-supertags" || k === "custom-index-badgeitems") {
            continue;
        }
        const parsed = parsePhysicalAttrKey(k);
        if (parsed.tag) {
            pipelineVars[`${parsed.tag}.${parsed.originalName}`] = v;
            if (cleanContextSet.has(parsed.tag) && pipelineVars[parsed.originalName] === undefined) {
                pipelineVars[parsed.originalName] = v;
            }
        } else if (parsed.originalName && pipelineVars[parsed.originalName] === undefined) {
            pipelineVars[parsed.originalName] = v;
        }
    }
}
