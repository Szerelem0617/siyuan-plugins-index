<script lang="ts">
    import { onMount } from "svelte";
    import type { App } from "siyuan";
    import {
        fetchRootDocuments,
        formatRelativeSiYuanTime,
        openRootDocument,
        type RootDocItem
    } from "./root-data-source";

    type GroupMode = "subtag" | "notebook" | "flat";

    interface RootBoardPersistedConfig {
        title?: string;
        lockedTag?: string;
        groupMode?: GroupMode;
        compact?: boolean;
    }

    export let app: App;
    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;

    let items: RootDocItem[] = [];
    let loading = true;
    let errorMsg = "";
    let searchQuery = "";
    let selectedTag = "__all__";

    // 块级持久化配置（支持同一主页放置多份独立配置的 Bento 看板）
    let customTitle = "";
    let lockedTag = "";
    let groupMode: GroupMode = "subtag";
    let compact = false;
    let configOpen = false;

    function parseConfig(raw: string): void {
        try {
            const parsed = JSON.parse(raw || "{}") as RootBoardPersistedConfig;
            if (parsed && typeof parsed === "object") {
                customTitle = typeof parsed.title === "string" ? parsed.title : "";
                lockedTag = typeof parsed.lockedTag === "string" ? parsed.lockedTag.toLowerCase().trim() : "";
                if (parsed.groupMode === "subtag" || parsed.groupMode === "notebook" || parsed.groupMode === "flat") {
                    groupMode = parsed.groupMode;
                }
                compact = Boolean(parsed.compact);
            }
        } catch {
            // keep defaults
        }
    }

    function persistConfig(): void {
        const payload: RootBoardPersistedConfig = {
            ...(customTitle.trim() ? { title: customTitle.trim() } : {}),
            ...(lockedTag ? { lockedTag } : {}),
            ...(groupMode !== "subtag" ? { groupMode } : {}),
            ...(compact ? { compact: true } : {})
        };
        setContent?.(JSON.stringify(payload));
    }

    export async function refresh() {
        loading = true;
        errorMsg = "";
        try {
            items = await fetchRootDocuments();
        } catch (err: any) {
            errorMsg = err?.message || "加载 #root 文档失败";
        } finally {
            loading = false;
        }
    }

    parseConfig(content);

    onMount(() => {
        void refresh();
    });

    $: allTagNames = (() => {
        const set = new Set<string>();
        for (const item of items) {
            for (const tag of item.rootTags) {
                set.add(tag.toLowerCase());
            }
        }
        return Array.from(set).sort((a, b) => (a === "root" ? -1 : b === "root" ? 1 : a.localeCompare(b)));
    })();

    $: scopedItems = lockedTag
        ? items.filter(item => item.rootTags.some(t => t.toLowerCase() === lockedTag))
        : items;

    $: tagOptions = (() => {
        const countMap = new Map<string, number>();
        for (const item of scopedItems) {
            const key = item.primaryTag.toLowerCase();
            countMap.set(key, (countMap.get(key) || 0) + 1);
        }
        return Array.from(countMap.entries())
            .sort((a, b) => {
                if (a[0] === "root") return -1;
                if (b[0] === "root") return 1;
                return b[1] - a[1] || a[0].localeCompare(b[0]);
            })
            .map(([tag, count]) => ({ tag, count }));
    })();

    $: if (selectedTag !== "__all__" && !tagOptions.some(t => t.tag === selectedTag)) {
        selectedTag = "__all__";
    }

    $: filteredItems = scopedItems.filter((item) => {
        if (selectedTag !== "__all__" && item.primaryTag.toLowerCase() !== selectedTag) {
            return false;
        }
        const q = searchQuery.trim().toLowerCase();
        if (!q) return true;
        return (
            item.title.toLowerCase().includes(q) ||
            item.hpath.toLowerCase().includes(q) ||
            item.notebookName.toLowerCase().includes(q) ||
            item.primaryTag.toLowerCase().includes(q) ||
            item.domain.toLowerCase().includes(q) ||
            item.desc.toLowerCase().includes(q)
        );
    });

    $: effectiveGroupMode = lockedTag && groupMode === "subtag" ? "flat" : groupMode;

    $: groupedSections = (() => {
        if (effectiveGroupMode === "flat") {
            return [{ key: "__flat__", label: "全部根空间", items: filteredItems }];
        }
        const groups = new Map<string, { label: string; items: RootDocItem[] }>();
        for (const item of filteredItems) {
            const key = effectiveGroupMode === "subtag"
                ? item.primaryTag.toLowerCase()
                : item.box;
            const label = effectiveGroupMode === "subtag"
                ? `#${item.primaryTag}`
                : item.notebookName;
            if (!groups.has(key)) {
                groups.set(key, { label, items: [] });
            }
            groups.get(key)!.items.push(item);
        }
        return Array.from(groups.entries())
            .sort((a, b) => {
                if (effectiveGroupMode === "subtag") {
                    if (a[0] === "root") return -1;
                    if (b[0] === "root") return 1;
                }
                return b[1].items.length - a[1].items.length || a[1].label.localeCompare(b[1].label);
            })
            .map(([key, val]) => ({ key, label: val.label, items: val.items }));
    })();

    function setGroupMode(next: GroupMode): void {
        groupMode = next;
        persistConfig();
    }

    function statusTone(status: string): string {
        const s = status.trim();
        if (s === "活跃" || /active/i.test(s)) return "active";
        if (s === "规划" || /plan/i.test(s)) return "plan";
        if (s === "归档" || /archive/i.test(s)) return "archive";
        return "neutral";
    }

    function handleSearchKeydown(ev: KeyboardEvent): void {
        if (ev.key === "Enter" && filteredItems.length > 0) {
            ev.preventDefault();
            openRootDocument(app, filteredItems[0].id);
        }
    }
</script>

<div class="root-board indexos-glass-panel" class:is-compact={compact}>
    <header class="board-header">
        <div class="brand-row">
            <span class="brand-glyph" aria-hidden="true">◈</span>
            <span class="board-title">
                {customTitle || (lockedTag ? `#${lockedTag}` : "根空间")}
            </span>
            <span class="count-pill">{scopedItems.length}</span>
        </div>

        <div class="header-actions">
            <input
                type="search"
                class="search-input"
                placeholder="筛选空间（回车打开）…"
                bind:value={searchQuery}
                on:keydown={handleSearchKeydown}
            />
            <button
                type="button"
                class="icon-btn"
                class:active={configOpen}
                on:click={() => { configOpen = !configOpen; }}
                title="看板视图配置（支持多栏独立锁定 Subtag）"
                aria-label="看板视图配置"
            >
                ⚙
            </button>
            <button
                type="button"
                class="icon-btn"
                on:click={() => void refresh()}
                disabled={loading}
                title="刷新 #root 空间列表"
                aria-label="刷新"
            >
                {loading ? "…" : "↻"}
            </button>
        </div>
    </header>

    {#if configOpen}
        <div class="config-drawer">
            <div class="config-field">
                <span class="config-label">看板标题</span>
                <input
                    type="text"
                    class="config-input"
                    placeholder="默认自动"
                    bind:value={customTitle}
                    on:change={persistConfig}
                />
            </div>
            <div class="config-field">
                <span class="config-label">锁定标签</span>
                <select
                    class="config-select"
                    bind:value={lockedTag}
                    on:change={persistConfig}
                >
                    <option value="">全部 #root</option>
                    {#each allTagNames as tag}
                        <option value={tag}>#{tag}</option>
                    {/each}
                </select>
            </div>
            <label class="config-check">
                <input
                    type="checkbox"
                    bind:checked={compact}
                    on:change={persistConfig}
                />
                <span>紧凑卡片</span>
            </label>
        </div>
    {/if}

    {#if !lockedTag && (tagOptions.length > 1 || scopedItems.length > 0)}
        <div class="toolbar-strip">
            <div class="filter-chips">
                <button
                    type="button"
                    class="filter-chip"
                    class:active={selectedTag === "__all__"}
                    on:click={() => { selectedTag = "__all__"; }}
                >
                    全部 <span class="chip-count">{scopedItems.length}</span>
                </button>
                {#each tagOptions as opt (opt.tag)}
                    <button
                        type="button"
                        class="filter-chip"
                        class:active={selectedTag === opt.tag}
                        on:click={() => { selectedTag = opt.tag; }}
                    >
                        #{opt.tag} <span class="chip-count">{opt.count}</span>
                    </button>
                {/each}
            </div>

            <div class="group-switcher" role="group" aria-label="分组方式">
                <button
                    type="button"
                    class="seg-btn"
                    class:active={groupMode === "subtag"}
                    on:click={() => setGroupMode("subtag")}
                >
                    按标签
                </button>
                <button
                    type="button"
                    class="seg-btn"
                    class:active={groupMode === "notebook"}
                    on:click={() => setGroupMode("notebook")}
                >
                    按笔记本
                </button>
                <button
                    type="button"
                    class="seg-btn"
                    class:active={groupMode === "flat"}
                    on:click={() => setGroupMode("flat")}
                >
                    平铺
                </button>
            </div>
        </div>
    {/if}

    <div class="board-body">
        {#if errorMsg}
            <div class="state-banner error">{errorMsg}</div>
        {:else if loading && items.length === 0}
            <div class="empty-state">
                <div class="empty-title">正在扫描 #root 根空间…</div>
            </div>
        {:else if filteredItems.length === 0}
            <div class="empty-state">
                {#if scopedItems.length === 0}
                    <div class="empty-badge">{lockedTag ? `#${lockedTag}` : "#root"}</div>
                    <div class="empty-title">暂无匹配的根空间文档</div>
                    <p class="empty-desc">
                        在任意文档标题打上 <code>#root</code>（或 <code>#root.教研</code>、<code>#root.项目</code>），这里会自动聚合展示并支持一键跳转。
                    </p>
                {:else}
                    <div class="empty-title">没有匹配当前筛选条件的根空间</div>
                    <button
                        type="button"
                        class="clear-btn"
                        on:click={() => { searchQuery = ""; selectedTag = "__all__"; }}
                    >
                        清空筛选
                    </button>
                {/if}
            </div>
        {:else}
            {#each groupedSections as section (section.key)}
                <section class="group-section">
                    {#if effectiveGroupMode !== "flat"}
                        <div class="section-header">
                            <span class="section-title">{section.label}</span>
                            <span class="section-count">{section.items.length}</span>
                        </div>
                    {/if}
                    <div class="card-grid">
                        {#each section.items as item (item.id)}
                            <button
                                type="button"
                                class="root-card"
                                on:click={() => openRootDocument(app, item.id)}
                                title={`打开 ${item.notebookName}${item.hpath}`}
                            >
                                <div class="card-top">
                                    <div class="card-title-wrap">
                                        <span class="card-icon">
                                            {#if item.iconIsImage}
                                                <img src={`/emojis/${item.iconText}`} alt="" />
                                            {:else if item.iconText}
                                                {item.iconText}
                                            {:else}
                                                ◈
                                            {/if}
                                        </span>
                                        <span class="card-title">{item.title}</span>
                                    </div>
                                    {#if item.status}
                                        <span class={`status-pill tone-${statusTone(item.status)}`}>
                                            <span class="status-dot"></span>
                                            {item.status}
                                        </span>
                                    {/if}
                                </div>

                                {#if !compact}
                                    <div class="card-tags">
                                        {#each item.rootTags as tag}
                                            <span class="tag-pill" class:is-subtag={tag.toLowerCase() !== "root"}>
                                                #{tag}
                                            </span>
                                        {/each}
                                        {#if item.domain}
                                            <span class="meta-pill">{item.domain}</span>
                                        {/if}
                                    </div>

                                    {#if item.desc}
                                        <div class="card-desc">{item.desc}</div>
                                    {/if}
                                {/if}

                                <div class="card-footer">
                                    <span class="card-path" title={`${item.notebookName}${item.hpath}`}>
                                        {item.notebookName}{item.hpath}
                                    </span>
                                    {#if item.updated}
                                        <span class="card-time">{formatRelativeSiYuanTime(item.updated)}</span>
                                    {/if}
                                </div>
                            </button>
                        {/each}
                    </div>
                </section>
            {/each}
        {/if}
    </div>
</div>

<style>
    .root-board {
        display: flex;
        flex-direction: column;
        width: 100%;
        overflow: hidden;
        font-family: var(--b3-font-family);
        user-select: none;
    }

    .board-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        padding: 13px 18px;
        border-bottom: 1px solid var(--home-glass-divider);
    }

    .brand-row {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .brand-glyph {
        font-size: 14px;
        color: var(--indexos-accent-primary);
        line-height: 1;
    }

    .board-title {
        font-size: 14px;
        font-weight: 700;
        letter-spacing: 0.01em;
        color: var(--home-text-hero);
    }

    .count-pill {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 600;
        padding: 1px 8px;
        border-radius: 999px;
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
    }

    .header-actions {
        display: flex;
        align-items: center;
        gap: 6px;
    }

    .search-input {
        width: 185px;
        max-width: 44vw;
        height: 29px;
        padding: 0 11px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--indexos-text-main);
        font-size: 12px;
        outline: none;
        user-select: text;
        transition: border-color 0.16s ease, background 0.16s ease, box-shadow 0.16s ease;
    }

    .search-input:focus {
        background: var(--home-search-focus-bg);
        border-color: var(--indexos-accent-primary);
        box-shadow: 0 0 0 2px var(--indexos-accent-glow);
    }

    .icon-btn {
        width: 29px;
        height: 29px;
        border-radius: 999px;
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

    .icon-btn:hover:not(:disabled),
    .icon-btn.active {
        background: var(--home-glass-strong);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
    }

    .icon-btn:disabled {
        opacity: 0.55;
        cursor: default;
    }

    .config-drawer {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 12px;
        padding: 10px 18px;
        background: var(--home-glass-soft);
        border-bottom: 1px solid var(--home-glass-divider);
        font-size: 12px;
    }

    .config-field {
        display: inline-flex;
        align-items: center;
        gap: 6px;
    }

    .config-label {
        color: var(--home-text-sub);
        font-weight: 600;
        font-size: 11.5px;
    }

    .config-input,
    .config-select {
        height: 26px;
        padding: 0 8px;
        border-radius: 8px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--indexos-text-main);
        font-size: 12px;
        outline: none;
        user-select: text;
    }

    .config-input {
        width: 128px;
    }

    .config-check {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        color: var(--indexos-text-main);
        cursor: pointer;
        font-size: 12px;
    }

    .toolbar-strip {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        padding: 9px 18px;
        border-bottom: 1px solid var(--home-glass-divider);
    }

    .filter-chips {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
    }

    .filter-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 24px;
        padding: 0 10px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.15s ease;
    }

    .filter-chip:hover {
        color: var(--indexos-text-main);
        background: var(--home-glass-strong);
    }

    .filter-chip.active {
        background: var(--home-chip-active-bg);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-badge-text);
        font-weight: 600;
    }

    .chip-count {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        opacity: 0.78;
    }

    .group-switcher {
        display: inline-flex;
        padding: 2px;
        border-radius: 999px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
    }

    .seg-btn {
        height: 21px;
        padding: 0 9px;
        border: none;
        border-radius: 999px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease;
    }

    .seg-btn.active {
        background: var(--home-glass-strong);
        color: var(--indexos-text-main);
        box-shadow: 0 1px 4px rgba(40, 81, 127, 0.10);
    }

    .board-body {
        padding: 16px 18px 18px;
        display: flex;
        flex-direction: column;
        gap: 16px;
    }

    .group-section {
        display: flex;
        flex-direction: column;
        gap: 9px;
    }

    .section-header {
        display: flex;
        align-items: center;
        gap: 7px;
    }

    .section-title {
        font-size: 12px;
        font-weight: 700;
        color: var(--home-text-sub);
        letter-spacing: 0.02em;
    }

    .section-count {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        padding: 1px 6px;
        border-radius: 999px;
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
    }

    .card-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(235px, 1fr));
        gap: 11px;
    }

    @container (max-width: 520px) {
        .card-grid {
            grid-template-columns: 1fr;
        }
    }

    .root-card {
        display: flex;
        flex-direction: column;
        gap: 8px;
        text-align: left;
        padding: 13px 15px;
        border-radius: 15px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular), 0 4px 14px rgba(40, 81, 127, 0.04);
        color: var(--indexos-text-main);
        cursor: pointer;
        transition: border-color 0.18s ease, background 0.18s ease, transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.2s ease;
    }

    .is-compact .root-card {
        padding: 10px 13px;
        gap: 6px;
    }

    .root-card:hover {
        background: var(--home-glass-hover);
        border-color: var(--home-glass-border-hover);
        box-shadow: var(--home-glass-specular), var(--home-glass-shadow-hover);
        transform: translateY(-2px);
    }

    .card-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }

    .card-title-wrap {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
    }

    .card-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 24px;
        border-radius: 999px;
        background: var(--home-droplet-bg);
        border: 1px solid var(--home-glass-border);
        flex-shrink: 0;
        font-size: 13px;
        color: var(--indexos-accent-primary);
    }

    .card-icon img {
        width: 15px;
        height: 15px;
        object-fit: contain;
    }

    .card-title {
        font-size: 13.5px;
        font-weight: 700;
        line-height: 1.3;
        color: var(--home-text-hero);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .status-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
        font-size: 10.5px;
        font-weight: 600;
        padding: 2px 7px;
        border-radius: 999px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
        color: var(--home-text-sub);
    }

    .status-dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: currentColor;
    }

    .status-pill.tone-active {
        color: var(--indexos-status-success);
    }

    .status-pill.tone-plan {
        color: var(--indexos-accent-primary);
    }

    .card-tags {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 5px;
    }

    .tag-pill {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        font-weight: 600;
        padding: 1px 7px;
        border-radius: 999px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
        color: var(--home-text-sub);
    }

    .tag-pill.is-subtag {
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
    }

    .meta-pill {
        font-size: 10.5px;
        padding: 1px 7px;
        border-radius: 999px;
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
    }

    .card-desc {
        font-size: 12px;
        line-height: 1.48;
        color: var(--home-text-sub);
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
    }

    .card-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-top: auto;
        padding-top: 6px;
        border-top: 1px solid var(--home-glass-divider);
        font-size: 11px;
        color: var(--home-text-sub);
    }

    .card-path {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        min-width: 0;
        opacity: 0.85;
    }

    .card-time {
        flex-shrink: 0;
        font-size: 10.5px;
        opacity: 0.85;
    }

    .empty-state {
        text-align: center;
        padding: 26px 16px;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
    }

    .empty-badge {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 12px;
        font-weight: 700;
        padding: 3px 11px;
        border-radius: 999px;
        background: var(--home-chip-active-bg);
        border: 1px solid var(--home-glass-border);
        color: var(--indexos-accent-badge-text);
    }

    .empty-title {
        font-size: 13.5px;
        font-weight: 700;
        color: var(--home-text-hero);
    }

    .empty-desc {
        margin: 0;
        max-width: 420px;
        font-size: 12px;
        line-height: 1.55;
        color: var(--home-text-sub);
    }

    .empty-desc code {
        padding: 1px 5px;
        border-radius: 4px;
        background: var(--home-glass-soft);
        color: var(--indexos-text-main);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }

    .clear-btn {
        height: 28px;
        padding: 0 12px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--indexos-text-main);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
    }

    .state-banner.error {
        padding: 10px 14px;
        border-radius: 12px;
        background: rgba(220, 38, 38, 0.08);
        border: 1px solid rgba(220, 38, 38, 0.35);
        color: var(--indexos-status-error);
        font-size: 12px;
    }
</style>
