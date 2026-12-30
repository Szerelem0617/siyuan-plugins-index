/**
 * home-flashcards.ts
 *
 * 思源 v3.9 Flashcard V2 主页概览、悬浮复习会话引擎与旧笔记快捷制卡：
 * - 完整对接官方 V2 会话协议（startSession → getSessionQueue → getRenderModel → reviewCard / undoReview → finishSession）；
 * - 支持不离开主页的悬浮复习窗（HomeFlashcardModal），复杂卡型亦可一键移交思源原生页签。
 */

import { fetchSyncPost, openTab, showMessage, type App } from "siyuan";
import { dispatchCommand } from "../command/dispatcher/dispatcher-core";
import { notifyHomeDataChanged, notifyLeaveHomepage } from "./home-ui";
import HomeFlashcardModal from "./HomeFlashcardModal.svelte";

export interface FlashcardReviewSetItem {
    id: string;
    name: string;
    due: number;
    total: number;
}

export interface FlashcardDuePreview {
    cardId: string;
    blockId: string;
    docTitle: string;
    text: string;
}

export interface FlashcardOverview {
    totalDue: number;
    reviewedToday: number;
    totalCards: number;
    reviewSets: FlashcardReviewSetItem[];
    nextDuePreview?: FlashcardDuePreview;
}

export type FlashcardRating = "again" | "hard" | "good" | "easy";

export interface FlashcardQueueEntry {
    sessionCard: {
        cardID: string;
        status: "queued" | "shown" | "reviewed" | "skipped";
    };
    card: {
        id: string;
        sourceID: string;
        generationStatus: string;
    };
    reviewState: {
        state: string;
        stateRevisionID: string;
        due: number;
        suspended: boolean;
    };
}

export interface FlashcardRenderSpec {
    type?: string;
    fieldID?: string;
    fieldIDs?: string[];
    role?: string;
    roles?: string[];
}

export interface FlashcardSourceRef {
    id?: string;
    fieldID?: string;
    entityType: string;
    entityID: string;
    role: string;
    sort: number;
}

export interface LoadedFlashcardContent {
    cardId: string;
    sourceId: string;
    sourceType: string;
    sourceBlockId: string;
    docTitle: string;
    isBlockCard: boolean;
    unsupportedReason?: string;
    frontHtml: string;
    backHtml: string;
    hasBackSection: boolean;
    hideMark: boolean;
    hideClasses: string[];
    targetOcclusionIds: string[];
    ratingIntervals: Partial<Record<FlashcardRating, string>>;
}

export interface FlashcardReviewHistoryItem {
    cardID: string;
    eventID: string;
    queueIndex: number;
}

const UNSUPPORTED_SOURCE_TYPES = new Set(["image-occlusion", "choice", "anki"]);

function makeUUID(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function getReviewDayBounds(now: number): { reviewDayStart: number; reviewDayEnd: number } {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { reviewDayStart: start.getTime(), reviewDayEnd: end.getTime() };
}

function parseMaybeJson<T>(raw: unknown): T | undefined {
    if (raw == null) return undefined;
    if (typeof raw === "string") {
        const trimmed = raw.trim();
        if (!trimmed) return undefined;
        try {
            return JSON.parse(trimmed) as T;
        } catch {
            return undefined;
        }
    }
    if (typeof raw === "object") return raw as T;
    return undefined;
}

function escapeSql(value: string): string {
    return value.replace(/'/g, "''");
}

function getSiYuanFlashcardConfig(): {
    mark: boolean;
    list: boolean;
    superBlock: boolean;
    blockquote: boolean;
    callout: boolean;
    heading: boolean;
    newCardLimit: number;
    reviewCardLimit: number;
} {
    const cfg = (window as any)?.siyuan?.config?.flashcard || {};
    return {
        mark: cfg.mark !== false,
        list: cfg.list !== false,
        superBlock: cfg.superBlock !== false,
        blockquote: cfg.blockquote !== false,
        callout: cfg.callout !== false,
        heading: cfg.heading !== false,
        newCardLimit: typeof cfg.newCardLimit === "number" ? cfg.newCardLimit : 20,
        reviewCardLimit: typeof cfg.reviewCardLimit === "number" ? cfg.reviewCardLimit : 200
    };
}

function selectReferences(
    references: readonly FlashcardSourceRef[],
    spec?: FlashcardRenderSpec
): FlashcardSourceRef[] {
    if (!spec) return [];
    const fieldIDs = new Set(spec.fieldIDs || []);
    if (spec.fieldID) fieldIDs.add(spec.fieldID);
    const roles = new Set(spec.roles || []);
    if (spec.role) roles.add(spec.role);
    if (fieldIDs.size === 0 && roles.size === 0) return [];
    return references.filter(r => (r.fieldID && fieldIDs.has(r.fieldID)) || roles.has(r.role));
}

function extractTargetOcclusionIds(
    sourceType: string,
    variantData?: Record<string, unknown>,
    generationConfig?: Record<string, unknown>
): string[] {
    if (sourceType !== "cloze" && sourceType !== "ordered") return [];
    const ids = new Set<string>();
    if (typeof variantData?.occlusionID === "string" && variantData.occlusionID) {
        ids.add(variantData.occlusionID);
    }
    if (Array.isArray(variantData?.occlusionIDs)) {
        for (const id of variantData.occlusionIDs) {
            if (typeof id === "string" && id) ids.add(id);
        }
    }
    if (typeof variantData?.groupID === "string" && Array.isArray(generationConfig?.occlusions)) {
        for (const occ of generationConfig.occlusions as Array<{ id?: string; groupIDs?: string[] }>) {
            if (occ?.id && Array.isArray(occ.groupIDs) && occ.groupIDs.includes(variantData.groupID)) {
                ids.add(occ.id);
            }
        }
    }
    if (ids.size === 0 && Array.isArray(generationConfig?.occlusions)) {
        for (const occ of generationConfig.occlusions as Array<{ id?: string }>) {
            if (occ?.id) ids.add(occ.id);
        }
    }
    return Array.from(ids);
}

async function fetchBlockDocTitle(blockId: string): Promise<string> {
    if (!blockId) return "";
    const res = await fetchSyncPost("/api/query/sql", {
        stmt: `SELECT d.content AS title, d.hpath
               FROM blocks b
               JOIN blocks d ON d.id = b.root_id AND d.type = 'd'
               WHERE b.id = '${escapeSql(blockId)}'
               LIMIT 1`
    });
    const row = Array.isArray(res?.data) ? res.data[0] : null;
    if (!row) return "";
    const title = String(row.title || "").trim();
    if (title) return title;
    const hpath = String(row.hpath || "");
    return hpath.split("/").pop() || "";
}

async function fetchCardBriefPreview(cardId: string): Promise<FlashcardDuePreview | undefined> {
    if (!cardId) return undefined;
    const res = await fetchSyncPost("/api/flashcard/getRenderModel", {
        cardID: cardId,
        includeRatingIntervals: false
    });
    if (res?.code !== 0 || !res.data) return undefined;
    const refs: FlashcardSourceRef[] = Array.isArray(res.data.references)
        ? res.data.references.filter((r: any) => r?.entityType === "block" && r?.entityID)
        : [];
    const frontSpec = parseMaybeJson<FlashcardRenderSpec>(res.data.template?.frontSpec);
    const frontRefs = selectReferences(refs, frontSpec);
    const firstId = (frontRefs[0] || refs[0])?.entityID || "";
    if (!firstId) return undefined;

    const sqlRes = await fetchSyncPost("/api/query/sql", {
        stmt: `SELECT b.content AS blk_text, d.content AS doc_title, d.hpath
               FROM blocks b
               JOIN blocks d ON d.id = b.root_id AND d.type = 'd'
               WHERE b.id = '${escapeSql(firstId)}'
               LIMIT 1`
    });
    const row = Array.isArray(sqlRes?.data) ? sqlRes.data[0] : null;
    if (!row) return undefined;
    const text = String(row.blk_text || "").replace(/\s+/g, " ").trim();
    const docTitle = String(row.doc_title || "").trim() || String(row.hpath || "").split("/").pop() || "未命名文档";
    if (!text) return undefined;
    return {
        cardId,
        blockId: firstId,
        docTitle,
        text
    };
}

export async function fetchFlashcardOverview(): Promise<FlashcardOverview> {
    const now = Date.now();
    const { reviewDayStart } = getReviewDayBounds(now);

    const [setsRes, statsRes, dueQueryRes] = await Promise.all([
        fetchSyncPost("/api/flashcard/listEntities", {
            entityType: "reviewSet",
            options: { limit: 100, offset: 0 }
        }),
        fetchSyncPost("/api/flashcard/getStatistics", {
            now,
            from: reviewDayStart,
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

    const firstDueCardId = dueQueryRes?.code === 0 && Array.isArray(dueQueryRes?.data?.cards)
        ? String(dueQueryRes.data.cards[0]?.card?.id || "")
        : "";
    const nextDuePreview = queriedDue > 0 && reviewSets.length === 0 && firstDueCardId
        ? await fetchCardBriefPreview(firstDueCardId)
        : undefined;

    return {
        totalDue: queriedDue,
        reviewedToday,
        totalCards,
        reviewSets,
        ...(nextDuePreview ? { nextDuePreview } : {})
    };
}

/** 启动一条思源 V2 复习会话并拉取待复习队列 */
export async function startFlashcardV2Session(
    reviewSet?: { id: string; name: string }
): Promise<{ sessionID: string; queue: FlashcardQueueEntry[] } | null> {
    const now = Date.now();
    const cfg = getSiYuanFlashcardConfig();
    const sessionID = makeUUID();
    const startRes = await fetchSyncPost("/api/flashcard/startSession", {
        operationID: makeUUID(),
        sessionID,
        reviewSetID: reviewSet?.id || "",
        reviewMode: "normal",
        seed: sessionID,
        now,
        ...getReviewDayBounds(now),
        newLimit: cfg.newCardLimit,
        reviewLimit: cfg.reviewCardLimit,
        includeSuspended: false,
        includeBuried: false,
        includePaused: false
    });
    if (startRes?.code !== 0) return null;

    const queueNow = Date.now();
    const queueRes = await fetchSyncPost("/api/flashcard/getSessionQueue", {
        sessionID,
        now: queueNow,
        ...getReviewDayBounds(queueNow)
    });
    if (queueRes?.code !== 0 || !Array.isArray(queueRes?.data?.cards)) {
        void finishFlashcardV2Session(sessionID, "abandoned");
        return null;
    }

    const queue = (queueRes.data.cards as FlashcardQueueEntry[]).filter(
        item => item?.card?.generationStatus === "active" &&
            (item.sessionCard?.status === "queued" || item.sessionCard?.status === "shown")
    );
    return { sessionID, queue };
}

/** 加载单张 V2 闪卡的渲染模型、块 DOM 与 4 档下次复习间隔 */
export async function loadFlashcardV2Card(cardId: string): Promise<LoadedFlashcardContent | null> {
    const modelRes = await fetchSyncPost("/api/flashcard/getRenderModel", {
        cardID: cardId,
        includeRatingIntervals: true
    });
    if (modelRes?.code !== 0 || !modelRes.data) return null;

    const raw = modelRes.data;
    const sourceType = String(raw.source?.sourceType || "");
    const sourceId = String(raw.card?.sourceID || raw.source?.id || "");
    const builtinType = String(raw.schema?.builtinType || "");
    const variantData = parseMaybeJson<Record<string, unknown>>(raw.card?.variantData);
    const generationConfig = parseMaybeJson<Record<string, unknown>>(raw.source?.generationConfig);
    const frontSpec = parseMaybeJson<FlashcardRenderSpec>(raw.template?.frontSpec);
    const backSpec = parseMaybeJson<FlashcardRenderSpec>(raw.template?.backSpec);
    const ratingIntervals: Partial<Record<FlashcardRating, string>> =
        raw.ratingIntervals && typeof raw.ratingIntervals === "object" ? raw.ratingIntervals : {};

    const references: FlashcardSourceRef[] = (Array.isArray(raw.references) ? raw.references : [])
        .filter((r: any) => r?.entityType === "block" && r?.entityID)
        .sort((a: FlashcardSourceRef, b: FlashcardSourceRef) => (a.sort || 0) - (b.sort || 0));

    const primaryRef = references.find(r => r.id && r.id === raw.source?.primaryRefID) || references[0];
    const sourceBlockId = primaryRef?.entityID || "";
    const docTitle = await fetchBlockDocTitle(sourceBlockId);

    if (UNSUPPORTED_SOURCE_TYPES.has(sourceType) || sourceType.startsWith("plugin:")) {
        return {
            cardId,
            sourceId,
            sourceType,
            sourceBlockId,
            docTitle,
            isBlockCard: false,
            unsupportedReason: sourceType,
            frontHtml: "",
            backHtml: "",
            hasBackSection: false,
            hideMark: false,
            hideClasses: [],
            targetOcclusionIds: [],
            ratingIntervals
        };
    }

    const blockIDs = Array.from(new Set(references.map(r => r.entityID)));
    const domRes = blockIDs.length > 0
        ? await fetchSyncPost("/api/block/getBlockDOMs", { ids: blockIDs })
        : null;
    const doms: Record<string, string> = domRes?.code === 0 && domRes.data && typeof domRes.data === "object"
        ? { ...domRes.data }
        : {};

    const isBlockCard = builtinType === "block-flashcard" && variantData?.mode !== "reviewMarks";
    const cfg = getSiYuanFlashcardConfig();

    // 对齐思源 loadFlashcardV2DOMs：标题卡拉取标题下全部子块，文档卡补齐文档标题
    if (isBlockCard && references.length === 1 && sourceBlockId && Object.prototype.hasOwnProperty.call(doms, sourceBlockId)) {
        const tmp = document.createElement("template");
        tmp.innerHTML = doms[sourceBlockId] || "";
        const sourceEl = Array.from(tmp.content.querySelectorAll<HTMLElement>("[data-node-id]"))
            .find(el => el.dataset.nodeId === sourceBlockId);
        if (sourceEl && sourceEl.getAttribute("data-type") === "NodeHeading" && cfg.heading) {
            const hRes = await fetchSyncPost("/api/block/getHeadingChildrenDOM", {
                id: sourceBlockId,
                removeFoldAttr: true
            });
            if (hRes?.code === 0 && typeof hRes.data === "string") {
                doms[sourceBlockId] = hRes.data;
            }
        } else if (!sourceEl) {
            const titleRes = await fetchSyncPost("/api/block/getDocTitle", { id: sourceBlockId });
            if (titleRes?.code === 0 && titleRes.data && !titleRes.data.empty && typeof titleRes.data.blockDOM === "string") {
                const tTmp = document.createElement("template");
                tTmp.innerHTML = titleRes.data.blockDOM;
                const titleEl = tTmp.content.querySelector<HTMLElement>("[data-document-title]");
                if (titleEl) {
                    titleEl.removeAttribute("data-node-id");
                    titleEl.classList.add("h1");
                    doms[sourceBlockId] = titleEl.outerHTML + (doms[sourceBlockId] || "");
                }
            }
        }
    }

    let frontRefs = selectReferences(references, frontSpec);
    if (frontRefs.length === 0) frontRefs = references.slice(0, 1);
    let backRefs = selectReferences(references, backSpec);
    if (backRefs.length === 0) backRefs = references;

    const frontIdSet = new Set(frontRefs.map(r => r.entityID));
    const answerRefs = backRefs.filter(r => !frontIdSet.has(r.entityID));

    const wrapRefs = (list: readonly FlashcardSourceRef[], asBlockCard: boolean): string =>
        list
            .map((r) => {
                const html = doms[r.entityID];
                if (!html) return "";
                const blockAttr = asBlockCard ? ' data-flashcard-block-card="true"' : "";
                return `<div data-flashcard-reference="${r.entityID}"${blockAttr}>${html}</div>`;
            })
            .filter(Boolean)
            .join("");

    const frontHtml = wrapRefs(frontRefs, isBlockCard);
    const backHtml = wrapRefs(answerRefs, false);
    const targetOcclusionIds = extractTargetOcclusionIds(sourceType, variantData, generationConfig);

    const hideClasses: string[] = [];
    if (isBlockCard) {
        if (cfg.mark) hideClasses.push("card__block--hidemark");
        if (cfg.list) hideClasses.push("card__block--hideli");
        if (cfg.superBlock) hideClasses.push("card__block--hidesb");
        if (cfg.blockquote) hideClasses.push("card__block--hidebq");
        if (cfg.callout) hideClasses.push("card__block--hidecallout");
        if (cfg.heading) hideClasses.push("card__block--hideh");
    }

    return {
        cardId,
        sourceId,
        sourceType,
        sourceBlockId,
        docTitle,
        isBlockCard,
        frontHtml,
        backHtml,
        hasBackSection: backHtml.trim().length > 0,
        hideMark: isBlockCard && cfg.mark,
        hideClasses,
        targetOcclusionIds,
        ratingIntervals
    };
}

export async function submitFlashcardV2Review(params: {
    sessionID: string;
    reviewSetID: string;
    cardID: string;
    stateRevisionID: string;
    rating: FlashcardRating;
    durationMS: number;
}): Promise<{
    eventID: string;
    afterState?: FlashcardQueueEntry["reviewState"];
    sessionCard?: FlashcardQueueEntry["sessionCard"];
    skippedSessionCardIDs: string[];
} | null> {
    const now = Date.now();
    const bounds = getReviewDayBounds(now);
    const res = await fetchSyncPost("/api/flashcard/reviewCard", {
        operationID: makeUUID(),
        cardID: params.cardID,
        stateRevisionID: params.stateRevisionID,
        rating: params.rating,
        reviewedAt: now,
        ...bounds,
        durationMS: Math.max(0, Math.round(params.durationMS)),
        sessionID: params.sessionID,
        reviewSetID: params.reviewSetID,
        reviewMode: "normal",
        buryUntil: bounds.reviewDayEnd
    });
    if (res?.code !== 0 || !res.data?.event?.eventID) return null;
    return {
        eventID: String(res.data.event.eventID),
        afterState: res.data.afterState,
        sessionCard: res.data.sessionCard,
        skippedSessionCardIDs: Array.isArray(res.data.skippedSessionCardIDs) ? res.data.skippedSessionCardIDs : []
    };
}

export async function undoFlashcardV2Review(params: {
    reviewEventID: string;
    cardID: string;
}): Promise<{
    restoredState?: FlashcardQueueEntry["reviewState"];
    sessionCard?: FlashcardQueueEntry["sessionCard"];
    restoredSessionCardIDs: string[];
} | null> {
    const res = await fetchSyncPost("/api/flashcard/undoReview", {
        operationID: makeUUID(),
        reviewEventID: params.reviewEventID,
        cardID: params.cardID,
        undoneAt: Date.now()
    });
    if (res?.code !== 0 || !res.data) return null;
    return {
        restoredState: res.data.restoredState,
        sessionCard: res.data.sessionCard,
        restoredSessionCardIDs: Array.isArray(res.data.restoredSessionCardIDs) ? res.data.restoredSessionCardIDs : []
    };
}

export async function finishFlashcardV2Session(
    sessionID: string,
    status: "completed" | "abandoned"
): Promise<void> {
    if (!sessionID) return;
    await fetchSyncPost("/api/flashcard/finishSession", {
        operationID: makeUUID(),
        sessionID,
        status,
        endedAt: Date.now()
    });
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

// ─── 主页悬浮闪卡复习浮窗单例（不离开主页原地连刷） ───

let activeFlashcardMount: { instance: HomeFlashcardModal; host: HTMLElement } | null = null;

function allocateModalZIndex(): number {
    const sy = (window as unknown as { siyuan?: { zIndex?: number } }).siyuan;
    if (sy && typeof sy.zIndex === "number") {
        sy.zIndex = Math.max(sy.zIndex + 1, 2100);
        return sy.zIndex;
    }
    return 2100;
}

export function closeFloatingFlashcardReview(): void {
    if (!activeFlashcardMount) return;
    const current = activeFlashcardMount;
    activeFlashcardMount = null;
    try {
        current.instance.$destroy();
    } finally {
        current.host.remove();
        notifyHomeDataChanged("flashcard");
    }
}

export function openFloatingFlashcardReview(
    app: App,
    reviewSet?: { id: string; name: string }
): void {
    if (typeof document === "undefined") return;
    closeFloatingFlashcardReview();

    const host = document.createElement("div");
    document.body.appendChild(host);
    const zIndex = allocateModalZIndex();

    try {
        const instance = new HomeFlashcardModal({
            target: host,
            props: {
                app,
                reviewSet: reviewSet ?? null,
                zIndex
            }
        });
        instance.$on("close", () => closeFloatingFlashcardReview());
        activeFlashcardMount = { instance, host };
    } catch (err) {
        console.error("[Index:FlashcardModal] mount failed", err);
        host.remove();
    }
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
