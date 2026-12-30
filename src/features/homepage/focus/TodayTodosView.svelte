<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import { fetchSyncPost, showMessage, type App } from "siyuan";
    import { formatRelativeSiYuanTime, type BlockJumpItem, type TodayTodoItem } from "../home-queries";
    import { appendToTodayDailyNote, openJumpBlock, openRootDocument, toggleTodoBlock } from "../home-actions";
    import { glanceBlock, glanceDoc, handleGlanceClick } from "../home-glance";
    import { getLiveHeroSearchConfig, homeClickOpenMode, ht, isGlanceDefaultForZone, notifyHomeDataChanged } from "../home-ui";
    import JumpCollectionPane from "../deck/JumpCollectionPane.svelte";

    export let app: App;
    export let loading = false;
    export let dailyNoteIds: string[] = [];
    export let dailyTasks: TodayTodoItem[] = [];
    export let createdTasks: TodayTodoItem[] = [];
    export let pendingTodos: BlockJumpItem[] = [];

    const dispatch = createEventDispatcher<{
        toggled: { id: string; checked: boolean };
        added: void;
    }>();

    type TaskSource = "daily" | "created" | "pending";
    interface UnifiedTodoRow {
        id: string;
        source: TaskSource;
        badge: "daily" | "created" | null;
        checked: boolean;
        title: string;
        notebookName: string;
        hpath: string;
        timeText: string;
        raw: BlockJumpItem;
    }

    let quickTodoInput = "";
    let addingTodayTodo = false;
    let busyIds = new Set<string>();

    // 合并全部任务为单一列表：今日日记优先于今日新建（严格只标一个），其余全库未完成无额外标注
    $: unifiedTasks = (() => {
        const seen = new Set<string>();
        const rows: UnifiedTodoRow[] = [];

        for (const t of dailyTasks) {
            if (seen.has(t.id)) continue;
            seen.add(t.id);
            rows.push({
                id: t.id,
                source: "daily",
                badge: "daily",
                checked: t.checked,
                title: t.title,
                notebookName: t.notebookName,
                hpath: t.hpath,
                timeText: t.created ? formatRelativeSiYuanTime(t.created) : "",
                raw: t
            });
        }

        for (const t of createdTasks) {
            if (seen.has(t.id)) continue;
            seen.add(t.id);
            rows.push({
                id: t.id,
                source: "created",
                badge: "created",
                checked: t.checked,
                title: t.title,
                notebookName: t.notebookName,
                hpath: t.hpath,
                timeText: t.created ? formatRelativeSiYuanTime(t.created) : "",
                raw: t
            });
        }

        for (const t of pendingTodos) {
            if (seen.has(t.id)) continue;
            seen.add(t.id);
            rows.push({
                id: t.id,
                source: "pending",
                badge: null,
                checked: false,
                title: t.title,
                notebookName: t.notebookName,
                hpath: t.hpath,
                timeText: t.updated ? formatRelativeSiYuanTime(t.updated) : "",
                raw: t
            });
        }

        // 未完成置顶（保持 日记 > 今日新建 > 全库待办 的优先级），已完成顺延其后
        rows.sort((a, b) => Number(a.checked) - Number(b.checked));
        return rows;
    })();

    function applyChecked(list: TodayTodoItem[], id: string, checked: boolean): TodayTodoItem[] {
        return list
            .map(t => (t.id === id ? { ...t, checked } : t))
            .sort((a, b) => Number(a.checked) - Number(b.checked));
    }

    async function handleToggle(row: UnifiedTodoRow, ev: MouseEvent): Promise<void> {
        ev.stopPropagation();
        if (busyIds.has(row.id)) return;
        const nextChecked = !row.checked;
        busyIds = new Set([...busyIds, row.id]);

        if (row.source === "pending") {
            try {
                const ok = await toggleTodoBlock(row.id, true);
                if (ok) {
                    pendingTodos = pendingTodos.filter(t => t.id !== row.id);
                    dispatch("toggled", { id: row.id, checked: true });
                    notifyHomeDataChanged("todo");
                } else {
                    showMessage(ht("勾选待办失败，请点击跳转原文操作", "Failed to toggle todo"), 2500, "error");
                }
            } finally {
                const next = new Set(busyIds);
                next.delete(row.id);
                busyIds = next;
            }
            return;
        }

        if (row.source === "daily") {
            dailyTasks = applyChecked(dailyTasks, row.id, nextChecked);
        } else {
            createdTasks = applyChecked(createdTasks, row.id, nextChecked);
        }

        try {
            const ok = await toggleTodoBlock(row.id, nextChecked);
            if (!ok) {
                if (row.source === "daily") {
                    dailyTasks = applyChecked(dailyTasks, row.id, row.checked);
                } else {
                    createdTasks = applyChecked(createdTasks, row.id, row.checked);
                }
                showMessage(ht("更新任务状态失败，请点击跳转原文操作", "Failed to update task"), 2500, "error");
            } else {
                dispatch("toggled", { id: row.id, checked: nextChecked });
                notifyHomeDataChanged("todo");
            }
        } finally {
            const next = new Set(busyIds);
            next.delete(row.id);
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
            notifyHomeDataChanged("todo");
        } finally {
            addingTodayTodo = false;
        }
    }
</script>

<JumpCollectionPane
    items={unifiedTasks}
    {loading}
    loadingText={ht("正在读取待办任务…", "Loading todos…")}
    emptyText={ht("暂无待办任务，可在上方直接回车新建", "No open todos — type above to add")}
>
    <form
        slot="toolbar"
        class="today-quick-add"
        on:submit|preventDefault={() => void handleQuickAdd()}
    >
        <span class="today-quick-plus" aria-hidden="true">+</span>
        <input
            type="text"
            class="today-quick-input"
            autocomplete="off"
            disabled={addingTodayTodo}
            placeholder={ht("添加任务到今日日记，回车创建…", "Add task to today's daily note…")}
            bind:value={quickTodoInput}
        />
        {#if quickTodoInput.trim()}
            <button
                type="submit"
                class="today-quick-submit"
                disabled={addingTodayTodo}
                title={ht("回车添加到今日日记", "Add to daily note")}
            >
                {addingTodayTodo ? "…" : "↵"}
            </button>
        {/if}
    </form>

    <svelte:fragment slot="toolbar-right">
        {#if dailyNoteIds.length > 0}
            <button
                type="button"
                class="today-daily-btn"
                on:click={(ev) => handleGlanceClick(ev, () => glanceDoc(app, dailyNoteIds[0], ht("今日日记", "Daily Note")), () => openRootDocument(app, dailyNoteIds[0]))}
                title={isGlanceDefaultForZone($homeClickOpenMode)
                    ? ht("点击悬浮预览今日日记 · ⌥+点击打开页签", "Click to Glance daily note · Alt+Click to open tab")
                    : ht("打开今日日记（⌥+点击悬浮预览）", "Open daily note (Alt+Click to Glance)")}
            >
                {ht("日记 ↗", "Daily ↗")}
            </button>
        {/if}
    </svelte:fragment>

    <div
        slot="item"
        let:item
        class="ix-bento-item ix-todo-item today-item"
        class:is-checked={item.checked}
    >
        <button
            type="button"
            class="ix-todo-check"
            class:is-checked={item.checked}
            disabled={busyIds.has(item.id)}
            on:click={(ev) => void handleToggle(item, ev)}
            title={item.checked ? ht("取消完成", "Mark open") : ht("标记为已完成", "Complete")}
            aria-label={item.checked ? `取消完成 ${item.title}` : `完成待办 ${item.title}`}
            aria-pressed={item.checked}
        >
            {#if item.checked}✓{/if}
        </button>
        <button
            type="button"
            class="ix-todo-jump"
            on:click={(ev) => handleGlanceClick(ev, () => glanceBlock(app, item.raw), () => openJumpBlock(app, item.raw))}
            title={`${item.notebookName}${item.hpath}`}
        >
            <span class="ix-bento-main">
                <span class="today-title-row">
                    <span class="ix-bento-item-title">{item.title}</span>
                    {#if item.badge === "daily"}
                        <span class="today-tag is-daily">{ht("今日日记", "Daily")}</span>
                    {:else if item.badge === "created"}
                        <span class="today-tag is-created">{ht("今日新建", "Today")}</span>
                    {/if}
                </span>
                <span class="ix-bento-item-meta">{item.notebookName}{item.hpath}</span>
            </span>
            {#if item.timeText}
                <span class="ix-bento-item-time">{item.timeText}</span>
            {/if}
        </button>
    </div>
</JumpCollectionPane>

<style>
    .today-quick-add {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 7px;
        height: 28px;
        padding: 0 6px 0 10px;
        border-radius: 7px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        box-shadow: var(--home-glass-specular);
        transition: border-color 0.15s ease, background 0.15s ease;
    }

    .today-quick-add:focus-within {
        border-color: var(--deck-accent, var(--index-accent-primary));
        background: var(--home-glass-strong);
    }

    .today-quick-plus {
        font-size: 13px;
        font-weight: 700;
        color: var(--deck-chip-text, var(--index-accent-primary));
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
        font-size: 12px;
        outline: none;
        user-select: text;
    }

    .today-quick-input::placeholder {
        color: var(--home-text-sub);
        opacity: 0.78;
    }

    .today-quick-submit {
        height: 20px;
        padding: 0 7px;
        border: 1px solid var(--home-glass-border-strong);
        border-radius: 5px;
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--index-accent-primary));
        font-size: 10.5px;
        font-weight: 700;
        cursor: pointer;
        flex-shrink: 0;
    }

    .today-daily-btn {
        height: 24px;
        padding: 0 8px;
        border: 1px solid var(--home-glass-border);
        border-radius: 6px;
        background: var(--home-glass-soft);
        color: var(--deck-chip-text, var(--index-accent-primary));
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
        transition: background 0.14s ease, border-color 0.14s ease;
    }

    .today-daily-btn:hover {
        background: var(--home-glass-strong);
        border-color: var(--deck-accent, var(--index-accent-primary));
    }

    .today-title-row {
        display: flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
    }

    .today-title-row :global(.ix-bento-item-title) {
        flex: 0 1 auto;
        min-width: 0;
    }

    .today-tag {
        flex-shrink: 0;
        padding: 1px 5px;
        border-radius: 4px;
        font-size: 9.5px;
        font-weight: 700;
        line-height: 1.35;
        white-space: nowrap;
    }

    .today-tag.is-daily {
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--index-accent-badge-text));
    }

    .today-tag.is-created {
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
        color: var(--home-text-sub);
    }

    .today-item.is-checked {
        opacity: 0.58;
    }

    .today-item.is-checked :global(.ix-bento-item-title) {
        text-decoration: line-through;
        color: var(--home-text-sub);
    }
</style>
