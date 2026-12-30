<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount, tick } from "svelte";
    import { showMessage, type App } from "siyuan";
    import {
        finishFlashcardV2Session,
        loadFlashcardV2Card,
        openNativeFlashcardReview,
        startFlashcardV2Session,
        submitFlashcardV2Review,
        undoFlashcardV2Review,
        type FlashcardQueueEntry,
        type FlashcardRating,
        type FlashcardReviewHistoryItem,
        type LoadedFlashcardContent
    } from "./home-flashcards";
    import { openJumpBlock } from "./home-actions";
    import { getLiveHomeThemeStyle, ht, notifyHomeDataChanged } from "./home-ui";

    export let app: App;
    export let reviewSet: { id: string; name: string } | null = null;
    export let zIndex = 2100;

    const dispatch = createEventDispatcher<{ close: void }>();
    const themeStyle = getLiveHomeThemeStyle();

    const RATINGS: ReadonlyArray<{ key: FlashcardRating; hotkey: string; icon: string; zh: string; en: string; tone: string }> = [
        { key: "again", hotkey: "1", icon: "🙈", zh: "重来", en: "Again", tone: "again" },
        { key: "hard", hotkey: "2", icon: "😬", zh: "困难", en: "Hard", tone: "hard" },
        { key: "good", hotkey: "3", icon: "😊", zh: "良好", en: "Good", tone: "good" },
        { key: "easy", hotkey: "4", icon: "🌈", zh: "简单", en: "Easy", tone: "easy" }
    ];

    let sessionID = "";
    let sessionFinished = false;
    let queue: FlashcardQueueEntry[] = [];
    let currentIdx = -1;
    let history: FlashcardReviewHistoryItem[] = [];
    let reviewedCount = 0;

    let loadingSession = true;
    let loadingCard = false;
    let submitting = false;
    let errorMsg = "";
    let currentCard: LoadedFlashcardContent | null = null;
    let answerRevealed = false;
    let cardShownAt = 0;
    let loadSeq = 0;

    let frontHostEl: HTMLDivElement | null = null;
    let backHostEl: HTMLDivElement | null = null;

    $: remainingCount = queue.filter(
        q => q.sessionCard.status === "queued" || q.sessionCard.status === "shown"
    ).length;
    $: totalActive = reviewedCount + remainingCount;
    $: progressPct = totalActive > 0 ? Math.min(100, Math.round((reviewedCount / totalActive) * 100)) : 100;
    $: isAllDone = !loadingSession && !errorMsg && currentIdx === -1 && remainingCount === 0;

    function sanitizeSiYuanDom(rawHtml: string): string {
        if (!rawHtml) return "";
        const purifier = (window as any)?.DOMPurify;
        if (purifier && typeof purifier.sanitize === "function") {
            return purifier.sanitize(rawHtml, { ADD_ATTR: ["data-node-id", "data-type", "data-subtype", "data-content", "data-flashcard-reference", "data-flashcard-block-card", "data-flashcard-occlusion-id", "custom-riff-decks", "fold", "style"] });
        }
        return rawHtml;
    }

    function prepareRenderedContainer(container: HTMLElement, card: LoadedFlashcardContent, isFront: boolean): void {
        container.querySelectorAll('[contenteditable]:not([contenteditable="false"])').forEach((el) => {
            el.setAttribute("contenteditable", "false");
        });
        container.querySelectorAll(".protyle-attr").forEach(el => el.remove());

        if (isFront && card.isBlockCard) {
            container.querySelectorAll<HTMLElement>('[data-flashcard-reference]').forEach((refEl) => {
                const li = refEl.querySelector<HTMLElement>(':scope > .li[data-type="NodeListItem"][fold="1"]');
                if (li && li.getAttribute("data-node-id") === refEl.getAttribute("data-flashcard-reference")) {
                    li.removeAttribute("fold");
                }
            });
        }

        if (isFront && card.targetOcclusionIds.length > 0) {
            const targetSet = new Set(card.targetOcclusionIds);
            container.querySelectorAll<HTMLElement>("[data-flashcard-occlusion-id]").forEach((el) => {
                const oid = el.getAttribute("data-flashcard-occlusion-id") || "";
                if (targetSet.has(oid)) {
                    el.classList.add("fc-occ-hidden");
                }
            });
        }
    }

    function detectNeedsReveal(card: LoadedFlashcardContent, frontEl: HTMLElement | null): boolean {
        if (card.unsupportedReason) return false;
        if (card.hasBackSection) return true;
        if (card.targetOcclusionIds.length > 0) return true;
        if (!card.isBlockCard || !frontEl) return false;
        const hideSelectors: Record<string, string> = {
            "card__block--hidemark": 'span[data-type~="mark"]',
            "card__block--hideli": ".list .li > .list, .li > .list",
            "card__block--hidesb": "[data-flashcard-block-card] > .sb > div:nth-of-type(n+2)",
            "card__block--hidebq": "[data-flashcard-block-card] > .bq > [data-node-id] ~ [data-node-id]",
            "card__block--hidecallout": "[data-flashcard-block-card] > .callout > .callout-content > [data-node-id]",
            "card__block--hideh": '[data-flashcard-block-card] > div[data-type="NodeHeading"] ~ div'
        };
        return card.hideClasses.some((cls) => {
            const sel = hideSelectors[cls];
            return Boolean(sel && frontEl.querySelector(sel));
        });
    }

    function findNextQueuedIndex(startFrom = 0): number {
        for (let i = startFrom; i < queue.length; i++) {
            const st = queue[i].sessionCard.status;
            if (st === "queued" || st === "shown") return i;
        }
        for (let i = 0; i < startFrom; i++) {
            const st = queue[i].sessionCard.status;
            if (st === "queued" || st === "shown") return i;
        }
        return -1;
    }

    async function showCardAt(idx: number): Promise<void> {
        const seq = ++loadSeq;
        currentIdx = idx;
        if (idx < 0 || idx >= queue.length) {
            currentCard = null;
            loadingCard = false;
            if (sessionID && !sessionFinished) {
                sessionFinished = true;
                void finishFlashcardV2Session(sessionID, "completed");
            }
            return;
        }

        loadingCard = true;
        answerRevealed = false;
        const entry = queue[idx];
        const loaded = await loadFlashcardV2Card(entry.card.id);
        if (seq !== loadSeq) return;

        currentCard = loaded;
        loadingCard = false;
        cardShownAt = performance.now();

        if (!loaded) {
            errorMsg = ht("加载当前闪卡失败，请尝试在思源原生页签中打开", "Failed to load this flashcard");
            return;
        }

        await tick();
        if (seq !== loadSeq) return;

        if (frontHostEl) {
            frontHostEl.innerHTML = sanitizeSiYuanDom(loaded.frontHtml);
            prepareRenderedContainer(frontHostEl, loaded, true);
        }
        if (backHostEl) {
            backHostEl.innerHTML = sanitizeSiYuanDom(loaded.backHtml);
            prepareRenderedContainer(backHostEl, loaded, false);
        }

        const needsReveal = detectNeedsReveal(loaded, frontHostEl);
        answerRevealed = !needsReveal;
    }

    function revealAnswer(): void {
        if (!currentCard || answerRevealed) return;
        answerRevealed = true;
        frontHostEl?.querySelectorAll(".fc-occ-hidden").forEach((el) => {
            el.classList.remove("fc-occ-hidden");
            el.classList.add("fc-occ-revealed");
        });
    }

    async function submitRating(rating: FlashcardRating): Promise<void> {
        if (submitting || loadingCard || !currentCard || currentIdx < 0 || !sessionID) return;
        const entry = queue[currentIdx];
        submitting = true;
        try {
            const res = await submitFlashcardV2Review({
                sessionID,
                reviewSetID: reviewSet?.id || "",
                cardID: entry.card.id,
                stateRevisionID: entry.reviewState.stateRevisionID,
                rating,
                durationMS: performance.now() - cardShownAt
            });
            if (!res) {
                showMessage(ht("提交评分失败，请稍后重试", "Failed to submit flashcard rating"), 2400, "error");
                return;
            }
            entry.sessionCard = res.sessionCard || { ...entry.sessionCard, status: "reviewed" };
            if (res.afterState) entry.reviewState = res.afterState;
            for (const skippedId of res.skippedSessionCardIDs) {
                const target = queue.find(q => q.card.id === skippedId);
                if (target) target.sessionCard.status = "skipped";
            }
            history = [...history, { cardID: entry.card.id, eventID: res.eventID, queueIndex: currentIdx }];
            reviewedCount += 1;
            queue = queue;
            notifyHomeDataChanged("flashcard");

            const nextIdx = findNextQueuedIndex(currentIdx + 1);
            await showCardAt(nextIdx);
        } finally {
            submitting = false;
        }
    }

    async function undoLast(): Promise<void> {
        if (submitting || history.length === 0) return;
        const last = history[history.length - 1];
        submitting = true;
        try {
            const res = await undoFlashcardV2Review({
                reviewEventID: last.eventID,
                cardID: last.cardID
            });
            if (!res) {
                showMessage(ht("撤销评分失败", "Undo failed"), 2200, "error");
                return;
            }
            history = history.slice(0, -1);
            reviewedCount = Math.max(0, reviewedCount - 1);
            const target = queue[last.queueIndex];
            if (target) {
                target.sessionCard = res.sessionCard || { ...target.sessionCard, status: "queued" };
                if (res.restoredState) target.reviewState = res.restoredState;
            }
            for (const restoredId of res.restoredSessionCardIDs) {
                const item = queue.find(q => q.card.id === restoredId);
                if (item) item.sessionCard.status = "queued";
            }
            queue = queue;
            sessionFinished = false;
            notifyHomeDataChanged("flashcard");
            await showCardAt(last.queueIndex);
        } finally {
            submitting = false;
        }
    }

    function openSourceBlock(): void {
        if (!currentCard?.sourceBlockId) return;
        const bid = currentCard.sourceBlockId;
        close();
        openJumpBlock(app, { id: bid });
    }

    function handoffToNativeTab(): void {
        const rs = reviewSet ?? undefined;
        close();
        openNativeFlashcardReview(app, rs);
    }

    function finalizeSessionIfNeeded(): void {
        if (sessionID && !sessionFinished) {
            sessionFinished = true;
            const status = remainingCount === 0 ? "completed" : "abandoned";
            void finishFlashcardV2Session(sessionID, status);
        }
    }

    function close(): void {
        finalizeSessionIfNeeded();
        dispatch("close");
    }

    function handleKeydown(ev: KeyboardEvent): void {
        if (ev.isComposing || ev.defaultPrevented) return;
        if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            close();
            return;
        }
        if (loadingSession || loadingCard || submitting) return;

        if ((ev.key === "z" || ev.key === "Z") && (ev.metaKey || ev.ctrlKey || (!ev.altKey && !ev.shiftKey))) {
            if (history.length > 0) {
                ev.preventDefault();
                void undoLast();
            }
            return;
        }
        if (!currentCard || currentCard.unsupportedReason) return;

        if (!answerRevealed) {
            if (ev.key === " " || ev.key === "Enter") {
                ev.preventDefault();
                revealAnswer();
            }
            return;
        }

        if (ev.key === "1") { ev.preventDefault(); void submitRating("again"); }
        else if (ev.key === "2") { ev.preventDefault(); void submitRating("hard"); }
        else if (ev.key === "3" || ev.key === " " || ev.key === "Enter") { ev.preventDefault(); void submitRating("good"); }
        else if (ev.key === "4") { ev.preventDefault(); void submitRating("easy"); }
    }

    onMount(() => {
        window.addEventListener("keydown", handleKeydown, true);
        void (async () => {
            loadingSession = true;
            errorMsg = "";
            try {
                const started = await startFlashcardV2Session(reviewSet ?? undefined);
                if (!started) {
                    errorMsg = ht("启动闪卡复习会话失败，可改用思源原生页签打开", "Failed to start flashcard session");
                    return;
                }
                sessionID = started.sessionID;
                queue = started.queue;
                const firstIdx = findNextQueuedIndex(0);
                loadingSession = false;
                await showCardAt(firstIdx);
            } finally {
                loadingSession = false;
            }
        })();
    });

    onDestroy(() => {
        window.removeEventListener("keydown", handleKeydown, true);
        finalizeSessionIfNeeded();
    });
</script>

<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
<div
    class="index-home-modal-backdrop fc-backdrop"
    data-index-home-theme={themeStyle}
    style={`z-index:${zIndex};`}
    on:click|self={close}
>
    <div class="fc-shell" role="dialog" aria-modal="true" aria-label={reviewSet ? reviewSet.name : ht("闪卡复习", "Flashcard Review")}>
        <header class="fc-bar">
            <div class="fc-bar-left">
                <span class="fc-glyph" aria-hidden="true">🃏</span>
                <span class="fc-title">{reviewSet ? reviewSet.name : ht("闪卡复习", "Flashcard Review")}</span>
                {#if totalActive > 0}
                    <span class="fc-counter">{reviewedCount} / {totalActive}</span>
                {/if}
                {#if currentCard?.docTitle}
                    <span class="fc-doc-crumb" title={currentCard.docTitle}>· {currentCard.docTitle}</span>
                {/if}
            </div>

            <div class="fc-bar-right">
                {#if currentCard?.sourceBlockId}
                    <button
                        type="button"
                        class="fc-bar-btn"
                        on:click={openSourceBlock}
                        title={ht("跳转到该闪卡原文档块", "Open source block")}
                    >
                        📄 {ht("定位原文", "Source")}
                    </button>
                {/if}
                <button
                    type="button"
                    class="fc-bar-btn"
                    on:click={handoffToNativeTab}
                    title={ht("切换到思源完整闪卡复习页签", "Open full native SiYuan flashcard tab")}
                >
                    ↗ {ht("原生页签", "Native Tab")}
                </button>
                <button
                    type="button"
                    class="fc-close-btn"
                    on:click={close}
                    title={ht("关闭并返回主页 (Esc)", "Close (Esc)")}
                    aria-label={ht("关闭", "Close")}
                >
                    ×
                </button>
            </div>
        </header>

        <div class="fc-progress-track" aria-hidden="true">
            <span class="fc-progress-fill" style={`width:${progressPct}%;`}></span>
        </div>

        <main class="fc-stage">
            {#if loadingSession}
                <div class="fc-center-state">
                    <span>{ht("正在准备复习队列…", "Preparing flashcard queue…")}</span>
                </div>
            {:else if errorMsg}
                <div class="fc-center-state">
                    <span>{errorMsg}</span>
                    <button type="button" class="fc-primary-cta" on:click={handoffToNativeTab}>
                        ↗ {ht("在思源原生页签中复习", "Open Native Tab")}
                    </button>
                </div>
            {:else if isAllDone}
                <div class="fc-center-state is-done">
                    <span class="fc-done-emoji" aria-hidden="true">🎉</span>
                    <strong>{ht("本轮闪卡已全部复习完成！", "All due flashcards reviewed!")}</strong>
                    <span class="fc-done-sub">
                        {reviewedCount > 0
                            ? ht(`本次共完成 ${reviewedCount} 张闪卡复习，保持得很好`, `Reviewed ${reviewedCount} cards this session`)
                            : ht("当前没有到期需要复习的闪卡", "No due cards right now")}
                    </span>
                    <button type="button" class="fc-primary-cta" on:click={close}>
                        {ht("返回主页", "Back to Homepage")}
                    </button>
                </div>
            {:else if loadingCard}
                <div class="fc-center-state">
                    <span>{ht("正在加载卡片…", "Loading card…")}</span>
                </div>
            {:else if currentCard?.unsupportedReason}
                <div class="fc-center-state">
                    <strong>{ht("该卡片属于高级交互卡型", "Advanced Interactive Card")}</strong>
                    <span class="fc-done-sub">
                        {ht(`当前卡型（${currentCard.unsupportedReason}）建议使用思源原生复习页签获得完整体验`, `Card type "${currentCard.unsupportedReason}" works best in the native flashcard tab`)}
                    </span>
                    <button type="button" class="fc-primary-cta" on:click={handoffToNativeTab}>
                        ↗ {ht("在思源原生页签中复习", "Open Native Tab")}
                    </button>
                </div>
            {:else if currentCard}
                <div class="fc-card-surface">
                    <div
                        class={`card__block protyle-wysiwyg fc-front ${!answerRevealed ? currentCard.hideClasses.join(" ") : ""}`}
                        bind:this={frontHostEl}
                    ></div>

                    {#if currentCard.hasBackSection}
                        <div class="fc-answer-divider" class:is-hidden={!answerRevealed}>
                            <span>{ht("答案", "Answer")}</span>
                        </div>
                        <div
                            class="card__block protyle-wysiwyg fc-back"
                            class:is-hidden={!answerRevealed}
                            bind:this={backHostEl}
                        ></div>
                    {/if}
                </div>
            {/if}
        </main>

        {#if !loadingSession && !errorMsg && !isAllDone && currentCard && !currentCard.unsupportedReason}
            <footer class="fc-footer">
                <button
                    type="button"
                    class="fc-undo-btn"
                    disabled={history.length === 0 || submitting}
                    on:click={() => void undoLast()}
                    title={ht("撤销上一张评分 (Z)", "Undo last rating (Z)")}
                >
                    ↶ {ht("撤销", "Undo")}
                </button>

                {#if !answerRevealed}
                    <button
                        type="button"
                        class="fc-reveal-btn"
                        disabled={loadingCard}
                        on:click={revealAnswer}
                    >
                        <span>{ht("显示答案", "Show Answer")}</span>
                        <kbd class="fc-kbd">Space</kbd>
                    </button>
                {:else}
                    <div class="fc-ratings">
                        {#each RATINGS as r (r.key)}
                            <button
                                type="button"
                                class={`fc-rate-btn tone-${r.tone}`}
                                disabled={submitting}
                                on:click={() => void submitRating(r.key)}
                            >
                                <span class="fc-rate-top">
                                    <span>{r.icon} {ht(r.zh, r.en)}</span>
                                    <kbd class="fc-kbd sm">{r.hotkey}</kbd>
                                </span>
                                {#if currentCard.ratingIntervals[r.key]}
                                    <span class="fc-rate-iv">{currentCard.ratingIntervals[r.key]}</span>
                                {/if}
                            </button>
                        {/each}
                    </div>
                {/if}
            </footer>
        {/if}
    </div>
</div>

<style>
    .fc-backdrop {
        position: fixed;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
        background: rgba(9, 20, 36, 0.42);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        animation: fcFadeIn 150ms ease;
    }

    @keyframes fcFadeIn {
        from { opacity: 0; }
        to { opacity: 1; }
    }

    .fc-shell {
        width: min(740px, 94vw);
        height: min(600px, 80vh);
        display: flex;
        flex-direction: column;
        border-radius: 16px;
        border: 1px solid var(--home-glass-border-strong);
        background: var(--home-dropdown-bg, var(--b3-theme-background));
        box-shadow:
            0 24px 64px -12px rgba(8, 22, 42, 0.38),
            inset 0 1px 0 rgba(255, 255, 255, 0.72);
        overflow: hidden;
        color: var(--home-text-hero);
    }

    :global(html[data-theme-mode="dark"]) .fc-shell,
    :global(.theme-dark) .fc-shell {
        box-shadow:
            0 28px 72px -12px rgba(0, 0, 0, 0.68),
            inset 0 1px 0 rgba(224, 242, 254, 0.14);
    }

    .fc-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        height: 46px;
        padding: 0 14px 0 16px;
        border-bottom: 1px solid var(--home-glass-divider);
        background: var(--home-glass-soft);
        flex-shrink: 0;
    }

    .fc-bar-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
    }

    .fc-glyph {
        font-size: 15px;
        flex-shrink: 0;
    }

    .fc-title {
        font-size: 13.5px;
        font-weight: 700;
        color: var(--home-text-hero);
        white-space: nowrap;
        flex-shrink: 0;
    }

    .fc-counter {
        padding: 2px 8px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--home-season-lake, #2563EB) 15%, var(--home-glass-strong));
        color: var(--home-season-lake, #2563EB);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 700;
        flex-shrink: 0;
    }

    .fc-doc-crumb {
        font-size: 11.5px;
        color: var(--home-text-sub);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        min-width: 0;
    }

    .fc-bar-right {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
    }

    .fc-bar-btn {
        height: 27px;
        padding: 0 9px;
        border-radius: 7px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--home-text-hero);
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
        transition: border-color 0.14s ease, background 0.14s ease;
    }

    .fc-bar-btn:hover {
        border-color: var(--home-season-lake, #2563EB);
        background: var(--home-glass-hover);
    }

    .fc-close-btn {
        width: 28px;
        height: 28px;
        padding: 0;
        border: none;
        border-radius: 7px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 19px;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
    }

    .fc-close-btn:hover {
        background: var(--home-glass-hover);
        color: var(--home-text-hero);
    }

    .fc-progress-track {
        height: 2.5px;
        background: var(--home-glass-divider);
        flex-shrink: 0;
    }

    .fc-progress-fill {
        display: block;
        height: 100%;
        background: var(--home-season-lake, #2563EB);
        transition: width 0.28s ease;
    }

    .fc-stage {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        padding: 20px 26px;
        display: flex;
        flex-direction: column;
    }

    .fc-center-state {
        flex: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 12px;
        text-align: center;
        color: var(--home-text-sub);
        font-size: 13px;
    }

    .fc-center-state strong {
        font-size: 16px;
        color: var(--home-text-hero);
    }

    .fc-done-emoji {
        font-size: 32px;
    }

    .fc-done-sub {
        font-size: 12.5px;
        color: var(--home-text-sub);
        max-width: 420px;
        line-height: 1.5;
    }

    .fc-primary-cta {
        height: 34px;
        padding: 0 16px;
        border-radius: 9px;
        border: none;
        background: var(--home-season-lake, #2563EB);
        color: #FFFFFF;
        font-size: 12.5px;
        font-weight: 700;
        cursor: pointer;
    }

    .fc-card-surface {
        display: flex;
        flex-direction: column;
        gap: 14px;
        min-width: 0;
    }

    .fc-front,
    .fc-back {
        padding: 0 !important;
        background: transparent !important;
        min-height: 0 !important;
        font-size: 15px;
        line-height: 1.72;
    }

    .fc-answer-divider {
        display: flex;
        align-items: center;
        gap: 10px;
        font-size: 11px;
        font-weight: 700;
        color: var(--home-text-sub);
        letter-spacing: 0.04em;
    }

    .fc-answer-divider::before,
    .fc-answer-divider::after {
        content: "";
        flex: 1;
        height: 1px;
        background: var(--home-glass-divider);
    }

    .is-hidden {
        display: none !important;
    }

    .fc-front :global(.fc-occ-hidden) {
        color: transparent !important;
        background: color-mix(in srgb, var(--home-season-lake, #2563EB) 22%, var(--home-glass-soft)) !important;
        border-radius: 4px;
        padding: 0 6px;
        user-select: none;
    }

    .fc-front :global(.fc-occ-revealed) {
        background: color-mix(in srgb, var(--home-season-lake, #2563EB) 16%, transparent);
        border-bottom: 1.5px solid var(--home-season-lake, #2563EB);
        border-radius: 3px;
        padding: 0 2px;
    }

    .fc-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 12px 18px;
        border-top: 1px solid var(--home-glass-divider);
        background: var(--home-glass-soft);
        flex-shrink: 0;
    }

    .fc-undo-btn {
        height: 36px;
        padding: 0 11px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--home-text-sub);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        flex-shrink: 0;
        transition: border-color 0.14s ease, color 0.14s ease;
    }

    .fc-undo-btn:hover:not(:disabled) {
        border-color: var(--home-season-lake, #2563EB);
        color: var(--home-text-hero);
    }

    .fc-undo-btn:disabled {
        opacity: 0.38;
        cursor: default;
    }

    .fc-reveal-btn {
        flex: 1;
        height: 40px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        border-radius: 10px;
        border: 1px solid var(--home-season-lake, #2563EB);
        background: var(--home-season-lake, #2563EB);
        color: #FFFFFF;
        font-size: 13.5px;
        font-weight: 700;
        cursor: pointer;
        transition: filter 0.14s ease, transform 0.12s ease;
    }

    .fc-reveal-btn:hover:not(:disabled) {
        filter: brightness(1.06);
        transform: translateY(-1px);
    }

    .fc-ratings {
        flex: 1;
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 8px;
    }

    .fc-rate-btn {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 2px;
        min-height: 44px;
        padding: 5px 8px;
        border-radius: 10px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--home-text-hero);
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease, transform 0.12s ease;
    }

    .fc-rate-btn:hover:not(:disabled) {
        transform: translateY(-1px);
    }

    .fc-rate-btn:disabled {
        opacity: 0.52;
        cursor: wait;
    }

    .fc-rate-btn.tone-again:hover:not(:disabled) {
        border-color: #EF4444;
        background: rgba(239, 68, 68, 0.12);
    }

    .fc-rate-btn.tone-hard:hover:not(:disabled) {
        border-color: #F59E0B;
        background: rgba(245, 158, 11, 0.13);
    }

    .fc-rate-btn.tone-good {
        border-color: color-mix(in srgb, var(--home-season-lake, #2563EB) 52%, var(--home-glass-border));
        background: color-mix(in srgb, var(--home-season-lake, #2563EB) 10%, var(--home-glass-strong));
    }

    .fc-rate-btn.tone-good:hover:not(:disabled) {
        border-color: var(--home-season-lake, #2563EB);
        background: color-mix(in srgb, var(--home-season-lake, #2563EB) 18%, var(--home-glass-strong));
    }

    .fc-rate-btn.tone-easy:hover:not(:disabled) {
        border-color: #10B981;
        background: rgba(16, 185, 129, 0.13);
    }

    .fc-rate-top {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 12px;
        font-weight: 700;
        white-space: nowrap;
    }

    .fc-rate-iv {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        color: var(--home-text-sub);
        white-space: nowrap;
    }

    .fc-kbd {
        padding: 1px 5px;
        border-radius: 4px;
        background: rgba(255, 255, 255, 0.22);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        font-weight: 700;
    }

    .fc-kbd.sm {
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        border: 1px solid var(--home-glass-divider);
        font-size: 9.5px;
    }
</style>
