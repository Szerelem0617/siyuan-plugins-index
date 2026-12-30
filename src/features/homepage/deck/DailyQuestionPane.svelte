<script lang="ts">
    import { onMount } from "svelte";
    import { showMessage, type App } from "siyuan";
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
    $: showAnsweredView = Boolean(todayRecord && !writingAnother);

    export function nextQuestion(): void {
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

<div class="dq-stage">
    {#if loading}
        <div class="dq-loading">{ht("正在准备问题…", "Loading prompt…")}</div>
    {:else if showAnsweredView && todayRecord}
        <div class="dq-answered-body">
            <div class="dq-prompt is-compact">{todayRecord.question}</div>
            <p class="dq-answer-text">{todayRecord.answer}</p>
            <div class="dq-answered-foot">
                <span class="dq-done-badge">✓ {ht("已记入今日日记", "Saved")}</span>
                <div class="dq-actions">
                    <button type="button" class="ix-chip-btn" on:click={() => { offset += 1; writingAnother = true; }}>
                        + {ht("再答一题", "Another")}
                    </button>
                </div>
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
                    placeholder={ht("写下一句话，回车存入今日日记…", "Write a thought, Enter saves to daily note…")}
                    on:keydown={handleKeyDown}
                />
                {#if todayRecord}
                    <button
                        type="button"
                        class="ix-chip-btn"
                        on:click={() => { writingAnother = false; }}
                        title={ht("查看今日已记", "View saved")}
                    >
                        {ht("已记", "Saved")}
                    </button>
                {/if}
                <button
                    type="button"
                    class="dq-submit-btn"
                    class:is-ready={Boolean(draft.trim())}
                    disabled={saving || !draft.trim()}
                    on:click={() => void submit()}
                    title={ht("回车写入今日日记", "Save to daily note (Enter)")}
                    aria-label={ht("写入今日日记", "Save to daily note")}
                >
                    {saving ? "…" : "↵"}
                </button>
            </div>
        </div>
    {/if}
</div>

<style>
    .dq-stage {
        height: 151px;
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
    .dq-answered-body {
        flex: 1;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 2px 2px;
        box-sizing: border-box;
        min-height: 0;
    }

    .dq-prompt {
        padding-left: 11px;
        border-left: 3px solid var(--deck-accent, var(--home-season-lake));
        font-size: 14.5px;
        font-weight: 700;
        line-height: 1.5;
        color: var(--home-text-hero);
        display: -webkit-box;
        -webkit-line-clamp: 3;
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
        gap: 6px;
    }

    .dq-input {
        flex: 1;
        min-width: 0;
        height: 34px;
        padding: 0 12px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--home-text-hero);
        font-size: 12.5px;
        outline: none;
        box-sizing: border-box;
        transition: border-color 0.14s ease, box-shadow 0.14s ease;
    }

    .dq-input:focus {
        border-color: var(--deck-accent, var(--home-season-lake));
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--deck-accent, var(--home-season-lake)) 18%, transparent);
    }

    .dq-submit-btn {
        width: 34px;
        height: 34px;
        padding: 0;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
        flex-shrink: 0;
        transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
    }

    .dq-submit-btn.is-ready {
        border-color: var(--deck-accent, var(--home-season-lake));
        background: var(--deck-accent, var(--home-season-lake));
        color: #fff;
    }

    .dq-submit-btn:disabled {
        opacity: 0.45;
        cursor: default;
    }

    .dq-answer-text {
        flex: 1;
        margin: 0;
        font-size: 13.5px;
        line-height: 1.55;
        color: var(--home-text-hero);
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
        word-break: break-word;
    }

    .dq-answered-foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }

    .dq-done-badge {
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 700;
        background: rgba(5, 150, 105, 0.12);
        color: var(--index-status-success);
        white-space: nowrap;
    }

    .dq-actions {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        flex-shrink: 0;
    }
</style>
