<script lang="ts">
    import { onMount } from "svelte";
    import { fetchSyncPost, showMessage, type App } from "siyuan";
    import { isDevInitSysEnabled } from "../command/registration";
    import { supertagStore } from "../unified-attributes/store/supertag-store";
    import {
        fetchBlocksByBookmark,
        fetchBlocksBySiYuanTag,
        fetchOnThisDayDocuments,
        fetchPendingTodos,
        fetchRandomDocuments,
        fetchRecentDocuments,
        fetchSupertagBlocks,
        fetchTodayTodos,
        fetchWorkspaceBookmarks,
        fetchWorkspaceSiYuanTags,
        fetchWorkspaceSupertags,
        formatRelativeSiYuanTime,
        type BlockJumpItem,
        type OnThisDayNote,
        type TodayTodoItem,
        type WorkspaceDocSummary,
        type WorkspaceNamedCount
    } from "./home-queries";
    import { openJumpBlock, openRootDocument, toggleTodoBlock } from "./home-actions";
    import { fetchFlashcardOverview, openNativeFlashcardReview, type FlashcardOverview } from "./home-flashcards";
    import { glanceBlock, glanceDoc, handleGlanceClick } from "./home-glance";
    import { ht } from "./home-ui";
    import {
        BUILTIN_TABS,
        SETTING_TAB_KINDS,
        clearExternalProtyleDropIndicator,
        getActiveDeckTabDrag,
        getNativeDeckForTab,
        getTabIcon,
        isFreshlyEdited,
        makeSpecificTab,
        parseDeckConfig,
        resolveDeckTone,
        setActiveDeckTabDrag,
        type DeckId,
        type DeckTabItem,
        type DeckTabSettings
    } from "./deck/deck-types";
    import AddDeckTabModal from "./deck/AddDeckTabModal.svelte";
    import HeatmapPane from "./deck/HeatmapPane.svelte";
    import HabitPane from "./deck/HabitPane.svelte";
    import TodayOverviewPane from "./deck/TodayOverviewPane.svelte";
    import TimeProgressPane from "./deck/TimeProgressPane.svelte";
    import MilestonesPane from "./deck/MilestonesPane.svelte";
    import KnowledgePane from "./deck/KnowledgePane.svelte";
    import FocusBlockGrid from "./focus/FocusBlockGrid.svelte";
    import TodayTodosView from "./focus/TodayTodosView.svelte";
    import BookmarkTagExplorer from "./focus/BookmarkTagExplorer.svelte";

    export let app: App;
    export let deckId: DeckId;
    export let blockId = "";
    export let pluginName = "siyuan-plugins-index";
    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;
    export let getHomeDocId: (() => string) | undefined = undefined;

    const initial = parseDeckConfig(deckId, content);
    let tabs: DeckTabItem[] = initial.tabs;
    let activeTabId = initial.activeTabId;
    let limit = initial.limit;
    let tabSettings: DeckTabSettings = initial.tabSettings;

    // ─── 数据态 ───
    let recentItems: WorkspaceDocSummary[] = [];
    let todayDailyNoteIds: string[] = [];
    let todayDailyTasks: TodayTodoItem[] = [];
    let todayCreatedTasks: TodayTodoItem[] = [];
    let todoItems: BlockJumpItem[] = [];
    let allBookmarks: WorkspaceNamedCount[] = [];
    let allTags: WorkspaceNamedCount[] = [];
    let allSupertags: WorkspaceNamedCount[] = [];
    let drillBookmark: string | null = null;
    let drillTag: string | null = null;
    let drillSupertag: string | null = null;
    let drillBlocks: Record<string, BlockJumpItem[]> = {};
    let drillLoading = false;
    let completingTodoIds = new Set<string>();
    let blockItemsByTabId: Record<string, BlockJumpItem[]> = {};
    let flashcardOverview: FlashcardOverview | null = null;
    let randomDocs: WorkspaceDocSummary[] = [];
    let onThisDayDocs: OnThisDayNote[] = [];
    let loading = true;

    // 子 Pane 实例引用与徽标回传
    let heatmapPaneRef: HeatmapPane | null = null;
    let habitPaneRef: HabitPane | null = null;
    let todayOverviewPaneRef: TodayOverviewPane | null = null;
    let timeProgressPaneRef: TimeProgressPane | null = null;
    let milestonesPaneRef: MilestonesPane | null = null;
    let habitBadgeText = "";
    let milestonesBadgeCount = tabSettings.milestones?.items?.length || 0;

    // ─── 拖拽与弹窗态 ───
    let panelEl: HTMLElement | null = null;
    let draggingTabId: string | null = null;
    let draggingOverviewKey: string | null = null;
    let dragOverTabId: string | null = null;
    let dragOverSide: "before" | "after" = "after";
    let tabBarDropHover = false;
    let mergeHover = false;
    let mergeWillMix = false;
    let addModalOpen = false;

    function persistConfig(): void {
        const hasSettings = Object.keys(tabSettings).length > 0;
        setContent?.(JSON.stringify({
            tabs,
            activeTabId,
            limit,
            ...(hasSettings ? { tabSettings } : {})
        }));
    }

    function updateTabSetting<K extends keyof DeckTabSettings>(key: K, val: DeckTabSettings[K]): void {
        tabSettings = { ...tabSettings, [key]: val };
        persistConfig();
    }

    function extractTabSetting(kind: DeckTabItem["kind"]): unknown {
        if (!SETTING_TAB_KINDS.has(kind as keyof DeckTabSettings)) return undefined;
        return tabSettings[kind as keyof DeckTabSettings];
    }

    $: deckTone = resolveDeckTone(deckId, tabs);
    $: activeTabObj = tabs.find(t => t.id === activeTabId) || tabs[0];
    $: existingTabIds = new Set(tabs.map(t => t.id));
    $: todayPendingCount =
        todayDailyTasks.filter(t => !t.checked).length +
        todayCreatedTasks.filter(t => !t.checked).length;

    $: activeBlockItems = activeTabObj ? (blockItemsByTabId[activeTabObj.id] || []) : [];
    $: activeDrillKey = activeTabObj?.kind === "bookmarks" && drillBookmark
        ? `bookmark:${drillBookmark}`
        : activeTabObj?.kind === "tags" && drillTag
            ? `tag:${drillTag}`
            : activeTabObj?.kind === "supertags" && drillSupertag
                ? `supertag:${drillSupertag}`
                : "";
    $: activeDrillItems = activeDrillKey ? (drillBlocks[activeDrillKey] || []) : [];

    async function loadTabData(tab: DeckTabItem, force = false): Promise<void> {
        const excludeId = getHomeDocId?.() || "";
        if (tab.kind === "recent") {
            recentItems = await fetchRecentDocuments(limit, excludeId);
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
        } else if (tab.kind === "supertags") {
            if (!isDevInitSysEnabled()) {
                allSupertags = [];
                drillSupertag = null;
                return;
            }
            await supertagStore.init();
            const enabled = supertagStore
                .getAll()
                .filter(s => s.enabled)
                .map(s => ({ name: s.name, desc: s.description || "" }));
            allSupertags = await fetchWorkspaceSupertags(enabled);
            if (drillSupertag && !allSupertags.some(s => s.name === drillSupertag)) {
                drillSupertag = null;
            } else if (drillSupertag) {
                const list = await fetchSupertagBlocks(drillSupertag, 24);
                drillBlocks = { ...drillBlocks, [`supertag:${drillSupertag}`]: list };
            }
        } else if (tab.kind === "bookmark" && tab.value) {
            const list = await fetchBlocksByBookmark(tab.value, 24);
            blockItemsByTabId = { ...blockItemsByTabId, [tab.id]: list };
        } else if (tab.kind === "tag" && tab.value) {
            const list = await fetchBlocksBySiYuanTag(tab.value, 24);
            blockItemsByTabId = { ...blockItemsByTabId, [tab.id]: list };
        } else if (tab.kind === "supertag" && tab.value) {
            const list = await fetchSupertagBlocks(tab.value, 24);
            blockItemsByTabId = { ...blockItemsByTabId, [tab.id]: list };
        } else if (tab.kind === "flashcards") {
            flashcardOverview = await fetchFlashcardOverview();
        } else if (tab.kind === "random") {
            if (force || randomDocs.length === 0) {
                randomDocs = await fetchRandomDocuments(6, excludeId);
            }
        } else if (tab.kind === "onthisday") {
            onThisDayDocs = await fetchOnThisDayDocuments(excludeId);
        } else if (tab.kind === "heatmap") {
            await heatmapPaneRef?.refresh(force);
        } else if (tab.kind === "habits") {
            await habitPaneRef?.refresh();
        } else if (tab.kind === "today-overview") {
            await todayOverviewPaneRef?.refresh();
        } else if (tab.kind === "time-progress") {
            timeProgressPaneRef?.refresh();
        } else if (tab.kind === "milestones") {
            milestonesPaneRef?.refresh();
        }
    }

    export async function refresh(forceActive = false): Promise<void> {
        loading = true;
        try {
            await Promise.all(tabs.map(t => loadTabData(t, forceActive && t.id === activeTabId)));
        } finally {
            loading = false;
        }
    }

    async function refreshActive(): Promise<void> {
        if (!activeTabObj) return;
        loading = true;
        try {
            await loadTabData(activeTabObj, true);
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
        if ((target.kind === "bookmark" || target.kind === "tag" || target.kind === "supertag") && !blockItemsByTabId[id]) {
            void loadTabData(target);
        } else if (target.kind === "bookmarks" && allBookmarks.length === 0) {
            void loadTabData(target);
        } else if (target.kind === "tags" && allTags.length === 0) {
            void loadTabData(target);
        } else if (target.kind === "supertags" && allSupertags.length === 0) {
            void loadTabData(target);
        } else if (target.kind === "flashcards" && !flashcardOverview) {
            void loadTabData(target);
        } else if (target.kind === "random" && randomDocs.length === 0) {
            void loadTabData(target);
        } else if (target.kind === "onthisday" && onThisDayDocs.length === 0) {
            void loadTabData(target);
        }
    }

    function addTabAndActivate(item: DeckTabItem): void {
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

    async function openOverviewDrill(kind: "bookmark" | "tag" | "supertag", name: string): Promise<void> {
        if (kind === "bookmark") {
            drillBookmark = name;
        } else if (kind === "tag") {
            drillTag = name;
        } else {
            drillSupertag = name;
        }
        const key = `${kind}:${name}`;
        drillLoading = !drillBlocks[key];
        try {
            const list = kind === "bookmark"
                ? await fetchBlocksByBookmark(name, 24)
                : kind === "supertag"
                    ? await fetchSupertagBlocks(name, 24)
                    : await fetchBlocksBySiYuanTag(name, 24);
            drillBlocks = { ...drillBlocks, [key]: list };
        } finally {
            drillLoading = false;
        }
    }

    function pinSpecificOverviewTab(kind: "bookmark" | "tag" | "supertag", name: string): void {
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
            void loadTabData(BUILTIN_TABS.todos.tab);
        }
    }

    async function handleTodayTodoAdded(): Promise<void> {
        await loadTabData(BUILTIN_TABS["today-todos"].tab);
        if (tabs.some(t => t.kind === "todos")) {
            await loadTabData(BUILTIN_TABS.todos.tab);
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
                    void loadTabData(BUILTIN_TABS["today-todos"].tab);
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

    // ─── 页签拖拽（精准左右插入线 / 任意跨卡自由混搭变灰 / 拖出卡片外复用思源原生块横线精准落位） ───

    function computeDropSide(ev: DragEvent): "before" | "after" {
        const el = ev.currentTarget as HTMLElement | null;
        if (!el) return "after";
        const rect = el.getBoundingClientRect();
        return ev.clientX < rect.left + rect.width * 0.5 ? "before" : "after";
    }

    function insertTabAt(list: DeckTabItem[], item: DeckTabItem, targetTabId?: string, side: "before" | "after" = "after"): DeckTabItem[] {
        const next = [...list];
        if (!targetTabId) {
            next.push(item);
            return next;
        }
        const idx = next.findIndex(t => t.id === targetTabId);
        if (idx === -1) {
            next.push(item);
            return next;
        }
        next.splice(side === "before" ? idx : idx + 1, 0, item);
        return next;
    }

    function spawnTabInSelf(spawned: DeckTabItem, targetTabId?: string, side: "before" | "after" = "after"): void {
        if (!tabs.some(t => t.id === spawned.id)) {
            tabs = insertTabAt(tabs, spawned, targetTabId, side);
            activeTabId = spawned.id;
            persistConfig();
            if (drillBlocks[spawned.id]) {
                blockItemsByTabId = { ...blockItemsByTabId, [spawned.id]: drillBlocks[spawned.id] };
            }
            void loadTabData(spawned);
        }
    }

    function canAcceptExternalTab(): boolean {
        const drag = getActiveDeckTabDrag();
        return Boolean(drag && drag.sourceBlockId !== blockId && !tabs.some(t => t.id === drag.tab.id));
    }

    function clearLocalDragHover(): void {
        mergeHover = false;
        mergeWillMix = false;
        dragOverTabId = null;
        tabBarDropHover = false;
    }

    function handleTabDragStart(tab: DeckTabItem, ev: DragEvent): void {
        draggingTabId = tab.id;
        setActiveDeckTabDrag({
            sourceBlockId: blockId,
            sourceDeckId: deckId,
            sourceTabCount: tabs.length,
            tab,
            tabSetting: extractTabSetting(tab.kind),
            droppedInTarget: false,
            externalDrop: null,
            removeTabFromSource: () => removeTabOrDeleteBlock(tab.id)
        });
        if (ev.dataTransfer) {
            ev.dataTransfer.effectAllowed = "move";
            ev.dataTransfer.setData("text/x-index-home-tab", tab.id);
        }
    }

    function handleTabDragOver(targetTabId: string, ev: DragEvent): void {
        const drag = getActiveDeckTabDrag();
        if (!drag) return;
        const side = computeDropSide(ev);

        // 支持：1) 本卡书签/标签/Supertag 芯片固定；2) 本卡页签排序；3) 任意外部 Deck 页签精确插入到左右侧
        if (drag.sourceBlockId === blockId) {
            if (drag.spawnOnly) {
                if (!tabs.some(t => t.id === drag.tab.id)) {
                    ev.preventDefault();
                    drag.clearCardHover = clearLocalDragHover;
                    clearExternalProtyleDropIndicator();
                    if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
                    dragOverTabId = targetTabId;
                    dragOverSide = side;
                    tabBarDropHover = true;
                }
                return;
            }
            if (drag.tab.id !== targetTabId) {
                ev.preventDefault();
                drag.clearCardHover = clearLocalDragHover;
                clearExternalProtyleDropIndicator();
                if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
                dragOverTabId = targetTabId;
                dragOverSide = side;
            }
            return;
        }

        if (canAcceptExternalTab()) {
            ev.preventDefault();
            drag.clearCardHover = clearLocalDragHover;
            clearExternalProtyleDropIndicator();
            if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
            dragOverTabId = targetTabId;
            dragOverSide = side;
            mergeHover = true;
            mergeWillMix = resolveDeckTone(deckId, [...tabs, drag.tab]) === "mixed";
        }
    }

    async function handleTabDrop(targetTabId: string, ev: DragEvent): Promise<void> {
        const drag = getActiveDeckTabDrag();
        if (!drag) return;
        const side = computeDropSide(ev);

        if (drag.sourceBlockId === blockId) {
            ev.preventDefault();
            ev.stopPropagation();

            if (drag.spawnOnly) {
                spawnTabInSelf(drag.tab, targetTabId, side);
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
                const adjustedTargetIdx = next.findIndex(t => t.id === targetTabId);
                if (adjustedTargetIdx !== -1) {
                    next.splice(side === "before" ? adjustedTargetIdx : adjustedTargetIdx + 1, 0, moved);
                    tabs = next;
                    persistConfig();
                }
            }
            drag.droppedInTarget = true;
            dragOverTabId = null;
            return;
        }

        if (canAcceptExternalTab()) {
            ev.preventDefault();
            ev.stopPropagation();
            await acceptExternalDrag(drag, targetTabId, side);
        }
    }

    function canAcceptTabBarSpawn(): boolean {
        const drag = getActiveDeckTabDrag();
        return Boolean(drag?.spawnOnly && drag.sourceBlockId === blockId && !tabs.some(t => t.id === drag.tab.id));
    }

    function handleTabBarDragOver(ev: DragEvent): void {
        const drag = getActiveDeckTabDrag();
        if (!drag || !canAcceptTabBarSpawn()) return;
        ev.preventDefault();
        drag.clearCardHover = clearLocalDragHover;
        clearExternalProtyleDropIndicator();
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
        const drag = getActiveDeckTabDrag();
        if (!drag || !canAcceptTabBarSpawn()) return;
        ev.preventDefault();
        ev.stopPropagation();
        drag.droppedInTarget = true;
        spawnTabInSelf(drag.tab);
    }

    async function acceptExternalDrag(drag: NonNullable<ReturnType<typeof getActiveDeckTabDrag>>, targetTabId?: string, side: "before" | "after" = "after"): Promise<void> {
        mergeHover = false;
        mergeWillMix = false;
        dragOverTabId = null;
        clearExternalProtyleDropIndicator();
        drag.droppedInTarget = true;
        if (drag.tabSetting !== undefined && SETTING_TAB_KINDS.has(drag.tab.kind as keyof DeckTabSettings)) {
            tabSettings = { ...tabSettings, [drag.tab.kind]: drag.tabSetting };
        }
        tabs = insertTabAt(tabs, drag.tab, targetTabId, side);
        activeTabId = drag.tab.id;
        persistConfig();
        await drag.removeTabFromSource();
        void loadTabData(drag.tab);
    }

    function handlePanelDragOver(ev: DragEvent): void {
        const drag = getActiveDeckTabDrag();
        if (!drag || !canAcceptExternalTab() || !panelEl) return;
        // 卡片四周 14px 外边缘留给思源原生块横/竖线落位，卡片主体内则进入合并态
        const rect = panelEl.getBoundingClientRect();
        if (
            ev.clientY < rect.top + 14 ||
            ev.clientY > rect.bottom - 14 ||
            ev.clientX < rect.left + 14 ||
            ev.clientX > rect.right - 14
        ) {
            mergeHover = false;
            mergeWillMix = false;
            return;
        }
        ev.preventDefault();
        drag.clearCardHover = clearLocalDragHover;
        clearExternalProtyleDropIndicator();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
        mergeHover = true;
        mergeWillMix = resolveDeckTone(deckId, [...tabs, drag.tab]) === "mixed";
    }

    function handlePanelDragLeave(ev: DragEvent): void {
        if (!mergeHover || !panelEl) return;
        const related = ev.relatedTarget as Node | null;
        if (!related || !panelEl.contains(related)) {
            mergeHover = false;
            mergeWillMix = false;
            dragOverTabId = null;
        }
    }

    async function handlePanelDrop(ev: DragEvent): Promise<void> {
        const drag = getActiveDeckTabDrag();
        if (!drag || !canAcceptExternalTab() || !mergeHover) return;
        ev.preventDefault();
        ev.stopPropagation();
        await acceptExternalDrag(drag);
    }

    async function tearOffTabOutside(
        tab: DeckTabItem,
        ev: DragEvent,
        removeFromSelf: boolean,
        carriedSetting?: unknown,
        externalDrop?: { targetBlockId: string; position: "before" | "after" } | null
    ): Promise<void> {
        if (!blockId || !panelEl) return;
        if (!externalDrop && ev.clientX === 0 && ev.clientY === 0) return;

        let targetId = externalDrop?.targetBlockId || "";
        let position: "before" | "after" = externalDrop?.position || "after";

        if (!targetId) {
            const rect = panelEl.getBoundingClientRect();
            const margin = 16;
            const outside =
                ev.clientX < rect.left - margin ||
                ev.clientX > rect.right + margin ||
                ev.clientY < rect.top - margin ||
                ev.clientY > rect.bottom + margin;
            if (!outside) return;
            targetId = blockId;
            position = ev.clientY < rect.top ? "before" : "after";
        }

        const targetDeckId = getNativeDeckForTab(tab.kind, deckId);
        const carriedObj = carriedSetting !== undefined && SETTING_TAB_KINDS.has(tab.kind as keyof DeckTabSettings)
            ? { tabSettings: { [tab.kind]: carriedSetting } }
            : {};
        const payload = JSON.stringify({ tabs: [tab], activeTabId: tab.id, limit, ...carriedObj });
        const md = `;;;${pluginName}/${targetDeckId}\n${payload}\n;;;`;
        await fetchSyncPost("/api/block/insertBlock", {
            dataType: "markdown",
            data: md,
            ...(position === "before" ? { nextID: targetId } : { previousID: targetId })
        });
        if (removeFromSelf) {
            await removeTabOrDeleteBlock(tab.id);
        }
    }

    async function handleTabDragEnd(ev: DragEvent): Promise<void> {
        const drag = getActiveDeckTabDrag();
        const extDrop = drag?.externalDrop || null;
        setActiveDeckTabDrag(null);
        draggingTabId = null;
        dragOverTabId = null;
        mergeHover = false;
        mergeWillMix = false;

        if (!drag || drag.droppedInTarget || drag.sourceBlockId !== blockId) return;
        // 单页签卡片仅在拖到「其他块」的原生横线处时执行整体搬迁；多页签卡片可在卡片外任意拆分
        if (tabs.length <= 1 && (!extDrop || extDrop.targetBlockId === blockId)) return;
        await tearOffTabOutside(drag.tab, ev, true, drag.tabSetting, extDrop);
    }

    function handleOverviewDragStart(kind: "bookmark" | "tag" | "supertag", name: string, ev: DragEvent): void {
        const tab = makeSpecificTab(kind, name);
        draggingOverviewKey = tab.id;
        setActiveDeckTabDrag({
            sourceBlockId: blockId,
            sourceDeckId: deckId,
            sourceTabCount: tabs.length,
            tab,
            spawnOnly: true,
            droppedInTarget: false,
            externalDrop: null,
            removeTabFromSource: async () => {}
        });
        if (ev.dataTransfer) {
            ev.dataTransfer.effectAllowed = "copyMove";
            ev.dataTransfer.setData("text/x-index-home-tab", tab.id);
        }
    }

    async function handleOverviewDragEnd(ev: DragEvent): Promise<void> {
        const drag = getActiveDeckTabDrag();
        const extDrop = drag?.externalDrop || null;
        setActiveDeckTabDrag(null);
        draggingOverviewKey = null;
        dragOverTabId = null;
        tabBarDropHover = false;
        mergeHover = false;
        mergeWillMix = false;

        if (!drag || drag.droppedInTarget || drag.sourceBlockId !== blockId) return;
        await tearOffTabOutside(drag.tab, ev, false, undefined, extDrop);
    }

    onMount(() => {
        void refresh();
    });
</script>

<div
    bind:this={panelEl}
    class="ix-bento focus-panel index-glass-panel"
    data-deck-tone={deckTone}
    class:merge-hover={mergeHover}
    on:dragover={handlePanelDragOver}
    on:dragleave={handlePanelDragLeave}
    on:drop={(ev) => void handlePanelDrop(ev)}
>
    <header
        class="ix-bento-head"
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
                        class:is-drop-before={dragOverTabId === tab.id && dragOverSide === "before"}
                        class:is-drop-after={dragOverTabId === tab.id && dragOverSide === "after"}
                        aria-selected={activeTabId === tab.id}
                        title={tabs.length > 1
                            ? ht("拖动可排序，拖到卡片外横线处可拆分，拖入其他卡片可合并", "Drag to reorder, drop on line to split, or drop onto any card to merge")
                            : ht("拖入任意卡片可合并为页签", "Drag onto any deck to merge")}
                        on:click={() => switchTab(tab.id)}
                        on:dragstart={(ev) => handleTabDragStart(tab, ev)}
                        on:dragover={(ev) => handleTabDragOver(tab.id, ev)}
                        on:dragleave={() => { if (dragOverTabId === tab.id) dragOverTabId = null; }}
                        on:drop={(ev) => void handleTabDrop(tab.id, ev)}
                        on:dragend={(ev) => void handleTabDragEnd(ev)}
                    >
                        <span class="drag-grip" aria-hidden="true">⋮⋮</span>
                        <span>{getTabIcon(tab)} {tab.label}</span>
                        {#if tab.kind === "today-todos" && todayPendingCount > 0}
                            <span class="ix-bento-badge">{todayPendingCount}</span>
                        {:else if tab.kind === "todos" && todoItems.length > 0}
                            <span class="ix-bento-badge">{todoItems.length}</span>
                        {:else if tab.kind === "bookmarks" && allBookmarks.length > 0}
                            <span class="ix-bento-badge">{allBookmarks.length}</span>
                        {:else if tab.kind === "tags" && allTags.length > 0}
                            <span class="ix-bento-badge">{allTags.length}</span>
                        {:else if tab.kind === "supertags" && allSupertags.length > 0}
                            <span class="ix-bento-badge">{allSupertags.length}</span>
                        {:else if (tab.kind === "bookmark" || tab.kind === "tag" || tab.kind === "supertag") && (blockItemsByTabId[tab.id]?.length || 0) > 0}
                            <span class="ix-bento-badge">{blockItemsByTabId[tab.id].length}</span>
                        {:else if tab.kind === "habits" && habitBadgeText}
                            <span class="ix-bento-badge">{habitBadgeText}</span>
                        {:else if tab.kind === "milestones" && milestonesBadgeCount > 0}
                            <span class="ix-bento-badge">{milestonesBadgeCount}</span>
                        {:else if tab.kind === "flashcards" && flashcardOverview && flashcardOverview.totalDue > 0}
                            <span class="ix-bento-badge due">{flashcardOverview.totalDue}</span>
                        {:else if tab.kind === "onthisday" && onThisDayDocs.length > 0}
                            <span class="ix-bento-badge">{onThisDayDocs.length}</span>
                        {/if}
                        <span
                            class="tab-close-btn index-home-edit-only"
                            role="button"
                            tabindex="0"
                            title={ht("移除此页签", "Remove tab")}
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
                class="tab-add-btn index-home-edit-only"
                on:click={() => { addModalOpen = true; }}
                title={deckTone === "mixed" ? ht("添加任意页签", "Add any tab") : ht("添加页签", "Add tab")}
                aria-label={ht("添加页签", "Add tab")}
            >
                +
            </button>
        </div>

        <div class="header-right">
            {#if tabBarDropHover}
                <span class="merge-hint">{ht("+ 松开固定为页签", "+ Drop to pin tab")}</span>
            {:else if mergeHover}
                <span class="merge-hint">
                    {mergeWillMix
                        ? ht("+ 松开合并为自由组合卡", "+ Drop to create mixed deck")
                        : ht("+ 松开合并为页签", "+ Drop to merge")}
                </span>
            {/if}

            {#if activeTabObj?.kind === "habits"}
                <button
                    type="button"
                    class="deck-action-btn"
                    on:click={() => habitPaneRef?.openAddModal()}
                    title={ht("添加每日习惯或计数器", "Add habit")}
                >
                    {ht("+ 添加习惯", "+ Habit")}
                </button>
            {:else if activeTabObj?.kind === "milestones"}
                <button
                    type="button"
                    class="deck-action-btn"
                    on:click={() => milestonesPaneRef?.openAddModal()}
                    title={ht("添加重要日期或里程碑", "Add milestone")}
                >
                    {ht("+ 添加节点", "+ Add")}
                </button>
            {:else if activeTabObj?.kind === "time-progress"}
                <button
                    type="button"
                    class="ix-bento-icon-btn index-home-edit-only"
                    on:click={() => timeProgressPaneRef?.openSettings()}
                    title={ht("配置显示的进度维度", "Configure progress bars")}
                    aria-label={ht("配置时光进度", "Configure time progress")}
                >
                    ✎
                </button>
            {:else if activeTabObj?.kind === "flashcards" && flashcardOverview && flashcardOverview.totalDue > 0}
                <button
                    type="button"
                    class="deck-cta-btn"
                    on:click={() => openNativeFlashcardReview(app)}
                    title={ht("进入思源原生闪卡复习流", "Start native SiYuan flashcard review")}
                >
                    ▶ {ht("开始复习", "Study")}
                </button>
            {:else if activeTabObj?.kind === "random"}
                <button
                    type="button"
                    class="deck-subtle-btn"
                    disabled={loading}
                    on:click={() => void refreshActive()}
                    title={ht("换一批随机笔记", "Shuffle notes")}
                >
                    {ht("↻ 换一批", "↻ Shuffle")}
                </button>
            {:else}
                <button
                    type="button"
                    class="ix-bento-icon-btn"
                    on:click={() => void refreshActive()}
                    disabled={loading}
                    title={ht("刷新", "Refresh")}
                    aria-label={ht("刷新", "Refresh")}
                >
                    {loading ? "…" : "↻"}
                </button>
            {/if}
        </div>
    </header>

    <div class="ix-bento-body">
        {#key activeTabId}
            <div class="ix-bento-pane">
                {#if activeTabObj?.kind === "recent"}
                    {#if loading && recentItems.length === 0}
                        <div class="ix-bento-empty">{ht("正在读取…", "Loading…")}</div>
                    {:else if recentItems.length === 0}
                        <div class="ix-bento-empty">{ht("暂无最近编辑文档", "No recent documents")}</div>
                    {:else}
                        <div class="ix-bento-grid">
                            {#each recentItems as doc, idx (doc.id)}
                                {@const isFresh = idx === 0 && isFreshlyEdited(doc.updated)}
                                <button
                                    type="button"
                                    class="ix-bento-item"
                                    class:is-fresh={isFresh}
                                    on:click={(ev) => handleGlanceClick(ev, () => glanceDoc(app, doc.id, doc.title), () => openRootDocument(app, doc.id), "recent-doc")}
                                    title={`${doc.notebookName}${doc.hpath}`}
                                >
                                    <span class="ix-bento-glyph">
                                        {#if doc.iconIsImage}
                                            <img src={`/emojis/${doc.iconText}`} alt="" />
                                        {:else}
                                            {doc.iconText || "📄"}
                                        {/if}
                                    </span>
                                    <span class="ix-bento-main">
                                        <span class="ix-bento-item-title">{doc.title}</span>
                                        <span class="ix-bento-item-meta">{doc.notebookName}</span>
                                    </span>
                                    {#if doc.updated}
                                        <span class="ix-bento-item-time" class:is-fresh={isFresh}>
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
                        <div class="ix-bento-empty">{ht("正在扫描未完成待办…", "Scanning open tasks…")}</div>
                    {:else if todoItems.length === 0}
                        <div class="ix-bento-empty">{ht("太棒了，当前没有未完成的待办事项", "All caught up — no pending todos")}</div>
                    {:else}
                        <div class="ix-bento-grid">
                            {#each todoItems as todo (todo.id)}
                                <div class="ix-bento-item ix-todo-item">
                                    <button
                                        type="button"
                                        class="ix-todo-check"
                                        disabled={completingTodoIds.has(todo.id)}
                                        on:click={(ev) => void handleCompleteTodo(todo, ev)}
                                        title={ht("标记为已完成", "Mark done")}
                                        aria-label={`完成待办 ${todo.title}`}
                                    ></button>
                                    <button
                                        type="button"
                                        class="ix-todo-jump"
                                        on:click={(ev) => handleGlanceClick(ev, () => glanceBlock(app, todo), () => openJumpBlock(app, todo), "todo")}
                                        title={`${todo.notebookName}${todo.hpath}`}
                                    >
                                        <span class="ix-bento-main">
                                            <span class="ix-bento-item-title">{todo.title}</span>
                                            <span class="ix-bento-item-meta">{todo.notebookName}{todo.hpath}</span>
                                        </span>
                                        {#if todo.updated}
                                            <span class="ix-bento-item-time">{formatRelativeSiYuanTime(todo.updated)}</span>
                                        {/if}
                                    </button>
                                </div>
                            {/each}
                        </div>
                    {/if}
                {:else if activeTabObj && (activeTabObj.kind === "bookmarks" || activeTabObj.kind === "tags" || activeTabObj.kind === "supertags")}
                    {@const itemKind = activeTabObj.kind === "tags" ? "tag" : activeTabObj.kind === "supertags" ? "supertag" : "bookmark"}
                    <BookmarkTagExplorer
                        {app}
                        kind={itemKind}
                        entries={itemKind === "tag" ? allTags : itemKind === "supertag" ? allSupertags : allBookmarks}
                        selectedName={itemKind === "tag" ? drillTag : itemKind === "supertag" ? drillSupertag : drillBookmark}
                        drillItems={activeDrillItems}
                        {loading}
                        {drillLoading}
                        draggingKey={draggingOverviewKey}
                        pinnedTabIds={existingTabIds}
                        onSelect={(name) => void openOverviewDrill(itemKind, name)}
                        onBack={() => {
                            if (itemKind === "tag") drillTag = null;
                            else if (itemKind === "supertag") drillSupertag = null;
                            else drillBookmark = null;
                        }}
                        onPin={(name) => pinSpecificOverviewTab(itemKind, name)}
                        onDragStart={(name, ev) => handleOverviewDragStart(itemKind, name, ev)}
                        onDragEnd={(ev) => void handleOverviewDragEnd(ev)}
                    />
                {:else if activeTabObj && (activeTabObj.kind === "bookmark" || activeTabObj.kind === "tag" || activeTabObj.kind === "supertag")}
                    <FocusBlockGrid
                        {app}
                        items={activeBlockItems}
                        {loading}
                        emptyText={activeTabObj.kind === "bookmark"
                            ? `暂无属于书签「${activeTabObj.value}」的块`
                            : activeTabObj.kind === "supertag"
                                ? `暂无带有 #${activeTabObj.value} 超级标签的内容`
                                : `暂无属于标签 #${activeTabObj.value}# 的块`}
                    />
                {:else if activeTabObj?.kind === "heatmap"}
                    <HeatmapPane
                        bind:this={heatmapPaneRef}
                        config={tabSettings.heatmap || {}}
                        on:change={(ev) => updateTabSetting("heatmap", ev.detail)}
                    />
                {:else if activeTabObj?.kind === "habits"}
                    <HabitPane
                        bind:this={habitPaneRef}
                        config={tabSettings.habits || {}}
                        bind:badgeText={habitBadgeText}
                        on:change={(ev) => updateTabSetting("habits", ev.detail)}
                    />
                {:else if activeTabObj?.kind === "today-overview"}
                    <TodayOverviewPane
                        bind:this={todayOverviewPaneRef}
                        {app}
                    />
                {:else if activeTabObj?.kind === "time-progress"}
                    <TimeProgressPane
                        bind:this={timeProgressPaneRef}
                        config={tabSettings["time-progress"] || {}}
                        on:change={(ev) => updateTabSetting("time-progress", ev.detail)}
                    />
                {:else if activeTabObj?.kind === "milestones"}
                    <MilestonesPane
                        bind:this={milestonesPaneRef}
                        config={tabSettings.milestones || {}}
                        bind:badgeCount={milestonesBadgeCount}
                        on:change={(ev) => updateTabSetting("milestones", ev.detail)}
                    />
                {:else if activeTabObj && (activeTabObj.kind === "flashcards" || activeTabObj.kind === "random" || activeTabObj.kind === "onthisday")}
                    <KnowledgePane
                        {app}
                        mode={activeTabObj.kind}
                        {loading}
                        {flashcardOverview}
                        {randomDocs}
                        {onThisDayDocs}
                        on:cardAdded={() => void loadTabData(BUILTIN_TABS.flashcards.tab, true)}
                    />
                {/if}
            </div>
        {/key}
    </div>
</div>

{#if addModalOpen}
    <AddDeckTabModal
        tone={deckTone}
        {existingTabIds}
        on:close={() => { addModalOpen = false; }}
        on:add={(ev) => addTabAndActivate(ev.detail)}
    />
{/if}

<style>
    .focus-panel.merge-hover {
        border-color: var(--deck-accent, var(--index-accent-primary));
        box-shadow: var(--home-glass-specular), 0 0 0 2px var(--deck-accent-glow, var(--index-accent-glow)), var(--home-glass-shadow-hover);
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
        gap: 4px;
        padding: 2px;
        border-radius: 8px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
        transition: border-color 0.14s ease, box-shadow 0.14s ease;
    }

    .focus-tabs.is-spawn-target {
        border-color: var(--deck-accent, var(--index-accent-primary));
        box-shadow: 0 0 0 2px var(--deck-accent-glow, var(--index-accent-glow));
    }

    .focus-tab {
        position: relative;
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
        border-color: var(--deck-border-tint, var(--home-glass-border));
        color: var(--home-text-hero);
        box-shadow: 0 1px 4px rgba(15, 36, 59, 0.07);
    }

    .focus-tab.is-dragging {
        opacity: 0.42;
    }

    /* 卡片内 Tab 精确左右插入竖线（同思源原生蓝色高亮） */
    .focus-tab.is-drop-before::before,
    .focus-tab.is-drop-after::after {
        content: "";
        position: absolute;
        top: 2px;
        bottom: 2px;
        width: 3px;
        border-radius: 999px;
        background: var(--deck-accent, var(--index-accent-primary));
        box-shadow: 0 0 6px var(--deck-accent-glow, var(--index-accent-glow));
        pointer-events: none;
        z-index: 3;
    }

    .focus-tab.is-drop-before::before {
        left: -4px;
    }

    .focus-tab.is-drop-after::after {
        right: -4px;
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

    .ix-bento-badge.due {
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--index-accent-badge-text));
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
        color: var(--index-status-error);
    }

    .tab-add-btn {
        width: 26px;
        height: 26px;
        border-radius: var(--home-bento-radius-control);
        border: 1px dashed var(--deck-border-tint, var(--home-glass-border-strong));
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
        border-color: var(--deck-accent, var(--index-accent-primary));
        background: var(--home-glass-strong);
        color: var(--deck-accent, var(--index-accent-primary));
    }

    .header-right {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
    }

    .deck-action-btn,
    .deck-cta-btn,
    .deck-subtle-btn {
        height: 26px;
        padding: 0 10px;
        border-radius: var(--home-bento-radius-control);
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
    }

    .deck-action-btn {
        border: 1px dashed var(--deck-border-tint, var(--home-glass-border-strong));
        background: var(--home-glass-soft);
        color: var(--deck-accent, var(--index-accent-primary));
    }

    .deck-action-btn:hover {
        border-style: solid;
        border-color: var(--deck-accent, var(--index-accent-primary));
        background: var(--home-glass-strong);
    }

    .deck-cta-btn {
        border: 1px solid var(--deck-accent, var(--index-accent-primary));
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--index-accent-badge-text));
    }

    .deck-cta-btn:hover {
        background: var(--deck-accent, var(--index-accent-primary));
        color: #fff;
    }

    .deck-subtle-btn {
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
    }

    .deck-subtle-btn:hover:not(:disabled) {
        border-color: var(--deck-accent, var(--index-accent-primary));
        color: var(--deck-accent, var(--index-accent-primary));
    }

    .merge-hint {
        font-size: 11px;
        font-weight: 600;
        padding: 2px 8px;
        border-radius: 3px;
        background: var(--deck-chip-bg, var(--home-chip-active-bg));
        color: var(--deck-chip-text, var(--index-accent-badge-text));
    }

    .ix-bento-item.is-fresh {
        border-color: var(--home-glass-border-strong);
        box-shadow: var(--home-glass-specular), 0 2px 10px -2px rgba(74, 144, 217, 0.14);
    }

    .ix-bento-item-time.is-fresh {
        color: var(--deck-accent, var(--index-accent-primary));
        font-weight: 600;
        opacity: 1;
    }

    .fresh-dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: var(--deck-accent, #4A90D9);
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
        .fresh-dot {
            animation: none;
        }
    }
</style>
