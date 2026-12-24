<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { showMessage, type App } from "siyuan";
    import {
        appendToTodayDailyNote,
        extractDisplayHost,
        fetchOpenNotebooks,
        normalizeExternalUrl,
        openRootDocument,
        openShortcutTarget,
        openSiYuanAgentWithPrompt,
        parseSiYuanBlockId,
        searchWorkspaceDocuments,
        type WorkspaceDocSummary,
        type WorkspaceNotebook
    } from "./root-data-source";
    import { openInSiYuanWebTab, supportsInAppWebview } from "./web-tab";
    import { commandRegistry } from "../command/registry/command-registry";
    import { dispatchCommand } from "../command/dispatcher/dispatcher-core";
    import { isDevInitSysEnabled } from "../command/registration";

    type SearchEnterAction = "daily" | "agent";
    type UrlOpenMode = "external" | "tab";
    type ShortcutUrlOpenMode = "inherit" | UrlOpenMode;
    type ShortcutKind = "doc" | "url" | "cmd";

    export interface HomeShortcut {
        id: string;
        kind: ShortcutKind;
        label: string;
        target: string;
        icon?: string;
        iconIsImage?: boolean;
        openMode?: ShortcutUrlOpenMode;
        cmdParams?: Record<string, unknown>;
    }

    interface HeroPersistedConfig {
        title?: string;
        subtitle?: string;
        shortcutsCollapsed?: boolean;
        shortcuts?: HomeShortcut[];
        enterAction?: SearchEnterAction;
        dailyNotebookId?: string;
        urlOpenMode?: UrlOpenMode;
    }

    export let app: App;
    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;

    const QUICK_ICONS = ["🌐", "⚡", "📚", "🧠", "🎯", "🔖", "✨", "🛠️"];
    const MONOGRAM_TONES = [
        { bg: "rgba(40, 81, 127, 0.14)", fg: "#28517F" },
        { bg: "rgba(56, 189, 248, 0.16)", fg: "#0284C7" },
        { bg: "rgba(5, 150, 105, 0.14)", fg: "#059669" },
        { bg: "rgba(99, 102, 241, 0.14)", fg: "#4F46E5" },
        { bg: "rgba(217, 167, 74, 0.18)", fg: "#B47B1E" },
        { bg: "rgba(14, 165, 233, 0.16)", fg: "#0369A1" }
    ];

    let customTitle = "";
    let customSubtitle = "";
    let shortcutsCollapsed = false;
    let shortcuts: HomeShortcut[] = [];
    let enterAction: SearchEnterAction = "daily";
    let dailyNotebookId = "";
    let urlOpenMode: UrlOpenMode = "external";
    let notebooks: WorkspaceNotebook[] = [];

    // 时钟与问候语
    let clockStr = "";
    let dateStr = "";
    let greetingStr = "";
    let clockTimer: ReturnType<typeof setInterval> | null = null;

    // 组件设置弹窗
    let settingsModalOpen = false;
    let draftTitle = "";
    let draftSubtitle = "";
    let draftEnterAction: SearchEnterAction = "daily";
    let draftDailyNotebookId = "";
    let draftUrlOpenMode: UrlOpenMode = "external";

    // Omni-Search 全局搜索
    let searchQuery = "";
    let searchFocused = false;
    let searchLoading = false;
    let docSearchResults: WorkspaceDocSummary[] = [];
    let activeResultIndex = 0;
    let searchDebounce: ReturnType<typeof setTimeout> | null = null;
    let searchSeq = 0;

    // 快捷方式弹窗状态
    let modalOpen = false;
    let editingShortcutId: string | null = null;
    let formKind: ShortcutKind = "doc";
    let formLabel = "";
    let formTarget = "";
    let formIcon = "";
    let formIconIsImage = false;
    let formOpenMode: ShortcutUrlOpenMode = "inherit";
    let formCmdNotebook = "";
    let cmdQuery = "";
    let availableCommands: { id: string; name: string; description?: string }[] = [];
    let devModeEnabled = isDevInitSysEnabled();
    const canUseInAppWebview = supportsInAppWebview();
    let pickerQuery = "";
    let pickerDocs: WorkspaceDocSummary[] = [];
    let pickerLoading = false;
    let pickerDebounce: ReturnType<typeof setTimeout> | null = null;
    let formError = "";

    interface SearchOption {
        key: string;
        badge: string;
        title: string;
        subtitle: string;
        icon: string;
        iconIsImage: boolean;
        action: () => void;
    }

    function parseConfig(raw: string): void {
        try {
            const parsed = JSON.parse(raw || "{}") as HeroPersistedConfig;
            if (parsed && typeof parsed === "object") {
                customTitle = typeof parsed.title === "string" ? parsed.title : "";
                customSubtitle = typeof parsed.subtitle === "string" ? parsed.subtitle : "";
                shortcutsCollapsed = Boolean(parsed.shortcutsCollapsed);
                shortcuts = Array.isArray(parsed.shortcuts)
                    ? parsed.shortcuts.filter(s => s && s.id && s.target && s.label)
                    : [];
                if (parsed.enterAction === "daily" || parsed.enterAction === "agent") {
                    enterAction = parsed.enterAction;
                }
                if (typeof parsed.dailyNotebookId === "string") {
                    dailyNotebookId = parsed.dailyNotebookId;
                }
                if (parsed.urlOpenMode === "external" || parsed.urlOpenMode === "tab") {
                    urlOpenMode = parsed.urlOpenMode;
                }
            }
        } catch {
            // keep defaults on malformed JSON
        }
    }

    function persistConfig(): void {
        const payload: HeroPersistedConfig = {
            ...(customTitle.trim() ? { title: customTitle.trim() } : {}),
            ...(customSubtitle.trim() ? { subtitle: customSubtitle.trim() } : {}),
            ...(shortcutsCollapsed ? { shortcutsCollapsed: true } : {}),
            ...(enterAction !== "daily" ? { enterAction } : {}),
            ...(dailyNotebookId ? { dailyNotebookId } : {}),
            ...(urlOpenMode !== "external" ? { urlOpenMode } : {}),
            shortcuts
        };
        setContent?.(JSON.stringify(payload));
    }

    function resolveShortcutOpenInTab(sc: HomeShortcut, altKey = false): boolean {
        if (altKey) return true;
        if (sc.openMode === "tab") return true;
        if (sc.openMode === "external") return false;
        return urlOpenMode === "tab";
    }

    async function runShortcut(sc: HomeShortcut, altKey = false): Promise<void> {
        if (sc.kind === "cmd") {
            const res = await dispatchCommand(sc.target, sc.cmdParams, { executionMode: "foreground" });
            if (!res.success) {
                showMessage(`命令执行失败：${res.detail || "未知错误"}`, 3000, "error");
            }
            return;
        }
        openShortcutTarget(app, sc.kind, sc.target, {
            openInTab: resolveShortcutOpenInTab(sc, altKey),
            title: sc.label,
            splitRight: true,
            openInTabFn: (url, title, splitRight) => openInSiYuanWebTab(app, url, title, { splitRight })
        });
    }

    function refreshAvailableCommands(): void {
        availableCommands = commandRegistry.getAllCommands().map(c => ({
            id: c.id,
            name: c.name || c.id,
            description: c.description
        }));
    }

    $: filteredCommands = (() => {
        const q = cmdQuery.trim().toLowerCase();
        if (!q) return availableCommands;
        return availableCommands.filter(
            c => c.name.toLowerCase().includes(q) || c.id.toLowerCase().includes(q)
        );
    })();

    function updateClock(): void {
        const now = new Date();
        const hh = String(now.getHours()).padStart(2, "0");
        const mm = String(now.getMinutes()).padStart(2, "0");
        clockStr = `${hh}:${mm}`;

        const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
        dateStr = `${now.getMonth() + 1}月${now.getDate()}日 · ${weekdays[now.getDay()]}`;

        const h = now.getHours();
        if (h < 6) greetingStr = "夜深了";
        else if (h < 12) greetingStr = "早上好";
        else if (h < 14) greetingStr = "中午好";
        else if (h < 19) greetingStr = "下午好";
        else greetingStr = "晚上好";
    }

    function getTone(seed: string) {
        let hash = 0;
        for (let i = 0; i < seed.length; i++) {
            hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
        }
        return MONOGRAM_TONES[Math.abs(hash) % MONOGRAM_TONES.length];
    }

    function getMonogram(item: HomeShortcut): string {
        const clean = item.label.trim();
        if (clean) return Array.from(clean)[0].toUpperCase();
        const host = extractDisplayHost(item.target);
        return host ? host[0].toUpperCase() : "◈";
    }

    function looksLikeExternalUrl(q: string): boolean {
        const trimmed = q.trim();
        if (!trimmed || /\s/.test(trimmed)) return false;
        return /^https?:\/\//i.test(trimmed) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(trimmed);
    }

    function scheduleDocSearch(q: string): void {
        if (searchDebounce) clearTimeout(searchDebounce);
        const trimmed = q.trim();
        if (!trimmed) {
            docSearchResults = [];
            searchLoading = false;
            return;
        }
        searchLoading = true;
        const seq = ++searchSeq;
        searchDebounce = setTimeout(async () => {
            try {
                const res = await searchWorkspaceDocuments(trimmed, 8);
                if (seq === searchSeq) {
                    docSearchResults = res;
                    activeResultIndex = 0;
                }
            } finally {
                if (seq === searchSeq) searchLoading = false;
            }
        }, 140);
    }

    $: scheduleDocSearch(searchQuery);

    $: searchOptions = (() => {
        const q = searchQuery.trim();
        if (!q) return [] as SearchOption[];
        const lower = q.toLowerCase();
        const list: SearchOption[] = [];

        if (looksLikeExternalUrl(q)) {
            const url = normalizeExternalUrl(q);
            list.push({
                key: `url:${url}`,
                badge: urlOpenMode === "tab" && canUseInAppWebview ? "页签打开" : "外链",
                title: `打开 ${extractDisplayHost(url)}`,
                subtitle: url,
                icon: "🌐",
                iconIsImage: false,
                action: () => {
                    openShortcutTarget(app, "url", url, {
                        openInTab: urlOpenMode === "tab",
                        title: extractDisplayHost(url),
                        splitRight: true,
                        openInTabFn: (u, title, splitRight) => openInSiYuanWebTab(app, u, title, { splitRight })
                    });
                    closeSearch();
                }
            });
        }

        const directId = parseSiYuanBlockId(q);
        if (directId) {
            list.push({
                key: `id:${directId}`,
                badge: "直达",
                title: `打开思源块 ${directId}`,
                subtitle: "siyuan://blocks/" + directId,
                icon: "◈",
                iconIsImage: false,
                action: () => {
                    openRootDocument(app, directId);
                    closeSearch();
                }
            });
        }

        const seenDocIds = new Set<string>();
        for (const sc of shortcuts) {
            if (sc.label.toLowerCase().includes(lower) || sc.target.toLowerCase().includes(lower)) {
                if (sc.kind === "doc") seenDocIds.add(sc.target);
                list.push({
                    key: `sc:${sc.id}`,
                    badge: sc.kind === "cmd" ? "快捷命令" : sc.kind === "url" ? "快捷外链" : "快捷方式",
                    title: sc.label,
                    subtitle: sc.kind === "cmd" ? sc.target : sc.kind === "url" ? extractDisplayHost(sc.target) : "思源文档",
                    icon: sc.icon || (sc.kind === "cmd" ? "⚡" : sc.kind === "url" ? "🌐" : "📄"),
                    iconIsImage: Boolean(sc.iconIsImage),
                    action: () => {
                        void runShortcut(sc);
                        closeSearch();
                    }
                });
            }
        }

        for (const doc of docSearchResults) {
            if (seenDocIds.has(doc.id)) continue;
            list.push({
                key: `doc:${doc.id}`,
                badge: doc.notebookName,
                title: doc.title,
                subtitle: doc.hpath || doc.notebookName,
                icon: doc.iconText || "📄",
                iconIsImage: doc.iconIsImage,
                action: () => {
                    openRootDocument(app, doc.id);
                    closeSearch();
                }
            });
        }

        // 未搜到文档时，按配置的默认回车动作排在首位（默认：回车记入今日日记，Cmd/Ctrl+Enter 发给 Agent）
        const dailyOption: SearchOption = {
            key: `daily:${q}`,
            badge: enterAction === "daily" ? "回车 · 日记" : "记日记",
            title: `记入今日日记：${q}`,
            subtitle: "追加到今日日记末尾",
            icon: "✎",
            iconIsImage: false,
            action: () => {
                void triggerDailyCapture(q);
            }
        };
        const agentOption: SearchOption = {
            key: `agent:${q}`,
            badge: enterAction === "agent" ? "回车 · Agent" : "⌘↵ Agent",
            title: `问问 Agent：${q}`,
            subtitle: "打开右侧思源 Agent 面板并自动填入消息",
            icon: "✦",
            iconIsImage: false,
            action: () => {
                void triggerAgentWithQuery(q);
            }
        };

        if (enterAction === "daily") {
            list.push(dailyOption, agentOption);
        } else {
            list.push(agentOption, dailyOption);
        }

        return list.slice(0, 10);
    })();

    async function triggerDailyCapture(rawText: string): Promise<void> {
        const text = rawText.trim();
        if (!text) return;
        closeSearch();
        const res = await appendToTodayDailyNote(text, dailyNotebookId || undefined);
        if (res.ok) {
            showMessage(`已记入「${res.notebookName}」今日日记`, 2500);
        } else {
            showMessage(`记入日记失败：${res.error || "未知错误"}`, 3000, "error");
        }
    }

    async function triggerAgentWithQuery(prompt: string): Promise<void> {
        const text = prompt.trim();
        closeSearch();
        const ok = await openSiYuanAgentWithPrompt(text);
        if (!ok) {
            showMessage("未找到右侧 Agent 面板，请确认已在思源设置中启用 AI / Agent 功能", 3000, "info");
        }
    }

    function closeSearch(): void {
        searchFocused = false;
        searchQuery = "";
        docSearchResults = [];
        activeResultIndex = 0;
    }

    function handleSearchKeydown(ev: KeyboardEvent): void {
        if (ev.key === "Escape") {
            ev.preventDefault();
            closeSearch();
            return;
        }
        if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
            ev.preventDefault();
            void triggerAgentWithQuery(searchQuery);
            return;
        }
        if (ev.key === "ArrowDown" && searchOptions.length > 0) {
            ev.preventDefault();
            activeResultIndex = (activeResultIndex + 1) % searchOptions.length;
            return;
        }
        if (ev.key === "ArrowUp" && searchOptions.length > 0) {
            ev.preventDefault();
            activeResultIndex = (activeResultIndex - 1 + searchOptions.length) % searchOptions.length;
            return;
        }
        if (ev.key === "Enter") {
            ev.preventDefault();
            if (searchOptions.length > 0) {
                const chosen = searchOptions[activeResultIndex] || searchOptions[0];
                chosen?.action();
            } else if (searchQuery.trim()) {
                if (enterAction === "daily") {
                    void triggerDailyCapture(searchQuery);
                } else {
                    void triggerAgentWithQuery(searchQuery);
                }
            }
        }
    }

    function openAddShortcutModal(): void {
        devModeEnabled = isDevInitSysEnabled();
        editingShortcutId = null;
        formKind = "doc";
        formLabel = "";
        formTarget = "";
        formIcon = "";
        formIconIsImage = false;
        formOpenMode = "inherit";
        formCmdNotebook = "";
        cmdQuery = "";
        pickerQuery = "";
        formError = "";
        modalOpen = true;
        if (devModeEnabled) refreshAvailableCommands();
        void loadPickerDocs("");
    }

    function openEditShortcutModal(item: HomeShortcut, ev: MouseEvent): void {
        ev.stopPropagation();
        devModeEnabled = isDevInitSysEnabled();
        editingShortcutId = item.id;
        formKind = item.kind;
        formLabel = item.label;
        formTarget = item.target;
        formIcon = item.icon || "";
        formIconIsImage = Boolean(item.iconIsImage);
        formOpenMode = item.openMode || "inherit";
        formCmdNotebook = typeof item.cmdParams?.notebook === "string" ? item.cmdParams.notebook : "";
        cmdQuery = "";
        pickerQuery = "";
        formError = "";
        modalOpen = true;
        if (devModeEnabled) refreshAvailableCommands();
        if (item.kind === "doc") {
            void loadPickerDocs("");
        }
    }

    function closeModal(): void {
        modalOpen = false;
        formError = "";
    }

    async function loadPickerDocs(q: string): Promise<void> {
        pickerLoading = true;
        try {
            pickerDocs = await searchWorkspaceDocuments(q, 8);
        } finally {
            pickerLoading = false;
        }
    }

    function handlePickerQueryInput(): void {
        if (pickerDebounce) clearTimeout(pickerDebounce);
        pickerDebounce = setTimeout(() => {
            void loadPickerDocs(pickerQuery);
        }, 160);
    }

    function selectPickerDoc(doc: WorkspaceDocSummary): void {
        formTarget = doc.id;
        formLabel = doc.title;
        formIcon = doc.iconText || "";
        formIconIsImage = doc.iconIsImage;
        formError = "";
    }

    function switchFormKind(next: ShortcutKind): void {
        if (formKind === next) return;
        formKind = next;
        formError = "";
        devModeEnabled = isDevInitSysEnabled();
        if (next === "doc" && pickerDocs.length === 0) {
            void loadPickerDocs(pickerQuery);
        } else if (next === "cmd" && devModeEnabled) {
            refreshAvailableCommands();
        }
    }

    function selectPickerCommand(cmd: { id: string; name: string }): void {
        formTarget = cmd.id;
        if (!formLabel.trim()) formLabel = cmd.name;
        if (!formIcon.trim()) formIcon = cmd.id === "index.openDailyNote" ? "📅" : "⚡";
        formIconIsImage = false;
        formError = "";
    }

    function saveShortcut(): void {
        const rawTarget = formTarget.trim();
        if (!rawTarget) {
            formError =
                formKind === "doc"
                    ? "请选择思源文档或输入文档 ID"
                    : formKind === "cmd"
                        ? "请选择要执行的命令"
                        : "请输入目标网址";
            return;
        }

        let finalTarget = rawTarget;
        let finalLabel = formLabel.trim();

        if (formKind === "doc") {
            const parsedId = parseSiYuanBlockId(rawTarget);
            if (!parsedId) {
                formError = "文档 ID 格式不正确（支持 2026... 块 ID 或 siyuan://blocks/... 链接）";
                return;
            }
            finalTarget = parsedId;
            if (!finalLabel) finalLabel = "未命名文档";
        } else if (formKind === "cmd") {
            if (!finalLabel) {
                finalLabel = availableCommands.find(c => c.id === rawTarget)?.name || rawTarget;
            }
        } else {
            finalTarget = normalizeExternalUrl(rawTarget);
            if (!finalLabel) finalLabel = extractDisplayHost(finalTarget) || "外部链接";
        }

        const cmdParams =
            formKind === "cmd" && finalTarget === "index.openDailyNote" && formCmdNotebook
                ? { notebook: formCmdNotebook }
                : undefined;

        const nextEntry: HomeShortcut = {
            id: editingShortcutId || `sc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            kind: formKind,
            label: finalLabel,
            target: finalTarget,
            ...(formIcon.trim() ? { icon: formIcon.trim(), iconIsImage: formIconIsImage } : {}),
            ...(formKind === "url" && formOpenMode !== "inherit" ? { openMode: formOpenMode } : {}),
            ...(cmdParams ? { cmdParams } : {})
        };

        if (editingShortcutId) {
            shortcuts = shortcuts.map(s => (s.id === editingShortcutId ? nextEntry : s));
        } else {
            shortcuts = [...shortcuts, nextEntry];
        }
        persistConfig();
        closeModal();
    }

    function deleteEditingShortcut(): void {
        if (!editingShortcutId) return;
        shortcuts = shortcuts.filter(s => s.id !== editingShortcutId);
        persistConfig();
        closeModal();
    }

    function moveEditingShortcut(delta: -1 | 1): void {
        if (!editingShortcutId) return;
        const idx = shortcuts.findIndex(s => s.id === editingShortcutId);
        const nextIdx = idx + delta;
        if (idx === -1 || nextIdx < 0 || nextIdx >= shortcuts.length) return;
        const copy = [...shortcuts];
        const [moved] = copy.splice(idx, 1);
        copy.splice(nextIdx, 0, moved);
        shortcuts = copy;
        persistConfig();
    }

    function toggleShortcutsCollapsed(): void {
        shortcutsCollapsed = !shortcutsCollapsed;
        persistConfig();
    }

    function openSettingsModal(): void {
        draftTitle = customTitle;
        draftSubtitle = customSubtitle;
        draftEnterAction = enterAction;
        draftDailyNotebookId = dailyNotebookId;
        draftUrlOpenMode = urlOpenMode;
        settingsModalOpen = true;
        if (notebooks.length === 0) {
            void fetchOpenNotebooks().then(list => { notebooks = list; });
        }
    }

    function closeSettingsModal(): void {
        settingsModalOpen = false;
    }

    function saveSettings(): void {
        customTitle = draftTitle.trim();
        customSubtitle = draftSubtitle.trim();
        enterAction = draftEnterAction;
        dailyNotebookId = draftDailyNotebookId;
        urlOpenMode = draftUrlOpenMode;
        settingsModalOpen = false;
        persistConfig();
    }

    function portalToBody(node: HTMLElement) {
        document.body.appendChild(node);
        return {
            destroy() {
                node.remove();
            }
        };
    }

    function handleModalKeydown(ev: KeyboardEvent): void {
        ev.stopPropagation();
        if (ev.key === "Escape") {
            ev.preventDefault();
            closeModal();
            closeSettingsModal();
        }
    }

    export function refresh(): void {
        updateClock();
    }

    parseConfig(content);
    updateClock();

    onMount(() => {
        clockTimer = setInterval(updateClock, 30000);
        void fetchOpenNotebooks().then(list => { notebooks = list; });
    });

    onDestroy(() => {
        if (clockTimer) clearInterval(clockTimer);
        if (searchDebounce) clearTimeout(searchDebounce);
        if (pickerDebounce) clearTimeout(pickerDebounce);
    });
</script>

<div class="hero-stage">
    <!-- 1. 极简清透时钟与问候区 -->
    <div class="hero-identity">
        <div class="hero-title-row">
            <h1 class="hero-clock">{customTitle || clockStr}</h1>
            <button
                type="button"
                class="ghost-edit-btn indexos-home-edit-only"
                on:click={openSettingsModal}
                title="配置起始页头（标题、副标题、回车默认动作与日记本）"
                aria-label="配置起始页头"
            >
                ✎
            </button>
        </div>
        <div class="hero-sub">
            {#if customSubtitle}
                {customSubtitle}
            {:else}
                <span>{greetingStr}</span>
                <span class="sub-dot">·</span>
                <span>{dateStr}</span>
            {/if}
        </div>
    </div>

    <!-- 2. Chrome 风格悬浮清透搜索胶囊 -->
    <div class="omni-wrap">
        <div class="omni-pill" class:focused={searchFocused}>
            <span class="omni-icon" aria-hidden="true">⌕</span>
            <input
                type="search"
                class="omni-input"
                autocomplete="off"
                placeholder={enterAction === "daily" ? "搜索文档、回车记入今日日记，或 ⌘↵ 问 Agent…" : "搜索文档、输入网址，或回车直达 Agent…"}
                bind:value={searchQuery}
                on:focus={() => { searchFocused = true; }}
                on:blur={() => { setTimeout(() => { searchFocused = false; }, 160); }}
                on:keydown={handleSearchKeydown}
            />
            {#if searchQuery}
                <button
                    type="button"
                    class="omni-clear"
                    on:mousedown|preventDefault={closeSearch}
                    aria-label="清空搜索"
                >
                    ×
                </button>
            {/if}
            <button
                type="button"
                class="omni-agent-btn"
                on:mousedown|preventDefault={() => void triggerAgentWithQuery(searchQuery)}
                title="打开右侧 Agent 面板并填入内容（Ctrl/Cmd + Enter）"
            >
                <span class="agent-spark" aria-hidden="true">✦</span>
                <span>Agent</span>
            </button>
        </div>

        {#if searchFocused && searchQuery.trim()}
            <div class="omni-dropdown" role="listbox">
                {#if searchLoading && searchOptions.length === 0}
                    <div class="omni-empty">正在检索工作区…</div>
                {:else if searchOptions.length === 0}
                    <div class="omni-empty">未找到匹配文档</div>
                {:else}
                    {#each searchOptions as opt, idx (opt.key)}
                        <button
                            type="button"
                            class="omni-item"
                            class:active={idx === activeResultIndex}
                            on:mousedown|preventDefault={opt.action}
                            on:mouseenter={() => { activeResultIndex = idx; }}
                        >
                            <span class="omni-item-icon">
                                {#if opt.iconIsImage}
                                    <img src={`/emojis/${opt.icon}`} alt="" />
                                {:else}
                                    {opt.icon}
                                {/if}
                            </span>
                            <span class="omni-item-body">
                                <span class="omni-item-title">{opt.title}</span>
                                <span class="omni-item-sub">{opt.subtitle}</span>
                            </span>
                            <span class="omni-item-badge">{opt.badge}</span>
                        </button>
                    {/each}
                {/if}
            </div>
        {/if}
    </div>

    <!-- 3. Chrome 风格水滴圆形快捷方式行（支持思源文档 + 外部链接） -->
    <div class="shortcuts-dock">
        {#if !shortcutsCollapsed}
            {#each shortcuts as item (item.id)}
                {@const tone = getTone(item.label + item.target)}
                <div class="shortcut-slot">
                    <button
                        type="button"
                        class="shortcut-btn"
                        on:click={(ev) => void runShortcut(item, ev.altKey)}
                        title={
                            item.kind === "cmd"
                                ? `执行命令：${item.label} (${item.target})`
                                : item.kind === "url"
                                    ? `${item.label} (${item.target})${resolveShortcutOpenInTab(item) ? " · 思源页签内打开" : ""}`
                                    : `打开 ${item.label}`
                        }
                    >
                        <span class="droplet-circle">
                            {#if item.icon && item.iconIsImage}
                                <img class="droplet-img" src={`/emojis/${item.icon}`} alt="" />
                            {:else if item.icon}
                                <span class="droplet-emoji">{item.icon}</span>
                            {:else}
                                <span
                                    class="droplet-monogram"
                                    style={`background:${tone.bg};color:${tone.fg};`}
                                >
                                    {getMonogram(item)}
                                </span>
                            {/if}
                            {#if item.kind === "url"}
                                <span class="ext-dot" title="外部链接">↗</span>
                            {:else if item.kind === "cmd"}
                                <span class="ext-dot" title="快捷命令">⚡</span>
                            {/if}
                        </span>
                        <span class="shortcut-label">{item.label}</span>
                    </button>
                    <button
                        type="button"
                        class="shortcut-edit-trigger"
                        on:click={(ev) => openEditShortcutModal(item, ev)}
                        title="编辑或移除快捷方式"
                        aria-label={`编辑 ${item.label}`}
                    >
                        ⋯
                    </button>
                </div>
            {/each}

            <div class="shortcut-slot">
                <button
                    type="button"
                    class="shortcut-btn"
                    on:click={openAddShortcutModal}
                    title="添加思源文档或外部网页快捷方式"
                >
                    <span class="droplet-circle utility">
                        <span class="droplet-plus">+</span>
                    </span>
                    <span class="shortcut-label">添加快捷方式</span>
                </button>
            </div>
        {/if}

        {#if shortcuts.length >= 6 || shortcutsCollapsed}
            <div class="shortcut-slot">
                <button
                    type="button"
                    class="shortcut-btn"
                    on:click={toggleShortcutsCollapsed}
                    title={shortcutsCollapsed ? "展开快捷方式" : "收起快捷方式"}
                >
                    <span class="droplet-circle utility">
                        <span class="droplet-toggle">{shortcutsCollapsed ? "▾" : "▴"}</span>
                    </span>
                    <span class="shortcut-label">{shortcutsCollapsed ? `展开 (${shortcuts.length})` : "收起"}</span>
                </button>
            </div>
        {/if}
    </div>
</div>

<!-- 起始页头统一配置浮层 -->
{#if settingsModalOpen}
    <div
        use:portalToBody
        class="modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="起始页头配置"
        tabindex="-1"
        on:click|self={closeSettingsModal}
        on:keydown={handleModalKeydown}
    >
        <div class="modal-card indexos-glass-panel">
            <div class="modal-header">
                <span class="modal-title">起始页头配置</span>
                <button type="button" class="modal-close" on:click={closeSettingsModal} aria-label="关闭">×</button>
            </div>

            <div class="field-group">
                <label class="field-label" for="home-hero-title">自定义主标题</label>
                <input
                    id="home-hero-title"
                    type="text"
                    class="glass-input"
                    placeholder="留空显示实时时钟"
                    bind:value={draftTitle}
                />
            </div>

            <div class="field-group">
                <label class="field-label" for="home-hero-subtitle">自定义副标题 / 座右铭</label>
                <input
                    id="home-hero-subtitle"
                    type="text"
                    class="glass-input"
                    placeholder="留空显示问候与日期"
                    bind:value={draftSubtitle}
                />
            </div>

            <div class="field-group">
                <span class="field-label">搜索无匹配时直接回车</span>
                <div class="kind-tabs">
                    <button
                        type="button"
                        class="kind-tab"
                        class:active={draftEnterAction === "daily"}
                        on:click={() => { draftEnterAction = "daily"; }}
                    >
                        ✎ 记入今日日记
                    </button>
                    <button
                        type="button"
                        class="kind-tab"
                        class:active={draftEnterAction === "agent"}
                        on:click={() => { draftEnterAction = "agent"; }}
                    >
                        ✦ 问问 Agent
                    </button>
                </div>
            </div>

            {#if draftEnterAction === "daily" && notebooks.length > 0}
                <div class="field-group">
                    <label class="field-label" for="home-hero-nb">日记目标笔记本</label>
                    <select id="home-hero-nb" class="glass-input" bind:value={draftDailyNotebookId}>
                        <option value="">自动（{notebooks[0].name}）</option>
                        {#each notebooks as nb (nb.id)}
                            <option value={nb.id}>{nb.name}</option>
                        {/each}
                    </select>
                </div>
            {/if}

            {#if canUseInAppWebview}
                <div class="field-group">
                    <span class="field-label">外部链接默认打开方式（仅桌面端）</span>
                    <div class="kind-tabs">
                        <button
                            type="button"
                            class="kind-tab"
                            class:active={draftUrlOpenMode === "external"}
                            on:click={() => { draftUrlOpenMode = "external"; }}
                        >
                            🌐 外部浏览器
                        </button>
                        <button
                            type="button"
                            class="kind-tab"
                            class:active={draftUrlOpenMode === "tab"}
                            on:click={() => { draftUrlOpenMode = "tab"; }}
                        >
                            🗔 思源右侧页签
                        </button>
                    </div>
                </div>
            {/if}

            <div class="modal-footer">
                <div></div>
                <div class="edit-right-actions">
                    <button type="button" class="pill-btn" on:click={closeSettingsModal}>取消</button>
                    <button type="button" class="pill-btn primary" on:click={saveSettings}>保存</button>
                </div>
            </div>
        </div>
    </div>
{/if}

<!-- 快捷方式编辑浮层 -->
{#if modalOpen}
    <div
        use:portalToBody
        class="modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label={editingShortcutId ? "编辑快捷方式" : "添加快捷方式"}
        tabindex="-1"
        on:click|self={closeModal}
        on:keydown={handleModalKeydown}
    >
        <div class="modal-card indexos-glass-panel">
            <div class="modal-header">
                <span class="modal-title">{editingShortcutId ? "编辑快捷方式" : "添加快捷方式"}</span>
                <button type="button" class="modal-close" on:click={closeModal} aria-label="关闭">×</button>
            </div>

            <div class="kind-tabs tri">
                <button
                    type="button"
                    class="kind-tab"
                    class:active={formKind === "doc"}
                    on:click={() => switchFormKind("doc")}
                >
                    📄 思源文档
                </button>
                <button
                    type="button"
                    class="kind-tab"
                    class:active={formKind === "url"}
                    on:click={() => switchFormKind("url")}
                >
                    🌐 外部链接
                </button>
                <button
                    type="button"
                    class="kind-tab"
                    class:active={formKind === "cmd"}
                    on:click={() => switchFormKind("cmd")}
                >
                    ⚡ 执行命令
                </button>
            </div>

            {#if formKind === "doc"}
                <div class="field-group">
                    <label class="field-label" for="home-sc-picker">搜索并选择文档</label>
                    <input
                        id="home-sc-picker"
                        type="search"
                        class="glass-input"
                        placeholder="输入文档名称筛选…"
                        bind:value={pickerQuery}
                        on:input={handlePickerQueryInput}
                    />
                    <div class="picker-list">
                        {#if pickerLoading && pickerDocs.length === 0}
                            <div class="picker-empty">加载中…</div>
                        {:else if pickerDocs.length === 0}
                            <div class="picker-empty">无匹配文档</div>
                        {:else}
                            {#each pickerDocs as doc (doc.id)}
                                <button
                                    type="button"
                                    class="picker-item"
                                    class:selected={formTarget === doc.id}
                                    on:click={() => selectPickerDoc(doc)}
                                >
                                    <span class="picker-icon">
                                        {#if doc.iconIsImage}
                                            <img src={`/emojis/${doc.iconText}`} alt="" />
                                        {:else}
                                            {doc.iconText || "📄"}
                                        {/if}
                                    </span>
                                    <span class="picker-name">{doc.title}</span>
                                    <span class="picker-nb">{doc.notebookName}</span>
                                </button>
                            {/each}
                        {/if}
                    </div>
                </div>
            {/if}

            {#if formKind === "cmd"}
                {#if !devModeEnabled}
                    <div class="dev-gate-notice">
                        <span class="dev-gate-title">⚡ 需要开启开发者模式</span>
                        <span class="dev-gate-desc">请在「插件设置 → 测试功能」中开启<strong>开发者模式</strong>后再选择或添加自定义命令快捷方式。</span>
                    </div>
                {:else}
                    <div class="field-group">
                        <label class="field-label" for="home-sc-cmd-picker">搜索并选择命令</label>
                        <input
                            id="home-sc-cmd-picker"
                            type="search"
                            class="glass-input"
                            placeholder="输入命令名称筛选（如 打开今日笔记）…"
                            bind:value={cmdQuery}
                        />
                        <div class="picker-list">
                            {#if filteredCommands.length === 0}
                                <div class="picker-empty">无匹配命令</div>
                            {:else}
                                {#each filteredCommands as cmd (cmd.id)}
                                    <button
                                        type="button"
                                        class="picker-item"
                                        class:selected={formTarget === cmd.id}
                                        on:click={() => selectPickerCommand(cmd)}
                                    >
                                        <span class="picker-icon">{cmd.id === "index.openDailyNote" ? "📅" : "⚡"}</span>
                                        <span class="picker-name">{cmd.name}</span>
                                        <span class="picker-nb">{cmd.id}</span>
                                    </button>
                                {/each}
                            {/if}
                        </div>
                    </div>
                {/if}

                {#if formTarget === "index.openDailyNote" && notebooks.length > 0 && (devModeEnabled || editingShortcutId)}
                    <div class="field-group">
                        <label class="field-label" for="home-sc-cmd-nb">日记目标笔记本</label>
                        <select id="home-sc-cmd-nb" class="glass-input" bind:value={formCmdNotebook}>
                            <option value="">自动（{notebooks[0].name}）</option>
                            {#each notebooks as nb (nb.id)}
                                <option value={nb.id}>{nb.name}</option>
                            {/each}
                        </select>
                    </div>
                {/if}
            {/if}

            {#if !(formKind === "cmd" && !devModeEnabled)}
                <div class="field-group">
                    <label class="field-label" for="home-sc-target">
                        {formKind === "doc" ? "文档 / 块 ID（或 siyuan://blocks/... 链接）" : formKind === "cmd" ? "命令 ID" : "网址 URL"}
                    </label>
                    <input
                        id="home-sc-target"
                        type="text"
                        class="glass-input mono"
                        placeholder={formKind === "doc" ? "如 20261224154500-xxxxxxx" : formKind === "cmd" ? "如 index.openDailyNote" : "如 https://github.com"}
                        bind:value={formTarget}
                    />
                </div>
            {/if}

            {#if formKind === "url" && canUseInAppWebview}
                <div class="field-group">
                    <span class="field-label">打开方式（覆盖页头默认）</span>
                    <div class="kind-tabs tri">
                        <button
                            type="button"
                            class="kind-tab"
                            class:active={formOpenMode === "inherit"}
                            on:click={() => { formOpenMode = "inherit"; }}
                        >
                            跟随默认
                        </button>
                        <button
                            type="button"
                            class="kind-tab"
                            class:active={formOpenMode === "external"}
                            on:click={() => { formOpenMode = "external"; }}
                        >
                            外部浏览器
                        </button>
                        <button
                            type="button"
                            class="kind-tab"
                            class:active={formOpenMode === "tab"}
                            on:click={() => { formOpenMode = "tab"; }}
                        >
                            思源页签
                        </button>
                    </div>
                </div>
            {/if}

            {#if !(formKind === "cmd" && !devModeEnabled && !editingShortcutId)}
                <div class="field-row">
                    <div class="field-group grow">
                        <label class="field-label" for="home-sc-label">显示名称</label>
                        <input
                            id="home-sc-label"
                            type="text"
                            class="glass-input"
                            placeholder={formKind === "doc" ? "默认使用文档标题" : formKind === "cmd" ? "默认使用命令名称" : "默认使用网站域名"}
                            bind:value={formLabel}
                        />
                    </div>
                    <div class="field-group icon-field">
                        <label class="field-label" for="home-sc-icon">图标</label>
                        <input
                            id="home-sc-icon"
                            type="text"
                            class="glass-input center"
                            placeholder="留空自动"
                            bind:value={formIcon}
                            on:input={() => { formIconIsImage = false; }}
                        />
                    </div>
                </div>

                <div class="quick-icons">
                    {#each QUICK_ICONS as emoji}
                        <button
                            type="button"
                            class="quick-icon-btn"
                            class:active={formIcon === emoji && !formIconIsImage}
                            on:click={() => { formIcon = emoji; formIconIsImage = false; }}
                        >
                            {emoji}
                        </button>
                    {/each}
                </div>
            {/if}

            {#if formError}
                <div class="form-error">{formError}</div>
            {/if}

            <div class="modal-footer">
                {#if editingShortcutId}
                    <div class="edit-left-actions">
                        <button type="button" class="pill-btn danger" on:click={deleteEditingShortcut}>删除</button>
                        <button type="button" class="pill-btn" on:click={() => moveEditingShortcut(-1)} title="左移">←</button>
                        <button type="button" class="pill-btn" on:click={() => moveEditingShortcut(1)} title="右移">→</button>
                    </div>
                {:else}
                    <div></div>
                {/if}
                <div class="edit-right-actions">
                    <button type="button" class="pill-btn" on:click={closeModal}>取消</button>
                    {#if !(formKind === "cmd" && !devModeEnabled && !editingShortcutId)}
                        <button type="button" class="pill-btn primary" on:click={saveShortcut}>保存</button>
                    {/if}
                </div>
            </div>
        </div>
    </div>
{/if}

<style>
    .hero-stage {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 16px;
        padding: 10px 12px 6px;
        width: 100%;
        box-sizing: border-box;
        user-select: none;
        font-family: var(--b3-font-family);
    }

    /* 1. 问候与时钟 */
    .hero-identity {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        text-align: center;
    }

    .hero-title-row {
        position: relative;
        display: inline-flex;
        align-items: center;
        gap: 8px;
    }

    .hero-clock {
        margin: 0;
        font-size: clamp(34px, 4.4vw, 46px);
        font-weight: 300;
        letter-spacing: 0.04em;
        line-height: 1.1;
        font-variant-numeric: tabular-nums;
        color: var(--home-text-hero);
        text-shadow: 0 2px 18px rgba(161, 196, 230, 0.35);
    }

    .ghost-edit-btn {
        position: absolute;
        right: -32px;
        width: 26px;
        height: 26px;
        border: 1px solid var(--home-glass-border);
        border-radius: 999px;
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 12px;
        cursor: pointer;
        opacity: 0.56;
        transition: opacity 0.18s ease, background 0.18s ease, border-color 0.18s ease, color 0.18s ease;
    }

    .hero-identity:hover .ghost-edit-btn,
    .ghost-edit-btn:focus-visible {
        opacity: 0.92;
    }

    .ghost-edit-btn:hover {
        opacity: 1;
        background: var(--home-glass-strong);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
    }

    .hero-sub {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 4px 14px;
        border-radius: 999px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        box-shadow: var(--home-glass-specular);
        font-size: 12.5px;
        font-weight: 500;
        color: var(--home-text-sub);
        letter-spacing: 0.03em;
    }

    .sub-dot {
        opacity: 0.5;
    }

    /* 2. 悬浮搜索胶囊 */
    .omni-wrap {
        position: relative;
        width: min(580px, 100%);
        z-index: 20;
    }

    .omni-pill {
        display: flex;
        align-items: center;
        gap: 10px;
        height: 46px;
        padding: 0 18px;
        border-radius: 999px;
        background: var(--home-search-bg);
        border: 1px solid var(--home-glass-border);
        backdrop-filter: blur(24px) saturate(1.3);
        -webkit-backdrop-filter: blur(24px) saturate(1.3);
        box-shadow: var(--home-glass-specular), var(--home-glass-shadow);
        transition: background 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
    }

    .omni-pill:hover {
        border-color: var(--home-glass-border-strong);
        background: var(--home-search-focus-bg);
    }

    .omni-pill.focused {
        background: var(--home-search-focus-bg);
        border-color: var(--indexos-accent-primary);
        box-shadow: var(--home-glass-specular), 0 12px 34px rgba(40, 81, 127, 0.14), 0 0 0 3px var(--indexos-accent-glow);
    }

    .omni-icon {
        font-size: 17px;
        color: var(--home-text-sub);
        flex-shrink: 0;
        line-height: 1;
    }

    .omni-input {
        flex: 1;
        min-width: 0;
        height: 100%;
        border: none;
        background: transparent;
        color: var(--indexos-text-main);
        font-size: 13.5px;
        outline: none;
        user-select: text;
    }

    .omni-input::placeholder {
        color: var(--home-text-sub);
        opacity: 0.78;
    }

    .omni-clear {
        width: 22px;
        height: 22px;
        border: none;
        border-radius: 999px;
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 14px;
        line-height: 1;
        cursor: pointer;
    }

    .omni-clear:hover {
        color: var(--indexos-text-main);
        background: var(--indexos-accent-badge-bg);
    }

    .omni-agent-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 30px;
        padding: 0 11px;
        margin-right: -6px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border-strong);
        background: var(--home-droplet-bg);
        box-shadow: var(--home-glass-specular);
        color: var(--indexos-accent-primary);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        flex-shrink: 0;
        transition: border-color 0.16s ease, background 0.16s ease, transform 0.14s ease, box-shadow 0.16s ease;
    }

    .omni-agent-btn:hover {
        border-color: var(--indexos-accent-primary);
        box-shadow: var(--home-glass-specular), 0 4px 12px var(--indexos-accent-glow);
        transform: translateY(-1px);
    }

    .agent-spark {
        font-size: 11px;
        line-height: 1;
    }

    .omni-dropdown {
        position: absolute;
        top: calc(100% + 8px);
        left: 0;
        right: 0;
        padding: 6px;
        border-radius: 18px;
        background: var(--home-dropdown-bg);
        border: 1px solid var(--home-glass-border-strong);
        backdrop-filter: blur(26px) saturate(1.3);
        -webkit-backdrop-filter: blur(26px) saturate(1.3);
        box-shadow: var(--home-glass-specular), 0 20px 48px rgba(15, 36, 59, 0.18);
        display: flex;
        flex-direction: column;
        gap: 2px;
        max-height: 340px;
        overflow-y: auto;
    }

    .omni-item {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        padding: 8px 12px;
        border: none;
        border-radius: 12px;
        background: transparent;
        color: var(--indexos-text-main);
        text-align: left;
        cursor: pointer;
        transition: background 0.12s ease;
    }

    .omni-item.active,
    .omni-item:hover {
        background: var(--indexos-accent-badge-bg);
    }

    .omni-item-icon {
        width: 22px;
        height: 22px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 15px;
        flex-shrink: 0;
    }

    .omni-item-icon img {
        width: 16px;
        height: 16px;
        object-fit: contain;
    }

    .omni-item-body {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 1px;
    }

    .omni-item-title {
        font-size: 13px;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .omni-item-sub {
        font-size: 11px;
        color: var(--home-text-sub);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .omni-item-badge {
        flex-shrink: 0;
        font-size: 10.5px;
        font-weight: 600;
        padding: 2px 7px;
        border-radius: 999px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
        color: var(--indexos-accent-badge-text);
    }

    .omni-empty {
        padding: 14px;
        text-align: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }

    /* 3. Chrome 风格水滴快捷方式行 */
    .shortcuts-dock {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 8px 14px;
        width: min(820px, 100%);
        padding-top: 2px;
    }

    .shortcut-slot {
        position: relative;
        width: 92px;
    }

    .shortcut-btn {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
        width: 100%;
        padding: 8px 4px;
        border: 1px solid transparent;
        border-radius: 16px;
        background: transparent;
        color: var(--indexos-text-main);
        cursor: pointer;
        transition: background 0.18s ease, border-color 0.18s ease;
    }

    .shortcut-btn:hover {
        background: var(--home-glass-soft);
        border-color: var(--home-glass-border);
    }

    .droplet-circle {
        position: relative;
        width: 48px;
        height: 48px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: var(--home-droplet-bg);
        border: 1px solid var(--home-glass-border-strong);
        backdrop-filter: blur(18px) saturate(1.3);
        -webkit-backdrop-filter: blur(18px) saturate(1.3);
        box-shadow: var(--home-droplet-shadow);
        transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.2s ease, border-color 0.2s ease;
    }

    .shortcut-btn:hover .droplet-circle {
        transform: translateY(-3px);
        box-shadow: var(--home-droplet-shadow-hover);
        border-color: var(--home-glass-border-hover);
    }

    .droplet-circle.utility {
        background: var(--home-glass-soft);
        border-style: dashed;
    }

    .droplet-emoji {
        font-size: 21px;
        line-height: 1;
    }

    .droplet-img {
        width: 24px;
        height: 24px;
        object-fit: contain;
    }

    .droplet-monogram {
        width: 30px;
        height: 30px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 13px;
        font-weight: 700;
    }

    .droplet-plus {
        font-size: 22px;
        font-weight: 300;
        color: var(--home-text-sub);
        line-height: 1;
    }

    .droplet-toggle {
        font-size: 14px;
        color: var(--home-text-sub);
        line-height: 1;
    }

    .ext-dot {
        position: absolute;
        right: -1px;
        bottom: -1px;
        width: 16px;
        height: 16px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 9px;
        font-weight: 700;
        background: var(--home-glass-strong);
        border: 1px solid var(--home-glass-border-strong);
        color: var(--indexos-accent-primary);
        box-shadow: 0 2px 6px rgba(15, 36, 59, 0.12);
    }

    .shortcut-label {
        width: 100%;
        font-size: 12px;
        font-weight: 500;
        color: var(--indexos-text-main);
        text-align: center;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        padding: 0 2px;
        box-sizing: border-box;
    }

    .shortcut-edit-trigger {
        position: absolute;
        top: 4px;
        right: 4px;
        width: 20px;
        height: 20px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--home-text-sub);
        font-size: 11px;
        line-height: 1;
        cursor: pointer;
        opacity: 0;
        transition: opacity 0.15s ease, color 0.15s ease, border-color 0.15s ease;
    }

    .shortcut-slot:hover .shortcut-edit-trigger,
    .shortcut-edit-trigger:focus-visible {
        opacity: 1;
    }

    .shortcut-edit-trigger:hover {
        color: var(--indexos-accent-primary);
        border-color: var(--indexos-accent-primary);
    }

    /* 4. 快捷方式弹窗 */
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
        width: min(440px, 100%);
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

    .modal-close:hover {
        background: var(--home-glass-soft);
        color: var(--indexos-text-main);
    }

    .kind-tabs {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 6px;
        padding: 3px;
        border-radius: 12px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
    }

    .kind-tabs.tri {
        grid-template-columns: repeat(3, 1fr);
    }

    .kind-tab {
        height: 30px;
        border: none;
        border-radius: 9px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease;
    }

    .kind-tab.active {
        background: var(--home-glass-strong);
        color: var(--indexos-accent-primary);
        box-shadow: 0 2px 8px rgba(40, 81, 127, 0.10);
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
        width: 96px;
        flex-shrink: 0;
    }

    .field-label {
        font-size: 11.5px;
        font-weight: 600;
        color: var(--home-text-sub);
    }

    .glass-input {
        height: 34px;
        padding: 0 11px;
        border-radius: 10px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--indexos-text-main);
        font-size: 12.5px;
        outline: none;
        user-select: text;
        box-sizing: border-box;
        width: 100%;
        transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }

    .glass-input:focus {
        border-color: var(--indexos-accent-primary);
        box-shadow: 0 0 0 2px var(--indexos-accent-glow);
    }

    .glass-input.mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 12px;
    }

    .glass-input.center {
        text-align: center;
    }

    .picker-list {
        max-height: 150px;
        overflow-y: auto;
        border-radius: 10px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        padding: 4px;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    .picker-item {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        padding: 6px 8px;
        border: none;
        border-radius: 7px;
        background: transparent;
        color: var(--indexos-text-main);
        font-size: 12px;
        text-align: left;
        cursor: pointer;
    }

    .picker-item:hover,
    .picker-item.selected {
        background: var(--indexos-accent-badge-bg);
    }

    .picker-icon {
        width: 18px;
        height: 18px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
    }

    .picker-icon img {
        width: 15px;
        height: 15px;
        object-fit: contain;
    }

    .picker-name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: 500;
    }

    .picker-nb {
        font-size: 10.5px;
        color: var(--home-text-sub);
        flex-shrink: 0;
    }

    .picker-empty {
        padding: 12px;
        text-align: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }

    .quick-icons {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
    }

    .quick-icon-btn {
        width: 30px;
        height: 30px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        font-size: 14px;
        cursor: pointer;
        transition: transform 0.12s ease, border-color 0.12s ease, background 0.12s ease;
    }

    .quick-icon-btn:hover,
    .quick-icon-btn.active {
        transform: scale(1.08);
        border-color: var(--indexos-accent-primary);
        background: var(--indexos-accent-badge-bg);
    }

    .form-error {
        font-size: 12px;
        color: var(--indexos-status-error);
    }

    .dev-gate-notice {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 12px 14px;
        border-radius: 12px;
        border: 1px dashed var(--home-glass-border-strong);
        background: var(--home-glass-soft);
        text-align: center;
    }

    .dev-gate-title {
        font-size: 13px;
        font-weight: 700;
        color: var(--home-text-hero);
    }

    .dev-gate-desc {
        font-size: 12px;
        line-height: 1.5;
        color: var(--home-text-sub);
    }

    .modal-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-top: 4px;
    }

    .edit-left-actions,
    .edit-right-actions {
        display: flex;
        align-items: center;
        gap: 6px;
    }

    .pill-btn {
        height: 30px;
        padding: 0 13px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--indexos-text-main);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.15s ease, border-color 0.15s ease;
    }

    .pill-btn:hover {
        border-color: var(--indexos-accent-primary);
        background: var(--home-glass-hover);
    }

    .pill-btn.primary {
        background: var(--indexos-accent-primary);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-btn-primary-text);
    }

    .pill-btn.primary:hover {
        background: var(--indexos-accent-hover);
        border-color: var(--indexos-accent-hover);
    }

    .pill-btn.danger {
        color: var(--indexos-status-error);
        border-color: rgba(220, 38, 38, 0.35);
    }

    .pill-btn.danger:hover {
        background: rgba(220, 38, 38, 0.10);
        border-color: var(--indexos-status-error);
    }
</style>
