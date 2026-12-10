/**
 * effect/toggle-flashcard.ts
 *
 * 思源原生闪卡（Riff）制卡 / 移出命令 (index.toggleFlashcard)
 * 支持块与页面根文档的多态制卡，自动匹配卡包并同步 DOM 属性。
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

/** 思源内置默认闪卡卡包固定 ID（/api/riff/getRiffDecks 会刻意过滤此内置卡包） */
const SIYUAN_BUILTIN_DECK_ID = "20230218211946-2kw8jgx";

interface RiffDeck {
    id: string;
    name: string;
    size?: number;
}

async function resolveDeckId(deckParam: string): Promise<string> {
    const trimmed = deckParam.trim();
    if (!trimmed) {
        return SIYUAN_BUILTIN_DECK_ID;
    }

    const decksRes = await post("/api/riff/getRiffDecks", {});
    const decks: RiffDeck[] = Array.isArray(decksRes) ? decksRes : (decksRes?.data || []);
    const matched = decks.find(
        d => d.id === trimmed || d.name.toLowerCase() === trimmed.toLowerCase()
    );
    if (matched) return matched.id;

    return SIYUAN_BUILTIN_DECK_ID;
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

    console.log("[ToggleFlashcard] Invoked:", { targetId, actionRaw, deckParam, resolvedParams });

    try {
        const attrsRes = await post("/api/attr/getBlockAttrs", { id: targetId });
        const attrs = attrsRes?.data || attrsRes || {};
        const currentRiffDecks = String(attrs["custom-riff-decks"] || "").trim();
        const isCurrentlyCard = currentRiffDecks.length > 0;

        let effectiveAction: "add" | "remove" = "add";
        if (actionRaw === "remove") {
            effectiveAction = "remove";
        } else if (actionRaw === "toggle") {
            effectiveAction = isCurrentlyCard ? "remove" : "add";
        }

        console.log("[ToggleFlashcard] State resolved:", { targetId, currentRiffDecks, isCurrentlyCard, effectiveAction });

        if (effectiveAction === "add") {
            const deckId = await resolveDeckId(deckParam);
            console.log("[ToggleFlashcard] Resolved deckId:", deckId);
            if (!deckId) {
                return dispatchFailure("[ToggleFlashcard] 未找到可用的思源闪卡卡包，请先在思源中创建卡包");
            }

            await withTransactionBatcher(context, async (batcher) => {
                batcher.addOperation({
                    action: "addFlashcards",
                    deckID: deckId,
                    blockIDs: [targetId]
                }, targetId);
            });

            const targetEl = resolveTargetElement(targetId, context);
            if (targetEl) {
                const nextDecks = currentRiffDecks
                    ? (currentRiffDecks.includes(deckId) ? currentRiffDecks : `${currentRiffDecks},${deckId}`)
                    : deckId;
                targetEl.setAttribute("custom-riff-decks", nextDecks);
            }

            return dispatchSuccess(`已将 ${targetId} 加入闪卡卡包 (${deckId})`, {
                deckId,
                isCard: "true"
            });
        } else {
            const deckId = deckParam ? await resolveDeckId(deckParam) : "";
            await withTransactionBatcher(context, async (batcher) => {
                batcher.addOperation({
                    action: "removeFlashcards",
                    deckID: deckId,
                    blockIDs: [targetId]
                }, targetId);
            });

            const targetEl = resolveTargetElement(targetId, context);
            if (targetEl && !deckId) {
                targetEl.removeAttribute("custom-riff-decks");
            }

            return dispatchSuccess(`已将 ${targetId} 移出闪卡`, {
                deckId: deckId || "all",
                isCard: "false"
            });
        }
    } catch (err: any) {
        console.error(`[ToggleFlashcard] 制卡操作失败 (${targetId}):`, err);
        return dispatchFailure(`[ToggleFlashcard] 制卡操作失败 (${targetId})`, err);
    }
}
