/**
 * moc-and-list.ts
 *
 * 将目录插件原有核心能力（插入目录/大纲、文档构建器、列表建库、数据库层级聚焦）
 * 封装为标准 IndexOS L2 内置命令执行器（默认 tier: "library"，按需导入后可用）。
 */

import type { CommandContext, DispatchResult } from "../command-dispatcher";
import { resolveTargetId, resolveTargetElement, dispatchSuccess, dispatchFailure } from "../utils/command-helpers";
import { insertAction, type MocCommandOptions } from "../../insert-moc/index/action";
import { insertOutlineAction } from "../../insert-moc/outline/action";
import { ListProcessor } from "../../builder/builder";
import { createDatabaseWithBlocks } from "../../av/list/create-db";
import { focusDatabaseView } from "../../av/list/focus-db";
import { getOutermostList } from "../../../shared/utils/dom-utils";

function resolveOutermostListId(targetId: string, ctx: CommandContext): string {
    const el = resolveTargetElement(targetId, ctx) || ctx.blockEl;
    if (el && el !== document.body) {
        const listEl = el.getAttribute("data-type") === "NodeList"
            ? getOutermostList(el)
            : getOutermostList(el.closest('[data-type="NodeList"]') as HTMLElement);
        const listId = listEl?.getAttribute("data-node-id");
        if (listId) return listId;
    }
    return targetId;
}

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
    return { docId, anchorBlockId, position, title };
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

export async function triggerBuildDocs(
    resolvedParams: Record<string, any>,
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx = context || { blockEl: null as any, protyleEl: null, vars: {} };
    const rawId = resolveTargetId(resolvedParams, ctx);
    if (!rawId) return dispatchFailure("[BuildDocs] 缺失目标列表块 ID");

    const listId = resolveOutermostListId(rawId, ctx);
    const mode = resolvedParams?.mode === "PUSH_TO_BOTTOM" ? "PUSH_TO_BOTTOM" : "PUSH_TO_DOC";

    try {
        const processor = new ListProcessor();
        await processor.processRecursive(listId, "NodeList", mode);
        if (processor.ibp.errors.length > 0) {
            return dispatchFailure(`[BuildDocs] 部分构建失败 (${processor.ibp.errors.length} 项)`);
        }
        return dispatchSuccess(`Built docs from list (${listId}, ${mode})`, { id: listId });
    } catch (err) {
        return dispatchFailure("[BuildDocs] 文档构建失败", err);
    }
}

export async function triggerCreateListDatabase(
    resolvedParams: Record<string, any>,
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx = context || { blockEl: null as any, protyleEl: null, vars: {} };
    const rawId = resolveTargetId(resolvedParams, ctx);
    if (!rawId) return dispatchFailure("[CreateListDatabase] 缺失目标列表块 ID");

    const listId = resolveOutermostListId(rawId, ctx);
    try {
        await createDatabaseWithBlocks([listId]);
        return dispatchSuccess(`Created database from list (${listId})`, { id: listId });
    } catch (err) {
        return dispatchFailure("[CreateListDatabase] 列表创建数据库失败", err);
    }
}

export async function triggerFocusDatabaseView(
    resolvedParams: Record<string, any>,
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx = context || { blockEl: null as any, protyleEl: null, vars: {} };
    const targetId = resolveTargetId(resolvedParams, ctx);
    if (!targetId) return dispatchFailure("[FocusDatabaseView] 缺失目标块 ID");

    const mode = resolvedParams?.mode === "siblings" || resolvedParams?.mode === "descendants"
        ? resolvedParams.mode
        : "level";
    const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;

    try {
        await focusDatabaseView(targetId, activeProtyle, mode);
        return dispatchSuccess(`Focused database view (${targetId}, ${mode})`, { id: targetId });
    } catch (err) {
        return dispatchFailure("[FocusDatabaseView] 聚焦数据库视图失败", err);
    }
}
