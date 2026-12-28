<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import HomeModalShell from "../HomeModalShell.svelte";
    import { ht, openNativeEmojiPicker } from "../home-ui";
    import { decodeDocIcon } from "../home-queries";
    import type { CountdownMilestone, MilestonesTabConfig } from "./deck-types";

    export let config: MilestonesTabConfig = {};
    export let badgeCount = 0;

    const dispatch = createEventDispatcher<{ change: MilestonesTabConfig }>();

    let items: CountdownMilestone[] = Array.isArray(config.items)
        ? config.items.filter(m => m && m.id && m.title && m.date)
        : [];
    let now = new Date();

    let modalOpen = false;
    let editingId: string | null = null;
    let formTitle = "";
    let formDate = "";
    let formIcon = "🎯";
    let formError = "";

    function getDayDiff(dateStr: string): number {
        const parts = dateStr.split("-").map(Number);
        if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) return 0;
        const target = new Date(parts[0], parts[1] - 1, parts[2]);
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        return Math.round((target.getTime() - today.getTime()) / 86400000);
    }

    function getDefaultFutureDate(): string {
        const d = new Date();
        d.setDate(d.getDate() + 14);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }

    $: decoratedItems = items
        .map(m => ({ ...m, diff: getDayDiff(m.date) }))
        .sort((a, b) => {
            const aPast = a.diff < 0 ? 1 : 0;
            const bPast = b.diff < 0 ? 1 : 0;
            if (aPast !== bPast) return aPast - bPast;
            return a.diff - b.diff;
        });
    $: badgeCount = items.length;

    export function openAddModal(): void {
        editingId = null;
        formTitle = "";
        formDate = getDefaultFutureDate();
        formIcon = "🎯";
        formError = "";
        modalOpen = true;
    }

    function openEditModal(item: CountdownMilestone): void {
        editingId = item.id;
        formTitle = item.title;
        formDate = item.date;
        formIcon = item.icon || "🎯";
        formError = "";
        modalOpen = true;
    }

    function closeModal(): void {
        modalOpen = false;
        formError = "";
    }

    function saveMilestone(): void {
        const title = formTitle.trim();
        const date = formDate.trim();
        if (!title) {
            formError = ht("请输入里程碑名称", "Please enter a milestone name");
            return;
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            formError = ht("请选择有效的目标日期", "Please select a valid date");
            return;
        }
        const entry: CountdownMilestone = {
            id: editingId || `cd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
            title,
            date,
            icon: formIcon.trim() || "🎯"
        };
        items = editingId
            ? items.map(m => (m.id === editingId ? entry : m))
            : [...items, entry];
        dispatch("change", { items });
        closeModal();
    }

    function deleteMilestone(id: string): void {
        items = items.filter(m => m.id !== id);
        dispatch("change", { items });
        if (editingId === id) closeModal();
    }

    function pickIcon(ev: MouseEvent): void {
        openNativeEmojiPicker(ev, (raw) => {
            formIcon = raw ? decodeDocIcon(raw).text : "🎯";
        }, true);
    }

    export function refresh(): void {
        now = new Date();
    }
</script>

{#if decoratedItems.length === 0}
    <div class="ix-bento-empty">
        {ht("暂无里程碑节点，点击右上角「+ 添加节点」", "No milestones yet — click '+ Add' above")}
    </div>
{:else}
    <div class="ix-bento-grid">
        {#each decoratedItems as item (item.id)}
            <div
                class="ix-bento-item cd-card"
                class:is-today={item.diff === 0}
                class:is-soon={item.diff > 0 && item.diff <= 7}
                class:is-past={item.diff < 0}
            >
                <span class="ix-bento-glyph cd-icon">{item.icon || "🎯"}</span>
                <div class="ix-bento-main">
                    <span class="ix-bento-item-title" title={item.title}>{item.title}</span>
                    <span class="cd-date">{item.date}</span>
                </div>
                <div class="cd-badge">
                    {#if item.diff === 0}
                        <span class="cd-num">{ht("今天", "Today")}</span>
                    {:else if item.diff > 0}
                        <span class="cd-prefix">{ht("还有", "in")}</span>
                        <span class="cd-num">{item.diff}</span>
                        <span class="cd-unit">{ht("天", "d")}</span>
                    {:else}
                        <span class="cd-prefix">{ht("已过", "")}</span>
                        <span class="cd-num">{Math.abs(item.diff)}</span>
                        <span class="cd-unit">{ht("天", "d ago")}</span>
                    {/if}
                </div>
                <div class="cd-actions">
                    <button
                        type="button"
                        class="cd-mini-btn"
                        on:click={() => openEditModal(item)}
                        title={ht("编辑", "Edit")}
                        aria-label={`编辑 ${item.title}`}
                    >
                        ✎
                    </button>
                    <button
                        type="button"
                        class="cd-mini-btn danger"
                        on:click={() => deleteMilestone(item.id)}
                        title={ht("删除", "Delete")}
                        aria-label={`删除 ${item.title}`}
                    >
                        ×
                    </button>
                </div>
            </div>
        {/each}
    </div>
{/if}

{#if modalOpen}
    <HomeModalShell title={editingId ? ht("编辑里程碑", "Edit Milestone") : ht("添加里程碑", "Add Milestone")} compact on:close={closeModal}>
        <div class="index-home-field">
            <label class="index-home-label" for="tm-cd-title">{ht("名称", "Name")}</label>
            <input
                id="tm-cd-title"
                type="text"
                class="index-glass-input"
                placeholder={ht("如 v2.0 正式发布 / 期末考试", "e.g. Launch Day / Exam")}
                bind:value={formTitle}
            />
        </div>

        <div class="index-home-field-row">
            <div class="index-home-field grow">
                <label class="index-home-label" for="tm-cd-date">{ht("目标日期", "Target Date")}</label>
                <input id="tm-cd-date" type="date" class="index-glass-input" bind:value={formDate} />
            </div>
            <div class="index-home-field">
                <span class="index-home-label">{ht("图标", "Icon")}</span>
                <button
                    type="button"
                    class="index-icon-pick-btn"
                    on:click={pickIcon}
                    title={ht("选择图标", "Pick icon")}
                    aria-label={ht("选择图标", "Pick icon")}
                >
                    {formIcon || "🎯"}
                </button>
            </div>
        </div>

        {#if formError}
            <div class="index-form-error">{formError}</div>
        {/if}

        <div class="index-home-modal-footer end">
            <button type="button" class="index-pill-btn" on:click={closeModal}>{ht("取消", "Cancel")}</button>
            <button type="button" class="index-pill-btn primary" on:click={saveMilestone}>{ht("保存", "Save")}</button>
        </div>
    </HomeModalShell>
{/if}

<style>
    .cd-card {
        position: relative;
        gap: 10px;
        padding: 10px 12px;
        cursor: default;
    }

    .cd-card.is-today {
        border-color: var(--index-accent-primary);
        box-shadow: var(--home-glass-specular), 0 0 12px var(--index-accent-glow);
    }

    .cd-card.is-past {
        opacity: 0.72;
    }

    .cd-icon {
        width: 28px;
        height: 28px;
        font-size: 14px;
    }

    .cd-date {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        color: var(--home-text-sub);
    }

    .cd-badge {
        display: inline-flex;
        align-items: baseline;
        gap: 2px;
        padding: 2px 8px;
        border-radius: 3px;
        background: var(--home-chip-active-bg);
        color: var(--index-accent-badge-text);
        flex-shrink: 0;
    }

    .cd-card.is-soon .cd-badge {
        background: rgba(217, 119, 6, 0.14);
        color: var(--index-status-warning);
    }

    .cd-card.is-past .cd-badge {
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
    }

    .cd-prefix,
    .cd-unit {
        font-size: 10px;
        opacity: 0.85;
    }

    .cd-num {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 14px;
        font-weight: 700;
    }

    .cd-actions {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        margin-left: 2px;
    }

    .cd-mini-btn {
        width: 20px;
        height: 20px;
        border-radius: 3px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
    }

    .cd-mini-btn:hover {
        border-color: var(--index-accent-primary);
        color: var(--index-accent-primary);
    }

    .cd-mini-btn.danger:hover {
        border-color: var(--index-status-error);
        color: var(--index-status-error);
    }
</style>
