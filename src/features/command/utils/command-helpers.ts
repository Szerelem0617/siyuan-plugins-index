/**
 * command-helpers.ts
 *
 * 统一抽象并标准化命令执行流水线中的通用逻辑：
 * 1. resolveTargetId: 多级优先级提取目标实体 ID (显式 params -> vars -> DOM context -> Active Editor)
 * 2. resolveTargetElement: O(1) 前端 DOM 实体节点嗅探 (上下文命中 -> 编辑器查找 -> document 查找)
 * 3. resolveContentPayload: 统一正文内容与数据类型提取
 * 4. dispatchSuccess / dispatchFailure: 标准化 DispatchResult 结构化工厂函数
 * 5. Re-export 多态实体类型决议器 (isDocEntity / resolveEntityMetadata)
 */

import type { CommandContext, DispatchResult } from "../dispatcher";
import { getBlockId } from "./context-extractor";
export { isDocEntity, resolveEntityMetadata, type EntityMetadata } from "./target-type-resolver";

/** 思源 14 位标准 Block ID 格式 (例如 20260708105754-5cvrheu) */
export const SIYUAN_ID_REGEX = /^\d{14}-[a-z0-9]{7}$/;

export function isValidSiyuanId(id: string): boolean {
    return SIYUAN_ID_REGEX.test(id);
}

/**
 * 多级提取目标 ID：
 * 优先级：
 * 1. params.id / params.targetId / params.target (若显式传入)
 * 2. context.vars.target_id / context.vars.block_id / context.vars.root_id
 * 3. context.blockEl (当前聚焦的 DOM 节点上的 data-node-id)
 * 4. activeProtyle 实例 (当前激活的编辑器根文档/块)
 */
export function resolveTargetId(
    params?: Record<string, unknown>,
    context?: CommandContext
): string {
    const rawParamId = String(
        params?.id ?? 
        params?.targetId ?? 
        (typeof params?.target === "string" && !["graph", "graphview", "inbox"].includes(params.target.toLowerCase()) ? params.target : "")
    ).trim();

    if (rawParamId && isValidSiyuanId(rawParamId)) {
        return rawParamId;
    }

    if (context) {
        const fromContext = getBlockId(context);
        if (fromContext && isValidSiyuanId(fromContext)) {
            return fromContext;
        }
    }

    // 活动 Protyle 环境探针兜底提取
    if (typeof window !== "undefined") {
        const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
        const probeId = activeProtyle?.block?.rootID || activeProtyle?.block?.id || activeProtyle?.blockId;
        if (probeId && isValidSiyuanId(String(probeId))) {
            return String(probeId);
        }
    }

    // 若传入的是任意有效非空非占位串（例如用于特殊标识或尚未校验格式），直接返回
    if (rawParamId && !rawParamId.includes("{{")) {
        return rawParamId;
    }

    return "";
}

/**
 * 解析并定位目标 DOM 元素 (O(1) 极速匹配)
 */
export function resolveTargetElement(
    targetId: string,
    context?: CommandContext
): HTMLElement | null {
    if (!targetId || typeof document === "undefined") return null;

    // 1. 上下文命中（当前触发块即为目标块，排除 document.body）
    if (context?.blockEl && context.blockEl !== document.body && context.blockEl.getAttribute("data-node-id") === targetId) {
        return context.blockEl;
    }

    // 2. 当前活动 Protyle 编辑器内检索
    const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
    if (activeProtyle?.element) {
        const found = activeProtyle.element.querySelector(`[data-node-id="${targetId}"]`) as HTMLElement | null;
        if (found) return found;

        // 若是文档根节点，匹配标题元素
        const titleEl = activeProtyle.element.querySelector(".protyle-title") as HTMLElement | null;
        if (titleEl && (titleEl.getAttribute("data-node-id") === targetId || activeProtyle.block?.rootID === targetId)) {
            return titleEl;
        }
    }

    // 3. 全局 document 检索
    return document.querySelector(`[data-node-id="${targetId}"]`) as HTMLElement | null;
}

/**
 * 统一提取内容载荷 (Markdown / HTML / Plaintext)
 */
export function resolveContentPayload(
    params?: Record<string, unknown>,
    defaultType = "markdown"
): { content: string; dataType: string } {
    const content = String(
        params?.data ?? 
        params?.content ?? 
        params?.markdown ?? 
        params?.text ?? 
        ""
    ).trim();

    const dataType = String(
        params?.dataType ?? 
        params?.insertType ?? 
        defaultType
    ).trim().toLowerCase();

    return { content, dataType };
}

/**
 * 成功调度结果工厂
 */
export function dispatchSuccess(
    detail: string,
    extra?: Record<string, unknown>
): DispatchResult {
    return {
        success: true,
        method: "custom",
        detail,
        ...extra
    };
}

/**
 * 失败调度结果工厂
 */
export function dispatchFailure(
    detail: string,
    error?: unknown
): DispatchResult {
    const errorMsg = error instanceof Error
        ? error.message
        : (error !== undefined && error !== null ? String(error) : "");
    return {
        success: false,
        method: "custom",
        detail: errorMsg ? `${detail}: ${errorMsg}` : detail
    };
}
