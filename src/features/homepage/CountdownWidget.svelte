<script lang="ts">
    import { onModalEscape, portalToBody } from "./home-ui";

    export interface CountdownMilestone {
        id: string;
        title: string;
        date: string; // YYYY-MM-DD
        icon?: string;
    }

    interface CountdownPersistedConfig {
        items?: CountdownMilestone[];
    }

    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;

    const QUICK_ICONS = ["🎯", "📅", "🚀", "🎓", "✈️", "🎂", "🏁", "✨"];

    let items: CountdownMilestone[] = [];
    let modalOpen = false;
    let editingId: string | null = null;
    let formTitle = "";
    let formDate = "";
    let formIcon = "🎯";
    let formError = "";

    function parseConfig(raw: string): void {
        try {
            const parsed = JSON.parse(raw || "{}") as CountdownPersistedConfig;
            if (parsed && Array.isArray(parsed.items)) {
                items = parsed.items.filter(m => m && m.id && m.title && m.date);
            }
        } catch {
            // keep empty
        }
    }

    function persistConfig(): void {
        setContent?.(JSON.stringify({ items }));
    }

    function getDayDiff(dateStr: string): number {
        const parts = dateStr.split("-").map(Number);
        if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) return 0;
        const target = new Date(parts[0], parts[1] - 1, parts[2]);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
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

    function openAddModal(): void {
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

    function saveItem(): void {
        const title = formTitle.trim();
        const date = formDate.trim();
        if (!title) {
            formError = "请输入里程碑名称";
            return;
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            formError = "请选择有效的目标日期";
            return;
        }
        const entry: CountdownMilestone = {
            id: editingId || `cd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
            title,
            date,
            icon: formIcon.trim() || "🎯"
        };
        if (editingId) {
            items = items.map(m => (m.id === editingId ? entry : m));
        } else {
            items = [...items, entry];
        }
        persistConfig();
        closeModal();
    }

    function deleteItem(id: string): void {
        items = items.filter(m => m.id !== id);
        persistConfig();
        if (editingId === id) closeModal();
    }

    export function refresh(): void {
        items = [...items];
    }

    parseConfig(content);
</script>

<div class="countdown-panel indexos-glass-panel">
    <header class="cd-header">
        <div class="cd-title-row">
            <span class="cd-glyph" aria-hidden="true">📅</span>
            <span class="cd-title">倒计时与里程碑</span>
            {#if items.length > 0}
                <span class="cd-count">{items.length}</span>
            {/if}
        </div>
        <button
            type="button"
            class="cd-add-btn"
            on:click={openAddModal}
            title="添加重要日期或里程碑"
        >
            + 添加节点
        </button>
    </header>

    <div class="cd-body">
        {#if decoratedItems.length === 0}
            <div class="cd-empty">
                暂无里程碑节点，点击右上角「+ 添加节点」
            </div>
        {:else}
            <div class="cd-grid">
                {#each decoratedItems as item (item.id)}
                    <div
                        class="cd-card"
                        class:is-today={item.diff === 0}
                        class:is-soon={item.diff > 0 && item.diff <= 7}
                        class:is-past={item.diff < 0}
                    >
                        <span class="cd-icon">{item.icon || "🎯"}</span>
                        <div class="cd-info">
                            <span class="cd-name" title={item.title}>{item.title}</span>
                            <span class="cd-date">{item.date}</span>
                        </div>
                        <div class="cd-badge">
                            {#if item.diff === 0}
                                <span class="cd-num">今天</span>
                            {:else if item.diff > 0}
                                <span class="cd-prefix">还有</span>
                                <span class="cd-num">{item.diff}</span>
                                <span class="cd-unit">天</span>
                            {:else}
                                <span class="cd-prefix">已过</span>
                                <span class="cd-num">{Math.abs(item.diff)}</span>
                                <span class="cd-unit">天</span>
                            {/if}
                        </div>
                        <div class="cd-actions">
                            <button
                                type="button"
                                class="cd-mini-btn"
                                on:click={() => openEditModal(item)}
                                title="编辑"
                                aria-label={`编辑 ${item.title}`}
                            >
                                ✎
                            </button>
                            <button
                                type="button"
                                class="cd-mini-btn danger"
                                on:click={() => deleteItem(item.id)}
                                title="删除"
                                aria-label={`删除 ${item.title}`}
                            >
                                ×
                            </button>
                        </div>
                    </div>
                {/each}
            </div>
        {/if}
    </div>
</div>

{#if modalOpen}
    <div
        use:portalToBody
        class="indexos-home-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label={editingId ? "编辑里程碑" : "添加里程碑"}
        tabindex="-1"
        on:click|self={closeModal}
        on:keydown={(ev) => onModalEscape(ev, closeModal)}
    >
        <div class="indexos-home-modal-card compact indexos-glass-panel">
            <div class="indexos-home-modal-header">
                <span class="indexos-home-modal-title">{editingId ? "编辑里程碑" : "添加里程碑"}</span>
                <button type="button" class="indexos-home-modal-close" on:click={closeModal} aria-label="关闭">×</button>
            </div>

            <div class="indexos-home-field">
                <label class="indexos-home-label" for="cd-title">名称</label>
                <input
                    id="cd-title"
                    type="text"
                    class="indexos-glass-input"
                    placeholder="如 v2.0 正式发布 / 期末考试"
                    bind:value={formTitle}
                />
            </div>

            <div class="indexos-home-field-row">
                <div class="indexos-home-field grow">
                    <label class="indexos-home-label" for="cd-date">目标日期</label>
                    <input id="cd-date" type="date" class="indexos-glass-input" bind:value={formDate} />
                </div>
                <div class="indexos-home-field icon-col">
                    <label class="indexos-home-label" for="cd-icon">图标</label>
                    <input id="cd-icon" type="text" class="indexos-glass-input center" bind:value={formIcon} />
                </div>
            </div>

            <div class="indexos-quick-icons">
                {#each QUICK_ICONS as emoji}
                    <button
                        type="button"
                        class="indexos-quick-icon-btn"
                        class:active={formIcon === emoji}
                        on:click={() => { formIcon = emoji; }}
                    >
                        {emoji}
                    </button>
                {/each}
            </div>

            {#if formError}
                <div class="indexos-form-error">{formError}</div>
            {/if}

            <div class="indexos-home-modal-footer end">
                <button type="button" class="indexos-pill-btn" on:click={closeModal}>取消</button>
                <button type="button" class="indexos-pill-btn primary" on:click={saveItem}>保存</button>
            </div>
        </div>
    </div>
{/if}

<style>
    .countdown-panel {
        display: flex;
        flex-direction: column;
        width: 100%;
        overflow: hidden;
        user-select: none;
        font-family: var(--b3-font-family);
    }

    .cd-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        min-height: var(--home-bento-header-height);
        padding: 7px var(--home-bento-px);
        box-sizing: border-box;
        border-bottom: 1px solid var(--home-glass-divider);
    }

    .cd-title-row {
        display: flex;
        align-items: center;
        gap: 7px;
    }

    .cd-glyph {
        font-size: 13px;
    }

    .cd-title {
        font-size: 13px;
        font-weight: 700;
        color: var(--home-text-hero);
    }

    .cd-count {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        font-weight: 600;
        padding: 1px 6px;
        border-radius: 2px;
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
    }

    .cd-add-btn {
        height: 26px;
        padding: 0 10px;
        border-radius: var(--home-bento-radius-control);
        border: 1px dashed var(--home-glass-border-strong);
        background: var(--home-glass-soft);
        color: var(--indexos-accent-primary);
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        transition: border-color 0.15s ease, background 0.15s ease;
    }

    .cd-add-btn:hover {
        border-style: solid;
        border-color: var(--indexos-accent-primary);
        background: var(--home-glass-strong);
    }

    .cd-body {
        padding: var(--home-bento-body-pad);
    }

    .cd-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
        gap: 9px;
    }

    @container (max-width: 480px) {
        .cd-grid {
            grid-template-columns: 1fr;
        }
    }

    .cd-card {
        position: relative;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 10px 12px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        transition: border-color 0.16s ease, transform 0.14s ease, box-shadow 0.18s ease;
    }

    .cd-card:hover {
        border-color: var(--home-glass-border-hover);
        box-shadow: var(--home-glass-specular), var(--home-glass-shadow-hover);
        transform: translateY(-1.5px);
    }

    .cd-card.is-today {
        border-color: var(--indexos-accent-primary);
        box-shadow: var(--home-glass-specular), 0 0 12px var(--indexos-accent-glow);
    }

    .cd-card.is-past {
        opacity: 0.72;
    }

    .cd-icon {
        width: 28px;
        height: 28px;
        border-radius: 7px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 14px;
        flex-shrink: 0;
    }

    .cd-info {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    .cd-name {
        font-size: 12.5px;
        font-weight: 700;
        color: var(--home-text-hero);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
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
        color: var(--indexos-accent-badge-text);
        flex-shrink: 0;
    }

    .cd-card.is-soon .cd-badge {
        background: rgba(217, 119, 6, 0.14);
        color: var(--indexos-status-warning);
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
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
    }

    .cd-mini-btn.danger:hover {
        border-color: var(--indexos-status-error);
        color: var(--indexos-status-error);
    }

    .cd-empty {
        padding: 18px 12px;
        text-align: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }
</style>
