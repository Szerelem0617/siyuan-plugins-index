<script lang="ts">
    export interface HabitItem {
        id: string;
        label: string;
        icon: string;
        target: number; // 1 = 勾选打卡，>1 = 每日计次目标
        count: number;
        lastDate?: string; // YYYY-MM-DD
        streak?: number;
        lastDoneDate?: string; // YYYY-MM-DD
    }

    interface HabitStripConfig {
        habits?: HabitItem[];
    }

    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;

    const QUICK_ICONS = ["💧", "📖", "🏃", "🧘", "✍️", "💊", "🌱", "🎯"];

    const DEFAULT_HABITS: HabitItem[] = [
        { id: "hb-water", label: "喝水", icon: "💧", target: 8, count: 0 },
        { id: "hb-read", label: "阅读", icon: "📖", target: 1, count: 0 },
        { id: "hb-move", label: "运动", icon: "🏃", target: 1, count: 0 }
    ];

    let habits: HabitItem[] = DEFAULT_HABITS.map(h => ({ ...h }));
    let modalOpen = false;
    let editingId: string | null = null;
    let formLabel = "";
    let formIcon = "💧";
    let formTarget = 1;
    let formError = "";

    function formatDateKey(d: Date): string {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }

    function todayKey(): string {
        return formatDateKey(new Date());
    }

    function yesterdayKey(): string {
        const d = new Date();
        d.setDate(d.getDate() - 1);
        return formatDateKey(d);
    }

    function normalizeDailyReset(list: HabitItem[]): HabitItem[] {
        const today = todayKey();
        const yest = yesterdayKey();
        return list.map(h => {
            const count = h.lastDate === today ? Math.max(0, Number(h.count) || 0) : 0;
            const streak = h.lastDoneDate === today || h.lastDoneDate === yest ? (Number(h.streak) || 0) : 0;
            return {
                ...h,
                target: Math.max(1, Number(h.target) || 1),
                count,
                lastDate: today,
                streak
            };
        });
    }

    function parseConfig(raw: string): void {
        try {
            const p = JSON.parse(raw || "{}") as HabitStripConfig;
            if (p && Array.isArray(p.habits)) {
                habits = normalizeDailyReset(p.habits.filter(h => h && h.id && h.label));
                return;
            }
        } catch {
            // keep defaults
        }
        habits = normalizeDailyReset(DEFAULT_HABITS);
    }

    function persistConfig(): void {
        setContent?.(JSON.stringify({ habits }));
    }

    function tapHabit(item: HabitItem): void {
        const today = todayKey();
        const yest = yesterdayKey();
        habits = habits.map(h => {
            if (h.id !== item.id) return h;
            const wasDone = h.count >= h.target;
            let nextCount: number;
            if (h.target === 1) {
                nextCount = wasDone ? 0 : 1;
            } else {
                nextCount = h.count >= h.target ? 0 : h.count + 1;
            }
            const isNowDone = nextCount >= h.target;
            let nextStreak = h.streak || 0;
            let nextLastDone = h.lastDoneDate;

            if (!wasDone && isNowDone) {
                nextStreak = h.lastDoneDate === yest ? nextStreak + 1 : 1;
                nextLastDone = today;
            } else if (wasDone && !isNowDone && h.lastDoneDate === today) {
                nextStreak = Math.max(0, nextStreak - 1);
                nextLastDone = nextStreak > 0 ? yest : undefined;
            }

            return {
                ...h,
                count: nextCount,
                lastDate: today,
                streak: nextStreak,
                lastDoneDate: nextLastDone
            };
        });
        persistConfig();
    }

    $: doneTotal = habits.filter(h => h.count >= h.target).length;

    function openAddModal(): void {
        editingId = null;
        formLabel = "";
        formIcon = "💧";
        formTarget = 1;
        formError = "";
        modalOpen = true;
    }

    function openEditModal(item: HabitItem, ev: MouseEvent): void {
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
                    ? { ...h, label, icon: formIcon.trim() || "💧", target, count: Math.min(h.count, target) }
                    : h
            );
        } else {
            habits = [
                ...habits,
                {
                    id: `hb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
                    label,
                    icon: formIcon.trim() || "💧",
                    target,
                    count: 0,
                    lastDate: todayKey(),
                    streak: 0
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

    function portalToBody(node: HTMLElement) {
        document.body.appendChild(node);
        return { destroy() { node.remove(); } };
    }

    function handleModalKeydown(ev: KeyboardEvent): void {
        ev.stopPropagation();
        if (ev.key === "Escape") {
            ev.preventDefault();
            modalOpen = false;
        }
    }

    export function refresh(): void {
        habits = normalizeDailyReset(habits);
    }

    parseConfig(content);
</script>

<div class="hb-panel indexos-glass-panel">
    <div class="hb-header">
        <div class="hb-title-row">
            <span class="hb-title">💧 每日打卡</span>
            {#if habits.length > 0}
                <span class="hb-summary">{doneTotal} / {habits.length}</span>
            {/if}
        </div>
        <button
            type="button"
            class="hb-add-btn"
            on:click={openAddModal}
            title="添加每日习惯或计数器"
            aria-label="添加每日习惯"
        >
            +
        </button>
    </div>

    <div class="hb-grid">
        {#each habits as item (item.id)}
            {@const done = item.count >= item.target}
            {@const pct = Math.min(100, Math.round((item.count / item.target) * 100))}
            <div class="hb-slot">
                <button
                    type="button"
                    class="hb-card"
                    class:done
                    on:click={() => tapHabit(item)}
                    title={item.target > 1 ? `点击 +1（达标后点击归零）` : `点击切换今日完成状态`}
                >
                    <span class="hb-progress-fill" style={`width:${pct}%;`}></span>
                    <span class="hb-icon">{item.icon || "💧"}</span>
                    <span class="hb-name">{item.label}</span>
                    <span class="hb-status">
                        {#if item.target > 1}
                            {item.count}/{item.target}
                        {:else}
                            {done ? "✓" : "○"}
                        {/if}
                    </span>
                    {#if (item.streak || 0) >= 2}
                        <span class="hb-streak" title={`连续打卡 ${item.streak} 天`}>🔥{item.streak}</span>
                    {/if}
                </button>
                <button
                    type="button"
                    class="hb-edit-btn"
                    on:click={(ev) => openEditModal(item, ev)}
                    title="编辑或移除习惯"
                    aria-label={`编辑 ${item.label}`}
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
        class="modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label={editingId ? "编辑每日习惯" : "添加每日习惯"}
        tabindex="-1"
        on:click|self={() => { modalOpen = false; }}
        on:keydown={handleModalKeydown}
    >
        <div class="modal-card indexos-glass-panel">
            <div class="modal-header">
                <span class="modal-title">{editingId ? "编辑每日习惯" : "添加每日习惯"}</span>
                <button type="button" class="modal-close" on:click={() => { modalOpen = false; }}>×</button>
            </div>

            <div class="field-row">
                <div class="field-group grow">
                    <label class="field-label" for="hb-label">习惯名称</label>
                    <input id="hb-label" type="text" class="glass-input" placeholder="如 喝水 / 阅读 / 运动" bind:value={formLabel} />
                </div>
                <div class="field-group icon-field">
                    <label class="field-label" for="hb-icon">图标</label>
                    <input id="hb-icon" type="text" class="glass-input center" bind:value={formIcon} />
                </div>
            </div>

            <div class="quick-icons">
                {#each QUICK_ICONS as emoji}
                    <button
                        type="button"
                        class="quick-icon-btn"
                        class:active={formIcon === emoji}
                        on:click={() => { formIcon = emoji; }}
                    >
                        {emoji}
                    </button>
                {/each}
            </div>

            <div class="field-group">
                <label class="field-label" for="hb-target">每日目标次数（1 为单次打卡，>1 为计次器）</label>
                <input id="hb-target" type="number" class="glass-input" min="1" max="99" bind:value={formTarget} />
            </div>

            {#if formError}
                <div class="form-error">{formError}</div>
            {/if}

            <div class="modal-footer">
                {#if editingId}
                    <button type="button" class="pill-btn danger" on:click={deleteEditing}>删除</button>
                {:else}
                    <div></div>
                {/if}
                <div class="right-acts">
                    <button type="button" class="pill-btn" on:click={() => { modalOpen = false; }}>取消</button>
                    <button type="button" class="pill-btn primary" on:click={saveHabit}>保存</button>
                </div>
            </div>
        </div>
    </div>
{/if}

<style>
    .hb-panel {
        padding: 13px 16px 15px;
        display: flex;
        flex-direction: column;
        gap: 11px;
        user-select: none;
        font-family: var(--b3-font-family);
    }

    .hb-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
    }

    .hb-title-row {
        display: inline-flex;
        align-items: center;
        gap: 8px;
    }

    .hb-title {
        font-size: 13px;
        font-weight: 600;
        color: var(--home-text-hero);
    }

    .hb-summary {
        font-size: 11px;
        font-weight: 600;
        padding: 1px 7px;
        border-radius: 999px;
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
        font-variant-numeric: tabular-nums;
    }

    .hb-add-btn {
        width: 24px;
        height: 24px;
        border-radius: 999px;
        border: 1px dashed var(--home-glass-border-strong);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 15px;
        line-height: 1;
        cursor: pointer;
    }

    .hb-add-btn:hover {
        border-style: solid;
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
    }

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
        height: 36px;
        padding: 0 13px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border-strong);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        color: var(--home-text-hero);
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
        transition: border-color 0.16s ease, transform 0.14s ease;
    }

    .hb-card:hover {
        border-color: var(--indexos-accent-primary);
        transform: translateY(-1px);
    }

    .hb-card.done {
        border-color: rgba(5, 150, 105, 0.45);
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
        border-radius: 999px;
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

    .modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: 1000;
        background: rgba(11, 20, 38, 0.28);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
    }

    .modal-card {
        width: min(380px, 100%);
        padding: 18px 20px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        background: var(--home-dropdown-bg);
    }

    .modal-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
    }

    .modal-title {
        font-size: 15px;
        font-weight: 700;
        color: var(--indexos-text-main);
    }

    .modal-close {
        width: 26px;
        height: 26px;
        border: none;
        border-radius: 999px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 18px;
        cursor: pointer;
    }

    .field-group {
        display: flex;
        flex-direction: column;
        gap: 5px;
    }

    .field-row {
        display: flex;
        gap: 10px;
    }

    .field-group.grow {
        flex: 1;
        min-width: 0;
    }

    .field-group.icon-field {
        width: 84px;
        flex-shrink: 0;
    }

    .field-label {
        font-size: 11.5px;
        font-weight: 600;
        color: var(--home-text-sub);
    }

    .glass-input {
        height: 33px;
        padding: 0 10px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--indexos-text-main);
        font-size: 12.5px;
        outline: none;
        box-sizing: border-box;
        width: 100%;
    }

    .glass-input.center {
        text-align: center;
    }

    .quick-icons {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
    }

    .quick-icon-btn {
        width: 30px;
        height: 30px;
        border-radius: 8px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        cursor: pointer;
        font-size: 14px;
    }

    .quick-icon-btn.active {
        border-color: var(--indexos-accent-primary);
        background: var(--home-chip-active-bg);
    }

    .form-error {
        font-size: 12px;
        color: var(--indexos-status-error);
    }

    .modal-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }

    .right-acts {
        display: flex;
        gap: 6px;
    }

    .pill-btn {
        height: 30px;
        padding: 0 13px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border-strong);
        background: var(--home-glass-soft);
        color: var(--indexos-text-main);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
    }

    .pill-btn.primary {
        background: var(--indexos-accent-primary);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-btn-primary-text);
    }

    .pill-btn.danger {
        color: var(--indexos-status-error);
        border-color: rgba(220, 38, 38, 0.35);
    }
</style>
