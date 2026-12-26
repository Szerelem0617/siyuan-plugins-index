<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import { fetchSyncPost, showMessage, type App } from "siyuan";
    import { formatRelativeSiYuanTime, type TodayTodoItem } from "../home-queries";
    import { appendToTodayDailyNote, openJumpBlock, openRootDocument, toggleTodoBlock } from "../home-actions";
    import { getLiveHeroSearchConfig } from "../home-ui";

    export let app: App;
    export let loading = false;
    export let dailyNoteIds: string[] = [];
    export let dailyTasks: TodayTodoItem[] = [];
    export let createdTasks: TodayTodoItem[] = [];

    const dispatch = createEventDispatcher<{
        toggled: { id: string; checked: boolean };
        added: void;
    }>();

    let quickTodoInput = "";
    let addingTodayTodo = false;
    let busyIds = new Set<string>();

    $: dailyDoneCount = dailyTasks.filter(t => t.checked).length;
    $: createdDoneCount = createdTasks.filter(t => t.checked).length;

    function applyChecked(list: TodayTodoItem[], id: string, checked: boolean): TodayTodoItem[] {
        return list
            .map(t => (t.id === id ? { ...t, checked } : t))
            .sort((a, b) => Number(a.checked) - Number(b.checked));
    }

    async function handleToggle(todo: TodayTodoItem, source: "daily" | "created", ev: MouseEvent): Promise<void> {
        ev.stopPropagation();
        if (busyIds.has(todo.id)) return;
        const nextChecked = !todo.checked;

        busyIds = new Set([...busyIds, todo.id]);
        if (source === "daily") {
            dailyTasks = applyChecked(dailyTasks, todo.id, nextChecked);
        } else {
            createdTasks = applyChecked(createdTasks, todo.id, nextChecked);
        }

        try {
            const ok = await toggleTodoBlock(todo.id, nextChecked);
            if (!ok) {
                if (source === "daily") {
                    dailyTasks = applyChecked(dailyTasks, todo.id, todo.checked);
                } else {
                    createdTasks = applyChecked(createdTasks, todo.id, todo.checked);
                }
                showMessage("更新任务状态失败，请点击跳转原文操作", 2500, "error");
            } else {
                dispatch("toggled", { id: todo.id, checked: nextChecked });
            }
        } finally {
            const next = new Set(busyIds);
            next.delete(todo.id);
            busyIds = next;
        }
    }

    async function handleQuickAdd(): Promise<void> {
        const clean = quickTodoInput.trim();
        if (!clean || addingTodayTodo) return;
        addingTodayTodo = true;
        try {
            const nbId = getLiveHeroSearchConfig().dailyNotebookId;
            const res = await appendToTodayDailyNote(`- [ ] ${clean}`, nbId);
            if (!res.ok) {
                showMessage(`创建今日任务失败：${res.error || "未知错误"}`, 3000, "error");
                return;
            }
            quickTodoInput = "";
            if (res.docId && !dailyNoteIds.includes(res.docId)) {
                dailyNoteIds = [res.docId, ...dailyNoteIds];
            }
            showMessage(`已添加到今日日记（${res.notebookName}）`, 1800);
            await fetchSyncPost("/api/sqlite/flushTransaction", {});
            dispatch("added");
        } finally {
            addingTodayTodo = false;
        }
    }
</script>

<div class="today-todos-wrap">
    <form class="today-quick-add" on:submit|preventDefault={() => void handleQuickAdd()}>
        <span class="today-quick-plus" aria-hidden="true">+</span>
        <input
            type="text"
            class="today-quick-input"
            autocomplete="off"
            disabled={addingTodayTodo}
            placeholder="添加任务到今日日记，回车创建…"
            bind:value={quickTodoInput}
        />
        {#if quickTodoInput.trim()}
            <button
                type="submit"
                class="today-quick-submit"
                disabled={addingTodayTodo}
                title="回车添加到今日日记"
            >
                {addingTodayTodo ? "…" : "↵"}
            </button>
        {/if}
    </form>

    {#if loading && dailyTasks.length === 0 && createdTasks.length === 0}
        <div class="today-empty">正在读取今日任务…</div>
    {:else}
        <section class="today-group">
            <div class="today-group-head">
                <span class="today-group-title">
                    <span>📅 今日日记</span>
                    <span class="today-group-stat">
                        {dailyTasks.length > 0 ? `${dailyDoneCount}/${dailyTasks.length}` : "0"}
                    </span>
                </span>
                {#if dailyNoteIds.length > 0}
                    <button
                        type="button"
                        class="today-group-link"
                        on:click={() => openRootDocument(app, dailyNoteIds[0])}
                        title="打开今日日记"
                    >
                        打开日记 ↗
                    </button>
                {/if}
            </div>

            {#if dailyTasks.length === 0}
                <div class="today-group-empty">今日日记暂无待办任务</div>
            {:else}
                <div class="today-grid">
                    {#each dailyTasks as todo (todo.id)}
                        <div class="today-item" class:is-checked={todo.checked}>
                            <button
                                type="button"
                                class="todo-check-btn"
                                class:is-checked={todo.checked}
                                disabled={busyIds.has(todo.id)}
                                on:click={(ev) => void handleToggle(todo, "daily", ev)}
                                title={todo.checked ? "取消完成" : "标记为已完成"}
                                aria-label={todo.checked ? `取消完成 ${todo.title}` : `完成待办 ${todo.title}`}
                                aria-pressed={todo.checked}
                            >
                                {#if todo.checked}✓{/if}
                            </button>
                            <button
                                type="button"
                                class="todo-jump-btn"
                                on:click={() => openJumpBlock(app, todo)}
                                title={`${todo.notebookName}${todo.hpath}`}
                            >
                                <span class="today-main">
                                    <span class="today-title">{todo.title}</span>
                                    {#if dailyNoteIds.length > 1}
                                        <span class="today-meta">{todo.notebookName}</span>
                                    {/if}
                                </span>
                            </button>
                        </div>
                    {/each}
                </div>
            {/if}
        </section>

        <section class="today-group">
            <div class="today-group-head">
                <span class="today-group-title">
                    <span>✦ 今日新建</span>
                    <span class="today-group-stat">
                        {createdTasks.length > 0 ? `${createdDoneCount}/${createdTasks.length}` : "0"}
                    </span>
                </span>
            </div>

            {#if createdTasks.length === 0}
                <div class="today-group-empty">其他文档暂无今日新建待办</div>
            {:else}
                <div class="today-grid">
                    {#each createdTasks as todo (todo.id)}
                        <div class="today-item" class:is-checked={todo.checked}>
                            <button
                                type="button"
                                class="todo-check-btn"
                                class:is-checked={todo.checked}
                                disabled={busyIds.has(todo.id)}
                                on:click={(ev) => void handleToggle(todo, "created", ev)}
                                title={todo.checked ? "取消完成" : "标记为已完成"}
                                aria-label={todo.checked ? `取消完成 ${todo.title}` : `完成待办 ${todo.title}`}
                                aria-pressed={todo.checked}
                            >
                                {#if todo.checked}✓{/if}
                            </button>
                            <button
                                type="button"
                                class="todo-jump-btn"
                                on:click={() => openJumpBlock(app, todo)}
                                title={`${todo.notebookName}${todo.hpath}`}
                            >
                                <span class="today-main">
                                    <span class="today-title">{todo.title}</span>
                                    <span class="today-meta">{todo.notebookName}{todo.hpath}</span>
                                </span>
                                {#if todo.created}
                                    <span class="today-time">{formatRelativeSiYuanTime(todo.created)}</span>
                                {/if}
                            </button>
                        </div>
                    {/each}
                </div>
            {/if}
        </section>
    {/if}
</div>

<style>
    .today-todos-wrap {
        display: flex;
        flex-direction: column;
        gap: 12px;
    }

    .today-quick-add {
        display: flex;
        align-items: center;
        gap: 8px;
        height: 34px;
        padding: 0 8px 0 11px;
        border-radius: var(--home-bento-radius-card);
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        box-shadow: var(--home-glass-specular);
        transition: border-color 0.15s ease, background 0.15s ease;
    }

    .today-quick-add:focus-within {
        border-color: var(--indexos-accent-primary);
        background: var(--home-glass-strong);
    }

    .today-quick-plus {
        font-size: 14px;
        font-weight: 600;
        color: var(--indexos-accent-primary);
        line-height: 1;
        flex-shrink: 0;
    }

    .today-quick-input {
        flex: 1;
        min-width: 0;
        height: 100%;
        border: none;
        background: transparent;
        color: var(--home-text-hero);
        font-family: inherit;
        font-size: 12.5px;
        outline: none;
        user-select: text;
    }

    .today-quick-input::placeholder {
        color: var(--home-text-sub);
        opacity: 0.78;
    }

    .today-quick-submit {
        height: 22px;
        padding: 0 8px;
        border: 1px solid var(--home-glass-border-strong);
        border-radius: 6px;
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-primary);
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
        flex-shrink: 0;
    }

    .today-group {
        display: flex;
        flex-direction: column;
        gap: 7px;
    }

    .today-group-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 0 2px;
    }

    .today-group-title {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 11.5px;
        font-weight: 700;
        color: var(--home-text-sub);
        letter-spacing: 0.01em;
    }

    .today-group-stat {
        padding: 1px 6px;
        border-radius: 999px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        font-weight: 600;
        color: var(--home-text-sub);
    }

    .today-group-link {
        padding: 2px 7px;
        border: 1px solid transparent;
        border-radius: 6px;
        background: transparent;
        color: var(--indexos-accent-primary);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.14s ease, border-color 0.14s ease;
    }

    .today-group-link:hover {
        background: var(--home-glass-soft);
        border-color: var(--home-glass-border);
    }

    .today-group-empty {
        padding: 9px 11px;
        border-radius: var(--home-bento-radius-card);
        border: 1px dashed var(--home-glass-border);
        font-size: 11.5px;
        color: var(--home-text-sub);
        opacity: 0.78;
    }

    .today-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(225px, 1fr));
        gap: 9px;
    }

    @container (max-width: 480px) {
        .today-grid {
            grid-template-columns: 1fr;
        }
    }

    .today-item {
        display: flex;
        align-items: center;
        gap: 9px;
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        padding: 8px 11px;
        border-radius: var(--home-bento-radius-card);
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        color: var(--indexos-text-main);
        transition: border-color 0.15s ease, background 0.15s ease, transform 0.14s ease, box-shadow 0.18s ease;
    }

    .today-item:hover {
        background: var(--home-glass-hover);
        border-color: var(--home-glass-border-hover);
        box-shadow: var(--home-glass-specular), var(--home-glass-shadow-hover);
        transform: translateY(-1.5px);
    }

    .today-item.is-checked {
        opacity: 0.62;
    }

    .today-item.is-checked .today-title {
        text-decoration: line-through;
        color: var(--home-text-sub);
    }

    .todo-check-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 18px;
        height: 18px;
        padding: 0;
        border-radius: 999px;
        border: 1.5px solid var(--home-glass-border-strong);
        background: var(--home-glass-soft);
        color: #FFFFFF;
        font-size: 11px;
        font-weight: 700;
        line-height: 1;
        flex-shrink: 0;
        cursor: pointer;
        transition: border-color 0.15s ease, background 0.15s ease, transform 0.12s ease;
    }

    .todo-check-btn:hover:not(:disabled) {
        border-color: var(--indexos-status-success);
        background: rgba(5, 150, 105, 0.16);
        transform: scale(1.1);
    }

    .todo-check-btn.is-checked {
        border-color: var(--indexos-status-success);
        background: var(--indexos-status-success);
    }

    .todo-check-btn.is-checked:hover:not(:disabled) {
        opacity: 0.86;
    }

    .todo-jump-btn {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 0;
        border: none;
        background: transparent;
        color: inherit;
        text-align: left;
        cursor: pointer;
    }

    .today-main {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    .today-title {
        font-size: 12.5px;
        font-weight: 600;
        color: var(--home-text-hero);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .today-meta {
        font-size: 10.5px;
        color: var(--home-text-sub);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .today-time {
        flex-shrink: 0;
        font-size: 10.5px;
        color: var(--home-text-sub);
        opacity: 0.82;
    }

    .today-empty {
        padding: 20px 12px;
        text-align: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }
</style>
