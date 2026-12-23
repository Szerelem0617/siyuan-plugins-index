/**
 * moc-and-list.ts
 *
 * 将目录插件原有核心能力（插入目录/大纲、文档构建器、列表建库、数据库层级聚焦）
 * 封装为标准 IndexOS L2 内置命令执行器（默认 tier: "library"，按需导入后可用）。
 */

import type { CommandContext, DispatchResult } from "../command-dispatcher";
import { resolveTargetId, dispatchSuccess, dispatchFailure } from "../utils/command-helpers";
import { insertAction, type MocCommandOptions } from "../../insert-moc/index/action";
import { insertOutlineAction } from "../../insert-moc/outline/action";

function buildMocCommandOptions(
    resolvedParams: Record<string, any>,
    ctx: CommandContext
): MocCommandOptions {
    const docId = resolveTargetId(resolvedParams, ctx) || ctx.docId || undefined;
    const anchorBlockId = ctx.blockEl?.getAttribute?.("data-node-id") || ctx.blockId || undefined;
    const position = resolvedParams?.position && resolvedParams.position !== "inherit"
        ? resolvedParams.position
        : undefined;
    const title = typeof resolvedParams?.title === "string" ? resolvedParams.title.trim() : "";
    const rawWithDb = resolvedParams?.withDatabase;
    const withDatabase = rawWithDb === true || rawWithDb === "true" || rawWithDb === 1;
    return { docId, anchorBlockId, position, title, ...(withDatabase ? { withDatabase: true } : {}) };
}

export async function triggerInsertIndex(
    resolvedParams: Record<string, any>,
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx = context || { blockEl: null as any, protyleEl: null, vars: {} };
    const opts = buildMocCommandOptions(resolvedParams, ctx);
    try {
        await insertAction(undefined, opts);
        return dispatchSuccess("Inserted/updated index", opts.docId ? { id: opts.docId } : undefined);
    } catch (err) {
        return dispatchFailure("[InsertIndex] 插入目录失败", err);
    }
}

export async function triggerInsertOutline(
    resolvedParams: Record<string, any>,
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx = context || { blockEl: null as any, protyleEl: null, vars: {} };
    const opts = buildMocCommandOptions(resolvedParams, ctx);
    try {
        await insertOutlineAction(undefined, opts);
        return dispatchSuccess("Inserted/updated outline", opts.docId ? { id: opts.docId } : undefined);
    } catch (err) {
        return dispatchFailure("[InsertOutline] 插入大纲失败", err);
    }
}
