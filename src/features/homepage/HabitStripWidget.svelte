<script lang="ts">
    import { onMount } from "svelte";
    import { showMessage } from "siyuan";
    import { onModalEscape, openNativeEmojiPicker, portalToBody } from "./home-ui";
    import { decodeDocIcon } from "./home-queries";
    import {
        computeHabitStreak,
        ensureTodayDailyNoteId,
        fetchHabitHistory,
        formatDayStamp,
        saveDailyHabitCounts,
        type DailyHabitRecord,
        type HabitDefinition
    } from "./home-habits";

    interface HabitStripConfig {
        habits?: HabitDefinition[];
    }

    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;

    const DEFAULT_HABITS: HabitDefinition[] = [
        { id: "hb-water", label: "喝水", icon: "💧", target: 8 },
        { id: "hb-read", label: "阅读", icon: "📖", target: 1 },
        { id: "hb-move", label: "运动", icon: "🏃", target: 1 }
    ];

    let habits: HabitDefinition[] = DEFAULT_HABITS.map(h => ({ ...h }));
    let history = new Map<string, DailyHabitRecord>();
    let savingIds = new Set<string>();

    let modalOpen = false;
    let editingId: string | null = null;
    let formLabel = "";
    let formIcon = "💧";
    let formTarget = 1;
    let formError = "";

    function parseConfig(raw: string): void {
        try {
            const p = JSON.parse(raw || "{}") as HabitStripConfig;
            if (p && Array.isArray(p.habits)) {
                habits = p.habits
                    .filter(h => h && h.id && h.label)
                    .map(h => ({
                        id: String(h.id),
                        label: String(h.label),
                        icon: String(h.icon || "💧"),
                        target: Math.max(1, Math.min(99, Number(h.target) || 1))
                    }));
                return;
            }
        } catch {
            // keep defaults
        }
        habits = DEFAULT_HABITS.map(h => ({ ...h }));
    }

    function persistConfig(): void {
        setContent?.(JSON.stringify({ habits }));
    }

    async function loadHistory(): Promise<void> {
        history = await fetchHabitHistory(90);
    }

    async function stepHabit(item: HabitDefinition, delta: 1 | -1): Promise<void> {
        if (savingIds.has(item.id)) return;
        savingIds = new Set(savingIds).add(item.id);

        try {
            const todayKey = formatDayStamp(new Date());
            const existingRec = history.get(todayKey);
            const curCount = existingRec?.counts[item.id] || 0;

            let nextCount: number;
            if (delta === -1) {
                nextCount = Math.max(0, curCount - 1);
            } else if (item.target === 1) {
                nextCount = curCount >= 1 ? 0 : 1;
            } else {
                nextCount = curCount >= item.target ? 0 : curCount + 1;
            }

            const docId = await ensureTodayDailyNoteId(existingRec?.docId);
            if (!docId) {
                showMessage("无法定位或创建今日日记，请先打开至少一个笔记本", 3000, "error");
                return;
            }

            const nextCounts: Record<string, number> = { ...(existingRec?.counts || {}) };
            if (nextCount > 0) {
                nextCounts[item.id] = nextCount;
            } else {
                delete nextCounts[item.id];
            }

            const nextHistory = new Map(history);
            nextHistory.set(todayKey, { dayKey: todayKey, docId, counts: nextCounts });
            history = nextHistory;

            const ok = await saveDailyHabitCounts(docId, nextCounts);
            if (!ok) {
                showMessage("写入今日日记习惯属性失败", 2600, "error");
                await loadHistory();
            }
        } finally {
            const nextSaving = new Set(savingIds);
            nextSaving.delete(item.id);
            savingIds = nextSaving;
        }
    }

    $: todayKey = formatDayStamp(new Date());
    $: habitViews = habits.map(h => {
        const count = history.get(todayKey)?.counts[h.id] || 0;
        const done = count >= h.target;
        const pct = Math.min(100, Math.round((count / h.target) * 100));
        const streak = computeHabitStreak(h, history);
        return { item: h, count, done, pct, streak };
    });
    $: doneTotal = habitViews.filter(v => v.done).length;

    function openAddModal(): void {
        editingId = null;
        formLabel = "";
        formIcon = "💧";
        formTarget = 1;
        formError = "";
        modalOpen = true;
    }

    function openEditModal(item: HabitDefinition, ev: MouseEvent): void {
        ev.stopPropagation();
        editingId = item.id;
        formLabel = item.label;
        formIcon = item.icon || "💧";
        formTarget = item.target;
        formError = "";
        modalOpen = true;
    }

    function saveHabit(): void {
        const label = formLabel.trim();
        if (!label) {
            formError = "请输入习惯名称";
            return;
        }
        const target = Math.max(1, Math.min(99, Number(formTarget) || 1));
        if (editingId) {
            habits = habits.map(h =>
                h.id === editingId
                    ? { ...h, label, icon: formIcon.trim() || "💧", target }
                    : h
            );
        } else {
            habits = [
                ...habits,
                {
                    id: `hb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
                    label,
                    icon: formIcon.trim() || "💧",
                    target
                }
            ];
        }
        persistConfig();
        modalOpen = false;
    }

    function deleteEditing(): void {
        if (!editingId) return;
        habits = habits.filter(h => h.id !== editingId);
        persistConfig();
        modalOpen = false;
    }

    function pickHabitIcon(ev: MouseEvent): void {
        openNativeEmojiPicker(ev, (raw) => {
            formIcon = raw ? decodeDocIcon(raw).text : "💧";
        }, true);
    }

    export function refresh(): void {
        void loadHistory();
    }

    parseConfig(content);

    onMount(() => {
        void loadHistory();
    });
</script>

<div class="ix-bento indexos-glass-panel">
    <div class="ix-bento-head">
        <div class="hb-title-row">
            <span class="ix-bento-title">💧 每日打卡</span>
            {#if habits.length > 0}
                <span class="ix-bento-badge">{doneTotal} / {habits.length}</span>
            {/if}
        </div>
        <button
            type="button"
            class="ix-bento-icon-btn hb-add-btn"
            on:click={openAddModal}
            title="添加每日习惯或计数器"
            aria-label="添加每日习惯"
        >
            +
        </button>
    </div>

    <div class="hb-grid">
        {#each habitViews as view (view.item.id)}
            <div class="hb-slot">
                <button
                    type="button"
                    class="hb-card"
                    class:done={view.done}
                    disabled={savingIds.has(view.item.id)}
                    on:click={() => void stepHabit(view.item, 1)}
                    on:contextmenu|preventDefault={() => void stepHabit(view.item, -1)}
                    title={view.item.target > 1
                        ? "左键 +1，右键 -1（数据写入今日日记属性）"
                        : "点击切换今日完成状态（数据写入今日日记属性）"}
                >
                    <span class="hb-progress-fill" style={`width:${view.pct}%;`}></span>
                    <span class="hb-icon">{view.item.icon || "💧"}</span>
                    <span class="hb-name">{view.item.label}</span>
                    <span class="hb-status">
                        {#if view.item.target > 1}
                            {view.count}/{view.item.target}
                        {:else}
                            {view.done ? "✓" : "○"}
                        {/if}
                    </span>
                    {#if view.streak >= 2}
                        <span class="hb-streak" title={`连续打卡 ${view.streak} 天`}>🔥{view.streak}</span>
                    {/if}
                </button>
                <button
                    type="button"
                    class="hb-edit-btn"
                    on:click={(ev) => openEditModal(view.item, ev)}
                    title="编辑或移除习惯"
                    aria-label={`编辑 ${view.item.label}`}
                >
                    ⋯
                </button>
            </div>
        {/each}
    </div>
</div>

{#if modalOpen}
    <div
        use:portalToBody
        class="indexos-home-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label={editingId ? "编辑每日习惯" : "添加每日习惯"}
        tabindex="-1"
        on:click|self={() => { modalOpen = false; }}
        on:keydown={(ev) => onModalEscape(ev, () => { modalOpen = false; })}
    >
        <div class="indexos-home-modal-card compact indexos-glass-panel">
            <div class="indexos-home-modal-header">
                <span class="indexos-home-modal-title">{editingId ? "编辑每日习惯" : "添加每日习惯"}</span>
                <button type="button" class="indexos-home-modal-close" on:click={() => { modalOpen = false; }}>×</button>
            </div>

            <div class="indexos-home-field-row">
                <div class="indexos-home-field">
                    <span class="indexos-home-label">图标</span>
                    <button
                        type="button"
                        class="indexos-icon-pick-btn"
                        on:click={pickHabitIcon}
                        title="选择图标"
                        aria-label="选择图标"
                    >
                        {formIcon || "💧"}
                    </button>
                </div>
                <div class="indexos-home-field grow">
                    <label class="indexos-home-label" for="hb-label">习惯名称</label>
                    <input id="hb-label" type="text" class="indexos-glass-input" placeholder="如 喝水 / 阅读 / 运动" bind:value={formLabel} />
                </div>
            </div>

            <div class="indexos-home-field">
                <label class="indexos-home-label" for="hb-target">每日目标次数（1 为单次打卡，>1 为计次器）</label>
                <input id="hb-target" type="number" class="indexos-glass-input" min="1" max="99" bind:value={formTarget} />
            </div>

            {#if formError}
                <div class="indexos-form-error">{formError}</div>
            {/if}

            <div class="indexos-home-modal-footer">
                {#if editingId}
                    <button type="button" class="indexos-pill-btn danger" on:click={deleteEditing}>删除</button>
                {:else}
                    <div></div>
                {/if}
                <div class="indexos-home-actions">
                    <button type="button" class="indexos-pill-btn" on:click={() => { modalOpen = false; }}>取消</button>
                    <button type="button" class="indexos-pill-btn primary" on:click={saveHabit}>保存</button>
                </div>
            </div>
        </div>
    </div>
{/if}

<style>
    .hb-title-row {
        display: inline-flex;
        align-items: center;
        gap: 8px;
    }

    .hb-add-btn {
        border-style: dashed;
        border-color: var(--home-glass-border-strong);
        font-size: 15px;
    }

    .hb-add-btn:hover {
        border-style: solid;
    }

    .hb-grid {
        padding: var(--home-bento-body-pad);
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }

    .hb-slot {
        position: relative;
        display: inline-flex;
    }

    .hb-card {
        position: relative;
        overflow: hidden;
        display: inline-flex;
        align-items: center;
        gap: 7px;
        height: 34px;
        padding: 0 12px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        color: var(--home-text-hero);
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
        transition: border-color 0.14s ease, transform 0.14s ease, box-shadow 0.16s ease;
    }

    .hb-card:hover:not(:disabled) {
        border-color: var(--home-glass-border-hover);
        box-shadow: var(--home-glass-specular), var(--home-glass-shadow-hover);
        transform: translateY(-1px);
    }

    .hb-card:disabled {
        cursor: wait;
        opacity: 0.75;
    }

    .hb-card.done {
        border-color: rgba(5, 150, 105, 0.48);
    }

    .hb-progress-fill {
        position: absolute;
        inset: 0 auto 0 0;
        background: linear-gradient(90deg, rgba(161, 196, 230, 0.28) 0%, rgba(56, 189, 248, 0.22) 100%);
        pointer-events: none;
        transition: width 0.25s ease;
    }

    .hb-card.done .hb-progress-fill {
        background: linear-gradient(90deg, rgba(5, 150, 105, 0.18) 0%, rgba(16, 185, 129, 0.24) 100%);
    }

    .hb-icon,
    .hb-name,
    .hb-status,
    .hb-streak {
        position: relative;
        z-index: 1;
    }

    .hb-status {
        font-size: 11.5px;
        font-variant-numeric: tabular-nums;
        color: var(--home-text-sub);
    }

    .hb-card.done .hb-status {
        color: var(--indexos-status-success);
        font-weight: 700;
    }

    .hb-streak {
        font-size: 10.5px;
        color: var(--indexos-detached-gold);
        font-variant-numeric: tabular-nums;
    }

    .hb-edit-btn {
        position: absolute;
        top: -5px;
        right: -5px;
        width: 18px;
        height: 18px;
        border-radius: 3px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--home-text-sub);
        font-size: 10px;
        line-height: 1;
        cursor: pointer;
        opacity: 0;
        transition: opacity 0.15s ease;
    }

    .hb-slot:hover .hb-edit-btn,
    .hb-edit-btn:focus-visible {
        opacity: 1;
    }
</style>
