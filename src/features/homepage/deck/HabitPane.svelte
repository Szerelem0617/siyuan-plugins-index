<script lang="ts">
    import { createEventDispatcher, onMount } from "svelte";
    import { showMessage } from "siyuan";
    import HomeModalShell from "../HomeModalShell.svelte";
    import { ht, openNativeEmojiPicker } from "../home-ui";
    import { decodeDocIcon } from "../home-queries";
    import {
        computeHabitStreak,
        ensureTodayDailyNoteId,
        fetchHabitHistory,
        formatDayStamp,
        saveDailyHabitCounts,
        type DailyHabitRecord,
        type HabitDefinition
    } from "../home-habits";
    import type { HabitsTabConfig } from "./deck-types";

    export let config: HabitsTabConfig = {};
    export let badgeText = "";

    const dispatch = createEventDispatcher<{ change: HabitsTabConfig }>();

    const DEFAULT_HABITS: HabitDefinition[] = [
        { id: "hb-water", label: "喝水", icon: "💧", target: 8 },
        { id: "hb-read", label: "阅读", icon: "📖", target: 1 },
        { id: "hb-move", label: "运动", icon: "🏃", target: 1 }
    ];

    function normalizeHabits(raw?: HabitDefinition[]): HabitDefinition[] {
        if (Array.isArray(raw)) {
            return raw
                .filter(h => h && h.id && h.label)
                .map(h => ({
                    id: String(h.id),
                    label: String(h.label),
                    icon: String(h.icon || "💧"),
                    target: Math.max(1, Math.min(99, Number(h.target) || 1))
                }));
        }
        return DEFAULT_HABITS.map(h => ({ ...h }));
    }

    let habits: HabitDefinition[] = normalizeHabits(config.habits);
    let history = new Map<string, DailyHabitRecord>();
    let savingIds = new Set<string>();

    let modalOpen = false;
    let editingId: string | null = null;
    let formLabel = "";
    let formIcon = "💧";
    let formTarget = 1;
    let formError = "";

    function emitChange(): void {
        dispatch("change", { habits });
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
    $: badgeText = habits.length > 0 ? `${doneTotal}/${habits.length}` : "";

    export function openAddModal(): void {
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
            formError = ht("请输入习惯名称", "Please enter a habit name");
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
        emitChange();
        modalOpen = false;
    }

    function deleteEditing(): void {
        if (!editingId) return;
        habits = habits.filter(h => h.id !== editingId);
        emitChange();
        modalOpen = false;
    }

    function pickHabitIcon(ev: MouseEvent): void {
        openNativeEmojiPicker(ev, (raw) => {
            formIcon = raw ? decodeDocIcon(raw).text : "💧";
        }, true);
    }

    export async function refresh(): Promise<void> {
        await loadHistory();
    }

    onMount(() => {
        void loadHistory();
    });
</script>

{#if habitViews.length === 0}
    <div class="ix-bento-empty">
        {ht("暂无每日习惯，点击右上角「+ 添加习惯」", "No daily habits yet — click '+ Add' above")}
    </div>
{:else}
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
                        ? ht("左键 +1，右键 -1（数据写入今日日记属性）", "Left click +1, right click -1")
                        : ht("点击切换今日完成状态（数据写入今日日记属性）", "Click to toggle today's check-in")}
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
                    {#if view.streak >= 1}
                        <span class="hb-streak" title={ht(`连续打卡 ${view.streak} 天`, `${view.streak}-day streak`)}>🔥{view.streak}</span>
                    {/if}
                </button>
                <button
                    type="button"
                    class="hb-edit-btn"
                    on:click={(ev) => openEditModal(view.item, ev)}
                    title={ht("编辑或移除习惯", "Edit or remove habit")}
                    aria-label={`编辑 ${view.item.label}`}
                >
                    ⋯
                </button>
            </div>
        {/each}
    </div>
{/if}

{#if modalOpen}
    <HomeModalShell title={editingId ? ht("编辑每日习惯", "Edit Habit") : ht("添加每日习惯", "Add Habit")} compact on:close={() => { modalOpen = false; }}>
        <div class="index-home-field-row">
            <div class="index-home-field">
                <span class="index-home-label">{ht("图标", "Icon")}</span>
                <button
                    type="button"
                    class="index-icon-pick-btn"
                    on:click={pickHabitIcon}
                    title={ht("选择图标", "Pick icon")}
                    aria-label={ht("选择图标", "Pick icon")}
                >
                    {formIcon || "💧"}
                </button>
            </div>
            <div class="index-home-field grow">
                <label class="index-home-label" for="hb-label">{ht("习惯名称", "Habit name")}</label>
                <input id="hb-label" type="text" class="index-glass-input" placeholder={ht("如 喝水 / 阅读 / 运动", "e.g. Water / Reading")} bind:value={formLabel} />
            </div>
        </div>

        <div class="index-home-field">
            <label class="index-home-label" for="hb-target">{ht("每日目标次数（1 为单次打卡，>1 为计次器）", "Daily target (1 = check-in, >1 = counter)")}</label>
            <input id="hb-target" type="number" class="index-glass-input" min="1" max="99" bind:value={formTarget} />
        </div>

        {#if formError}
            <div class="index-form-error">{formError}</div>
        {/if}

        <div class="index-home-modal-footer">
            {#if editingId}
                <button type="button" class="index-pill-btn danger" on:click={deleteEditing}>{ht("删除", "Delete")}</button>
            {:else}
                <div></div>
            {/if}
            <div class="index-home-actions">
                <button type="button" class="index-pill-btn" on:click={() => { modalOpen = false; }}>{ht("取消", "Cancel")}</button>
                <button type="button" class="index-pill-btn primary" on:click={saveHabit}>{ht("保存", "Save")}</button>
            </div>
        </div>
    </HomeModalShell>
{/if}

<style>
    .hb-grid {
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
        color: var(--index-status-success);
        font-weight: 700;
    }

    .hb-streak {
        font-size: 10.5px;
        color: var(--index-detached-gold);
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
