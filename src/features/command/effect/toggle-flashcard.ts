/**
 * effect/toggle-flashcard.ts
 *
 * 思源原生闪卡制卡 / 移出 / 标签同步命令 (index.toggleFlashcard)
 * - 自动检测思源 3.9 Flashcard V2（/api/flashcard/*）与旧版 Riff（/api/riff/*）
 * - 支持将 Supertag 字段（如 domain）自动同步为 3.9 闪卡 Tag
 */

import { post } from "../../../shared/api-client/request";
import type { CommandContext, DispatchResult } from "../dispatcher";
import { withTransactionBatcher } from "../dispatcher/tx-batcher";
import {
    resolveTargetId,
    normalizeListItemTarget,
    resolveTargetElement,
    dispatchSuccess,
    dispatchFailure
} from "../utils/command-helpers";

/** 思源内置默认旧版闪卡卡包固定 ID */
const SIYUAN_BUILTIN_DECK_ID = "20230218211946-2kw8jgx";

function makeOpId(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    return `op_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

async function isFlashcardV2Active(): Promise<boolean> {
    try {
        const res = await post("/api/flashcard/getMigrationStatus", {});
        const state = res?.state ?? res?.data?.state;
        return Boolean(state && state !== "Legacy");
    } catch {
        return false;
    }
}

async function syncFlashcardV2Tags(blockId: string, rawTags: string, knownSourceId?: string): Promise<number> {
    const tagNames = rawTags
        .split(/[,，;\n]+/)
        .map(s => s.trim())
        .filter(Boolean);
    if (tagNames.length === 0) return 0;

    let sourceId = knownSourceId || "";
    if (!sourceId) {
        const qRes = await post("/api/flashcard/queryCards", {
            query: {
                version: 1,
                root: { operator: "predicate", field: "blockID", comparator: "equal", value: blockId }
            },
            options: {
                now: Date.now(),
                includeInactive: true,
                includeSuspended: true,
                includeBuried: true,
                includePaused: true,
                includeConflicts: true,
                limit: 1
            }
        });
        const cards = qRes?.cards || qRes?.data?.cards || [];
        sourceId = cards[0]?.sourceID || "";
    }
    if (!sourceId) return 0;

    // 1. 拉取已有闪卡 Tag，缺失则自动创建
    const listRes = await post("/api/flashcard/listEntities", {
        entityType: "tag",
        options: { limit: 1000, offset: 0 }
    });
    const entities = listRes?.entities || listRes?.data?.entities || [];
    const byName = new Map<string, string>();
    for (const ent of entities) {
        const payload = ent?.payload;
        if (payload?.id && payload?.name) {
            byName.set(String(payload.name).trim().toLowerCase(), String(payload.id));
        }
    }

    const tagIDs: string[] = [];
    for (const name of tagNames) {
        let tagId = byName.get(name.toLowerCase());
        if (!tagId) {
            const opId = makeOpId();
            const saveRes = await post("/api/flashcard/saveTag", {
                operationID: opId,
                tagID: opId,
                parentID: "",
                name,
                updatedAt: Date.now()
            });
            tagId = saveRes?.payload?.id || saveRes?.data?.payload?.id || opId;
            byName.set(name.toLowerCase(), tagId);
        }
        tagIDs.push(tagId);
    }

    if (tagIDs.length > 0) {
        await post("/api/flashcard/setTagAssignments", {
            operationID: makeOpId(),
            changedAt: Date.now(),
            targetType: "source",
            targetIDs: [sourceId],
            tagIDs
        });
    }
    return tagIDs.length;
}

async function resolveDeckId(deckParam: string): Promise<string> {
    const trimmed = deckParam.trim();
    if (!trimmed) return SIYUAN_BUILTIN_DECK_ID;
    const decksRes = await post("/api/riff/getRiffDecks", {});
    const decks: { id: string; name: string }[] = Array.isArray(decksRes) ? decksRes : (decksRes?.data || []);
    const matched = decks.find(d => d.id === trimmed || d.name.toLowerCase() === trimmed.toLowerCase());
    return matched ? matched.id : SIYUAN_BUILTIN_DECK_ID;
}

export async function triggerToggleFlashcard(
    resolvedParams: Record<string, unknown>,
    context: CommandContext
): Promise<DispatchResult> {
    const targetId = normalizeListItemTarget(resolveTargetId(resolvedParams, context), context);
    if (!targetId) {
        return dispatchFailure("[ToggleFlashcard] 缺少有效的目标块/页面 ID");
    }

    const actionRaw = String(resolvedParams?.action || "toggle").trim().toLowerCase();
    const deckParam = String(resolvedParams?.deck || "").trim();
    const tagsParam = String(resolvedParams?.tags || "").trim();

    try {
        const useV2 = await isFlashcardV2Active();

        // ── 思源 3.9 Flashcard V2 路径 ───────────────────────────────────────
        if (useV2) {
            const markedRes = await post("/api/flashcard/getSourceBlockIDs", { blockIDs: [targetId] });
            const markedIds: string[] = markedRes?.blockIDs || markedRes?.data?.blockIDs || (Array.isArray(markedRes) ? markedRes : []);
            const isCurrentlyCard = markedIds.includes(targetId);

            if (actionRaw === "sync_tags") {
                if (!isCurrentlyCard || !tagsParam) {
                    return dispatchSuccess(`Skipped tag sync for ${targetId}`, { id: targetId });
                }
                const count = await syncFlashcardV2Tags(targetId, tagsParam);
                return dispatchSuccess(`Synced ${count} flashcard tags for ${targetId}`, { id: targetId });
            }

            const effectiveAction: "add" | "remove" =
                actionRaw === "remove" ? "remove"
                : actionRaw === "add" ? "add"
                : (isCurrentlyCard ? "remove" : "add");

            if (effectiveAction === "add" && isCurrentlyCard) {
                if (tagsParam) await syncFlashcardV2Tags(targetId, tagsParam);
                return dispatchSuccess(`Block ${targetId} is already a flashcard`, { id: targetId, value: true });
            }
            if (effectiveAction === "remove" && !isCurrentlyCard) {
                return dispatchSuccess(`Block ${targetId} is not a flashcard`, { id: targetId, value: false });
            }

            const quickRes = await post("/api/flashcard/createQuickSources", {
                operationID: makeOpId(),
                blockIDs: [targetId],
                createdAt: Date.now(),
                toggle: effectiveAction === "remove"
            });

            const domEl = resolveTargetElement(targetId) || context?.blockEl;
            if (domEl && domEl.getAttribute?.("data-node-id") === targetId) {
                if (effectiveAction === "add") {
                    domEl.setAttribute("data-flashcard-source", "true");
                } else {
                    domEl.removeAttribute("data-flashcard-source");
                }
            }

            if (effectiveAction === "add" && tagsParam) {
                const sourceId = quickRes?.sourceIDs?.[0] || quickRes?.data?.sourceIDs?.[0] || "";
                await syncFlashcardV2Tags(targetId, tagsParam, sourceId);
            }

            return dispatchSuccess(
                effectiveAction === "add" ? `Added flashcard (V2): ${targetId}` : `Removed flashcard (V2): ${targetId}`,
                { id: targetId, value: effectiveAction === "add" }
            );
        }

        // ── 旧版 Riff V1 路径 ────────────────────────────────────────────────
        if (actionRaw === "sync_tags") {
            return dispatchSuccess("Legacy Riff does not support V2 flashcard tags", { id: targetId });
        }

        const attrsRes = await post("/api/attr/getBlockAttrs", { id: targetId });
        const attrs = attrsRes?.data || attrsRes || {};
        const currentRiffDecks = String(attrs["custom-riff-decks"] || "").trim();
        const isCurrentlyCard = currentRiffDecks.length > 0;

        const effectiveAction: "add" | "remove" =
            actionRaw === "remove" ? "remove"
            : actionRaw === "add" ? "add"
            : (isCurrentlyCard ? "remove" : "add");

        const deckId = await resolveDeckId(deckParam);

        if (effectiveAction === "add") {
            await post("/api/riff/addRiffCards", { deckID: deckId, blockIDs: [targetId] });
            const domEl = resolveTargetElement(targetId) || context?.blockEl;
            if (domEl && domEl.getAttribute?.("data-node-id") === targetId) {
                domEl.setAttribute("custom-riff-decks", deckId);
            }
            return dispatchSuccess(`Added flashcard ${targetId}`, { id: targetId, value: true });
        } else {
            await post("/api/riff/removeRiffCards", { deckID: deckId, blockIDs: [targetId] });
            await withTransactionBatcher(context, async (batcher) => {
                batcher.setBlockAttrs(targetId, { "custom-riff-decks": "" });
            });
            const domEl = resolveTargetElement(targetId) || context?.blockEl;
            if (domEl && domEl.getAttribute?.("data-node-id") === targetId) {
                domEl.removeAttribute("custom-riff-decks");
            }
            return dispatchSuccess(`Removed flashcard ${targetId}`, { id: targetId, value: false });
        }
    } catch (e: any) {
        console.error("💥 [ToggleFlashcard] 执行失败:", e);
        return dispatchFailure(`[ToggleFlashcard] 操作失败: ${e?.message || e}`, e);
    }
}
