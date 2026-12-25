<script context="module" lang="ts">
    export type FocusTabKind = "recent" | "todos" | "bookmark" | "tag" | "spaces";

    export interface FocusTabItem {
        id: string;
        kind: FocusTabKind;
        label: string;
        value?: string;
    }

    interface ActiveTabDrag {
        sourceBlockId: string;
        tab: FocusTabItem;
        droppedInTarget: boolean;
        removeTabFromSource: () => Promise<void>;
    }

    let activeTabDrag: ActiveTabDrag | null = null;
</script>

<script lang="ts">
    import { onMount } from "svelte";
    import { fetchSyncPost, showMessage, type App } from "siyuan";
    import { isDevInitSysEnabled } from "../command/registration";
    import {
        fetchBlocksByBookmark,
        fetchBlocksBySiYuanTag,
        fetchPendingTodos,
        fetchRecentDocuments,
        fetchRootDocuments,
        fetchWorkspaceBookmarks,
        fetchWorkspaceSiYuanTags,
        formatRelativeSiYuanTime,
        type BlockJumpItem,
        type RootDocItem,
        type WorkspaceDocSummary,
        type WorkspaceNamedCount
    } from "./home-queries";
    import { completeTodoBlock, openJumpBlock, openRootDocument } from "./home-actions";
    import { onModalEscape, portalToBody } from "./home-ui";

    interface FocusPersistedConfig {
        tabs?: Array<FocusTabItem | string>;
        activeTabId?: string;
        activeTab?: string;
        tab?: string;
        limit?: number;
    }

    const DEFAULT_RECENT_TAB: FocusTabItem = { id: "recent", kind: "recent", label: "最近编辑" };
    const TODOS_TAB: FocusTabItem = { id: "todos", kind: "todos", label: "未完成待办" };
    const SPACES_TAB: FocusTabItem = { id: "spaces", kind: "spaces", label: "核心空间" };

    export let app: App;
    export let blockId = "";
    export let pluginName = "siyuan-plugins-index";
    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;
    export let getHomeDocId: (() => string) | undefined = undefined;

    let tabs: FocusTabItem[] = [DEFAULT_RECENT_TAB];
    let activeTabId = "recent";
    let limit = 8;

    let recentItems: WorkspaceDocSummary[] = [];
    let todoItems: BlockJumpItem[] = [];
    let rootItems: RootDocItem[] = [];
    let completingTodoIds = new Set<string>();
    let blockItemsByTabId: Record<string, BlockJumpItem[]> = {};
    let selectedRootTag = "__all__";
    let loading = true;

    // 拖拽状态
    let panelEl: HTMLElement | null = null;
    let draggingTabId: string | null = null;
    let dragOverTabId: string | null = null;
    let mergeHover = false;

    // 添加页签弹窗状态（仅解锁编辑态可见）
    let addModalOpen = false;
    let pickerMode: "bookmark" | "tag" | "builtin" = "bookmark";
    let pickerFilter = "";
    let pickerLoading = false;
    let bookmarkOptions: WorkspaceNamedCount[] = [];
    let tagPickerOptions: WorkspaceNamedCount[] = [];

    function isFreshlyEdited(ts: string): boolean {
        if (!ts || ts.length < 14) return false;
        const parsed = new Date(
            Number(ts.slice(0, 4)),
            Number(ts.slice(4, 6)) - 1,
            Number(ts.slice(6, 8)),
            Number(ts.slice(8, 10)),
            Number(ts.slice(10, 12)),
            Number(ts.slice(12, 14))
        ).getTime();
        if (!Number.isFinite(parsed)) return false;
        const diffMs = Date.now() - parsed;
        return diffMs >= 0 && diffMs <= 30 * 60 * 1000;
    }

    function normalizeTabEntry(raw: FocusTabItem | string): FocusTabItem | null {
        if (typeof raw === "string") {
            if (raw === "recent") return { ...DEFAULT_RECENT_TAB };
            if (raw === "todos") return { ...TODOS_TAB };
            if (raw === "spaces") return { ...SPACES_TAB };
            return null;
        }
        if (!raw || typeof raw !== "object" || !raw.id || !raw.kind) return null;
        if (!["recent", "todos", "bookmark", "tag", "spaces"].includes(raw.kind)) return null;
        return {
            id: String(raw.id),
            kind: raw.kind,
            label: String(raw.label || raw.value || raw.id),
            ...(raw.value ? { value: String(raw.value) } : {})
        };
    }

    function parseConfig(raw: string): void {
        try {
            const parsed = JSON.parse(raw || "{}") as FocusPersistedConfig;
            if (parsed && typeof parsed === "object") {
                if (Array.isArray(parsed.tabs)) {
                    const seen = new Set<string>();
                    const cleaned: FocusTabItem[] = [];
                    for (const entry of parsed.tabs) {
                        const norm = normalizeTabEntry(entry);
                        if (norm && !seen.has(norm.id)) {
                            seen.add(norm.id);
                            cleaned.push(norm);
                        }
                    }
                    if (cleaned.length > 0) tabs = cleaned;
                }
                const savedActive = parsed.activeTabId ?? parsed.activeTab ?? parsed.tab;
                if (savedActive && tabs.some(t => t.id === savedActive)) {
                    activeTabId = savedActive;
                } else {
                    activeTabId = tabs[0].id;
                }
                if (typeof parsed.limit === "number" && parsed.limit >= 4 && parsed.limit <= 30) {
                    limit = parsed.limit;
                }
            }
        } catch {
            // keep default single recent tab
        }
    }

    function persistConfig(): void {
        setContent?.(JSON.stringify({ tabs, activeTabId, limit }));
    }

    function getTabIcon(tab: FocusTabItem): string {
        if (tab.kind === "recent") return "⏱";
        if (tab.kind === "todos") return "☑";
        if (tab.kind === "bookmark") return "🔖";
        if (tab.kind === "tag") return "🏷️";
        return "◈";
    }

    function getBlockTypeGlyph(type: string): string {
        switch (type) {
            case "d": return "📄";
            case "h": return "H";
            case "l":
            case "i": return "•";
            case "c": return "</>";
            case "t": return "⊞";
            default: return "¶";
        }
    }

    function statusTone(status: string): string {
        const s = status.trim();
        if (s === "活跃" || /active/i.test(s)) return "active";
        if (s === "规划" || /plan/i.test(s)) return "plan";
        return "neutral";
    }

    $: activeTabObj = tabs.find(t => t.id === activeTabId) || tabs[0];

    async function loadTabData(tab: FocusTabItem): Promise<void> {
        if (tab.kind === "recent") {
            recentItems = await fetchRecentDocuments(limit, getHomeDocId?.() || "");
        } else if (tab.kind === "todos") {
            todoItems = await fetchPendingTodos(24);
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

    async function handleCompleteTodo(todo: BlockJumpItem, ev: MouseEvent): Promise<void> {
        ev.stopPropagation();
        if (completingTodoIds.has(todo.id)) return;
        completingTodoIds = new Set([...completingTodoIds, todo.id]);
        try {
            const ok = await completeTodoBlock(todo.id);
            if (ok) {
                todoItems = todoItems.filter(t => t.id !== todo.id);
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
        if (target && (target.kind === "bookmark" || target.kind === "tag") && !blockItemsByTabId[id]) {
            void loadTabData(target);
        }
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

    // ─── 添加新页签弹窗（书签 / 标签 / 内置） ───

    async function openAddTabModal(): Promise<void> {
        pickerFilter = "";
        pickerMode = "bookmark";
        addModalOpen = true;
        pickerLoading = true;
        try {
            const [bms, tags] = await Promise.all([
                fetchWorkspaceBookmarks(),
                fetchWorkspaceSiYuanTags()
            ]);
            bookmarkOptions = bms;
            tagPickerOptions = tags;
        } finally {
            pickerLoading = false;
        }
    }

    function closeAddTabModal(): void {
        addModalOpen = false;
    }

    function addTabAndActivate(item: FocusTabItem): void {
        if (!tabs.some(t => t.id === item.id)) {
            tabs = [...tabs, item];
        }
        activeTabId = item.id;
        persistConfig();
        closeAddTabModal();
        void loadTabData(item);
    }

    $: filteredBookmarks = pickerFilter.trim()
        ? bookmarkOptions.filter(b => b.name.toLowerCase().includes(pickerFilter.trim().toLowerCase()))
        : bookmarkOptions;

    $: filteredTags = pickerFilter.trim()
        ? tagPickerOptions.filter(t => t.name.toLowerCase().includes(pickerFilter.trim().toLowerCase()))
        : tagPickerOptions;

    // ─── 页签拖拽：同块排序 / 拖出拆分为独立块 / 拖入另一块合并为页签 ───

    function handleTabDragStart(tab: FocusTabItem, ev: DragEvent): void {
        draggingTabId = tab.id;
        activeTabDrag = {
            sourceBlockId: blockId,
            tab,
            droppedInTarget: false,
            removeTabFromSource: () => removeTabOrDeleteBlock(tab.id)
        };
        if (ev.dataTransfer) {
            ev.dataTransfer.effectAllowed = "move";
            ev.dataTransfer.setData("text/x-indexos-home-tab", tab.id);
        }
    }

    function handleTabDragOver(targetTabId: string, ev: DragEvent): void {
        if (!activeTabDrag) return;
        if (activeTabDrag.sourceBlockId === blockId && activeTabDrag.tab.id !== targetTabId) {
            ev.preventDefault();
            if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
            dragOverTabId = targetTabId;
        }
    }

    function handleTabDrop(targetTabId: string, ev: DragEvent): void {
        if (!activeTabDrag || activeTabDrag.sourceBlockId !== blockId) return;
        ev.preventDefault();
        ev.stopPropagation();

        const fromIdx = tabs.findIndex(t => t.id === activeTabDrag!.tab.id);
        const toIdx = tabs.findIndex(t => t.id === targetTabId);
        if (fromIdx !== -1 && toIdx !== -1 && fromIdx !== toIdx) {
            const next = [...tabs];
            const [moved] = next.splice(fromIdx, 1);
            next.splice(toIdx, 0, moved);
            tabs = next;
            persistConfig();
        }
        activeTabDrag.droppedInTarget = true;
        dragOverTabId = null;
    }

    function canAcceptExternalTab(): boolean {
        return Boolean(
            activeTabDrag &&
            activeTabDrag.sourceBlockId !== blockId &&
            !tabs.some(t => t.id === activeTabDrag!.tab.id)
        );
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
        if (!activeTabDrag || !canAcceptExternalTab()) return;
        ev.preventDefault();
        ev.stopPropagation();

        const drag = activeTabDrag;
        drag.droppedInTarget = true;
        tabs = [...tabs, drag.tab];
        activeTabId = drag.tab.id;
        persistConfig();
        await drag.removeTabFromSource();
        void loadTabData(drag.tab);
    }

    async function handleTabDragEnd(ev: DragEvent): Promise<void> {
        const drag = activeTabDrag;
        activeTabDrag = null;
        draggingTabId = null;
        dragOverTabId = null;
        mergeHover = false;

        if (!drag || drag.droppedInTarget || drag.sourceBlockId !== blockId) return;
        if (tabs.length <= 1 || !blockId || !panelEl) return;
        if (ev.clientX === 0 && ev.clientY === 0) return;

        const rect = panelEl.getBoundingClientRect();
        const margin = 16;
        const outside =
            ev.clientX < rect.left - margin ||
            ev.clientX > rect.right + margin ||
            ev.clientY < rect.top - margin ||
            ev.clientY > rect.bottom + margin;
        if (!outside) return;

        const tornTab = drag.tab;
        await removeTabOrDeleteBlock(tornTab.id);
        const payload = JSON.stringify({ tabs: [tornTab], activeTabId: tornTab.id, limit });
        const md = `;;;${pluginName}/recent-focus\n${payload}\n;;;`;
        const insertAbove = ev.clientY < rect.top;
        await fetchSyncPost("/api/block/insertBlock", {
            dataType: "markdown",
            data: md,
            ...(insertAbove ? { nextID: blockId } : { previousID: blockId })
        });
    }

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

    parseConfig(content);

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
    <header class="focus-header">
        <div class="tabs-bar-wrap">
            <div class="focus-tabs" role="tablist">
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
                        {:else if tab.kind === "todos" && todoItems.length > 0}
                            <span class="tab-count">{todoItems.length}</span>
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
                on:click={() => void openAddTabModal()}
                title="添加书签、标签或核心空间页签"
                aria-label="添加页签"
            >
                +
            </button>
        </div>

        <div class="header-right">
            {#if mergeHover}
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
                <div class="focus-empty">
                    暂无带有 <code>#root</code> 标签的核心空间文档
                </div>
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
        {:else if activeTabObj && (activeTabObj.kind === "bookmark" || activeTabObj.kind === "tag")}
            {#if loading && activeBlockItems.length === 0}
                <div class="focus-empty">正在加载…</div>
            {:else if activeBlockItems.length === 0}
                <div class="focus-empty">
                    暂无属于 {activeTabObj.kind === "bookmark" ? `书签「${activeTabObj.value}」` : `标签 #${activeTabObj.value}#`} 的块
                </div>
            {:else}
                <div class="focus-grid">
                    {#each activeBlockItems as blk (blk.id)}
                        <button
                            type="button"
                            class="focus-item"
                            on:click={() => openJumpBlock(app, blk)}
                            title={`${blk.notebookName}${blk.hpath}`}
                        >
                            <span class="focus-icon">
                                {#if blk.iconIsImage}
                                    <img src={`/emojis/${blk.iconText}`} alt="" />
                                {:else if blk.iconText}
                                    {blk.iconText}
                                {:else}
                                    <span class="type-glyph">{getBlockTypeGlyph(blk.type)}</span>
                                {/if}
                            </span>
                            <span class="focus-main">
                                <span class="focus-title">{blk.title}</span>
                                <span class="focus-meta">{blk.notebookName}{blk.hpath}</span>
                            </span>
                            {#if blk.updated}
                                <span class="focus-time">{formatRelativeSiYuanTime(blk.updated)}</span>
                            {/if}
                        </button>
                    {/each}
                </div>
            {/if}
        {/if}
            </div>
        {/key}
    </div>
</div>

<!-- 添加页签浮层（仅解锁编辑时点击 + 唤起） -->
{#if addModalOpen}
    <div
        use:portalToBody
        class="indexos-home-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="添加展示页签"
        tabindex="-1"
        on:click|self={closeAddTabModal}
        on:keydown={(ev) => onModalEscape(ev, closeAddTabModal)}
    >
        <div class="indexos-home-modal-card compact indexos-glass-panel">
            <div class="indexos-home-modal-header">
                <span class="indexos-home-modal-title">添加展示页签</span>
                <button type="button" class="indexos-home-modal-close" on:click={closeAddTabModal} aria-label="关闭">×</button>
            </div>

            <div class="indexos-seg-tabs tri">
                <button
                    type="button"
                    class="indexos-seg-tab"
                    class:active={pickerMode === "bookmark"}
                    on:click={() => { pickerMode = "bookmark"; pickerFilter = ""; }}
                >
                    🔖 书签
                </button>
                <button
                    type="button"
                    class="indexos-seg-tab"
                    class:active={pickerMode === "tag"}
                    on:click={() => { pickerMode = "tag"; pickerFilter = ""; }}
                >
                    🏷️ 标签
                </button>
                <button
                    type="button"
                    class="indexos-seg-tab"
                    class:active={pickerMode === "builtin"}
                    on:click={() => { pickerMode = "builtin"; pickerFilter = ""; }}
                >
                    ⚡ 内置
                </button>
            </div>

            {#if pickerMode === "bookmark" || pickerMode === "tag"}
                <input
                    type="search"
                    class="indexos-glass-input"
                    autocomplete="off"
                    placeholder={pickerMode === "bookmark" ? "筛选工作区书签…" : "筛选工作区标签…"}
                    bind:value={pickerFilter}
                />
                <div class="picker-list">
                    {#if pickerLoading}
                        <div class="picker-empty">正在读取…</div>
                    {:else if pickerMode === "bookmark"}
                        {#if filteredBookmarks.length === 0}
                            <div class="picker-empty">未找到匹配的思源书签</div>
                        {:else}
                            {#each filteredBookmarks as bm (bm.name)}
                                {@const tabId = `bookmark:${bm.name}`}
                                {@const exists = tabs.some(t => t.id === tabId)}
                                <button
                                    type="button"
                                    class="picker-option"
                                    disabled={exists}
                                    on:click={() => addTabAndActivate({ id: tabId, kind: "bookmark", label: bm.name, value: bm.name })}
                                >
                                    <span class="opt-label">🔖 {bm.name}</span>
                                    <span class="opt-meta">{exists ? "已添加" : `${bm.count} 个块`}</span>
                                </button>
                            {/each}
                        {/if}
                    {:else}
                        {#if filteredTags.length === 0}
                            <div class="picker-empty">未找到匹配的思源标签</div>
                        {:else}
                            {#each filteredTags as tg (tg.name)}
                                {@const tabId = `tag:${tg.name}`}
                                {@const exists = tabs.some(t => t.id === tabId)}
                                <button
                                    type="button"
                                    class="picker-option"
                                    disabled={exists}
                                    on:click={() => addTabAndActivate({ id: tabId, kind: "tag", label: `#${tg.name}`, value: tg.name })}
                                >
                                    <span class="opt-label">🏷️ #{tg.name}#</span>
                                    <span class="opt-meta">{exists ? "已添加" : `${tg.count} 个块`}</span>
                                </button>
                            {/each}
                        {/if}
                    {/if}
                </div>
            {:else}
                <div class="picker-list">
                    <button
                        type="button"
                        class="picker-option"
                        disabled={tabs.some(t => t.id === "recent")}
                        on:click={() => addTabAndActivate({ ...DEFAULT_RECENT_TAB })}
                    >
                        <span class="opt-label">⏱ 最近编辑</span>
                        <span class="opt-meta">{tabs.some(t => t.id === "recent") ? "已添加" : "按更新时间排序"}</span>
                    </button>
                    <button
                        type="button"
                        class="picker-option"
                        disabled={tabs.some(t => t.id === "todos")}
                        on:click={() => addTabAndActivate({ ...TODOS_TAB })}
                    >
                        <span class="opt-label">☑ 未完成待办</span>
                        <span class="opt-meta">{tabs.some(t => t.id === "todos") ? "已添加" : "聚合全库未勾选任务"}</span>
                    </button>
                    {#if isDevInitSysEnabled()}
                        <button
                            type="button"
                            class="picker-option"
                            disabled={tabs.some(t => t.id === "spaces")}
                            on:click={() => addTabAndActivate({ ...SPACES_TAB })}
                        >
                            <span class="opt-label">◈ 核心空间 (#root)</span>
                            <span class="opt-meta">{tabs.some(t => t.id === "spaces") ? "已添加" : "聚合 #root 超级标签"}</span>
                        </button>
                    {/if}
                </div>
            {/if}
        </div>
    </div>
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

    .type-glyph {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 700;
    }

    .todo-item {
        padding: 8px 11px;
        cursor: default;
    }

    .todo-check-btn {
        width: 18px;
        height: 18px;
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

    /* 添加页签弹窗列表 */
    .picker-list {
        max-height: 240px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 4px;
    }

    .picker-option {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        width: 100%;
        padding: 9px 12px;
        border-radius: 10px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--indexos-text-main);
        font-size: 12.5px;
        text-align: left;
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease;
    }

    .picker-option:hover:not(:disabled) {
        border-color: var(--indexos-accent-primary);
        background: var(--home-glass-hover);
    }

    .picker-option:disabled {
        opacity: 0.5;
        cursor: default;
    }

    .opt-label {
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .opt-meta {
        flex-shrink: 0;
        font-size: 11px;
        color: var(--home-text-sub);
    }

    .picker-empty {
        padding: 20px 12px;
        text-align: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }
</style>
