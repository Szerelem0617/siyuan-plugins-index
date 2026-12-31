<script lang="ts">
    import { onMount } from "svelte";
    import { fetchSyncPost, type App } from "siyuan";
    import { isDevInitSysEnabled } from "../command/registration";
    import { supertagStore } from "../unified-attributes/store/supertag-store";
    import {
        fetchBlocksByBookmark,
        fetchBlocksBySiYuanTag,
        fetchPendingTodos,
        fetchRecentDocuments,
        fetchSupertagBlocks,
        fetchTodayTodos,
        fetchWorkspaceBookmarks,
        fetchWorkspaceSiYuanTags,
        fetchWorkspaceSupertags,
        formatRelativeSiYuanTime,
        type BlockJumpItem,
        type SupertagEntityBlockItem,
        type TodayTodoItem,
        type WorkspaceDocSummary,
        type WorkspaceNamedCount,
        type WorkspaceSupertagSummary
    } from "./home-queries";
    import { openRootDocument } from "./home-actions";
    import { fetchFlashcardOverview, openFloatingFlashcardReview, openNativeFlashcardReview, type FlashcardOverview } from "./home-flashcards";
    import { glanceDoc, handleGlanceClick } from "./home-glance";
    import { homeClickOpenMode, ht, isGlanceDefaultForZone, onHomeDataChanged, onHomeEntered, registerFocusHomepageTabHandler, registerOpenWeeklyPlanHandler, requestFocusHomepageTab, type HomeDataChangeScope } from "./home-ui";
    import { consumeRitualAutoFocusToday, weeklyReviewStore } from "./home-weekly-review";
    import {
        clearExternalProtyleDropIndicator,
        computeDropSide,
        getActiveDeckTabDrag,
        insertTabAtIndex,
        setActiveDeckTabDrag,
        tearOffTabOutside
    } from "./deck/deck-drag";
    import {
        BUILTIN_TABS,
        collectOtherDecksTabStatus,
        findOtherMountedDecksWithTab,
        getTabIcon,
        getTabSvgSymbol,
        isFreshlyEdited,
        loadRememberedActiveTab,
        makeSpecificTab,
        parseDeckConfig,
        registerMountedDeck,
        removeRememberedActiveTab,
        resolveDeckTone,
        saveRememberedActiveTab,
        type DeckId,
        type DeckTabItem,
        type OtherCardTabStatus
    } from "./deck/deck-types";
    import AddDeckTabModal from "./deck/AddDeckTabModal.svelte";
    import HeatmapPane from "./deck/HeatmapPane.svelte";
    import HabitPane from "./deck/HabitPane.svelte";
    import TodayOverviewPane from "./deck/TodayOverviewPane.svelte";
    import TimeblockPane from "./deck/TimeblockPane.svelte";
    import TimeProgressPane from "./deck/TimeProgressPane.svelte";
    import KnowledgeHubPane from "./deck/KnowledgeHubPane.svelte";
    import DatabasesPane from "./deck/DatabasesPane.svelte";
    import JumpCollectionPane from "./deck/JumpCollectionPane.svelte";
    import FlashcardsPane from "./deck/FlashcardsPane.svelte";
    import RevisitPane from "./deck/RevisitPane.svelte";
    import ExcerptsPane from "./deck/ExcerptsPane.svelte";
    import ScratchpadPane from "./deck/ScratchpadPane.svelte";
    import WeeklyReviewPane from "./deck/WeeklyReviewPane.svelte";
    import FocusBlockGrid from "./focus/FocusBlockGrid.svelte";
    import TodayTodosView from "./focus/TodayTodosView.svelte";
    import BookmarkTagExplorer from "./focus/BookmarkTagExplorer.svelte";
    import SupertagExplorer from "./focus/SupertagExplorer.svelte";

    export let app: App;
    export let deckId: DeckId;
    export let blockId = "";
    export let pluginName = "siyuan-plugins-index";
    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;
    export let getHomeDocId: (() => string) | undefined = undefined;

    const initial = parseDeckConfig(deckId, content);
    let tabs: DeckTabItem[] = initial.tabs;
    const rememberedTabId = loadRememberedActiveTab(blockId, deckId);
    let activeTabId = rememberedTabId && tabs.some(t => t.id === rememberedTabId)
        ? rememberedTabId
        : tabs[0].id;
    let limit = initial.limit;

    // ─── 数据态 ───
    let recentItems: WorkspaceDocSummary[] = [];
    let todayDailyNoteIds: string[] = [];
    let todayDailyTasks: TodayTodoItem[] = [];
    let todayCreatedTasks: TodayTodoItem[] = [];
    let todoItems: BlockJumpItem[] = [];
    let allBookmarks: WorkspaceNamedCount[] = [];
    let allTags: WorkspaceNamedCount[] = [];
    let allSupertags: WorkspaceSupertagSummary[] = [];
    let btKind: "bookmark" | "tag" = "bookmark";
    let drillSimple: { kind: "bookmark" | "tag"; name: string } | null = null;
    let drillSupertagName: string | null = null;
    let drillBlocks: Record<string, BlockJumpItem[]> = {};
    let drillSupertagBlocks: Record<string, SupertagEntityBlockItem[]> = {};
    let drillLoading = false;
    let blockItemsByTabId: Record<string, BlockJumpItem[]> = {};
    let flashcardOverview: FlashcardOverview | null = null;
    let loading = true;

    // 子 Pane 实例引用与徽标回传
    let heatmapPaneRef: HeatmapPane | null = null;
    let habitPaneRef: HabitPane | null = null;
    let todayOverviewPaneRef: TodayOverviewPane | null = null;
    let timeblockPaneRef: TimeblockPane | null = null;
    let timeProgressPaneRef: TimeProgressPane | null = null;
    let knowledgeHubPaneRef: KnowledgeHubPane | null = null;
    let databasesPaneRef: DatabasesPane | null = null;
    let revisitPaneRef: RevisitPane | null = null;
    let excerptsPaneRef: ExcerptsPane | null = null;
    let weeklyReviewPaneRef: WeeklyReviewPane | null = null;
    let habitBadgeText = "";

    // ─── 拖拽与弹窗态 ───
    let panelEl: HTMLElement | null = null;
    let tabsStripEl: HTMLDivElement | null = null;
    let canScrollTabsLeft = false;
    let canScrollTabsRight = false;

    function updateTabsScrollMask(): void {
        if (!tabsStripEl) return;
        const { scrollLeft, scrollWidth, clientWidth } = tabsStripEl;
        canScrollTabsLeft = scrollLeft > 2;
        canScrollTabsRight = scrollLeft + clientWidth < scrollWidth - 2;
    }

    function handleTabsWheel(ev: WheelEvent): void {
        if (!tabsStripEl || tabsStripEl.scrollWidth <= tabsStripEl.clientWidth + 1) return;
        const delta = Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY;
        if (!delta) return;
        ev.preventDefault();
        tabsStripEl.scrollLeft += delta;
        updateTabsScrollMask();
    }

    function scrollActiveTabIntoView(): void {
        requestAnimationFrame(() => {
            const activeEl = tabsStripEl?.querySelector<HTMLElement>(".focus-tab.active");
            activeEl?.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" });
            updateTabsScrollMask();
        });
    }
    let draggingTabId: string | null = null;
    let draggingOverviewKey: string | null = null;
    let previewTab: DeckTabItem | null = null;
    let previewInsertIndex: number | null = null;
    let tabBarDropHover = false;
    let mergeHover = false;
    let focusFlash = false;
    let addModalOpen = false;
    let addModalOtherTabs = new Map<string, OtherCardTabStatus>();

    function openAddTabModal(): void {
        addModalOtherTabs = collectOtherDecksTabStatus(blockId, isHomeLocked());
        addModalOpen = true;
    }

    function persistConfig(): void {
        setContent?.(JSON.stringify({ tabs, limit }));
    }

    $: deckTone = resolveDeckTone(deckId, tabs);
    $: activeTabObj = tabs.find(t => t.id === activeTabId) || tabs[0];
    $: existingTabIds = new Set(tabs.map(t => t.id));
    $: todayTaskIdSet = new Set([...todayDailyTasks.map(t => t.id), ...todayCreatedTasks.map(t => t.id)]);
    $: todayPendingCount =
        todayDailyTasks.filter(t => !t.checked).length +
        todayCreatedTasks.filter(t => !t.checked).length +
        todoItems.filter(t => !todayTaskIdSet.has(t.id)).length;

    $: activeBlockItems = activeTabObj ? (blockItemsByTabId[activeTabObj.id] || []) : [];
    $: activeSimpleDrillKey = activeTabObj?.kind === "bookmarks-tags" && drillSimple
        ? `${drillSimple.kind}:${drillSimple.name}`
        : "";
    $: activeSimpleDrillItems = activeSimpleDrillKey ? (drillBlocks[activeSimpleDrillKey] || []) : [];
    $: activeSupertagDrillItems = activeTabObj?.kind === "supertags" && drillSupertagName
        ? (drillSupertagBlocks[drillSupertagName] || [])
        : [];

    async function loadTabData(tab: DeckTabItem, force = false): Promise<void> {
        const excludeId = getHomeDocId?.() || "";
        if (tab.kind === "recent") {
            recentItems = await fetchRecentDocuments(Math.max(limit, 16), excludeId);
        } else if (tab.kind === "today-todos") {
            const [data, pending] = await Promise.all([
                fetchTodayTodos(40),
                fetchPendingTodos(24)
            ]);
            todayDailyNoteIds = data.dailyNoteIds;
            todayDailyTasks = data.dailyNoteTasks;
            todayCreatedTasks = data.createdTodayTasks;
            todoItems = pending;
        } else if (tab.kind === "bookmarks-tags") {
            const [bmList, tagList] = await Promise.all([
                fetchWorkspaceBookmarks(),
                fetchWorkspaceSiYuanTags()
            ]);
            allBookmarks = bmList;
            allTags = tagList;
            if (drillSimple) {
                const { kind, name } = drillSimple;
                const pool = kind === "tag" ? allTags : allBookmarks;
                if (!pool.some(e => e.name === name)) {
                    drillSimple = null;
                } else {
                    const list = kind === "bookmark"
                        ? await fetchBlocksByBookmark(name, 24)
                        : await fetchBlocksBySiYuanTag(name, 24);
                    drillBlocks = { ...drillBlocks, [`${kind}:${name}`]: list };
                }
            }
        } else if (tab.kind === "supertags") {
            if (!isDevInitSysEnabled()) {
                allSupertags = [];
                drillSupertagName = null;
                return;
            }
            await supertagStore.init();
            const enabled = supertagStore
                .getAll()
                .filter(s => s.enabled)
                .map(s => ({
                    name: s.name,
                    desc: s.description || "",
                    fieldCount: Array.isArray(s.schema) ? s.schema.length : 0
                }));
            allSupertags = await fetchWorkspaceSupertags(enabled);
            if (drillSupertagName && !allSupertags.some(s => s.name === drillSupertagName)) {
                drillSupertagName = null;
            } else if (drillSupertagName) {
                const list = await fetchSupertagBlocks(drillSupertagName, 36);
                drillSupertagBlocks = { ...drillSupertagBlocks, [drillSupertagName]: list };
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
            if (force) await revisitPaneRef?.refreshBatch();
        } else if (tab.kind === "excerpts") {
            if (force) await excerptsPaneRef?.refresh();
        } else if (tab.kind === "weekly-review") {
            await weeklyReviewPaneRef?.refresh();
        } else if (tab.kind === "heatmap") {
            await heatmapPaneRef?.refresh();
        } else if (tab.kind === "habits") {
            await habitPaneRef?.refresh();
        } else if (tab.kind === "today-overview") {
            await todayOverviewPaneRef?.refresh();
        } else if (tab.kind === "time-progress") {
            timeProgressPaneRef?.refresh();
        } else if (tab.kind === "knowledge-hub") {
            await knowledgeHubPaneRef?.refresh();
        } else if (tab.kind === "databases") {
            await databasesPaneRef?.refresh();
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
        saveRememberedActiveTab(blockId, id);
        scrollActiveTabIntoView();
        const target = tabs.find(t => t.id === id);
        if (!target) return;
        if ((target.kind === "bookmark" || target.kind === "tag" || target.kind === "supertag") && !blockItemsByTabId[id]) {
            void loadTabData(target);
        } else if (target.kind === "bookmarks-tags" && allBookmarks.length === 0 && allTags.length === 0) {
            void loadTabData(target);
        } else if (target.kind === "supertags" && allSupertags.length === 0) {
            void loadTabData(target);
        } else if (target.kind === "flashcards" && !flashcardOverview) {
            void loadTabData(target);
        }
    }

    function addTabAndActivate(item: DeckTabItem): void {
        if (!tabs.some(t => t.id === item.id)) {
            tabs = [...tabs, item];
        }
        activeTabId = item.id;
        saveRememberedActiveTab(blockId, activeTabId);
        persistConfig();
        addModalOpen = false;
        scrollActiveTabIntoView();
        void loadTabData(item);
    }

    async function addOrMoveTabAndActivate(item: DeckTabItem): Promise<void> {
        const sources = findOtherMountedDecksWithTab(blockId, item.id);
        if (sources.length > 0) {
            if (isHomeLocked() && sources.some(s => s.getTabs().length <= 1)) return;
            addTabAndActivate(item);
            for (const src of sources) {
                await src.removeTab(item.id);
            }
            return;
        }
        addTabAndActivate(item);
    }

    function openOrAddBuiltinTab(kind: "random" | "excerpts"): void {
        if (requestFocusHomepageTab(kind)) return;
        addTabAndActivate(BUILTIN_TABS[kind].tab);
    }
    async function removeTabOrDeleteBlock(tabId: string): Promise<void> {
        const remaining = tabs.filter(t => t.id !== tabId);
        if (remaining.length === 0) {
            // 锁定态禁止直接删除卡片块（避免破坏 2 列超级块结构）；移除整卡统一走右上角「+」面板自动重排
            if (isHomeLocked()) return;
            removeRememberedActiveTab(blockId);
            if (blockId) {
                await fetchSyncPost("/api/block/deleteBlock", { id: blockId });
            }
            return;
        }
        tabs = remaining;
        if (activeTabId === tabId) {
            activeTabId = remaining[0].id;
            saveRememberedActiveTab(blockId, activeTabId);
        }
        persistConfig();
    }

    async function openSimpleDrill(kind: "bookmark" | "tag", name: string): Promise<void> {
        btKind = kind;
        drillSimple = { kind, name };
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

    async function openSupertagDrill(name: string): Promise<void> {
        drillSupertagName = name;
        drillLoading = !drillSupertagBlocks[name];
        try {
            const list = await fetchSupertagBlocks(name, 36);
            drillSupertagBlocks = { ...drillSupertagBlocks, [name]: list };
        } finally {
            drillLoading = false;
        }
    }

    function pinSpecificOverviewTab(kind: "bookmark" | "tag" | "supertag", name: string): void {
        const item = makeSpecificTab(kind, name);
        if (kind === "supertag" && drillSupertagBlocks[name]) {
            blockItemsByTabId = { ...blockItemsByTabId, [item.id]: drillSupertagBlocks[name] };
        } else if (drillBlocks[item.id]) {
            blockItemsByTabId = { ...blockItemsByTabId, [item.id]: drillBlocks[item.id] };
        }
        addTabAndActivate(item);
    }

    function handleTodayTodoToggled(ev: CustomEvent<{ id: string; checked: boolean }>): void {
        if (ev.detail.checked) {
            todoItems = todoItems.filter(t => t.id !== ev.detail.id);
        }
    }

    async function handleTodayTodoAdded(): Promise<void> {
        await loadTabData(BUILTIN_TABS["today-todos"].tab);
    }

    // ─── 页签拖拽（精准左右插入线 / 任意跨卡自由混搭变灰 / 拖出卡片外复用晶金落位线精准落位） ───

    function spawnTabInSelf(spawned: DeckTabItem, index?: number | null): void {
        if (!tabs.some(t => t.id === spawned.id)) {
            tabs = insertTabAtIndex(tabs, spawned, index);
            activeTabId = spawned.id;
            saveRememberedActiveTab(blockId, activeTabId);
            persistConfig();
            if (drillBlocks[spawned.id]) {
                blockItemsByTabId = { ...blockItemsByTabId, [spawned.id]: drillBlocks[spawned.id] };
            }
            void loadTabData(spawned);
        }
    }

    function isHomeLocked(): boolean {
        return Boolean(panelEl?.closest('.protyle[data-index-home="true"][data-index-home-locked="true"]'));
    }

    function canAcceptExternalTab(): boolean {
        const drag = getActiveDeckTabDrag();
        if (!drag || drag.sourceBlockId === blockId || tabs.some(t => t.id === drag.tab.id)) {
            return false;
        }
        // 主页锁定态：严禁产生跨组混搭灰卡，且严禁把源卡片最后 1 个页签抽空（保证标准四格排版永不失效）
        if (isHomeLocked()) {
            if (!drag.spawnOnly && drag.sourceTabCount <= 1) return false;
            if (resolveDeckTone(deckId, [...tabs, drag.tab]) !== deckId) return false;
        }
        return true;
    }

    function clearLocalDragHover(): void {
        mergeHover = false;
        previewTab = null;
        previewInsertIndex = null;
        tabBarDropHover = false;
    }

    function setTabInsertPreview(drag: NonNullable<ReturnType<typeof getActiveDeckTabDrag>>, rawIdx: number): void {
        if (drag.sourceBlockId === blockId && !drag.spawnOnly) {
            const fromIdx = tabs.findIndex(t => t.id === drag.tab.id);
            // 原位前后两侧属无变化，不弹出多余占位
            if (fromIdx !== -1 && (rawIdx === fromIdx || rawIdx === fromIdx + 1)) {
                previewTab = null;
                previewInsertIndex = null;
                return;
            }
        }
        previewTab = drag.tab;
        previewInsertIndex = Math.max(0, Math.min(tabs.length, rawIdx));
    }

    function handleTabDragStart(tab: DeckTabItem, ev: DragEvent): void {
        draggingTabId = tab.id;
        setActiveDeckTabDrag({
            sourceBlockId: blockId,
            sourceDeckId: deckId,
            sourceTabCount: tabs.length,
            sourceProtyleEl: panelEl?.closest<HTMLElement>(".protyle") || null,
            tab,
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
        const targetIdx = tabs.findIndex(t => t.id === targetTabId);
        if (targetIdx === -1) return;
        const side = computeDropSide(ev);
        const rawIdx = side === "before" ? targetIdx : targetIdx + 1;

        // 支持：1) 本卡书签/标签/Supertag 芯片固定；2) 本卡页签排序；3) 任意外部 Deck 页签精确插入并金色预览占位
        if (drag.sourceBlockId === blockId) {
            if (drag.spawnOnly) {
                if (canAcceptTabBarSpawn()) {
                    ev.preventDefault();
                    drag.clearCardHover = clearLocalDragHover;
                    clearExternalProtyleDropIndicator();
                    if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
                    setTabInsertPreview(drag, rawIdx);
                    tabBarDropHover = true;
                }
                return;
            }
            if (drag.tab.id !== targetTabId) {
                ev.preventDefault();
                drag.clearCardHover = clearLocalDragHover;
                clearExternalProtyleDropIndicator();
                if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
                setTabInsertPreview(drag, rawIdx);
            } else {
                previewTab = null;
                previewInsertIndex = null;
            }
            return;
        }

        if (canAcceptExternalTab()) {
            ev.preventDefault();
            drag.clearCardHover = clearLocalDragHover;
            clearExternalProtyleDropIndicator();
            if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
            setTabInsertPreview(drag, rawIdx);
            mergeHover = true;
        }
    }

    async function commitInternalDropAt(drag: NonNullable<ReturnType<typeof getActiveDeckTabDrag>>, insertIdx: number | null): Promise<void> {
        if (drag.sourceBlockId === blockId) {
            if (drag.spawnOnly) {
                spawnTabInSelf(drag.tab, insertIdx);
                drag.droppedInTarget = true;
                clearLocalDragHover();
                return;
            }

            const fromIdx = tabs.findIndex(t => t.id === drag.tab.id);
            if (fromIdx !== -1 && typeof insertIdx === "number" && insertIdx !== fromIdx && insertIdx !== fromIdx + 1) {
                const next = [...tabs];
                const [moved] = next.splice(fromIdx, 1);
                const adjustedIdx = fromIdx < insertIdx ? insertIdx - 1 : insertIdx;
                next.splice(Math.max(0, Math.min(next.length, adjustedIdx)), 0, moved);
                tabs = next;
                saveRememberedActiveTab(blockId, activeTabId);
                persistConfig();
            }
            drag.droppedInTarget = true;
            clearLocalDragHover();
            return;
        }

        if (canAcceptExternalTab()) {
            await acceptExternalDrag(drag, insertIdx);
        }
    }

    async function handleTabDrop(targetTabId: string, ev: DragEvent): Promise<void> {
        const drag = getActiveDeckTabDrag();
        if (!drag) return;
        const targetIdx = tabs.findIndex(t => t.id === targetTabId);
        const side = computeDropSide(ev);
        const dropIdx = previewInsertIndex ?? (targetIdx >= 0 ? (side === "before" ? targetIdx : targetIdx + 1) : tabs.length);

        if (drag.sourceBlockId === blockId || canAcceptExternalTab()) {
            ev.preventDefault();
            ev.stopPropagation();
            await commitInternalDropAt(drag, dropIdx);
        }
    }

    function handleGhostDragOver(ev: DragEvent): void {
        const drag = getActiveDeckTabDrag();
        if (!drag) return;
        ev.preventDefault();
        ev.stopPropagation();
        drag.clearCardHover = clearLocalDragHover;
        clearExternalProtyleDropIndicator();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = drag.spawnOnly ? "copy" : "move";
    }

    async function handleGhostDrop(ev: DragEvent): Promise<void> {
        const drag = getActiveDeckTabDrag();
        if (!drag) return;
        ev.preventDefault();
        ev.stopPropagation();
        await commitInternalDropAt(drag, previewInsertIndex);
    }

    function canAcceptTabBarSpawn(): boolean {
        const drag = getActiveDeckTabDrag();
        if (!drag?.spawnOnly || drag.sourceBlockId !== blockId || tabs.some(t => t.id === drag.tab.id)) {
            return false;
        }
        if (isHomeLocked() && resolveDeckTone(deckId, [...tabs, drag.tab]) !== deckId) {
            return false;
        }
        return true;
    }

    function canAcceptSelfReorder(): boolean {
        const drag = getActiveDeckTabDrag();
        return Boolean(drag && !drag.spawnOnly && drag.sourceBlockId === blockId && tabs.length > 1);
    }

    function handleTabBarDragOver(ev: DragEvent): void {
        const drag = getActiveDeckTabDrag();
        if (!drag) return;
        if (canAcceptTabBarSpawn()) {
            ev.preventDefault();
            drag.clearCardHover = clearLocalDragHover;
            clearExternalProtyleDropIndicator();
            if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
            if (previewInsertIndex === null) setTabInsertPreview(drag, tabs.length);
            tabBarDropHover = true;
            return;
        }
        if (canAcceptSelfReorder()) {
            ev.preventDefault();
            drag.clearCardHover = clearLocalDragHover;
            clearExternalProtyleDropIndicator();
            if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
            if (previewInsertIndex === null) setTabInsertPreview(drag, tabs.length);
            return;
        }
        if (canAcceptExternalTab()) {
            ev.preventDefault();
            drag.clearCardHover = clearLocalDragHover;
            clearExternalProtyleDropIndicator();
            if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
            if (previewInsertIndex === null) setTabInsertPreview(drag, tabs.length);
            mergeHover = true;
        }
    }

    function handleTabBarDragLeave(ev: DragEvent): void {
        if (!tabBarDropHover) return;
        const container = ev.currentTarget as HTMLElement | null;
        const related = ev.relatedTarget as Node | null;
        if (!container || !related || !container.contains(related)) {
            tabBarDropHover = false;
        }
    }

    async function handleTabBarDrop(ev: DragEvent): Promise<void> {
        const drag = getActiveDeckTabDrag();
        const dropIdx = previewInsertIndex ?? tabs.length;
        if (!drag || (!canAcceptTabBarSpawn() && !canAcceptSelfReorder() && !canAcceptExternalTab())) {
            tabBarDropHover = false;
            return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        await commitInternalDropAt(drag, dropIdx);
    }

    async function acceptExternalDrag(drag: NonNullable<ReturnType<typeof getActiveDeckTabDrag>>, insertIdx?: number | null): Promise<void> {
        clearLocalDragHover();
        clearExternalProtyleDropIndicator();
        drag.droppedInTarget = true;
        tabs = insertTabAtIndex(tabs, drag.tab, insertIdx);
        activeTabId = drag.tab.id;
        saveRememberedActiveTab(blockId, activeTabId);
        persistConfig();
        await drag.removeTabFromSource();
        void loadTabData(drag.tab);
    }

    function handlePanelDragOver(ev: DragEvent): void {
        const drag = getActiveDeckTabDrag();
        if (!drag || !canAcceptExternalTab() || !panelEl) return;
        // 解锁态将卡片四周 14px 外边缘留给思源原生块横/竖线落位；锁定态无外部落位线，整卡均可接收同色兼容页签
        if (!isHomeLocked()) {
            const rect = panelEl.getBoundingClientRect();
            if (
                ev.clientY < rect.top + 14 ||
                ev.clientY > rect.bottom - 14 ||
                ev.clientX < rect.left + 14 ||
                ev.clientX > rect.right - 14
            ) {
                clearLocalDragHover();
                return;
            }
        }
        ev.preventDefault();
        drag.clearCardHover = clearLocalDragHover;
        clearExternalProtyleDropIndicator();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
        if (previewInsertIndex === null) setTabInsertPreview(drag, tabs.length);
        mergeHover = true;
    }

    function handlePanelDragLeave(ev: DragEvent): void {
        if ((!mergeHover && previewInsertIndex === null) || !panelEl) return;
        const related = ev.relatedTarget as Node | null;
        if (!related || !panelEl.contains(related)) {
            clearLocalDragHover();
        }
    }

    async function handlePanelDrop(ev: DragEvent): Promise<void> {
        const drag = getActiveDeckTabDrag();
        if (!drag || !canAcceptExternalTab() || !mergeHover) return;
        ev.preventDefault();
        ev.stopPropagation();
        await acceptExternalDrag(drag, previewInsertIndex);
    }

    async function handleTabDragEnd(ev: DragEvent): Promise<void> {
        const drag = getActiveDeckTabDrag();
        const extDrop = drag?.externalDrop || null;
        setActiveDeckTabDrag(null);
        draggingTabId = null;
        clearLocalDragHover();

        if (!drag || drag.droppedInTarget || drag.sourceBlockId !== blockId) return;
        // 单页签卡片仅在拖到「其他块」的落位线处时执行整体搬迁；多页签卡片可在卡片外任意拆分
        if (tabs.length <= 1 && (!extDrop || extDrop.targetBlockId === blockId)) return;
        await tearOffTabOutside({
            tab: drag.tab,
            ev,
            isLocked: isHomeLocked(),
            sourceBlockId: blockId,
            sourceDeckId: deckId,
            pluginName,
            limit,
            panelEl,
            externalDrop: extDrop,
            removeTab: () => removeTabOrDeleteBlock(drag.tab.id)
        });
    }

    function handleOverviewDragStart(kind: "bookmark" | "tag" | "supertag", name: string, ev: DragEvent): void {
        const tab = makeSpecificTab(kind, name);
        draggingOverviewKey = tab.id;
        setActiveDeckTabDrag({
            sourceBlockId: blockId,
            sourceDeckId: deckId,
            sourceTabCount: tabs.length,
            sourceProtyleEl: panelEl?.closest<HTMLElement>(".protyle") || null,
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
        clearLocalDragHover();

        if (!drag || drag.droppedInTarget || drag.sourceBlockId !== blockId) return;
        await tearOffTabOutside({
            tab: drag.tab,
            ev,
            isLocked: isHomeLocked(),
            sourceBlockId: blockId,
            sourceDeckId: deckId,
            pluginName,
            limit,
            panelEl,
            externalDrop: extDrop
        });
    }

    const DOC_SYNC_KINDS = new Set<DeckTabItem["kind"]>([
        "recent",
        "bookmarks-tags",
        "bookmark",
        "tag",
        "supertags",
        "supertag",
        "today-todos",
        "knowledge-hub",
        "databases"
    ]);
    const TODO_SYNC_KINDS = new Set<DeckTabItem["kind"]>(["today-todos", "recent"]);

    onMount(() => {
        void refresh();

        // 跨卡事件总线联动：在任意卡片完成标注/制卡/速记待办/删文档后，按 scope 精准静默刷新受影响的页签
        let syncTimer: ReturnType<typeof setTimeout> | null = null;
        const pendingScopes = new Set<HomeDataChangeScope>();
        const unsubData = onHomeDataChanged((scope, detail) => {
            if (detail?.optimistic) return;
            if (scope !== "doc" && scope !== "todo" && scope !== "flashcard") return;
            pendingScopes.add(scope);
            if (syncTimer) clearTimeout(syncTimer);
            syncTimer = setTimeout(() => {
                syncTimer = null;
                const scopes = Array.from(pendingScopes);
                pendingScopes.clear();
                const targets = tabs.filter((t) => {
                    if (scopes.includes("doc") && DOC_SYNC_KINDS.has(t.kind)) return true;
                    if (scopes.includes("todo") && TODO_SYNC_KINDS.has(t.kind)) return true;
                    if (scopes.includes("flashcard") && t.kind === "flashcards") return true;
                    return false;
                });
                if (targets.length > 0) {
                    void Promise.all(targets.map(t => loadTabData(t)));
                }
            }, 260);
        });

        const unsubEnter = onHomeEntered(() => {
            if (!panelEl || !panelEl.isConnected || panelEl.offsetParent === null) return;
            void tryRitualAutoFocus();
            if (!activeTabObj) return;
            void loadTabData(activeTabObj, false);
        });

        async function tryRitualAutoFocus(): Promise<void> {
            const wrTab = tabs.find(t => t.kind === "weekly-review");
            if (!wrTab) return;
            await weeklyReviewStore.init();
            if (consumeRitualAutoFocusToday()) {
                switchTab(wrTab.id);
            }
        }
        void tryRitualAutoFocus();

        const unsubOpenWeeklyPlan = registerOpenWeeklyPlanHandler(() => {
            if (!panelEl || !panelEl.isConnected || panelEl.offsetParent === null) {
                return { handled: false, preferred: false };
            }
            const preferred = deckId === "knowledge-review";
            openOrAddBuiltinTab("weekly-review");
            panelEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
            return { handled: true, preferred };
        });

        let focusFlashTimer: ReturnType<typeof setTimeout> | null = null;
        const unsubFocus = registerFocusHomepageTabHandler((kind) => {
            if (!panelEl || !panelEl.isConnected || panelEl.offsetParent === null) return false;
            const match = tabs.find(t => t.kind === kind);
            if (!match) return false;
            switchTab(match.id);
            panelEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
            focusFlash = false;
            requestAnimationFrame(() => {
                focusFlash = true;
                if (focusFlashTimer) clearTimeout(focusFlashTimer);
                focusFlashTimer = setTimeout(() => {
                    focusFlashTimer = null;
                    focusFlash = false;
                }, 680);
            });
            return true;
        });

        const unsubDeck = registerMountedDeck({
            blockId,
            deckId,
            isVisible: () => Boolean(panelEl && panelEl.isConnected && panelEl.offsetParent !== null),
            getTabs: () => tabs,
            removeTab: (tabId) => removeTabOrDeleteBlock(tabId)
        });

        let ro: ResizeObserver | null = null;
        if (tabsStripEl) {
            updateTabsScrollMask();
            ro = new ResizeObserver(() => updateTabsScrollMask());
            ro.observe(tabsStripEl);
        }
        return () => {
            unsubData();
            unsubEnter();
            unsubOpenWeeklyPlan();
            unsubFocus();
            unsubDeck();
            if (syncTimer) clearTimeout(syncTimer);
            if (focusFlashTimer) clearTimeout(focusFlashTimer);
            ro?.disconnect();
        };
    });

    $: tabs, activeTabId, requestAnimationFrame(updateTabsScrollMask);
</script>

<div
    bind:this={panelEl}
    class="ix-bento focus-panel index-glass-panel"
    data-deck-tone={deckTone}
    class:merge-hover={mergeHover}
    class:focus-flash={focusFlash}
    on:dragover={handlePanelDragOver}
    on:dragleave={handlePanelDragLeave}
    on:drop={(ev) => void handlePanelDrop(ev)}
>
    <header
        class="ix-bento-head"
        on:dragover={handleTabBarDragOver}
        on:dragleave={handleTabBarDragLeave}
        on:drop={(ev) => void handleTabBarDrop(ev)}
    >
        <div class="tabs-bar-wrap">
            <div
                bind:this={tabsStripEl}
                class="focus-tabs"
                class:is-single={tabs.length <= 1}
                class:is-spawn-target={tabBarDropHover || previewInsertIndex !== null}
                class:mask-left={canScrollTabsLeft && !canScrollTabsRight}
                class:mask-right={!canScrollTabsLeft && canScrollTabsRight}
                class:mask-both={canScrollTabsLeft && canScrollTabsRight}
                role="tablist"
                on:scroll={updateTabsScrollMask}
                on:wheel={handleTabsWheel}
            >
                {#each tabs as tab, idx (tab.id)}
                    {#if previewTab && previewInsertIndex === idx}
                        <div
                            class="focus-tab-ghost"
                            role="presentation"
                            on:dragover={handleGhostDragOver}
                            on:drop={(ev) => void handleGhostDrop(ev)}
                        >
                            <span class="tab-label-inner">
                                {getTabIcon(previewTab)}
                                {#if getTabSvgSymbol(previewTab)}
                                    <svg class="ix-tab-svg-ico" aria-hidden="true"><use xlink:href={getTabSvgSymbol(previewTab)}></use></svg>
                                {/if}
                                {previewTab.label}
                            </span>
                        </div>
                    {/if}
                    <button
                        type="button"
                        role="tab"
                        draggable="true"
                        class="focus-tab"
                        class:active={activeTabId === tab.id}
                        class:is-dragging={draggingTabId === tab.id}
                        aria-selected={activeTabId === tab.id}
                        title={tabs.length > 1
                            ? ht("拖动可排序，拖到卡片外落位线处可拆分，拖入其他卡片可合并", "Drag to reorder, drop on line to split, or drop onto any card to merge")
                            : ht("拖入任意卡片可合并为页签", "Drag onto any deck to merge")}
                        on:click={() => switchTab(tab.id)}
                        on:dragstart={(ev) => handleTabDragStart(tab, ev)}
                        on:dragover={(ev) => handleTabDragOver(tab.id, ev)}
                        on:drop={(ev) => void handleTabDrop(tab.id, ev)}
                        on:dragend={(ev) => void handleTabDragEnd(ev)}
                    >
                        <span class="drag-grip index-home-edit-only" aria-hidden="true">⋮⋮</span>
                        <span class="tab-label-inner">
                            {getTabIcon(tab)}
                            {#if getTabSvgSymbol(tab)}
                                <svg class="ix-tab-svg-ico" aria-hidden="true"><use xlink:href={getTabSvgSymbol(tab)}></use></svg>
                            {/if}
                            {tab.label}
                        </span>
                        {#if tab.kind === "today-todos" && todayPendingCount > 0}
                            <span class="ix-bento-badge">{todayPendingCount}</span>
                        {:else if (tab.kind === "bookmark" || tab.kind === "tag" || tab.kind === "supertag") && (blockItemsByTabId[tab.id]?.length || 0) > 0}
                            <span class="ix-bento-badge">{blockItemsByTabId[tab.id].length}</span>
                        {:else if tab.kind === "habits" && habitBadgeText}
                            <span class="ix-bento-badge">{habitBadgeText}</span>
                        {:else if tab.kind === "flashcards" && flashcardOverview && flashcardOverview.totalDue > 0}
                            <span class="ix-bento-badge due">{flashcardOverview.totalDue}</span>
                        {/if}
                        <span
                            class="tab-close-btn"
                            class:index-home-edit-only={tabs.length <= 1}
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
                {#if previewTab && previewInsertIndex === tabs.length}
                    <div
                        class="focus-tab-ghost"
                        role="presentation"
                        on:dragover={handleGhostDragOver}
                        on:drop={(ev) => void handleGhostDrop(ev)}
                    >
                        <span class="tab-label-inner">
                            {getTabIcon(previewTab)}
                            {#if getTabSvgSymbol(previewTab)}
                                <svg class="ix-tab-svg-ico" aria-hidden="true"><use xlink:href={getTabSvgSymbol(previewTab)}></use></svg>
                            {/if}
                            {previewTab.label}
                        </span>
                    </div>
                {/if}
            </div>

            <button
                type="button"
                class="tab-add-btn"
                on:click={openAddTabModal}
                title={deckTone === "mixed" ? ht("添加或移入任意页签", "Add or move any tab") : ht("点击添加或移入本卡页签", "Add or move tabs to this card")}
                aria-label={ht("添加页签", "Add tab")}
            >
                +
            </button>
        </div>

        <div class="header-right">
            {#if activeTabObj?.kind === "random" || activeTabObj?.kind === "excerpts"}
                <button
                    type="button"
                    class="deck-subtle-btn"
                    disabled={loading}
                    on:click={() => void refreshActive()}
                    title={activeTabObj.kind === "excerpts" ? ht("换一批摘录片段", "Shuffle excerpts") : ht("重新抽取 8 篇旧记", "Draw 8 new notes")}
                >
                    {ht("↻ 换一批", "↻ Shuffle")}
                </button>
            {:else if activeTabObj?.kind !== "timeblock" && activeTabObj?.kind !== "scratchpad" && activeTabObj?.kind !== "habits" && activeTabObj?.kind !== "time-progress"}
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
                    <JumpCollectionPane
                        items={recentItems}
                        {loading}
                        resetKey="recent"
                        loadingText={ht("正在读取…", "Loading…")}
                        emptyText={ht("暂无最近编辑文档", "No recent documents")}
                    >
                        <span slot="toolbar" let:total class="recent-toolbar-hint">
                            {ht(`${total} 篇`, `${total} docs`)}
                        </span>

                        <button
                            slot="item"
                            let:item
                            let:index
                            type="button"
                            class="ix-bento-item"
                            class:is-fresh={index === 0 && isFreshlyEdited(item.updated)}
                            on:click={(ev) => handleGlanceClick(ev, () => glanceDoc(app, item.id, item.title), () => openRootDocument(app, item.id), "jump")}
                            title={`${item.notebookName}${item.hpath}`}
                        >
                            <span class="ix-bento-glyph">
                                {#if item.iconIsImage}
                                    <img src={`/emojis/${item.iconText}`} alt="" />
                                {:else}
                                    {item.iconText || "📄"}
                                {/if}
                            </span>
                            <span class="ix-bento-main">
                                <span class="ix-bento-item-title">{item.title}</span>
                            </span>
                            {#if item.updated}
                                <span class="ix-bento-item-time" class:is-fresh={index === 0 && isFreshlyEdited(item.updated)}>
                                    {#if index === 0 && isFreshlyEdited(item.updated)}
                                        <span class="fresh-dot" aria-hidden="true"></span>
                                    {/if}
                                    {formatRelativeSiYuanTime(item.updated)}
                                </span>
                            {/if}
                        </button>
                    </JumpCollectionPane>
                {:else if activeTabObj?.kind === "today-todos"}
                    <TodayTodosView
                        {app}
                        {loading}
                        bind:dailyNoteIds={todayDailyNoteIds}
                        bind:dailyTasks={todayDailyTasks}
                        bind:createdTasks={todayCreatedTasks}
                        bind:pendingTodos={todoItems}
                        on:toggled={handleTodayTodoToggled}
                        on:added={() => void handleTodayTodoAdded()}
                    />
                {:else if activeTabObj?.kind === "bookmarks-tags"}
                    <BookmarkTagExplorer
                        {app}
                        activeKind={btKind}
                        bookmarks={allBookmarks}
                        tags={allTags}
                        selectedName={drillSimple?.name ?? null}
                        drillItems={activeSimpleDrillItems}
                        {loading}
                        {drillLoading}
                        draggingKey={draggingOverviewKey}
                        pinnedTabIds={existingTabIds}
                        onKindChange={(k) => { btKind = k; drillSimple = null; }}
                        onSelect={(k, name) => void openSimpleDrill(k, name)}
                        onBack={() => { drillSimple = null; }}
                        onPin={(k, name) => pinSpecificOverviewTab(k, name)}
                        onDragStart={(k, name, ev) => handleOverviewDragStart(k, name, ev)}
                        onDragEnd={(ev) => void handleOverviewDragEnd(ev)}
                    />
                {:else if activeTabObj?.kind === "supertags"}
                    <SupertagExplorer
                        {app}
                        devModeEnabled={isDevInitSysEnabled()}
                        entries={allSupertags}
                        selectedName={drillSupertagName}
                        drillItems={activeSupertagDrillItems}
                        {loading}
                        {drillLoading}
                        draggingKey={draggingOverviewKey}
                        pinnedTabIds={existingTabIds}
                        onSelect={(name) => void openSupertagDrill(name)}
                        onBack={() => { drillSupertagName = null; }}
                        onPin={(name) => pinSpecificOverviewTab("supertag", name)}
                        onDragStart={(name, ev) => handleOverviewDragStart("supertag", name, ev)}
                        onDragEnd={(ev) => void handleOverviewDragEnd(ev)}
                    />
                {:else if activeTabObj?.kind === "timeblock"}
                    <TimeblockPane bind:this={timeblockPaneRef} {app} />
                {:else if activeTabObj && (activeTabObj.kind === "bookmark" || activeTabObj.kind === "tag" || activeTabObj.kind === "supertag")}
                    <FocusBlockGrid
                        {app}
                        items={activeBlockItems}
                        {loading}
                        resetKey={activeTabObj.id}
                        summaryLabel={activeTabObj.kind === "bookmark"
                            ? `🔖 ${activeTabObj.value}`
                            : activeTabObj.kind === "supertag"
                                ? `✦ #${activeTabObj.value}`
                                : `#${activeTabObj.value}#`}
                        emptyText={activeTabObj.kind === "bookmark"
                            ? `暂无属于书签「${activeTabObj.value}」的块`
                            : activeTabObj.kind === "supertag"
                                ? `暂无带有 #${activeTabObj.value} 超级标签的内容`
                                : `暂无属于标签 #${activeTabObj.value}# 的块`}
                    />
                {:else if activeTabObj?.kind === "heatmap"}
                    <HeatmapPane
                        bind:this={heatmapPaneRef}
                        {app}
                        excludeDocId={getHomeDocId?.() || ""}
                    />
                {:else if activeTabObj?.kind === "habits"}
                    <HabitPane
                        bind:this={habitPaneRef}
                        bind:badgeText={habitBadgeText}
                    />
                {:else if activeTabObj?.kind === "scratchpad"}
                    <ScratchpadPane {app} />
                {:else if activeTabObj?.kind === "today-overview"}
                    <TodayOverviewPane
                        bind:this={todayOverviewPaneRef}
                        {app}
                        excludeDocId={getHomeDocId?.() || ""}
                    />
                {:else if activeTabObj?.kind === "time-progress"}
                    <TimeProgressPane
                        bind:this={timeProgressPaneRef}
                    />
                {:else if activeTabObj?.kind === "knowledge-hub"}
                    <KnowledgeHubPane
                        bind:this={knowledgeHubPaneRef}
                        {app}
                        excludeDocId={getHomeDocId?.() || ""}
                    />
                {:else if activeTabObj?.kind === "databases"}
                    <DatabasesPane
                        bind:this={databasesPaneRef}
                        {app}
                    />
                {:else if activeTabObj?.kind === "flashcards"}
                    <FlashcardsPane
                        {app}
                        {loading}
                        {flashcardOverview}
                        on:openTab={(ev) => openOrAddBuiltinTab(ev.detail)}
                    />
                {:else if activeTabObj?.kind === "random"}
                    <RevisitPane
                        bind:this={revisitPaneRef}
                        {app}
                        excludeDocId={getHomeDocId?.() || ""}
                        on:cardAdded={() => void loadTabData(BUILTIN_TABS.flashcards.tab, true)}
                    />
                {:else if activeTabObj?.kind === "excerpts"}
                    <ExcerptsPane
                        bind:this={excerptsPaneRef}
                        {app}
                        excludeDocId={getHomeDocId?.() || ""}
                        on:cardAdded={() => void loadTabData(BUILTIN_TABS.flashcards.tab, true)}
                        on:openTab={(ev) => openOrAddBuiltinTab(ev.detail)}
                    />
                {:else if activeTabObj?.kind === "weekly-review"}
                    <WeeklyReviewPane
                        bind:this={weeklyReviewPaneRef}
                        {app}
                        excludeDocId={getHomeDocId?.() || ""}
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
        otherCardTabs={addModalOtherTabs}
        on:close={() => { addModalOpen = false; }}
        on:add={(ev) => void addOrMoveTabAndActivate(ev.detail)}
    />
{/if}

<style>
    .recent-toolbar-hint {
        font-size: 11.5px;
        color: var(--home-text-sub);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .focus-panel.merge-hover {
        border-color: rgba(217, 167, 74, 0.88);
        box-shadow: var(--home-glass-specular), 0 0 0 2px rgba(217, 167, 74, 0.34), 0 0 18px rgba(217, 167, 74, 0.22), var(--home-glass-shadow-hover);
    }

    .focus-panel.focus-flash {
        border-color: var(--deck-accent, var(--index-accent-primary));
        box-shadow: var(--home-glass-specular), 0 0 0 2.5px color-mix(in srgb, var(--deck-accent, var(--index-accent-primary)) 34%, transparent), var(--home-glass-shadow-hover);
    }

    .focus-panel > :global(.ix-bento-head) {
        height: var(--home-bento-header-height);
        flex-wrap: nowrap;
        gap: 8px;
    }

    .tabs-bar-wrap {
        flex: 1 1 auto;
        display: flex;
        align-items: center;
        flex-wrap: nowrap;
        gap: 6px;
        min-width: 0;
    }

    .focus-tabs {
        flex: 0 1 auto;
        min-width: 0;
        max-width: 100%;
        display: inline-flex;
        flex-wrap: nowrap;
        align-items: center;
        gap: 3px;
        padding: 2px;
        border-radius: 8px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider);
        overflow-x: auto;
        overflow-y: hidden;
        scrollbar-width: none;
        transition: border-color 0.14s ease, box-shadow 0.14s ease;
    }

    .focus-tabs.is-single {
        background: transparent;
        border-color: transparent;
        padding: 0;
    }

    .focus-tabs.is-single .focus-tab.active {
        background: transparent;
        border-color: transparent;
        box-shadow: none;
        padding-left: 2px;
        font-size: 13px;
        font-weight: 700;
    }

    .focus-tabs::-webkit-scrollbar {
        display: none;
    }

    .focus-tabs.mask-right {
        -webkit-mask-image: linear-gradient(90deg, #000 0%, #000 calc(100% - 22px), transparent 100%);
        mask-image: linear-gradient(90deg, #000 0%, #000 calc(100% - 22px), transparent 100%);
    }

    .focus-tabs.mask-left {
        -webkit-mask-image: linear-gradient(90deg, transparent 0%, #000 22px, #000 100%);
        mask-image: linear-gradient(90deg, transparent 0%, #000 22px, #000 100%);
    }

    .focus-tabs.mask-both {
        -webkit-mask-image: linear-gradient(90deg, transparent 0%, #000 20px, #000 calc(100% - 20px), transparent 100%);
        mask-image: linear-gradient(90deg, transparent 0%, #000 20px, #000 calc(100% - 20px), transparent 100%);
    }

    .focus-tabs.is-spawn-target {
        border-color: rgba(217, 167, 74, 0.82);
        box-shadow: 0 0 0 2px rgba(217, 167, 74, 0.28);
    }

    /* 卡片内实时金色预览占位页签：直观展示松手后新页签的落位与内容 */
    .focus-tab-ghost {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 26px;
        padding: 0 10px;
        border-radius: 6px;
        border: 1.5px dashed #D9A74A;
        background: linear-gradient(135deg, rgba(251, 211, 120, 0.34) 0%, rgba(217, 167, 74, 0.22) 100%);
        color: #8C5C08;
        font-size: 12px;
        font-weight: 700;
        white-space: nowrap;
        box-shadow: 0 0 0 2px rgba(217, 167, 74, 0.22), 0 2px 10px rgba(217, 167, 74, 0.32);
        animation: ghostGoldPulse 1.1s ease-in-out infinite;
    }

    :global(html[data-theme-mode="dark"]) .focus-tab-ghost,
    :global(.theme-dark) .focus-tab-ghost {
        border-color: #F5C76B;
        background: linear-gradient(135deg, rgba(245, 199, 107, 0.28) 0%, rgba(217, 167, 74, 0.18) 100%);
        color: #FDE68A;
        box-shadow: 0 0 0 2px rgba(245, 199, 107, 0.24), 0 0 14px rgba(245, 199, 107, 0.34);
    }

    @keyframes ghostGoldPulse {
        0%, 100% {
            box-shadow: 0 0 0 2px rgba(217, 167, 74, 0.22), 0 2px 10px rgba(217, 167, 74, 0.30);
        }
        50% {
            box-shadow: 0 0 0 3px rgba(217, 167, 74, 0.36), 0 2px 14px rgba(217, 167, 74, 0.48);
        }
    }

    .focus-tab {
        position: relative;
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 26px;
        padding: 0 8px 0 7px;
        border: 1px solid transparent;
        border-radius: 6px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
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

    .focus-tab:not(.active) {
        opacity: 0.54;
    }

    .focus-panel:hover .focus-tab:not(.active),
    .focus-panel:focus-within .focus-tab:not(.active) {
        opacity: 0.9;
    }

    .focus-tab:not(.active):hover {
        opacity: 1;
        color: var(--home-text-hero);
    }

    .focus-tab.is-dragging {
        opacity: 0.36;
    }

    .drag-grip {
        font-size: 9px;
        letter-spacing: -1px;
        opacity: 0;
        width: 0;
        overflow: hidden;
        transition: opacity 0.14s ease, width 0.14s ease;
    }

    .focus-tab:hover .drag-grip {
        width: 10px;
        opacity: 0.72;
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
        opacity: 0;
        transition: opacity 0.12s ease, background 0.12s ease, color 0.12s ease;
    }

    .focus-tab:hover .tab-close-btn,
    .focus-tab.active .tab-close-btn:focus-visible {
        opacity: 0.65;
    }

    .tab-close-btn:hover {
        opacity: 1;
        background: rgba(220, 38, 38, 0.14);
        color: var(--index-status-error);
    }

    :global(.protyle[data-index-home="true"][data-index-home-locked="true"]) .tab-close-btn {
        opacity: 0;
    }

    :global(.protyle[data-index-home="true"][data-index-home-locked="true"]) .focus-tab:hover .tab-close-btn {
        opacity: 0.72;
    }

    :global(.protyle[data-index-home="true"][data-index-home-locked="true"]) .tab-close-btn:hover {
        opacity: 1;
    }

    /* L2 卡片级次要控件：静置隐藏、进卡片淡入（仅用 opacity 零布局抖动；主 CTA .deck-cta-btn 常驻） */
    .tab-add-btn,
    .deck-action-btn,
    .deck-subtle-btn,
    .header-right > .ix-bento-icon-btn {
        opacity: 0;
        pointer-events: none;
    }

    .focus-panel:hover .tab-add-btn,
    .focus-panel:focus-within .tab-add-btn,
    .focus-panel.merge-hover .tab-add-btn,
    .focus-panel:hover .deck-action-btn,
    .focus-panel:focus-within .deck-action-btn,
    .focus-panel:hover .deck-subtle-btn,
    .focus-panel:focus-within .deck-subtle-btn,
    .focus-panel:hover .header-right > .ix-bento-icon-btn,
    .focus-panel:focus-within .header-right > .ix-bento-icon-btn {
        opacity: 1;
        pointer-events: auto;
    }

    .tab-add-btn {
        flex-shrink: 0;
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
        transition: opacity 0.16s ease, border-color 0.15s ease, color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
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
        transition: opacity 0.16s ease, border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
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

    @media (hover: none) {
        .focus-tab:not(.active),
        .tab-add-btn,
        .deck-action-btn,
        .deck-subtle-btn,
        .header-right > .ix-bento-icon-btn {
            opacity: 1;
            pointer-events: auto;
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .fresh-dot {
            animation: none;
        }
    }
</style>
