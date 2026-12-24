<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { showMessage, type App } from "siyuan";
    import { dispatchCommand } from "../command/dispatcher/dispatcher-core";
    import {
        fetchOpenNotebooks,
        searchWorkspaceDocuments,
        type WorkspaceDocSummary,
        type WorkspaceNotebook
    } from "./home-queries";
    import {
        appendToTodayDailyNote,
        extractDisplayHost,
        normalizeExternalUrl,
        openRootDocument,
        openShortcutTarget,
        openSiYuanAgentWithPrompt,
        parseSiYuanBlockId
    } from "./home-actions";
    import {
        ht,
        isZhLocale,
        type HomeShortcut,
        type SearchEnterAction,
        type SubtitleMode,
        type UrlOpenMode
    } from "./home-ui";
    import { openInSiYuanWebTab, supportsInAppWebview } from "./web-tab";
    import HeroSettingsModal from "./HeroSettingsModal.svelte";
    import ShortcutEditorModal from "./ShortcutEditorModal.svelte";

    interface HeroPersistedConfig {
        title?: string;
        subtitle?: string;
        subtitleMode?: SubtitleMode;
        shortcutsCollapsed?: boolean;
        shortcuts?: HomeShortcut[];
        enterAction?: SearchEnterAction;
        dailyNotebookId?: string;
        urlOpenMode?: UrlOpenMode;
    }

    interface SearchOption {
        key: string;
        kind: "open" | "daily" | "agent";
        badge: string;
        title: string;
        subtitle: string;
        icon: string;
        iconIsImage: boolean;
        action: () => void;
    }

    export let app: App;
    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;

    /** 精选名言池（副标题胶囊「随机名言」模式，随版本策划维护） */
    const CURATED_QUOTES: string[] = [
        "Inspired by love and guided by knowledge. — Bertrand Russell"
    ];

    const MONOGRAM_TONES = [
        { bg: "rgba(40, 81, 127, 0.14)", fg: "#28517F" },
        { bg: "rgba(56, 189, 248, 0.16)", fg: "#0284C7" },
        { bg: "rgba(5, 150, 105, 0.14)", fg: "#059669" },
        { bg: "rgba(99, 102, 241, 0.14)", fg: "#4F46E5" },
        { bg: "rgba(217, 167, 74, 0.18)", fg: "#B47B1E" },
        { bg: "rgba(14, 165, 233, 0.16)", fg: "#0369A1" }
    ];

    const canUseInAppWebview = supportsInAppWebview();
    const isMacPlatform = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || "");
    const agentShortcutLabel = isMacPlatform ? "⌘↵" : "Ctrl↵";

    let customTitle = "";
    let customSubtitle = "";
    let subtitleMode: SubtitleMode = "greeting";
    let quoteIndex = Math.floor(Math.random() * CURATED_QUOTES.length);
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

    // 弹窗开关
    let settingsModalOpen = false;
    let shortcutModalOpen = false;
    let editingShortcut: HomeShortcut | null = null;

    // Omni-Search 全局搜索
    let searchQuery = "";
    let searchFocused = false;
    let searchLoading = false;
    let docSearchResults: WorkspaceDocSummary[] = [];
    let activeResultIndex = 0;
    let searchDebounce: ReturnType<typeof setTimeout> | null = null;
    let blurTimer: ReturnType<typeof setTimeout> | null = null;
    let searchSeq = 0;

    function parseConfig(raw: string): void {
        try {
            const p = JSON.parse(raw || "{}") as HeroPersistedConfig;
            if (!p || typeof p !== "object") return;
            customTitle = typeof p.title === "string" ? p.title : "";
            customSubtitle = typeof p.subtitle === "string" ? p.subtitle : "";
            if (p.subtitleMode === "greeting" || p.subtitleMode === "quote" || p.subtitleMode === "custom") {
                subtitleMode = p.subtitleMode;
            } else if (customSubtitle) {
                subtitleMode = "custom";
            }
            shortcutsCollapsed = Boolean(p.shortcutsCollapsed);
            shortcuts = Array.isArray(p.shortcuts)
                ? p.shortcuts.filter(s => s && s.id && s.target && s.label)
                : [];
            if (p.enterAction === "daily" || p.enterAction === "agent" || p.enterAction === "none") {
                enterAction = p.enterAction;
            }
            if (typeof p.dailyNotebookId === "string") dailyNotebookId = p.dailyNotebookId;
            if (p.urlOpenMode === "external" || p.urlOpenMode === "tab") urlOpenMode = p.urlOpenMode;
        } catch {
            // keep defaults on malformed JSON
        }
    }

    function persistConfig(): void {
        const payload: HeroPersistedConfig = {
            ...(customTitle.trim() ? { title: customTitle.trim() } : {}),
            ...(subtitleMode !== "greeting" ? { subtitleMode } : {}),
            ...(subtitleMode === "custom" && customSubtitle.trim() ? { subtitle: customSubtitle.trim() } : {}),
            ...(shortcutsCollapsed ? { shortcutsCollapsed: true } : {}),
            ...(enterAction !== "daily" ? { enterAction } : {}),
            ...(dailyNotebookId ? { dailyNotebookId } : {}),
            ...(urlOpenMode !== "external" ? { urlOpenMode } : {}),
            shortcuts
        };
        setContent?.(JSON.stringify(payload));
    }

    function updateClock(): void {
        const now = new Date();
        clockStr = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
        const h = now.getHours();
        if (isZhLocale()) {
            const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
            dateStr = `${now.getMonth() + 1}月${now.getDate()}日 · ${weekdays[now.getDay()]}`;
            greetingStr = h < 6 ? "夜深了" : h < 12 ? "早上好" : h < 14 ? "中午好" : h < 19 ? "下午好" : "晚上好";
        } else {
            dateStr = now.toLocaleDateString("en-US", { month: "short", day: "numeric", weekday: "short" });
            greetingStr = h < 6 ? "Late Night" : h < 12 ? "Good Morning" : h < 18 ? "Good Afternoon" : "Good Evening";
        }
    }

    function cycleQuote(): void {
        if (CURATED_QUOTES.length <= 1) return;
        quoteIndex = (quoteIndex + 1) % CURATED_QUOTES.length;
    }

    $: activeQuote = CURATED_QUOTES[quoteIndex % CURATED_QUOTES.length];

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
                showMessage(ht(`命令执行失败：${res.detail || "未知错误"}`, `Command failed: ${res.detail || "Unknown"}`), 3000, "error");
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

    function buildSearchOptions(q: string, docs: WorkspaceDocSummary[]): { options: SearchOption[]; hasMatch: boolean } {
        const lower = q.toLowerCase();
        const list: SearchOption[] = [];

        if (looksLikeExternalUrl(q)) {
            const url = normalizeExternalUrl(q);
            list.push({
                key: `url:${url}`,
                kind: "open",
                badge: urlOpenMode === "tab" && canUseInAppWebview ? ht("页签打开", "Tab") : ht("外链", "URL"),
                title: `${ht("打开", "Open")} ${extractDisplayHost(url)}`,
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
                kind: "open",
                badge: ht("直达", "Jump"),
                title: `${ht("打开思源块", "Open Block")} ${directId}`,
                subtitle: `siyuan://blocks/${directId}`,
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
                    kind: "open",
                    badge: sc.kind === "cmd" ? ht("快捷命令", "Cmd") : sc.kind === "url" ? ht("快捷外链", "Link") : ht("快捷方式", "Shortcut"),
                    title: sc.label,
                    subtitle: sc.kind === "cmd" ? sc.target : sc.kind === "url" ? extractDisplayHost(sc.target) : ht("思源文档", "Document"),
                    icon: sc.icon || (sc.kind === "cmd" ? "⚡" : sc.kind === "url" ? "🌐" : "📄"),
                    iconIsImage: Boolean(sc.iconIsImage),
                    action: () => {
                        void runShortcut(sc);
                        closeSearch();
                    }
                });
            }
        }

        for (const doc of docs) {
            if (seenDocIds.has(doc.id)) continue;
            list.push({
                key: `doc:${doc.id}`,
                kind: "open",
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

        const hasMatch = list.length > 0;
        const looksLikeQuestion = /[?？]$/.test(q);
        const dailyOption: SearchOption = {
            key: `daily:${q}`,
            kind: "daily",
            badge: "⇧↵",
            title: `${ht("记入今日日记：", "Log to Daily Note: ")}${q}`,
            subtitle: ht("追加到今日日记末尾", "Append to today's daily note"),
            icon: "✎",
            iconIsImage: false,
            action: () => { void triggerDailyCapture(q); }
        };
        const agentOption: SearchOption = {
            key: `agent:${q}`,
            kind: "agent",
            badge: agentShortcutLabel,
            title: `${ht("问问 Agent：", "Ask Agent: ")}${q}`,
            subtitle: ht("打开右侧思源 Agent 面板并自动填入消息", "Open SiYuan Agent panel with this prompt"),
            icon: "✦",
            iconIsImage: false,
            action: () => { void triggerAgentWithQuery(q); }
        };

        // 无文档命中且句尾带问号时，直觉优先推荐 Agent；否则按配置的偏好排序
        if ((!hasMatch && looksLikeQuestion) || enterAction === "agent") {
            list.push(agentOption, dailyOption);
        } else {
            list.push(dailyOption, agentOption);
        }

        return { options: list.slice(0, 10), hasMatch };
    }

    function scheduleDocSearch(q: string): void {
        if (searchDebounce) clearTimeout(searchDebounce);
        const trimmed = q.trim();
        if (!trimmed) {
            docSearchResults = [];
            searchLoading = false;
            activeResultIndex = -1;
            return;
        }
        searchLoading = true;
        const seq = ++searchSeq;
        searchDebounce = setTimeout(async () => {
            try {
                const res = await searchWorkspaceDocuments(trimmed, 8);
                if (seq === searchSeq) {
                    docSearchResults = res;
                    const built = buildSearchOptions(trimmed, res);
                    activeResultIndex = built.hasMatch || enterAction !== "none" ? 0 : -1;
                }
            } finally {
                if (seq === searchSeq) searchLoading = false;
            }
        }, 140);
    }

    $: scheduleDocSearch(searchQuery);

    $: searchState = (() => {
        const q = searchQuery.trim();
        if (!q) return { options: [] as SearchOption[], hasMatch: false };
        return buildSearchOptions(q, docSearchResults);
    })();

    $: searchOptions = searchState.options;
    $: activeOption = activeResultIndex >= 0 ? searchOptions[activeResultIndex] : undefined;
    $: primaryEnterLabel =
        activeOption?.kind === "daily"
            ? ht("记入日记", "Daily Note")
            : activeOption?.kind === "agent"
                ? ht("问 Agent", "Ask Agent")
                : ht("打开", "Open");

    async function triggerDailyCapture(rawText: string): Promise<void> {
        const text = rawText.trim();
        if (!text) return;
        closeSearch();
        const res = await appendToTodayDailyNote(text, dailyNotebookId || undefined);
        if (res.ok) {
            showMessage(ht(`已记入「${res.notebookName}」今日日记`, `Appended to ${res.notebookName} daily note`), 2500);
        } else {
            showMessage(ht(`记入日记失败：${res.error || "未知错误"}`, `Failed: ${res.error || "Unknown"}`), 3000, "error");
        }
    }

    async function triggerAgentWithQuery(prompt: string): Promise<void> {
        const text = prompt.trim();
        closeSearch();
        const ok = await openSiYuanAgentWithPrompt(text);
        if (!ok) {
            showMessage(ht("未找到右侧 Agent 面板，请确认已在思源设置中启用 AI / Agent 功能", "Agent panel not found. Enable AI / Agent in SiYuan settings."), 3000, "info");
        }
    }

    function closeSearch(): void {
        searchFocused = false;
        searchQuery = "";
        docSearchResults = [];
        activeResultIndex = 0;
    }

    function handleSearchBlur(): void {
        if (blurTimer) clearTimeout(blurTimer);
        blurTimer = setTimeout(() => {
            blurTimer = null;
            searchFocused = false;
        }, 160);
    }

    async function handleSearchKeydown(ev: KeyboardEvent): Promise<void> {
        if (ev.key === "Escape") {
            ev.preventDefault();
            closeSearch();
            return;
        }
        // 全局固定终点键：无视搜索结果，任何时候直接分流
        if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
            ev.preventDefault();
            void triggerAgentWithQuery(searchQuery);
            return;
        }
        if (ev.shiftKey && ev.key === "Enter") {
            ev.preventDefault();
            void triggerDailyCapture(searchQuery);
            return;
        }
        if (ev.key === "ArrowDown" && searchOptions.length > 0) {
            ev.preventDefault();
            activeResultIndex = activeResultIndex < 0 ? 0 : (activeResultIndex + 1) % searchOptions.length;
            return;
        }
        if (ev.key === "ArrowUp" && searchOptions.length > 0) {
            ev.preventDefault();
            activeResultIndex = activeResultIndex <= 0 ? searchOptions.length - 1 : activeResultIndex - 1;
            return;
        }
        if (ev.key === "Enter") {
            ev.preventDefault();
            const q = searchQuery.trim();
            if (!q) return;

            // 若检索仍在防抖窗口内，立即落定本次检索再决策，杜绝快手敲回车误写入日记
            if (searchLoading) {
                if (searchDebounce) {
                    clearTimeout(searchDebounce);
                    searchDebounce = null;
                }
                const seq = ++searchSeq;
                const freshDocs = await searchWorkspaceDocuments(q, 8);
                if (seq !== searchSeq) return;
                docSearchResults = freshDocs;
                searchLoading = false;
                const fresh = buildSearchOptions(q, freshDocs);
                if (fresh.hasMatch || enterAction !== "none") {
                    fresh.options[0]?.action();
                }
                return;
            }

            if (activeResultIndex >= 0 && searchOptions[activeResultIndex]) {
                searchOptions[activeResultIndex].action();
            }
        }
    }

    function openSettings(): void {
        settingsModalOpen = true;
        if (notebooks.length === 0) {
            void fetchOpenNotebooks().then(list => { notebooks = list; });
        }
    }

    function handleSaveSettings(ev: CustomEvent<{
        title: string;
        subtitle: string;
        subtitleMode: SubtitleMode;
        enterAction: SearchEnterAction;
        dailyNotebookId: string;
        urlOpenMode: UrlOpenMode;
    }>): void {
        const d = ev.detail;
        customTitle = d.title;
        customSubtitle = d.subtitle;
        subtitleMode = d.subtitleMode;
        enterAction = d.enterAction;
        dailyNotebookId = d.dailyNotebookId;
        urlOpenMode = d.urlOpenMode;
        settingsModalOpen = false;
        persistConfig();
    }

    function openAddShortcut(): void {
        editingShortcut = null;
        shortcutModalOpen = true;
    }

    function openEditShortcut(item: HomeShortcut, ev: MouseEvent): void {
        ev.stopPropagation();
        editingShortcut = item;
        shortcutModalOpen = true;
    }

    function handleSaveShortcut(ev: CustomEvent<HomeShortcut>): void {
        const entry = ev.detail;
        if (editingShortcut) {
            shortcuts = shortcuts.map(s => (s.id === entry.id ? entry : s));
        } else {
            shortcuts = [...shortcuts, entry];
        }
        persistConfig();
        shortcutModalOpen = false;
    }

    function handleDeleteShortcut(ev: CustomEvent<string>): void {
        shortcuts = shortcuts.filter(s => s.id !== ev.detail);
        persistConfig();
        shortcutModalOpen = false;
    }

    function handleMoveShortcut(ev: CustomEvent<{ id: string; delta: -1 | 1 }>): void {
        const idx = shortcuts.findIndex(s => s.id === ev.detail.id);
        const nextIdx = idx + ev.detail.delta;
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
        if (blurTimer) clearTimeout(blurTimer);
    });
</script>

<div class="hero-stage">
    <!-- 1. 极简清透时钟与副标题胶囊 -->
    <div class="hero-identity">
        <div class="hero-title-row">
            <h1 class="hero-clock">{customTitle || clockStr}</h1>
            <button
                type="button"
                class="ghost-edit-btn indexos-home-edit-only"
                on:click={openSettings}
                title={ht("配置起始页头", "Hero Settings")}
                aria-label={ht("配置起始页头", "Hero Settings")}
            >
                ✎
            </button>
        </div>

        {#if subtitleMode === "quote"}
            <button
                type="button"
                class="hero-sub quote-pill"
                on:click={cycleQuote}
                title={CURATED_QUOTES.length > 1 ? ht("点击切换下一句", "Click for next quote") : activeQuote}
            >
                {activeQuote}
            </button>
        {:else if subtitleMode === "custom" && customSubtitle}
            <div class="hero-sub">{customSubtitle}</div>
        {:else}
            <div class="hero-sub">
                <span>{greetingStr}</span>
                <span class="sub-dot">·</span>
                <span>{dateStr}</span>
            </div>
        {/if}
    </div>

    <!-- 2. 无模式清透搜索胶囊（先打字，后分流） -->
    <div class="omni-wrap">
        <div class="omni-pill" class:focused={searchFocused}>
            <span class="omni-icon" aria-hidden="true">⌕</span>
            <input
                type="search"
                class="omni-input"
                autocomplete="off"
                placeholder={ht("搜文档、记闪念，或直接问 Agent…", "Search notes, capture a thought, or ask Agent…")}
                bind:value={searchQuery}
                on:focus={() => { searchFocused = true; }}
                on:blur={handleSearchBlur}
                on:keydown={handleSearchKeydown}
            />
            {#if searchQuery.trim()}
                <div class="omni-quick-exits">
                    <button
                        type="button"
                        class="omni-exit-icon"
                        on:mousedown|preventDefault={() => void triggerDailyCapture(searchQuery)}
                        title={ht("记入今日日记 (⇧↵)", "Log to Daily Note (⇧↵)")}
                        aria-label={ht("记入今日日记", "Log to Daily Note")}
                    >
                        ✎
                    </button>
                    <button
                        type="button"
                        class="omni-exit-icon accent"
                        on:mousedown|preventDefault={() => void triggerAgentWithQuery(searchQuery)}
                        title={ht(`问 Agent (${agentShortcutLabel})`, `Ask Agent (${agentShortcutLabel})`)}
                        aria-label={ht("问 Agent", "Ask Agent")}
                    >
                        ✦
                    </button>
                    <button
                        type="button"
                        class="omni-clear"
                        on:mousedown|preventDefault={closeSearch}
                        aria-label={ht("清空搜索", "Clear search")}
                    >
                        ×
                    </button>
                </div>
            {/if}
        </div>

        {#if searchFocused && searchQuery.trim()}
            <div class="omni-dropdown" role="listbox">
                <div class="omni-list">
                    {#if searchLoading && searchOptions.length === 0}
                        <div class="omni-empty">{ht("正在检索工作区…", "Searching workspace…")}</div>
                    {:else if searchOptions.length === 0}
                        <div class="omni-empty">{ht("未找到匹配文档", "No matches")}</div>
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
                                <span class="omni-item-right">
                                    <span class="omni-item-badge">{opt.badge}</span>
                                    {#if idx === activeResultIndex}
                                        <kbd class="omni-kbd primary">↵</kbd>
                                    {/if}
                                </span>
                            </button>
                        {/each}
                    {/if}
                </div>

                <div class="omni-action-bar">
                    {#if activeOption}
                        <span class="omni-bar-hint">
                            <kbd class="omni-kbd">↵</kbd>
                            <span>{primaryEnterLabel}</span>
                        </span>
                    {:else}
                        <span class="omni-bar-hint">
                            <kbd class="omni-kbd">↑↓</kbd>
                            <span>{ht("选择", "Select")}</span>
                        </span>
                    {/if}
                    <div class="omni-bar-actions">
                        <button
                            type="button"
                            class="omni-bar-btn"
                            on:mousedown|preventDefault={() => void triggerDailyCapture(searchQuery)}
                        >
                            <kbd class="omni-kbd">⇧↵</kbd>
                            <span>{ht("记日记", "Daily")}</span>
                        </button>
                        <button
                            type="button"
                            class="omni-bar-btn"
                            on:mousedown|preventDefault={() => void triggerAgentWithQuery(searchQuery)}
                        >
                            <kbd class="omni-kbd">{agentShortcutLabel}</kbd>
                            <span>Agent</span>
                        </button>
                    </div>
                </div>
            </div>
        {/if}
    </div>

    <!-- 3. 水滴圆形快捷方式行（思源文档 / 外部链接 / 执行命令） -->
    <div class="shortcuts-dock">
        {#if !shortcutsCollapsed}
            {#each shortcuts as item (item.id)}
                {@const tone = getTone(item.label + item.target)}
                <div class="shortcut-slot">
                    <button
                        type="button"
                        class="shortcut-btn"
                        on:click={(ev) => void runShortcut(item, ev.altKey)}
                        title={item.kind === "cmd"
                            ? `${item.label} (${item.target})`
                            : item.kind === "url"
                                ? `${item.label} (${item.target})`
                                : item.label}
                    >
                        <span class="droplet-circle">
                            {#if item.icon && item.iconIsImage}
                                <img class="droplet-img" src={`/emojis/${item.icon}`} alt="" />
                            {:else if item.icon}
                                <span class="droplet-emoji">{item.icon}</span>
                            {:else}
                                <span class="droplet-monogram" style={`background:${tone.bg};color:${tone.fg};`}>
                                    {getMonogram(item)}
                                </span>
                            {/if}
                            {#if item.kind === "url"}
                                <span class="ext-dot" title={ht("外部链接", "External Link")}>↗</span>
                            {:else if item.kind === "cmd"}
                                <span class="ext-dot" title={ht("快捷命令", "Command")}>⚡</span>
                            {/if}
                        </span>
                        <span class="shortcut-label">{item.label}</span>
                    </button>
                    <button
                        type="button"
                        class="shortcut-edit-trigger"
                        on:click={(ev) => openEditShortcut(item, ev)}
                        title={ht("编辑或移除快捷方式", "Edit shortcut")}
                        aria-label={item.label}
                    >
                        ⋯
                    </button>
                </div>
            {/each}

            <div class="shortcut-slot">
                <button
                    type="button"
                    class="shortcut-btn"
                    on:click={openAddShortcut}
                    title={ht("添加快捷方式", "Add shortcut")}
                >
                    <span class="droplet-circle utility">
                        <span class="droplet-plus">+</span>
                    </span>
                    <span class="shortcut-label">{ht("添加快捷方式", "Add Shortcut")}</span>
                </button>
            </div>
        {/if}

        {#if shortcuts.length >= 6 || shortcutsCollapsed}
            <div class="shortcut-slot">
                <button
                    type="button"
                    class="shortcut-btn"
                    on:click={toggleShortcutsCollapsed}
                    title={shortcutsCollapsed ? ht("展开快捷方式", "Expand") : ht("收起快捷方式", "Collapse")}
                >
                    <span class="droplet-circle utility">
                        <span class="droplet-toggle">{shortcutsCollapsed ? "▾" : "▴"}</span>
                    </span>
                    <span class="shortcut-label">
                        {shortcutsCollapsed ? `${ht("展开", "Show")} (${shortcuts.length})` : ht("收起", "Hide")}
                    </span>
                </button>
            </div>
        {/if}
    </div>
</div>

{#if settingsModalOpen}
    <HeroSettingsModal
        title={customTitle}
        subtitle={customSubtitle}
        {subtitleMode}
        {enterAction}
        {dailyNotebookId}
        {urlOpenMode}
        {notebooks}
        {canUseInAppWebview}
        on:close={() => { settingsModalOpen = false; }}
        on:save={handleSaveSettings}
    />
{/if}

{#if shortcutModalOpen}
    <ShortcutEditorModal
        editingItem={editingShortcut}
        {notebooks}
        {canUseInAppWebview}
        on:close={() => { shortcutModalOpen = false; }}
        on:save={handleSaveShortcut}
        on:delete={handleDeleteShortcut}
        on:move={handleMoveShortcut}
    />
{/if}

<style>
    .hero-stage {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 22px;
        padding: 20px 12px 18px;
        width: 100%;
        box-sizing: border-box;
        user-select: none;
        font-family: var(--b3-font-family);
    }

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
        font-size: clamp(38px, 4.8vw, 52px);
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

    .hero-sub.quote-pill {
        cursor: pointer;
        font-style: italic;
        transition: border-color 0.16s ease, background 0.16s ease;
    }

    .hero-sub.quote-pill:hover {
        border-color: var(--home-glass-border-strong);
        background: var(--home-glass-strong);
    }

    .sub-dot {
        opacity: 0.5;
    }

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

    .omni-quick-exits {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        flex-shrink: 0;
        margin-right: -6px;
    }

    .omni-exit-icon {
        width: 28px;
        height: 28px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 13px;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease, transform 0.12s ease;
    }

    .omni-exit-icon.accent {
        color: var(--indexos-accent-primary);
        background: var(--home-droplet-bg);
    }

    .omni-exit-icon:hover {
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
        background: var(--home-glass-strong);
        transform: translateY(-1px);
    }

    .omni-clear {
        width: 24px;
        height: 24px;
        border: none;
        border-radius: 999px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 15px;
        line-height: 1;
        cursor: pointer;
    }

    .omni-clear:hover {
        color: var(--indexos-text-main);
        background: var(--home-glass-soft);
    }

    .omni-dropdown {
        position: absolute;
        top: calc(100% + 8px);
        left: 0;
        right: 0;
        border-radius: 18px;
        background: var(--home-dropdown-bg);
        border: 1px solid var(--home-glass-border-strong);
        backdrop-filter: blur(26px) saturate(1.3);
        -webkit-backdrop-filter: blur(26px) saturate(1.3);
        box-shadow: var(--home-glass-specular), 0 20px 48px rgba(15, 36, 59, 0.18);
        overflow: hidden;
        display: flex;
        flex-direction: column;
    }

    .omni-list {
        padding: 6px;
        display: flex;
        flex-direction: column;
        gap: 2px;
        max-height: 310px;
        overflow-y: auto;
    }

    .omni-item-right {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
    }

    .omni-action-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 12px;
        border-top: 1px solid var(--home-glass-divider);
        background: var(--home-glass-soft);
        font-size: 11px;
        color: var(--home-text-sub);
    }

    .omni-bar-hint,
    .omni-bar-actions {
        display: inline-flex;
        align-items: center;
        gap: 6px;
    }

    .omni-bar-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 7px;
        border: 1px solid transparent;
        border-radius: 7px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
    }

    .omni-bar-btn:hover {
        background: var(--home-glass-strong);
        border-color: var(--home-glass-border);
        color: var(--indexos-text-main);
    }

    .omni-kbd {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 18px;
        height: 18px;
        padding: 0 5px;
        border-radius: 5px;
        border: 1px solid var(--home-glass-border-strong);
        background: var(--home-glass-strong);
        color: var(--home-text-sub);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        font-weight: 600;
        line-height: 1;
    }

    .omni-kbd.primary {
        border-color: var(--indexos-accent-primary);
        background: var(--indexos-accent-primary);
        color: var(--indexos-btn-primary-text);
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
</style>
