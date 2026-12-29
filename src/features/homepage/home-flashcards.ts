/**
 * home-flashcards.ts
 *
 * 思源 v3.9 Flashcard V2 主页只读概览、一键唤起原生复习流与旧笔记快捷制卡。
 */

import { fetchSyncPost, openTab, showMessage, type App } from "siyuan";
import { dispatchCommand } from "../command/dispatcher/dispatcher-core";
import { notifyLeaveHomepage } from "./home-ui";

export interface FlashcardReviewSetItem {
    id: string;
    name: string;
    due: number;
    total: number;
}

export interface FlashcardOverview {
    totalDue: number;
    reviewedToday: number;
    totalCards: number;
    reviewSets: FlashcardReviewSetItem[];
}

function getStartOfTodayMs(): number {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
}

export async function fetchFlashcardOverview(): Promise<FlashcardOverview> {
    const now = Date.now();
    const from = getStartOfTodayMs();

    const [setsRes, statsRes, dueQueryRes] = await Promise.all([
        fetchSyncPost("/api/flashcard/listEntities", {
            entityType: "reviewSet",
            options: { limit: 100, offset: 0 }
        }),
        fetchSyncPost("/api/flashcard/getStatistics", {
            now,
            from,
            to: now,
            activeOnly: true
        }),
        fetchSyncPost("/api/flashcard/queryCards", {
            query: {
                version: 1,
                root: { operator: "predicate", field: "due", comparator: "lessOrEqual", value: now }
            },
            options: { now, limit: 1 }
        })
    ]);

    const rawEntities: any[] = setsRes?.code === 0 && Array.isArray(setsRes?.data?.entities)
        ? setsRes.data.entities
        : [];
    const parsedSets = rawEntities
        .map(ent => ent?.payload)
        .filter((p: any) => p && typeof p.id === "string" && p.id && !p.deletedAt);

    let summaries: Record<string, { cards?: number; due?: number }> = {};
    if (parsedSets.length > 0) {
        const sumRes = await fetchSyncPost("/api/flashcard/summarizeReviewSets", {
            now,
            reviewSetIDs: parsedSets.map((p: any) => p.id)
        });
        if (sumRes?.code === 0 && sumRes?.data?.summaries) {
            summaries = sumRes.data.summaries;
        }
    }

    const reviewSets: FlashcardReviewSetItem[] = parsedSets
        .map((p: any) => {
            const sum = summaries[p.id];
            return {
                id: String(p.id),
                name: String(p.name || "未命名复习集"),
                due: Number(sum?.due) || 0,
                total: Number(sum?.cards) || 0
            };
        })
        .sort((a, b) => b.due - a.due || b.total - a.total || a.name.localeCompare(b.name));

    const statsData = statsRes?.code === 0 ? statsRes.data : null;
    const reviewedToday = Number(statsData?.history?.reviews) || 0;
    const totalCards = Number(statsData?.overview?.currentCards) || 0;
    const queriedDue = dueQueryRes?.code === 0 && typeof dueQueryRes?.data?.total === "number"
        ? dueQueryRes.data.total
        : (Number(statsData?.overdue) || 0);

    return {
        totalDue: queriedDue,
        reviewedToday,
        totalCards,
        reviewSets
    };
}

/** 唤起思源原生闪卡复习页签（自动收起主页舞台） */
export function openNativeFlashcardReview(app: App, reviewSet?: { id: string; name: string }): void {
    notifyLeaveHomepage();
    void openTab({
        app,
        card: {
            type: "all",
            ...(reviewSet ? { reviewSetIDs: [reviewSet.id], title: reviewSet.name } : {})
        }
    });
}

/** 一键将偶遇旧文档加入思源闪卡队列 */
export async function quickAddDocToFlashcard(docId: string, docTitle: string): Promise<boolean> {
    if (!docId) return false;
    const res = await dispatchCommand("index.toggleFlashcard", { id: docId, action: "add" }, { executionMode: "foreground" });
    if (res.success) {
        showMessage(`🃏 已将「${docTitle}」加入闪卡队列`, 2000);
        return true;
    }
    showMessage(`制卡失败：${res.detail || "未知错误"}`, 2800, "error");
    return false;
}
