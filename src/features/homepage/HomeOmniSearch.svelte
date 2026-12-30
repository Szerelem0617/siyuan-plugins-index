<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount } from "svelte";
    import { showMessage, type App } from "siyuan";
    import { dispatchCommand } from "../command/dispatcher/dispatcher-core";
    import {
        fetchRecentDocuments,
        searchWorkspaceDocuments,
        type WorkspaceDocSummary
    } from "./home-queries";
    import {
        appendToTodayDailyNote,
        openShortcutTarget,
        openSiYuanAgentWithPrompt
    } from "./home-actions";
    import {
        ht,
        resolveUrlOpenBehavior,
        type HomeShortcut,
        type OmniSearchEngine,
        type UrlOpenMode
    } from "./home-ui";
    import { evaluateQuickMath } from "./omni-calc";
    import { cancelHoverPreconnect, scheduleHoverPreconnect } from "./web-session";
    import { openInSiYuanWebTab, supportsInAppWebview } from "./web-tab";
    import { OmniDictationController } from "./omni-dictation";
    import {
        buildSearchOptions,
        buildZeroQueryOptions,
        detectPunctuationIntent,
        parseQuickCaptureMarkdown,
        resolvePrimaryEnterLabel,
        type OmniOptionContext,
        type SearchOption
    } from "./omni-options";

    export let app: App;
    export let shortcuts: HomeShortcut[] = [];
    export let dailyNotebookId = "";
    export let urlOpenMode: UrlOpenMode = "external";
    export let searchEngine: OmniSearchEngine = "siyuan";
    export let autoFocus = false;
    export let floating = false;

    const dispatch = createEventDispatcher<{ close: void }>();

    const canUseInAppWebview = supportsInAppWebview();
    const isMacPlatform = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || "");
    const isWinPlatform = typeof navigator !== "undefined" && /win/i.test(navigator.platform || navigator.userAgent || "");
    const dailyShortcutLabel = isMacPlatform ? "⌥↵" : "Alt+↵";
    const glanceShortcutLabel = isMacPlatform ? "⇧↵" : "Shift+↵";
    const agentShortcutLabel = isMacPlatform ? "⌘↵" : "Ctrl↵";
    const omniHotkeyLabel = isMacPlatform ? "⌥⌘S" : "Ctrl+Alt+S";
    const dictationTooltip = isMacPlatform
        ? ht("系统听写（点击或双击 Fn）", "System Dictation (Click or double-tap Fn)")
        : isWinPlatform
            ? ht("系统听写（聚焦后按 Win + H）", "Voice Typing (Focus & press Win + H)")
            : ht("语音听写", "Voice Dictation");

    let searchInputEl: HTMLInputElement | null = null;
    let omniListEl: HTMLElement | null = null;
    let searchQuery = "";
    let searchFocused = false;
    let searchLoading = false;
    let voiceListening = false;
    let docSearchResults: WorkspaceDocSummary[] = [];
    let recentDocs: WorkspaceDocSummary[] = [];
    let activeResultIndex = -1;
    let keyboardNavActive = false;
    let searchDebounce: ReturnType<typeof setTimeout> | null = null;
    let blurTimer: ReturnType<typeof setTimeout> | null = null;
    let searchSeq = 0;

    const dictation = new OmniDictationController(isMacPlatform, isWinPlatform, {
        focusInput: () => {
            searchFocused = true;
            searchInputEl?.focus();
        },
        getQuery: () => searchQuery,
        setQuery: (next) => { searchQuery = next; },
        onListeningChange: (listening) => { voiceListening = listening; }
    });

    export function focus(): void {
        searchInputEl?.focus();
    }

    async function runCommandById(cmdId: string, params?: Record<string, unknown>): Promise<void> {
        const res = await dispatchCommand(cmdId, params, { executionMode: "foreground" });
        if (!res.success) {
            showMessage(ht(`命令执行失败：${res.detail || "未知错误"}`, `Command failed: ${res.detail || "Unknown"}`), 3000, "error");
        }
    }

    async function runShortcut(sc: HomeShortcut): Promise<void> {
        if (sc.kind === "cmd") {
            await runCommandById(sc.target, sc.cmdParams);
            return;
        }
        const { openInTab, splitRight } = resolveUrlOpenBehavior(sc.openMode, urlOpenMode);
        openShortcutTarget(app, sc.kind, sc.target, {
            openInTab,
            title: sc.label,
            splitRight,
            openInTabFn: (url, title, split) => openInSiYuanWebTab(app, url, title, { splitRight: split })
        });
    }

    async function copyCalcResult(result: string): Promise<void> {
        finishAndClose();
        try {
            if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
            await navigator.clipboard.writeText(result);
            showMessage(ht(`已复制计算结果：${result}`, `Copied result: ${result}`), 2200);
        } catch {
            showMessage(ht(`当前环境无法写入剪贴板，结果：${result}`, `Clipboard unavailable. Result: ${result}`), 3000, "info");
        }
    }

    async function triggerDailyCapture(rawText: string): Promise<void> {
        const text = rawText.trim();
        if (!text) return;
        const parsed = parseQuickCaptureMarkdown(text);
        const markdown = parsed ? parsed.markdown : text;
        finishAndClose();
        const res = await appendToTodayDailyNote(markdown, dailyNotebookId || undefined);
        if (res.ok) {
            showMessage(ht(`已记入「${res.notebookName}」今日日记`, `Appended to ${res.notebookName} daily note`), 2500);
        } else {
            showMessage(ht(`记入日记失败：${res.error || "未知错误"}`, `Failed: ${res.error || "Unknown"}`), 3000, "error");
        }
    }

    async function triggerAgentWithQuery(prompt: string): Promise<void> {
        const text = prompt.trim();
        finishAndClose();
        const ok = await openSiYuanAgentWithPrompt(text);
        if (!ok) {
            showMessage(ht("未找到右侧 Agent 面板，请确认已在思源设置中启用 AI / Agent 功能", "Agent panel not found. Enable AI / Agent in SiYuan settings."), 3000, "info");
        }
    }

    function getOptionContext(): OmniOptionContext {
        return {
            app,
            floating,
            shortcuts,
            urlOpenMode,
            searchEngine,
            canUseInAppWebview,
            dailyShortcutLabel,
            agentShortcutLabel,
            finishAndClose,
            runCommandById,
            runShortcut,
            copyCalcResult,
            triggerDailyCapture,
            triggerAgentWithQuery
        };
    }

    function scheduleDocSearch(q: string): void {
        if (searchDebounce) clearTimeout(searchDebounce);
        keyboardNavActive = false;
        const trimmed = q.trim();
        if (!trimmed) {
            docSearchResults = [];
            searchLoading = false;
            activeResultIndex = floating ? 0 : -1;
            return;
        }
        if (detectPunctuationIntent(trimmed) || evaluateQuickMath(trimmed)) {
            docSearchResults = [];
            searchLoading = false;
            activeResultIndex = 0;
            return;
        }
        searchLoading = true;
        const seq = ++searchSeq;
        searchDebounce = setTimeout(async () => {
            try {
                const res = await searchWorkspaceDocuments(trimmed, 8);
                if (seq === searchSeq) {
                    docSearchResults = res;
                    activeResultIndex = buildSearchOptions(trimmed, res, getOptionContext()).defaultIndex;
                }
            } finally {
                if (seq === searchSeq) searchLoading = false;
            }
        }, 140);
    }

    $: scheduleDocSearch(searchQuery);

    $: searchState = (() => {
        const q = searchQuery.trim();
        const ctx = {
            app,
            floating,
            shortcuts,
            urlOpenMode,
            searchEngine,
            canUseInAppWebview,
            dailyShortcutLabel,
            agentShortcutLabel,
            finishAndClose,
            runCommandById,
            runShortcut,
            copyCalcResult,
            triggerDailyCapture,
            triggerAgentWithQuery
        };
        if (!q) {
            if (!floating) return { options: [] as SearchOption[], defaultIndex: -1 };
            const zq = buildZeroQueryOptions(recentDocs, ctx);
            return { options: zq, defaultIndex: zq.length > 0 ? 0 : -1 };
        }
        return buildSearchOptions(q, docSearchResults, ctx);
    })();

    $: searchOptions = searchState.options;
    $: isZeroQueryMode = floating && !searchQuery.trim() && searchOptions.length > 0;
    $: showDropdown = (searchFocused || floating) && (Boolean(searchQuery.trim()) || isZeroQueryMode);
    $: activeOption = activeResultIndex >= 0 ? searchOptions[activeResultIndex] : undefined;
    $: primaryEnterLabel = resolvePrimaryEnterLabel(activeOption, searchEngine);
    $: if (showDropdown && activeOption?.preconnectUrl) {
        scheduleHoverPreconnect(activeOption.preconnectUrl);
    }

    function scrollActiveOptionIntoView(): void {
        if (!omniListEl || activeResultIndex < 0) return;
        const el = omniListEl.children[activeResultIndex] as HTMLElement | undefined;
        el?.scrollIntoView({ block: "nearest" });
    }

    function cycleActionZone(delta: 1 | -1): void {
        if (searchOptions.length === 0) return;
        const firstPrimaryIdx = searchOptions.findIndex(
            o => o.kind === "open" || o.kind === "cmd" || o.kind === "calc" || o.kind === "search"
        );
        const dailyIdx = searchOptions.findIndex(o => o.kind === "daily");
        const agentIdx = searchOptions.findIndex(o => o.kind === "agent");
        const stops = [firstPrimaryIdx, dailyIdx, agentIdx].filter(i => i >= 0);
        if (stops.length === 0) return;

        const curKind = activeOption?.kind;
        let curStopPos =
            curKind === "daily" ? stops.indexOf(dailyIdx) : curKind === "agent" ? stops.indexOf(agentIdx) : stops.indexOf(firstPrimaryIdx);
        if (curStopPos === -1) curStopPos = delta > 0 ? -1 : 0;
        activeResultIndex = stops[(curStopPos + delta + stops.length) % stops.length];
        keyboardNavActive = true;
        scrollActiveOptionIntoView();
    }

    function clearSearch(): void {
        searchQuery = "";
        docSearchResults = [];
        activeResultIndex = -1;
        keyboardNavActive = false;
    }

    function handleVoiceDictation(): void {
        dictation.trigger();
    }

    function finishAndClose(): void {
        dictation.stop();
        clearSearch();
        searchFocused = false;
        if (floating) dispatch("close");
    }

    function handleSearchBlur(): void {
        if (floating) return;
        if (blurTimer) clearTimeout(blurTimer);
        blurTimer = setTimeout(() => {
            blurTimer = null;
            searchFocused = false;
        }, 160);
    }

    async function handleSearchKeydown(ev: KeyboardEvent): Promise<void> {
        if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            finishAndClose();
            return;
        }
        if (ev.isComposing) return;
        if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
            ev.preventDefault();
            void triggerAgentWithQuery(searchQuery);
            return;
        }
        if (ev.altKey && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && ev.key === "Enter") {
            if (searchQuery.trim()) {
                ev.preventDefault();
                void triggerDailyCapture(searchQuery);
                return;
            }
        }
        if (ev.key === "ArrowDown" && searchOptions.length > 0) {
            ev.preventDefault();
            keyboardNavActive = true;
            activeResultIndex = activeResultIndex < 0 ? 0 : (activeResultIndex + 1) % searchOptions.length;
            scrollActiveOptionIntoView();
            return;
        }
        if (ev.key === "ArrowUp" && searchOptions.length > 0) {
            ev.preventDefault();
            keyboardNavActive = true;
            activeResultIndex = activeResultIndex <= 0 ? searchOptions.length - 1 : activeResultIndex - 1;
            scrollActiveOptionIntoView();
            return;
        }
        if ((ev.key === "ArrowRight" || ev.key === "ArrowLeft") && searchQuery.trim() && searchOptions.length > 0) {
            const atEnd =
                searchInputEl &&
                searchInputEl.selectionStart === searchQuery.length &&
                searchInputEl.selectionEnd === searchQuery.length;
            if (atEnd && (ev.key === "ArrowRight" || keyboardNavActive)) {
                ev.preventDefault();
                cycleActionZone(ev.key === "ArrowRight" ? 1 : -1);
                return;
            }
            keyboardNavActive = false;
            return;
        }
        if (ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey && ev.key === "Enter") {
            if (activeOption?.glance) {
                ev.preventDefault();
                activeOption.glance();
                return;
            }
        }
        if (ev.key === "Enter") {
            ev.preventDefault();
            const q = searchQuery.trim();
            if (!q) {
                if (activeResultIndex >= 0 && searchOptions[activeResultIndex]) {
                    searchOptions[activeResultIndex].action();
                }
                return;
            }

            if (searchLoading) {
                const ctx = getOptionContext();
                const instant = buildSearchOptions(q, docSearchResults, ctx);
                if (
                    instant.options[0]?.kind === "cmd" ||
                    instant.options[0]?.kind === "calc" ||
                    instant.options[0]?.kind === "daily" ||
                    instant.options[0]?.kind === "agent"
                ) {
                    instant.options[0].action();
                    return;
                }
                if (searchDebounce) {
                    clearTimeout(searchDebounce);
                    searchDebounce = null;
                }
                const seq = ++searchSeq;
                const freshDocs = await searchWorkspaceDocuments(q, 8);
                if (seq !== searchSeq) return;
                docSearchResults = freshDocs;
                searchLoading = false;
                const fresh = buildSearchOptions(q, freshDocs, ctx);
                if (fresh.defaultIndex >= 0) fresh.options[fresh.defaultIndex]?.action();
                return;
            }

            if (activeResultIndex >= 0 && searchOptions[activeResultIndex]) {
                searchOptions[activeResultIndex].action();
            }
        }
    }

    onMount(() => {
        if (autoFocus) requestAnimationFrame(() => searchInputEl?.focus());
        if (floating) {
            void fetchRecentDocuments(5).then((list) => {
                recentDocs = list;
                if (!searchQuery.trim() && activeResultIndex < 0 && (shortcuts.length > 0 || list.length > 0)) {
                    activeResultIndex = 0;
                }
            });
        }
    });

    onDestroy(() => {
        dictation.stop();
        if (searchDebounce) clearTimeout(searchDebounce);
        if (blurTimer) clearTimeout(blurTimer);
    });
</script>

<div class="omni-wrap" class:floating>
    <div class="omni-pill" class:focused={searchFocused || floating}>
        <span class="omni-icon" aria-hidden="true">⌕</span>
        <input
            bind:this={searchInputEl}
            type="search"
            class="omni-input index-home-omni-input"
            autocomplete="off"
            placeholder={ht("搜索文档，Daily note速记，或问问agent", "Search docs, Daily Note capture, or ask Agent")}
            bind:value={searchQuery}
            on:focus={() => { searchFocused = true; }}
            on:blur={handleSearchBlur}
            on:keydown={handleSearchKeydown}
        />
        <button
            type="button"
            class="omni-mic-btn"
            class:listening={voiceListening}
            on:mousedown|preventDefault={() => {
                searchFocused = true;
                searchInputEl?.focus();
            }}
            on:click|stopPropagation={handleVoiceDictation}
            title={voiceListening ? ht("点击停止听写", "Stop dictation") : dictationTooltip}
            aria-label={dictationTooltip}
        >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="5.75" y="1.75" width="4.5" height="7.5" rx="2.25" />
                <path d="M 3.25 7.5 A 4.75 4.75 0 0 0 12.75 7.5" />
                <path d="M 8 12.25 L 8 14.5" />
                <path d="M 5.75 14.5 L 10.25 14.5" />
            </svg>
        </button>
        {#if searchQuery.trim()}
            <div class="omni-quick-exits">
                <button
                    type="button"
                    class="omni-exit-icon"
                    on:mousedown|preventDefault={() => void triggerDailyCapture(searchQuery)}
                    title={ht(`记入今日日记 (${dailyShortcutLabel})`, `Log to Daily Note (${dailyShortcutLabel})`)}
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
                    on:mousedown|preventDefault={clearSearch}
                    aria-label={ht("清空搜索", "Clear search")}
                >
                    ×
                </button>
            </div>
        {:else if !floating}
            <kbd class="omni-kbd omni-idle-kbd">{omniHotkeyLabel}</kbd>
        {/if}
    </div>

    {#if showDropdown}
        <div class="omni-dropdown" role="listbox">
            <div class="omni-list" bind:this={omniListEl}>
                {#if searchLoading && searchOptions.length === 0}
                    <div class="omni-empty">{ht("正在检索工作区…", "Searching workspace…")}</div>
                {:else if searchOptions.length === 0}
                    <div class="omni-empty">{ht("未找到匹配文档", "No matches")}</div>
                {:else}
                    {#each searchOptions as opt, idx (opt.key)}
                        <!-- svelte-ignore a11y-interactive-supports-focus -->
                        <div
                            role="option"
                            aria-selected={idx === activeResultIndex}
                            class="omni-item"
                            class:active={idx === activeResultIndex}
                            class:calc={opt.kind === "calc"}
                            on:mouseenter={() => {
                                if (opt.preconnectUrl) scheduleHoverPreconnect(opt.preconnectUrl);
                            }}
                            on:mouseleave={cancelHoverPreconnect}
                            on:mousedown|preventDefault={(ev) => {
                                if (ev.altKey && opt.glance) {
                                    opt.glance();
                                } else {
                                    opt.action();
                                }
                            }}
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
                        </div>
                    {/each}
                {/if}
            </div>

            <div class="omni-action-bar">
                {#if activeOption}
                    <button
                        type="button"
                        class="omni-bar-btn"
                        on:mousedown|preventDefault={activeOption.action}
                    >
                        <kbd class="omni-kbd">↵</kbd>
                        <span>{primaryEnterLabel}</span>
                    </button>
                    {#if activeOption.glance}
                        <button
                            type="button"
                            class="omni-bar-btn"
                            on:mousedown|preventDefault={activeOption.glance}
                        >
                            <kbd class="omni-kbd">{glanceShortcutLabel}</kbd>
                            <span>{ht("预览", "Glance")}</span>
                        </button>
                    {/if}
                {:else}
                    <span class="omni-bar-hint">
                        <kbd class="omni-kbd">↑↓</kbd>
                        <span>{ht("选择", "Select")}</span>
                    </span>
                {/if}
                {#if isZeroQueryMode}
                    <span class="omni-bar-hint">
                        <kbd class="omni-kbd">↑↓</kbd>
                        <span>{ht("切换", "Navigate")}</span>
                    </span>
                    <button
                        type="button"
                        class="omni-bar-btn"
                        on:mousedown|preventDefault={finishAndClose}
                    >
                        <kbd class="omni-kbd">Esc</kbd>
                        <span>{ht("关闭", "Close")}</span>
                    </button>
                {:else}
                    <button
                        type="button"
                        class="omni-bar-btn"
                        class:active={activeOption?.kind === "daily"}
                        on:mousedown|preventDefault={() => void triggerDailyCapture(searchQuery)}
                    >
                        <kbd class="omni-kbd">{dailyShortcutLabel}</kbd>
                        <span>{ht("记日记", "Daily")}</span>
                    </button>
                    <button
                        type="button"
                        class="omni-bar-btn"
                        class:active={activeOption?.kind === "agent"}
                        on:mousedown|preventDefault={() => void triggerAgentWithQuery(searchQuery)}
                    >
                        <kbd class="omni-kbd">{agentShortcutLabel}</kbd>
                        <span>Agent</span>
                    </button>
                {/if}
            </div>
        </div>
    {/if}
</div>

<style>
    .omni-wrap {
        position: relative;
        width: min(580px, 100%);
        z-index: 4;
        font-family: var(--b3-font-family);
    }

    .omni-wrap.floating {
        width: min(620px, calc(100vw - 32px));
    }

    .omni-pill {
        position: relative;
        display: flex;
        align-items: center;
        gap: 10px;
        height: 45px;
        padding: 0 16px;
        border-radius: 12px;
        background: var(--home-search-bg);
        border: 1px solid var(--home-glass-border);
        backdrop-filter: blur(14px) saturate(1.7) contrast(1.03);
        -webkit-backdrop-filter: blur(14px) saturate(1.7) contrast(1.03);
        box-shadow: var(--home-glass-specular), var(--home-glass-shadow);
        transition: background 0.18s ease, border-color 0.18s ease, box-shadow 0.2s ease;
    }

    .omni-wrap.floating .omni-pill {
        height: 49px;
        background: var(--home-search-focus-bg);
        box-shadow: var(--home-glass-specular), 0 18px 46px rgba(11, 20, 38, 0.20), 0 4px 14px rgba(11, 20, 38, 0.08);
    }

    .omni-wrap.floating .omni-dropdown {
        box-shadow: var(--home-glass-specular), 0 22px 54px rgba(11, 20, 38, 0.22), 0 6px 18px rgba(11, 20, 38, 0.08);
    }

    .omni-pill:hover {
        border-color: var(--home-glass-border-strong);
        background: var(--home-search-focus-bg);
    }

    .omni-pill.focused {
        background: var(--home-search-focus-bg);
        border-color: var(--index-accent-primary);
        box-shadow: var(--home-glass-specular), 0 10px 30px rgba(40, 81, 127, 0.14), 0 0 0 2px var(--index-accent-glow);
    }

    .omni-idle-kbd {
        flex-shrink: 0;
        opacity: 0.72;
        font-size: 10px;
    }

    .omni-mic-btn {
        width: 26px;
        height: 26px;
        padding: 0;
        border: 1px solid transparent;
        border-radius: 7px;
        background: transparent;
        color: var(--home-text-sub);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        cursor: pointer;
        opacity: 0.78;
        transition: color 0.14s ease, background 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
    }

    .omni-mic-btn svg {
        width: 14px;
        height: 14px;
    }

    .omni-mic-btn:hover {
        opacity: 1;
        color: var(--index-accent-primary);
        background: var(--home-glass-soft);
        border-color: var(--home-glass-border);
    }

    .omni-mic-btn.listening {
        opacity: 1;
        color: #E04A5A;
        background: rgba(224, 74, 90, 0.12);
        border-color: rgba(224, 74, 90, 0.42);
        animation: omni-mic-pulse 1.3s ease-in-out infinite;
    }

    @keyframes omni-mic-pulse {
        0%, 100% {
            box-shadow: 0 0 0 0 rgba(224, 74, 90, 0.28);
        }
        50% {
            box-shadow: 0 0 0 5px rgba(224, 74, 90, 0);
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .omni-mic-btn.listening {
            animation: none;
        }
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
        color: var(--index-text-main);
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
        width: 26px;
        height: 26px;
        border-radius: 4px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 12px;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease, transform 0.12s ease;
    }

    .omni-exit-icon.accent {
        color: var(--index-accent-primary);
        background: var(--home-droplet-bg);
    }

    .omni-exit-icon:hover {
        border-color: var(--index-accent-primary);
        color: var(--index-accent-primary);
        background: var(--home-glass-strong);
        transform: translateY(-1px);
    }

    .omni-clear {
        width: 24px;
        height: 24px;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 15px;
        line-height: 1;
        cursor: pointer;
    }

    .omni-clear:hover {
        color: var(--index-text-main);
        background: var(--home-glass-soft);
    }

    .omni-dropdown {
        position: absolute;
        top: calc(100% + 7px);
        left: 0;
        right: 0;
        border-radius: 12px;
        background: var(--home-dropdown-bg);
        border: 1px solid var(--home-glass-border-strong);
        backdrop-filter: blur(22px) saturate(1.5);
        -webkit-backdrop-filter: blur(22px) saturate(1.5);
        box-shadow: var(--home-glass-specular), 0 18px 44px rgba(15, 36, 59, 0.18);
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

    .omni-item {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        box-sizing: border-box;
        padding: 8px 11px;
        border: none;
        border-radius: 8px;
        background: transparent;
        color: var(--index-text-main);
        text-align: left;
        cursor: pointer;
        transition: background 0.12s ease;
    }

    .omni-item:hover {
        background: var(--home-glass-soft);
    }

    .omni-item.active {
        background: var(--index-accent-badge-bg);
    }

    .omni-item.calc .omni-item-title {
        font-size: 16px;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
        color: var(--index-accent-primary);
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

    .omni-item-right {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
    }

    .omni-item-badge {
        flex-shrink: 0;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 10px;
        font-weight: 600;
        padding: 2px 6px;
        border-radius: 3px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
        color: var(--index-accent-badge-text);
    }

    .omni-empty {
        padding: 14px;
        text-align: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }

    .omni-action-bar {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        align-items: center;
        gap: 4px;
        padding: 5px 6px;
        border-top: 1px solid var(--home-glass-divider);
        background: var(--home-glass-soft);
        font-size: 11px;
        color: var(--home-text-sub);
    }

    .omni-bar-hint,
    .omni-bar-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        width: 100%;
        min-width: 0;
        padding: 4px 8px;
        border: 1px solid transparent;
        border-radius: 8px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 11px;
        font-weight: 500;
        white-space: nowrap;
        box-sizing: border-box;
    }

    .omni-bar-btn {
        cursor: pointer;
        transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
    }

    .omni-bar-btn:hover {
        background: var(--home-glass-strong);
        border-color: var(--home-glass-border);
        color: var(--index-text-main);
    }

    .omni-bar-btn.active {
        background: var(--home-chip-active-bg);
        border-color: var(--home-glass-border-strong);
        color: var(--index-accent-primary);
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
        border-color: var(--index-accent-primary);
        background: var(--index-accent-primary);
        color: var(--index-btn-primary-text);
    }
</style>
