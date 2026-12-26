<script context="module" lang="ts">
    export type { FocusTabKind, FocusTabItem } from "./focus/focus-types";
</script>

<script lang="ts">
    import { onMount } from "svelte";
    import { fetchSyncPost, showMessage, type App } from "siyuan";
    import {
        fetchBlocksByBookmark,
        fetchBlocksBySiYuanTag,
        fetchPendingTodos,
        fetchRecentDocuments,
        fetchRootDocuments,
        fetchTodayTodos,
        fetchWorkspaceBookmarks,
        fetchWorkspaceSiYuanTags,
        formatRelativeSiYuanTime,
        type BlockJumpItem,
        type RootDocItem,
        type TodayTodoItem,
        type WorkspaceDocSummary,
        type WorkspaceNamedCount
    } from "./home-queries";
    import { openJumpBlock, openRootDocument, toggleTodoBlock } from "./home-actions";
    import {
        TODAY_TODOS_TAB,
        TODOS_TAB,
        getActiveTabDrag,
        getTabIcon,
        isFreshlyEdited,
        makeSpecificTab,
        parseFocusConfig,
        setActiveTabDrag,
        statusTone,
        type FocusTabItem
    } from "./focus/focus-types";
    import FocusBlockGrid from "./focus/FocusBlockGrid.svelte";
    import TodayTodosView from "./focus/TodayTodosView.svelte";
    import BookmarkTagExplorer from "./focus/BookmarkTagExplorer.svelte";
    import AddFocusTabModal from "./focus/AddFocusTabModal.svelte";

    export let app: App;
    export let blockId = "";
    export let pluginName = "siyuan-plugins-index";
    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;
    export let getHomeDocId: (() => string) | undefined = undefined;

    const initial = parseFocusConfig(content);
    let tabs: FocusTabItem[] = initial.tabs;
    let activeTabId = initial.activeTabId;
    let limit = initial.limit;

    let recentItems: WorkspaceDocSummary[] = [];
    let todayDailyNoteIds: string[] = [];
    let todayDailyTasks: TodayTodoItem[] = [];
    let todayCreatedTasks: TodayTodoItem[] = [];
    let todoItems: BlockJumpItem[] = [];
    let allBookmarks: WorkspaceNamedCount[] = [];
    let allTags: WorkspaceNamedCount[] = [];
    let drillBookmark: string | null = null;
    let drillTag: string | null = null;
    let drillBlocks: Record<string, BlockJumpItem[]> = {};
    let drillLoading = false;
    let rootItems: RootDocItem[] = [];
    let completingTodoIds = new Set<string>();
    let blockItemsByTabId: Record<string, BlockJumpItem[]> = {};
    let selectedRootTag = "__all__";
    let loading = true;

    let panelEl: HTMLElement | null = null;
    let draggingTabId: string | null = null;
    let draggingOverviewKey: string | null = null;
    let dragOverTabId: string | null = null;
    let tabBarDropHover = false;
    let mergeHover = false;
    let addModalOpen = false;

    function persistConfig(): void {
        setContent?.(JSON.stringify({ tabs, activeTabId, limit }));
    }

    $: activeTabObj = tabs.find(t => t.id === activeTabId) || tabs[0];
    $: existingTabIds = new Set(tabs.map(t => t.id));
    $: todayPendingCount =
        todayDailyTasks.filter(t => !t.checked).length +
        todayCreatedTasks.filter(t => !t.checked).length;

    $: rootTagOptions = (() => {
        const countMap = new Map<string, number>();
        for (const item of rootItems) {
            const key = item.primaryTag.toLowerCase();
            countMap.set(key, (countMap.get(key) || 0) + 1);
        }
        return Array.from(countMap.entries())
            .sort((a, b) => (a[0] === "root" ? -1 : b[0] === "root" ? 1 : b[1] - a[1] || a[0].localeCompare(b[0])))
            .map(([tag, count]) => ({ tag, count }));
    })();

    $: if (selectedRootTag !== "__all__" && !rootTagOptions.some(t => t.tag === selectedRootTag)) {
        selectedRootTag = "__all__";
    }

    $: filteredRootItems = selectedRootTag === "__all__"
        ? rootItems
        : rootItems.filter(item => item.primaryTag.toLowerCase() === selectedRootTag);

    $: activeBlockItems = activeTabObj ? (blockItemsByTabId[activeTabObj.id] || []) : [];
    $: activeDrillKey = activeTabObj?.kind === "bookmarks" && drillBookmark
        ? `bookmark:${drillBookmark}`
        : activeTabObj?.kind === "tags" && drillTag
            ? `tag:${drillTag}`
            : "";
    $: activeDrillItems = activeDrillKey ? (drillBlocks[activeDrillKey] || []) : [];

    async function loadTabData(tab: FocusTabItem): Promise<void> {
        if (tab.kind === "recent") {
            recentItems = await fetchRecentDocuments(limit, getHomeDocId?.() || "");
        } else if (tab.kind === "today-todos") {
            const data = await fetchTodayTodos(40);
            todayDailyNoteIds = data.dailyNoteIds;
            todayDailyTasks = data.dailyNoteTasks;
            todayCreatedTasks = data.createdTodayTasks;
        } else if (tab.kind === "todos") {
            todoItems = await fetchPendingTodos(24);
        } else if (tab.kind === "bookmarks") {
            allBookmarks = await fetchWorkspaceBookmarks();
            if (drillBookmark && !allBookmarks.some(b => b.name === drillBookmark)) {
                drillBookmark = null;
            } else if (drillBookmark) {
                const list = await fetchBlocksByBookmark(drillBookmark, 24);
                drillBlocks = { ...drillBlocks, [`bookmark:${drillBookmark}`]: list };
            }
        } else if (tab.kind === "tags") {
            allTags = await fetchWorkspaceSiYuanTags();
            if (drillTag && !allTags.some(t => t.name === drillTag)) {
                drillTag = null;
            } else if (drillTag) {
                const list = await fetchBlocksBySiYuanTag(drillTag, 24);
                drillBlocks = { ...drillBlocks, [`tag:${drillTag}`]: list };
            }
        } else if (tab.kind === "spaces") {
            rootItems = await fetchRootDocuments();
        } else if (tab.kind === "bookmark" && tab.value) {
            const list = await fetchBlocksByBookmark(tab.value, 24);
            blockItemsByTabId = { ...blockItemsByTabId, [tab.id]: list };
        } else if (tab.kind === "tag" && tab.value) {
            const list = await fetchBlocksBySiYuanTag(tab.value, 24);
            blockItemsByTabId = { ...blockItemsByTabId, [tab.id]: list };
        }
    }

    export async function refresh(): Promise<void> {
        loading = true;
        try {
            await Promise.all(tabs.map(t => loadTabData(t)));
        } finally {
            loading = false;
        }
    }

    function switchTab(id: string): void {
        if (activeTabId === id) return;
        activeTabId = id;
        persistConfig();
        const target = tabs.find(t => t.id === id);
        if (!target) return;
        if ((target.kind === "bookmark" || target.kind === "tag") && !blockItemsByTabId[id]) {
            void loadTabData(target);
        } else if (target.kind === "bookmarks" && allBookmarks.length === 0) {
            void loadTabData(target);
        } else if (target.kind === "tags" && allTags.length === 0) {
            void loadTabData(target);
        }
    }

    function addTabAndActivate(item: FocusTabItem): void {
        if (!tabs.some(t => t.id === item.id)) {
            tabs = [...tabs, item];
        }
        activeTabId = item.id;
        persistConfig();
        addModalOpen = false;
        void loadTabData(item);
    }

    async function removeTabOrDeleteBlock(tabId: string): Promise<void> {
        const remaining = tabs.filter(t => t.id !== tabId);
        if (remaining.length === 0) {
            if (blockId) {
                await fetchSyncPost("/api/block/deleteBlock", { id: blockId });
            }
            return;
        }
        tabs = remaining;
        if (activeTabId === tabId) {
            activeTabId = remaining[0].id;
        }
        persistConfig();
    }

    async function openOverviewDrill(kind: "bookmark" | "tag", name: string): Promise<void> {
        if (kind === "bookmark") {
            drillBookmark = name;
        } else {
            drillTag = name;
        }
        const key = `${kind}:${name}`;
        drillLoading = !drillBlocks[key];
        try {
            const list = kind === "bookmark"
                ? await fetchBlocksByBookmark(name, 24)
                : await fetchBlocksBySiYuanTag(name, 24);
            drillBlocks = { ...drillBlocks, [key]: list };
        } finally {
            drillLoading = false;
        }
    }

    function pinSpecificOverviewTab(kind: "bookmark" | "tag", name: string): void {
        const item = makeSpecificTab(kind, name);
        if (drillBlocks[item.id]) {
            blockItemsByTabId = { ...blockItemsByTabId, [item.id]: drillBlocks[item.id] };
        }
        addTabAndActivate(item);
    }

    function handleTodayTodoToggled(ev: CustomEvent<{ id: string; checked: boolean }>): void {
        if (!tabs.some(t => t.kind === "todos")) return;
        if (ev.detail.checked) {
            todoItems = todoItems.filter(t => t.id !== ev.detail.id);
        } else {
            void loadTabData(TODOS_TAB);
        }
    }

    async function handleTodayTodoAdded(): Promise<void> {
        await loadTabData(TODAY_TODOS_TAB);
        if (tabs.some(t => t.kind === "todos")) {
            await loadTabData(TODOS_TAB);
        }
    }

    async function handleCompleteTodo(todo: BlockJumpItem, ev: MouseEvent): Promise<void> {
        ev.stopPropagation();
        if (completingTodoIds.has(todo.id)) return;
        completingTodoIds = new Set([...completingTodoIds, todo.id]);
        try {
            const ok = await toggleTodoBlock(todo.id, true);
            if (ok) {
                todoItems = todoItems.filter(t => t.id !== todo.id);
                if (tabs.some(t => t.kind === "today-todos")) {
                    void loadTabData(TODAY_TODOS_TAB);
                }
                showMessage(`已完成：${todo.title.slice(0, 24)}`, 2000);
            } else {
                showMessage("勾选失败，请点击跳转原文操作", 2500, "error");
            }
        } finally {
            const next = new Set(completingTodoIds);
            next.delete(todo.id);
            completingTodoIds = next;
        }
    }

    // ─── 页签与总览芯片拖拽（同块排序 / 拖入页签栏固定 / 拖出拆分为独立卡 / 跨卡合并） ───

    function spawnTabInSelf(spawned: FocusTabItem, insertAfterTabId?: string): void {
        if (!tabs.some(t => t.id === spawned.id)) {
            const next = [...tabs];
            const toIdx = insertAfterTabId ? next.findIndex(t => t.id === insertAfterTabId) : -1;
            next.splice(toIdx === -1 ? next.length : toIdx + 1, 0, spawned);
            tabs = next;
            activeTabId = spawned.id;
            persistConfig();
            if (drillBlocks[spawned.id]) {
                blockItemsByTabId = { ...blockItemsByTabId, [spawned.id]: drillBlocks[spawned.id] };
            }
            void loadTabData(spawned);
        }
    }

    function handleTabDragStart(tab: FocusTabItem, ev: DragEvent): void {
        draggingTabId = tab.id;
        setActiveTabDrag({
            sourceBlockId: blockId,
            tab,
            droppedInTarget: false,
            removeTabFromSource: () => removeTabOrDeleteBlock(tab.id)
        });
        if (ev.dataTransfer) {
            ev.dataTransfer.effectAllowed = "move";
            ev.dataTransfer.setData("text/x-indexos-home-tab", tab.id);
        }
    }

    function handleTabDragOver(targetTabId: string, ev: DragEvent): void {
        const drag = getActiveTabDrag();
        if (!drag || drag.sourceBlockId !== blockId) return;
        if (drag.spawnOnly) {
            if (!tabs.some(t => t.id === drag.tab.id)) {
                ev.preventDefault();
                if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
                dragOverTabId = targetTabId;
                tabBarDropHover = true;
            }
            return;
        }
        if (drag.tab.id !== targetTabId) {
            ev.preventDefault();
            if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
            dragOverTabId = targetTabId;
        }
    }

    function handleTabDrop(targetTabId: string, ev: DragEvent): void {
        const drag = getActiveTabDrag();
        if (!drag || drag.sourceBlockId !== blockId) return;
        ev.preventDefault();
        ev.stopPropagation();

        if (drag.spawnOnly) {
            spawnTabInSelf(drag.tab, targetTabId);
            drag.droppedInTarget = true;
            dragOverTabId = null;
            tabBarDropHover = false;
            return;
        }

        const fromIdx = tabs.findIndex(t => t.id === drag.tab.id);
        const toIdx = tabs.findIndex(t => t.id === targetTabId);
        if (fromIdx !== -1 && toIdx !== -1 && fromIdx !== toIdx) {
            const next = [...tabs];
            const [moved] = next.splice(fromIdx, 1);
            next.splice(toIdx, 0, moved);
            tabs = next;
            persistConfig();
        }
        drag.droppedInTarget = true;
        dragOverTabId = null;
    }

    function canAcceptTabBarSpawn(): boolean {
        const drag = getActiveTabDrag();
        return Boolean(drag?.spawnOnly && drag.sourceBlockId === blockId && !tabs.some(t => t.id === drag.tab.id));
    }

    function handleTabBarDragOver(ev: DragEvent): void {
        if (!canAcceptTabBarSpawn()) return;
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
        tabBarDropHover = true;
    }

    function handleTabBarDragLeave(ev: DragEvent): void {
        if (!tabBarDropHover) return;
        const container = ev.currentTarget as HTMLElement | null;
        const related = ev.relatedTarget as Node | null;
        if (!container || !related || !container.contains(related)) {
            tabBarDropHover = false;
        }
    }

    function handleTabBarDrop(ev: DragEvent): void {
        tabBarDropHover = false;
        dragOverTabId = null;
        const drag = getActiveTabDrag();
        if (!drag || !canAcceptTabBarSpawn()) return;
        ev.preventDefault();
        ev.stopPropagation();
        drag.droppedInTarget = true;
        spawnTabInSelf(drag.tab);
    }

    function canAcceptExternalTab(): boolean {
        const drag = getActiveTabDrag();
        return Boolean(drag && drag.sourceBlockId !== blockId && !tabs.some(t => t.id === drag.tab.id));
    }

    function handlePanelDragOver(ev: DragEvent): void {
        if (!canAcceptExternalTab()) return;
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
        mergeHover = true;
    }

    function handlePanelDragLeave(ev: DragEvent): void {
        if (!mergeHover || !panelEl) return;
        const related = ev.relatedTarget as Node | null;
        if (!related || !panelEl.contains(related)) {
            mergeHover = false;
        }
    }

    async function handlePanelDrop(ev: DragEvent): Promise<void> {
        mergeHover = false;
        const drag = getActiveTabDrag();
        if (!drag || !canAcceptExternalTab()) return;
        ev.preventDefault();
        ev.stopPropagation();

        drag.droppedInTarget = true;
        tabs = [...tabs, drag.tab];
        activeTabId = drag.tab.id;
        persistConfig();
        await drag.removeTabFromSource();
        void loadTabData(drag.tab);
    }

    async function tearOffTabOutside(tab: FocusTabItem, ev: DragEvent, removeFromSelf: boolean): Promise<void> {
        if (!blockId || !panelEl) return;
        if (ev.clientX === 0 && ev.clientY === 0) return;
        const rect = panelEl.getBoundingClientRect();
        const margin = 16;
        const outside =
            ev.clientX < rect.left - margin ||
            ev.clientX > rect.right + margin ||
            ev.clientY < rect.top - margin ||
            ev.clientY > rect.bottom + margin;
        if (!outside) return;

        if (removeFromSelf) {
            await removeTabOrDeleteBlock(tab.id);
        }
        const payload = JSON.stringify({ tabs: [tab], activeTabId: tab.id, limit });
        const md = `;;;${pluginName}/recent-focus\n${payload}\n;;;`;
        await fetchSyncPost("/api/block/insertBlock", {
            dataType: "markdown",
            data: md,
            ...(ev.clientY < rect.top ? { nextID: blockId } : { previousID: blockId })
        });
    }

    async function handleTabDragEnd(ev: DragEvent): Promise<void> {
        const drag = getActiveTabDrag();
        setActiveTabDrag(null);
        draggingTabId = null;
        dragOverTabId = null;
        mergeHover = false;

        if (!drag || drag.droppedInTarget || drag.sourceBlockId !== blockId || tabs.length <= 1) return;
        await tearOffTabOutside(drag.tab, ev, true);
    }

    function handleOverviewDragStart(kind: "bookmark" | "tag", name: string, ev: DragEvent): void {
        const tab = makeSpecificTab(kind, name);
        draggingOverviewKey = tab.id;
        setActiveTabDrag({
            sourceBlockId: blockId,
            tab,
            spawnOnly: true,
            droppedInTarget: false,
            removeTabFromSource: async () => {}
        });
        if (ev.dataTransfer) {
            ev.dataTransfer.effectAllowed = "copyMove";
            ev.dataTransfer.setData("text/x-indexos-home-tab", tab.id);
        }
    }

    async function handleOverviewDragEnd(ev: DragEvent): Promise<void> {
        const drag = getActiveTabDrag();
        setActiveTabDrag(null);
        draggingOverviewKey = null;
        dragOverTabId = null;
        tabBarDropHover = false;
        mergeHover = false;

        if (!drag || drag.droppedInTarget || drag.sourceBlockId !== blockId) return;
        await tearOffTabOutside(drag.tab, ev, false);
    }

    onMount(() => {
        void refresh();
    });
</script>

<div
    bind:this={panelEl}
    class="focus-panel indexos-glass-panel"
    class:merge-hover={mergeHover}
    on:dragover={handlePanelDragOver}
    on:dragleave={handlePanelDragLeave}
    on:drop={(ev) => void handlePanelDrop(ev)}
>
    <header
        class="focus-header"
        on:dragover={handleTabBarDragOver}
        on:dragleave={handleTabBarDragLeave}
        on:drop={handleTabBarDrop}
    >
        <div class="tabs-bar-wrap">
            <div class="focus-tabs" class:is-spawn-target={tabBarDropHover} role="tablist">
                {#each tabs as tab (tab.id)}
                    <button
                        type="button"
                        role="tab"
                        draggable="true"
                        class="focus-tab"
                        class:active={activeTabId === tab.id}
                        class:is-dragging={draggingTabId === tab.id}
                        class:is-drag-over={dragOverTabId === tab.id}
                        aria-selected={activeTabId === tab.id}
                        title={tabs.length > 1 ? "拖动可调整顺序，拖出卡片外可拆分为独立块" : "拖入另一个展示卡片可合并为页签"}
                        on:click={() => switchTab(tab.id)}
                        on:dragstart={(ev) => handleTabDragStart(tab, ev)}
                        on:dragover={(ev) => handleTabDragOver(tab.id, ev)}
                        on:dragleave={() => { if (dragOverTabId === tab.id) dragOverTabId = null; }}
                        on:drop={(ev) => handleTabDrop(tab.id, ev)}
                        on:dragend={(ev) => void handleTabDragEnd(ev)}
                    >
                        <span class="drag-grip" aria-hidden="true">⋮⋮</span>
                        <span>{getTabIcon(tab)} {tab.label}</span>
                        {#if tab.kind === "spaces" && rootItems.length > 0}
                            <span class="tab-count">{rootItems.length}</span>
                        {:else if tab.kind === "today-todos" && todayPendingCount > 0}
                            <span class="tab-count">{todayPendingCount}</span>
                        {:else if tab.kind === "todos" && todoItems.length > 0}
                            <span class="tab-count">{todoItems.length}</span>
                        {:else if tab.kind === "bookmarks" && allBookmarks.length > 0}
                            <span class="tab-count">{allBookmarks.length}</span>
                        {:else if tab.kind === "tags" && allTags.length > 0}
                            <span class="tab-count">{allTags.length}</span>
                        {:else if (tab.kind === "bookmark" || tab.kind === "tag") && (blockItemsByTabId[tab.id]?.length || 0) > 0}
                            <span class="tab-count">{blockItemsByTabId[tab.id].length}</span>
                        {/if}
                        <span
                            class="tab-close-btn indexos-home-edit-only"
                            role="button"
                            tabindex="0"
                            title="移除此页签"
                            aria-label={`移除 ${tab.label}`}
                            on:click|stopPropagation={() => void removeTabOrDeleteBlock(tab.id)}
                            on:keydown|stopPropagation={(ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); void removeTabOrDeleteBlock(tab.id); } }}
                        >
                            ×
                        </span>
                    </button>
                {/each}
            </div>

            <button
                type="button"
                class="tab-add-btn indexos-home-edit-only"
                on:click={() => { addModalOpen = true; }}
                title="添加书签、标签或内置页签"
                aria-label="添加页签"
            >
                +
            </button>
        </div>

        <div class="header-right">
            {#if tabBarDropHover}
                <span class="merge-hint">+ 松开固定为页签</span>
            {:else if mergeHover}
                <span class="merge-hint">+ 松开合并为页签</span>
            {/if}
            <button
                type="button"
                class="refresh-btn"
                on:click={() => void refresh()}
                disabled={loading}
                title="刷新"
                aria-label="刷新"
            >
                {loading ? "…" : "↻"}
            </button>
        </div>
    </header>

    {#if activeTabObj?.kind === "spaces" && rootTagOptions.length > 1}
        <div class="subtag-bar">
            <button
                type="button"
                class="subtag-chip"
                class:active={selectedRootTag === "__all__"}
                on:click={() => { selectedRootTag = "__all__"; }}
            >
                全部 <span class="chip-num">{rootItems.length}</span>
            </button>
            {#each rootTagOptions as opt (opt.tag)}
                <button
                    type="button"
                    class="subtag-chip"
                    class:active={selectedRootTag === opt.tag}
                    on:click={() => { selectedRootTag = opt.tag; }}
                >
                    #{opt.tag} <span class="chip-num">{opt.count}</span>
                </button>
            {/each}
        </div>
    {/if}

    <div class="focus-body">
        {#key activeTabId}
            <div class="focus-tab-pane">
                {#if activeTabObj?.kind === "recent"}
                    {#if loading && recentItems.length === 0}
                        <div class="focus-empty">正在读取…</div>
                    {:else if recentItems.length === 0}
                        <div class="focus-empty">暂无最近编辑文档</div>
                    {:else}
                        <div class="focus-grid">
                            {#each recentItems as doc, idx (doc.id)}
                                {@const isFresh = idx === 0 && isFreshlyEdited(doc.updated)}
                                <button
                                    type="button"
                                    class="focus-item"
                                    class:is-fresh={isFresh}
                                    on:click={() => openRootDocument(app, doc.id)}
                                    title={`${doc.notebookName}${doc.hpath}`}
                                >
                                    <span class="focus-icon">
                                        {#if doc.iconIsImage}
                                            <img src={`/emojis/${doc.iconText}`} alt="" />
                                        {:else}
                                            {doc.iconText || "📄"}
                                        {/if}
                                    </span>
                                    <span class="focus-main">
                                        <span class="focus-title">{doc.title}</span>
                                        <span class="focus-meta">{doc.notebookName}</span>
                                    </span>
                                    {#if doc.updated}
                                        <span class="focus-time" class:is-fresh={isFresh}>
                                            {#if isFresh}
                                                <span class="fresh-dot" aria-hidden="true"></span>
                                            {/if}
                                            {formatRelativeSiYuanTime(doc.updated)}
                                        </span>
                                    {/if}
                                </button>
                            {/each}
                        </div>
                    {/if}
                {:else if activeTabObj?.kind === "today-todos"}
                    <TodayTodosView
                        {app}
                        {loading}
                        bind:dailyNoteIds={todayDailyNoteIds}
                        bind:dailyTasks={todayDailyTasks}
                        bind:createdTasks={todayCreatedTasks}
                        on:toggled={handleTodayTodoToggled}
                        on:added={() => void handleTodayTodoAdded()}
                    />
                {:else if activeTabObj?.kind === "todos"}
                    {#if loading && todoItems.length === 0}
                        <div class="focus-empty">正在扫描未完成待办…</div>
                    {:else if todoItems.length === 0}
                        <div class="focus-empty">太棒了，当前没有未完成的待办事项</div>
                    {:else}
                        <div class="focus-grid">
                            {#each todoItems as todo (todo.id)}
                                <div class="focus-item todo-item">
                                    <button
                                        type="button"
                                        class="todo-check-btn"
                                        disabled={completingTodoIds.has(todo.id)}
                                        on:click={(ev) => void handleCompleteTodo(todo, ev)}
                                        title="标记为已完成"
                                        aria-label={`完成待办 ${todo.title}`}
                                    ></button>
                                    <button
                                        type="button"
                                        class="todo-jump-btn"
                                        on:click={() => openJumpBlock(app, todo)}
                                        title={`${todo.notebookName}${todo.hpath}`}
                                    >
                                        <span class="focus-main">
                                            <span class="focus-title">{todo.title}</span>
                                            <span class="focus-meta">{todo.notebookName}{todo.hpath}</span>
                                        </span>
                                        {#if todo.updated}
                                            <span class="focus-time">{formatRelativeSiYuanTime(todo.updated)}</span>
                                        {/if}
                                    </button>
                                </div>
                            {/each}
                        </div>
                    {/if}
                {:else if activeTabObj?.kind === "spaces"}
                    {#if loading && rootItems.length === 0}
                        <div class="focus-empty">正在扫描核心空间…</div>
                    {:else if filteredRootItems.length === 0}
                        <div class="focus-empty">暂无带有 <code>#root</code> 标签的核心空间文档</div>
                    {:else}
                        <div class="focus-grid">
                            {#each filteredRootItems as item (item.id)}
                                <button
                                    type="button"
                                    class="focus-item"
                                    on:click={() => openRootDocument(app, item.id)}
                                    title={item.desc ? `${item.desc} (${item.notebookName}${item.hpath})` : `${item.notebookName}${item.hpath}`}
                                >
                                    <span class="focus-icon">
                                        {#if item.iconIsImage}
                                            <img src={`/emojis/${item.iconText}`} alt="" />
                                        {:else}
                                            {item.iconText || "◈"}
                                        {/if}
                                    </span>
                                    <span class="focus-main">
                                        <span class="focus-title-row">
                                            <span class="focus-title">{item.title}</span>
                                            {#if item.status}
                                                <span class={`status-dot tone-${statusTone(item.status)}`} title={item.status}></span>
                                            {/if}
                                        </span>
                                        <span class="focus-meta-row">
                                            {#if item.subtag}
                                                <span class="space-tag">#{item.primaryTag}</span>
                                            {/if}
                                            {#if item.domain}
                                                <span class="space-domain">{item.domain}</span>
                                            {:else}
                                                <span class="space-nb">{item.notebookName}</span>
                                            {/if}
                                        </span>
                                    </span>
                                    {#if item.updated}
                                        <span class="focus-time">{formatRelativeSiYuanTime(item.updated)}</span>
                                    {/if}
                                </button>
                            {/each}
                        </div>
                    {/if}
                {:else if activeTabObj && (activeTabObj.kind === "bookmarks" || activeTabObj.kind === "tags")}
                    {@const isTagsOverview = activeTabObj.kind === "tags"}
                    {@const itemKind = isTagsOverview ? "tag" : "bookmark"}
                    <BookmarkTagExplorer
                        {app}
                        kind={itemKind}
                        entries={isTagsOverview ? allTags : allBookmarks}
                        selectedName={isTagsOverview ? drillTag : drillBookmark}
                        drillItems={activeDrillItems}
                        {loading}
                        {drillLoading}
                        draggingKey={draggingOverviewKey}
                        pinnedTabIds={existingTabIds}
                        onSelect={(name) => void openOverviewDrill(itemKind, name)}
                        onBack={() => { if (isTagsOverview) drillTag = null; else drillBookmark = null; }}
                        onPin={(name) => pinSpecificOverviewTab(itemKind, name)}
                        onDragStart={(name, ev) => handleOverviewDragStart(itemKind, name, ev)}
                        onDragEnd={(ev) => void handleOverviewDragEnd(ev)}
                    />
                {:else if activeTabObj && (activeTabObj.kind === "bookmark" || activeTabObj.kind === "tag")}
                    <FocusBlockGrid
                        {app}
                        items={activeBlockItems}
                        {loading}
                        emptyText={`暂无属于 ${activeTabObj.kind === "bookmark" ? `书签「${activeTabObj.value}」` : `标签 #${activeTabObj.value}#`} 的块`}
                    />
                {/if}
            </div>
        {/key}
    </div>
</div>

{#if addModalOpen}
    <AddFocusTabModal
        {existingTabIds}
        on:close={() => { addModalOpen = false; }}
        on:add={(ev) => addTabAndActivate(ev.detail)}
    />
{/if}

<style>
    .focus-panel {
        display: flex;
        flex-direction: column;
        width: 100%;
        overflow: hidden;
        user-select: none;
        font-family: var(--b3-font-family);
    }

    .focus-panel.merge-hover {
        border-color: var(--indexos-accent-primary);
        box-shadow: var(--home-glass-specular), 0 0 0 2px var(--indexos-accent-glow), var(--home-glass-shadow-hover);
    }

    .focus-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        min-height: var(--home-bento-header-height);
        padding: 7px var(--home-bento-px);
        box-sizing: border-box;
        border-bottom: 1px solid var(--home-glass-divider);
    }

    .tabs-bar-wrap {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        min-width: 0;
    }

    .focus-tabs {
        display: inline-flex;
        flex-wrap: wrap;
        gap: 3px;
        padding: 2px;
        border-radius: 8px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
        transition: border-color 0.14s ease, box-shadow 0.14s ease;
    }

    .focus-tabs.is-spawn-target {
        border-color: var(--indexos-accent-primary);
        box-shadow: 0 0 0 2px var(--indexos-accent-glow);
    }

    .focus-tab {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 26px;
        padding: 0 10px 0 8px;
        border: 1px solid transparent;
        border-radius: 6px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 12px;
        font-weight: 600;
        cursor: grab;
        transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
    }

    .focus-tab:active {
        cursor: grabbing;
    }

    .focus-tab.active {
        background: var(--home-glass-strong);
        border-color: var(--home-glass-border);
        color: var(--home-text-hero);
        box-shadow: 0 1px 4px rgba(15, 36, 59, 0.07);
    }

    .focus-tab.is-dragging {
        opacity: 0.45;
    }

    .focus-tab.is-drag-over {
        border-color: var(--indexos-accent-primary);
        background: var(--home-chip-active-bg);
    }

    .drag-grip {
        font-size: 9px;
        letter-spacing: -1px;
        opacity: 0.36;
        transition: opacity 0.15s ease;
    }

    .focus-tab:hover .drag-grip {
        opacity: 0.85;
    }

    .tab-count {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        padding: 0 5px;
        border-radius: 2px;
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
    }

    .tab-close-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 15px;
        height: 15px;
        margin-right: -3px;
        border-radius: 3px;
        font-size: 12px;
        line-height: 1;
        color: var(--home-text-sub);
        cursor: pointer;
        opacity: 0.65;
        transition: opacity 0.12s ease, background 0.12s ease, color 0.12s ease;
    }

    .tab-close-btn:hover {
        opacity: 1;
        background: rgba(220, 38, 38, 0.14);
        color: var(--indexos-status-error);
    }

    .tab-add-btn {
        width: 26px;
        height: 26px;
        border-radius: 7px;
        border: 1px dashed var(--home-glass-border-strong);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 15px;
        font-weight: 400;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
    }

    .tab-add-btn:hover {
        border-style: solid;
        border-color: var(--indexos-accent-primary);
        background: var(--home-glass-strong);
        color: var(--indexos-accent-primary);
    }

    .header-right {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
    }

    .merge-hint {
        font-size: 11px;
        font-weight: 600;
        padding: 2px 8px;
        border-radius: 3px;
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
    }

    .refresh-btn {
        width: 26px;
        height: 26px;
        border-radius: var(--home-bento-radius-control);
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 13px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
    }

    .refresh-btn:hover:not(:disabled) {
        background: var(--home-glass-strong);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
    }

    .subtag-bar {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        padding: 8px 16px;
        border-bottom: 1px solid var(--home-glass-divider);
    }

    .subtag-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 23px;
        padding: 0 8px;
        border-radius: 3px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.15s ease;
    }

    .subtag-chip:hover {
        color: var(--indexos-text-main);
        background: var(--home-glass-strong);
    }

    .subtag-chip.active {
        background: var(--home-chip-active-bg);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-badge-text);
        font-weight: 600;
    }

    .chip-num {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        opacity: 0.78;
    }

    .focus-body {
        padding: var(--home-bento-body-pad);
    }

    .focus-tab-pane {
        animation: focusTabIn 0.12s cubic-bezier(0.22, 1, 0.36, 1);
    }

    @keyframes focusTabIn {
        from {
            opacity: 0;
            transform: translateY(3px);
        }
        to {
            opacity: 1;
            transform: translateY(0);
        }
    }

    .focus-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(225px, 1fr));
        gap: 9px;
    }

    @container (max-width: 480px) {
        .focus-grid {
            grid-template-columns: 1fr;
        }
    }

    .focus-item {
        display: flex;
        align-items: center;
        gap: 9px;
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        padding: 9px 11px;
        border-radius: var(--home-bento-radius-card);
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        color: var(--indexos-text-main);
        text-align: left;
        cursor: pointer;
        transition: border-color 0.15s ease, background 0.15s ease, transform 0.14s ease, box-shadow 0.18s ease;
    }

    .focus-item.is-fresh {
        border-color: var(--home-glass-border-strong);
        box-shadow: var(--home-glass-specular), 0 2px 10px -2px rgba(74, 144, 217, 0.14);
    }

    .focus-item:hover {
        background: var(--home-glass-hover);
        border-color: var(--home-glass-border-hover);
        box-shadow: var(--home-glass-specular), var(--home-glass-shadow-hover);
        transform: translateY(-1.5px);
    }

    .focus-icon {
        width: 26px;
        height: 26px;
        border-radius: 7px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 13px;
        color: var(--indexos-accent-primary);
        flex-shrink: 0;
    }

    .focus-icon img {
        width: 15px;
        height: 15px;
        object-fit: contain;
    }

    .todo-item {
        padding: 8px 11px;
        cursor: default;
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
        flex-shrink: 0;
        cursor: pointer;
        transition: border-color 0.15s ease, background 0.15s ease, transform 0.12s ease;
    }

    .todo-check-btn:hover:not(:disabled) {
        border-color: var(--indexos-status-success);
        background: rgba(5, 150, 105, 0.16);
        transform: scale(1.1);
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

    .focus-main {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    .focus-title-row {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
    }

    .focus-title {
        font-size: 12.5px;
        font-weight: 600;
        color: var(--home-text-hero);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .status-dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        flex-shrink: 0;
        background: var(--home-text-sub);
    }

    .status-dot.tone-active {
        background: var(--indexos-status-success);
    }

    .status-dot.tone-plan {
        background: var(--indexos-accent-primary);
    }

    .focus-meta {
        font-size: 10.5px;
        color: var(--home-text-sub);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .focus-meta-row {
        display: flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
        font-size: 10.5px;
        color: var(--home-text-sub);
    }

    .space-tag {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        font-weight: 600;
        padding: 0 5px;
        border-radius: 999px;
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
        flex-shrink: 0;
    }

    .space-domain,
    .space-nb {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .focus-time {
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 10.5px;
        color: var(--home-text-sub);
        opacity: 0.82;
    }

    .focus-time.is-fresh {
        color: var(--indexos-accent-primary);
        font-weight: 600;
        opacity: 1;
    }

    .fresh-dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: #4A90D9;
        box-shadow: 0 0 0 2px rgba(74, 144, 217, 0.22);
        animation: freshPulse 2.6s ease-in-out infinite;
    }

    @keyframes freshPulse {
        0%, 100% {
            opacity: 0.95;
            box-shadow: 0 0 0 2px rgba(74, 144, 217, 0.22);
        }
        50% {
            opacity: 0.52;
            box-shadow: 0 0 0 4px rgba(74, 144, 217, 0.08);
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .focus-tab-pane,
        .fresh-dot {
            animation: none;
        }
    }

    .focus-empty {
        padding: 20px 12px;
        text-align: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }

    .focus-empty code {
        padding: 1px 5px;
        border-radius: 4px;
        background: var(--home-glass-soft);
        color: var(--indexos-text-main);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
</style>
