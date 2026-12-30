<script lang="ts">
    import { onMount } from "svelte";
    import { showMessage, type App } from "siyuan";
    import { openJumpBlock } from "../home-actions";
    import { glanceDoc, handleGlanceClick } from "../home-glance";
    import { ht, isZhLocale } from "../home-ui";
    import {
        fetchTodayDailyQuestionRecord,
        getDailyQuestionForDate,
        getTodayDateStamp,
        submitDailyQuestionAnswer,
        type DailyQuestionRecord
    } from "../home-knowledge";

    export let app: App;

    const todayKey = getTodayDateStamp();
    let offset = 0;
    let draft = "";
    let saving = false;
    let loading = true;
    let todayRecord: DailyQuestionRecord | null = null;
    let writingAnother = false;

    $: currentQuestion = getDailyQuestionForDate(todayKey, offset);
    $: questionText = isZhLocale() ? currentQuestion.zh : currentQuestion.en;
    $: dateLabel = (() => {
        const d = new Date();
        return isZhLocale()
            ? `${d.getMonth() + 1}月${d.getDate()}日`
            : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    })();
    $: showAnsweredView = Boolean(todayRecord && !writingAnother);

    function nextQuestion(): void {
        offset += 1;
        if (todayRecord) writingAnother = true;
    }

    async function submit(): Promise<void> {
        const clean = draft.trim();
        if (!clean || saving) return;
        saving = true;
        try {
            const saved = await submitDailyQuestionAnswer(questionText, clean);
            if (!saved) {
                showMessage(ht("写入今日日记失败，请确认已打开至少一个笔记本", "Failed to save to today's daily note"), 2800, "error");
                return;
            }
            todayRecord = saved;
            draft = "";
            writingAnother = false;
            showMessage(ht("已写入今日日记", "Saved to today's daily note"), 1800);
        } finally {
            saving = false;
        }
    }

    function handleKeyDown(ev: KeyboardEvent): void {
        if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
            ev.preventDefault();
            void submit();
        }
    }

    function openSavedBlock(ev: MouseEvent): void {
        if (!todayRecord) return;
        const targetId = todayRecord.blockId || todayRecord.docId;
        handleGlanceClick(
            ev,
            () => glanceDoc(app, targetId, ht("今日日记", "Daily Note")),
            () => openJumpBlock(app, { id: targetId }),
            "daily-question"
        );
    }

    export async function refresh(): Promise<void> {
        loading = true;
        try {
            todayRecord = await fetchTodayDailyQuestionRecord();
        } finally {
            loading = false;
        }
    }

    onMount(() => {
        void refresh();
    });
</script>

<div class="dq-wrap">
    <div class="dq-toolbar">
        <div class="dq-meta">
            <span class="dq-date">{dateLabel}</span>
            {#if todayRecord}
                <span class="dq-done-badge">✓ {ht("今日已记录", "Answered")}</span>
            {:else}
                <span class="dq-sub">{ht("回车直写今日日记", "Enter to save to daily note")}</span>
            {/if}
        </div>

        <div class="dq-actions">
            {#if showAnsweredView}
                <button
                    type="button"
                    class="dq-btn"
                    on:click={() => { offset += 1; writingAnother = true; }}
                >
                    + {ht("再答一题", "Answer another")}
                </button>
            {:else}
                {#if todayRecord}
                    <button
                        type="button"
                        class="dq-btn"
                        on:click={() => { writingAnother = false; }}
                    >
                        {ht("看今日记录", "View today")}
                    </button>
                {/if}
                <button
                    type="button"
                    class="dq-btn"
                    on:click={nextQuestion}
                    title={ht("换一道启发问题", "Shuffle question")}
                >
                    ↻ {ht("换一题", "Next")}
                </button>
            {/if}
        </div>
    </div>

    <div class="dq-stage">
        {#if loading}
            <div class="dq-loading">{ht("正在准备今日问题…", "Loading prompt…")}</div>
        {:else if showAnsweredView && todayRecord}
            <div class="dq-answered-card">
                <div class="dq-prompt is-compact">{todayRecord.question}</div>
                <div class="dq-answer-row">
                    <p class="dq-answer-text">{todayRecord.answer}</p>
                    <button
                        type="button"
                        class="dq-jump-btn"
                        on:click={openSavedBlock}
                        title={ht("打开今日日记定位原块（⌥+点击悬浮预览）", "Open in today's daily note")}
                    >
                        {ht("日记 ↗", "Note ↗")}
                    </button>
                </div>
            </div>
        {:else}
            <div class="dq-compose">
                <div class="dq-prompt">{questionText}</div>
                <div class="dq-input-row">
                    <input
                        type="text"
                        class="dq-input"
                        bind:value={draft}
                        disabled={saving}
                        placeholder={ht("写下此刻真实的一句话，回车写入今日日记…", "Write an honest thought, press Enter to save…")}
                        on:keydown={handleKeyDown}
                    />
                    <button
                        type="button"
                        class="dq-submit-btn"
                        disabled={saving || !draft.trim()}
                        on:click={() => void submit()}
                    >
                        {saving ? "…" : ht("写入日记", "Save")}
                    </button>
                </div>
            </div>
        {/if}
    </div>
</div>

<style>
    .dq-wrap {
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 0;
    }

    .dq-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        height: 28px;
        min-width: 0;
    }

    .dq-meta {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
    }

    .dq-date {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 700;
        color: var(--home-text-hero);
        white-space: nowrap;
    }

    .dq-sub {
        font-size: 11px;
        color: var(--home-text-sub);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .dq-done-badge {
        padding: 1px 7px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 700;
        background: rgba(5, 150, 105, 0.14);
        color: var(--index-status-success);
        white-space: nowrap;
    }

    .dq-actions {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        flex-shrink: 0;
    }

    .dq-btn {
        height: 23px;
        padding: 0 8px;
        border-radius: 6px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
        transition: border-color 0.14s ease, color 0.14s ease, background 0.14s ease;
    }

    .dq-btn:hover {
        border-color: var(--deck-accent, var(--home-season-lake));
        color: var(--home-text-hero);
        background: var(--home-glass-strong);
    }

    .dq-stage {
        height: 113px;
        display: flex;
        flex-direction: column;
        min-width: 0;
    }

    .dq-loading {
        flex: 1;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }

    .dq-compose,
    .dq-answered-card {
        flex: 1;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 10px;
        padding: 11px 13px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        box-sizing: border-box;
        min-height: 0;
    }

    .dq-prompt {
        padding-left: 10px;
        border-left: 3px solid var(--deck-accent, var(--home-season-lake));
        font-size: 13.5px;
        font-weight: 700;
        line-height: 1.45;
        color: var(--home-text-hero);
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
    }

    .dq-prompt.is-compact {
        font-size: 12px;
        font-weight: 600;
        color: var(--home-text-sub);
        -webkit-line-clamp: 1;
    }

    .dq-input-row {
        display: flex;
        align-items: center;
        gap: 7px;
    }

    .dq-input {
        flex: 1;
        min-width: 0;
        height: 32px;
        padding: 0 11px;
        border-radius: 8px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-hero);
        font-size: 12px;
        outline: none;
        box-sizing: border-box;
        transition: border-color 0.14s ease, background 0.14s ease;
    }

    .dq-input:focus {
        border-color: var(--deck-accent, var(--home-season-lake));
        background: var(--home-search-focus-bg, var(--home-glass-strong));
    }

    .dq-submit-btn {
        height: 32px;
        padding: 0 12px;
        border-radius: 8px;
        border: 1px solid var(--deck-accent, var(--home-season-lake));
        background: var(--deck-accent, var(--home-season-lake));
        color: #fff;
        font-size: 11.5px;
        font-weight: 700;
        cursor: pointer;
        flex-shrink: 0;
        transition: filter 0.14s ease, opacity 0.14s ease;
    }

    .dq-submit-btn:hover:not(:disabled) {
        filter: brightness(1.07);
    }

    .dq-submit-btn:disabled {
        opacity: 0.42;
        cursor: default;
    }

    .dq-answer-row {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: 10px;
        min-height: 0;
        flex: 1;
    }

    .dq-answer-text {
        flex: 1;
        margin: 0;
        font-size: 12.5px;
        line-height: 1.5;
        color: var(--home-text-hero);
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        word-break: break-word;
    }

    .dq-jump-btn {
        height: 24px;
        padding: 0 9px;
        border-radius: 6px;
        border: 1px solid var(--deck-border-tint, var(--home-glass-border-strong));
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--home-text-hero));
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
        flex-shrink: 0;
    }

    .dq-jump-btn:hover {
        border-color: var(--deck-accent, var(--home-season-lake));
    }
</style>
