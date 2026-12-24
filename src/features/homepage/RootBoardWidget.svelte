<script lang="ts">
    import { onMount } from "svelte";
    import type { App } from "siyuan";
    import {
        fetchRootDocuments,
        formatSiYuanTimestamp,
        openRootDocument,
        type RootDocItem
    } from "./root-data-source";

    export let app: App;

    type GroupMode = "subtag" | "notebook" | "flat";

    let items: RootDocItem[] = [];
    let loading = true;
    let errorMsg = "";
    let searchQuery = "";
    let selectedTag = "__all__";
    let groupMode: GroupMode = "subtag";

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

    onMount(() => {
        void refresh();
    });

    $: tagOptions = (() => {
        const countMap = new Map<string, number>();
        for (const item of items) {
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

    $: filteredItems = items.filter((item) => {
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

    $: groupedSections = (() => {
        if (groupMode === "flat") {
            return [{ key: "__flat__", label: "全部根空间", items: filteredItems }];
        }
        const groups = new Map<string, { label: string; items: RootDocItem[] }>();
        for (const item of filteredItems) {
            const key = groupMode === "subtag"
                ? item.primaryTag.toLowerCase()
                : item.box;
            const label = groupMode === "subtag"
                ? `#${item.primaryTag}`
                : item.notebookName;
            if (!groups.has(key)) {
                groups.set(key, { label, items: [] });
            }
            groups.get(key)!.items.push(item);
        }
        return Array.from(groups.entries())
            .sort((a, b) => {
                if (groupMode === "subtag") {
                    if (a[0] === "root") return -1;
                    if (b[0] === "root") return 1;
                }
                return b[1].items.length - a[1].items.length || a[1].label.localeCompare(b[1].label);
            })
            .map(([key, val]) => ({ key, label: val.label, items: val.items }));
    })();

    function handleOpenDoc(item: RootDocItem) {
        openRootDocument(app, item.id);
    }

    function handleSearchKeydown(ev: KeyboardEvent) {
        if (ev.key === "Enter" && filteredItems.length > 0) {
            ev.preventDefault();
            handleOpenDoc(filteredItems[0]);
        }
    }
</script>

<div class="indexos-board">
    <header class="board-header">
        <div class="brand-row">
            <span class="brand-mark">INDEXOS</span>
            <span class="board-title">Root 根空间聚合</span>
            <span class="count-pill">{items.length}</span>
        </div>

        <div class="header-actions">
            <input
                type="search"
                class="search-input"
                placeholder="筛选名称 / 路径 / Subtag（回车打开）…"
                bind:value={searchQuery}
                on:keydown={handleSearchKeydown}
            />
            <button
                type="button"
                class="action-btn"
                on:click={() => void refresh()}
                disabled={loading}
                title="刷新 #root 空间列表"
            >
                {loading ? "…" : "↻ 刷新"}
            </button>
        </div>
    </header>

    <div class="toolbar-strip">
        <div class="filter-chips">
            <button
                type="button"
                class="filter-chip"
                class:active={selectedTag === "__all__"}
                on:click={() => { selectedTag = "__all__"; }}
            >
                全部 <span class="chip-count">{items.length}</span>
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
                on:click={() => { groupMode = "subtag"; }}
            >
                按标签
            </button>
            <button
                type="button"
                class="seg-btn"
                class:active={groupMode === "notebook"}
                on:click={() => { groupMode = "notebook"; }}
            >
                按笔记本
            </button>
            <button
                type="button"
                class="seg-btn"
                class:active={groupMode === "flat"}
                on:click={() => { groupMode = "flat"; }}
            >
                平铺
            </button>
        </div>
    </div>

    <div class="board-body">
        {#if errorMsg}
            <div class="state-banner error">{errorMsg}</div>
        {:else if loading && items.length === 0}
            <div class="empty-state">
                <div class="empty-title">正在扫描 #root 根空间…</div>
            </div>
        {:else if filteredItems.length === 0}
            <div class="empty-state">
                {#if items.length === 0}
                    <div class="empty-badge">#root</div>
                    <div class="empty-title">暂无带有 #root 标签的文档</div>
                    <p class="empty-desc">
                        在任意文档标题打上 <code>#root</code>（或 <code>#root.教研</code>、<code>#root.项目</code>），这里会自动聚合展示并支持一键跳转。
                    </p>
                    <button type="button" class="action-btn primary" on:click={() => void refresh()}>
                        重新扫描
                    </button>
                {:else}
                    <div class="empty-title">没有匹配当前筛选条件的根空间</div>
                    <button
                        type="button"
                        class="action-btn"
                        on:click={() => { searchQuery = ""; selectedTag = "__all__"; }}
                    >
                        清空筛选
                    </button>
                {/if}
            </div>
        {:else}
            {#each groupedSections as section (section.key)}
                <section class="group-section">
                    {#if groupMode !== "flat"}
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
                                on:click={() => handleOpenDoc(item)}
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
                                </div>

                                <div class="card-tags">
                                    {#each item.rootTags as tag}
                                        <span class="tag-pill" class:is-subtag={tag.toLowerCase() !== "root"}>
                                            #{tag}
                                        </span>
                                    {/each}
                                    {#if item.status}
                                        <span class="meta-pill">{item.status}</span>
                                    {/if}
                                    {#if item.domain}
                                        <span class="meta-pill">{item.domain}</span>
                                    {/if}
                                </div>

                                {#if item.desc}
                                    <div class="card-desc">{item.desc}</div>
                                {/if}

                                <div class="card-footer">
                                    <span class="card-path" title={`${item.notebookName}${item.hpath}`}>
                                        {item.notebookName}{item.hpath}
                                    </span>
                                    {#if item.updated}
                                        <span class="card-time">{formatSiYuanTimestamp(item.updated)}</span>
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
    .indexos-board {
        display: flex;
        flex-direction: column;
        width: 100%;
        border-radius: 10px;
        border: 1px solid var(--indexos-border-light);
        background: var(--indexos-bg-base);
        color: var(--indexos-text-main);
        overflow: hidden;
        font-family: var(--b3-font-family);
        user-select: none;
    }

    .board-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        padding: 12px 16px;
        background: var(--indexos-bg-container);
        border-bottom: 1px solid var(--indexos-border-subtle);
    }

    .brand-row {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
    }

    .brand-mark {
        display: inline-flex;
        align-items: center;
        padding: 2px 6px;
        border-radius: 4px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        font-weight: 700;
        letter-spacing: 0.06em;
        background: var(--indexos-accent-primary);
        color: var(--indexos-btn-primary-text);
    }

    .board-title {
        font-size: 14px;
        font-weight: 700;
        color: var(--indexos-text-main);
    }

    .count-pill {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 600;
        padding: 1px 7px;
        border-radius: 999px;
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-badge-text);
    }

    .header-actions {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .search-input {
        width: 220px;
        max-width: 45vw;
        height: 28px;
        padding: 0 9px;
        border-radius: 6px;
        border: 1px solid var(--indexos-border-light);
        background: var(--indexos-bg-surface);
        color: var(--indexos-text-main);
        font-size: 12px;
        outline: none;
        user-select: text;
        transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }

    .search-input:focus {
        border-color: var(--indexos-accent-primary);
        box-shadow: 0 0 0 2px var(--indexos-accent-glow);
    }

    .action-btn {
        height: 28px;
        padding: 0 10px;
        border-radius: 6px;
        border: 1px solid var(--indexos-border-light);
        background: var(--indexos-bg-card);
        color: var(--indexos-text-main);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.15s ease, border-color 0.15s ease;
    }

    .action-btn:hover:not(:disabled) {
        background: var(--indexos-bg-card-hover);
        border-color: var(--indexos-accent-primary);
    }

    .action-btn:disabled {
        opacity: 0.6;
        cursor: default;
    }

    .action-btn.primary {
        background: var(--indexos-accent-primary);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-btn-primary-text);
    }

    .action-btn.primary:hover:not(:disabled) {
        background: var(--indexos-accent-hover);
        border-color: var(--indexos-accent-hover);
    }

    .toolbar-strip {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        padding: 8px 16px;
        background: var(--indexos-bg-surface);
        border-bottom: 1px solid var(--indexos-border-divider);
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
        padding: 0 9px;
        border-radius: 999px;
        border: 1px solid var(--indexos-border-subtle);
        background: var(--indexos-bg-card);
        color: var(--indexos-text-muted);
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.15s ease;
    }

    .filter-chip:hover {
        color: var(--indexos-text-main);
        border-color: var(--indexos-border-light);
    }

    .filter-chip.active {
        background: var(--indexos-accent-badge-bg);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-badge-text);
        font-weight: 600;
    }

    .chip-count {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        opacity: 0.8;
    }

    .group-switcher {
        display: inline-flex;
        padding: 2px;
        border-radius: 6px;
        background: var(--indexos-bg-base);
        border: 1px solid var(--indexos-border-subtle);
    }

    .seg-btn {
        height: 20px;
        padding: 0 8px;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: var(--indexos-text-muted);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
    }

    .seg-btn.active {
        background: var(--indexos-bg-card);
        color: var(--indexos-text-main);
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
    }

    .board-body {
        padding: 14px 16px 16px;
        display: flex;
        flex-direction: column;
        gap: 16px;
    }

    .group-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .section-header {
        display: flex;
        align-items: center;
        gap: 6px;
    }

    .section-title {
        font-size: 12px;
        font-weight: 700;
        color: var(--indexos-text-main);
    }

    .section-count {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        padding: 1px 6px;
        border-radius: 999px;
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-badge-text);
    }

    .card-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
        gap: 10px;
    }

    .root-card {
        display: flex;
        flex-direction: column;
        gap: 8px;
        text-align: left;
        padding: 12px 14px;
        border-radius: 8px;
        border: 1px solid var(--indexos-border-subtle);
        background: var(--indexos-bg-card);
        color: var(--indexos-text-main);
        cursor: pointer;
        transition: border-color 0.15s ease, background 0.15s ease, transform 0.12s ease;
    }

    .root-card:hover {
        background: var(--indexos-bg-card-hover);
        border-color: var(--indexos-accent-primary);
        transform: translateY(-1px);
    }

    .card-top {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 8px;
    }

    .card-title-wrap {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
    }

    .card-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 20px;
        height: 20px;
        flex-shrink: 0;
        font-size: 15px;
        color: var(--indexos-accent-primary);
    }

    .card-icon img {
        width: 16px;
        height: 16px;
        object-fit: contain;
    }

    .card-title {
        font-size: 13px;
        font-weight: 700;
        line-height: 1.35;
        color: var(--indexos-text-main);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .card-tags {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 5px;
    }

    .tag-pill {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 600;
        padding: 1px 6px;
        border-radius: 4px;
        background: var(--indexos-bg-surface);
        border: 1px solid var(--indexos-border-light);
        color: var(--indexos-text-main);
    }

    .tag-pill.is-subtag {
        background: var(--indexos-accent-badge-bg);
        border-color: var(--indexos-border-light);
        color: var(--indexos-accent-badge-text);
    }

    .meta-pill {
        font-size: 11px;
        padding: 1px 6px;
        border-radius: 4px;
        background: var(--indexos-bg-surface);
        border: 1px solid var(--indexos-border-divider);
        color: var(--indexos-text-muted);
    }

    .card-desc {
        font-size: 12px;
        line-height: 1.45;
        color: var(--indexos-text-muted);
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
        border-top: 1px solid var(--indexos-border-divider);
        font-size: 11px;
        color: var(--indexos-text-muted);
    }

    .card-path {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        min-width: 0;
    }

    .card-time {
        flex-shrink: 0;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
    }

    .empty-state {
        text-align: center;
        padding: 24px 16px;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
    }

    .empty-badge {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 12px;
        font-weight: 700;
        padding: 3px 10px;
        border-radius: 6px;
        background: var(--indexos-accent-badge-bg);
        border: 1px solid var(--indexos-border-light);
        color: var(--indexos-accent-badge-text);
    }

    .empty-title {
        font-size: 14px;
        font-weight: 700;
        color: var(--indexos-text-main);
    }

    .empty-desc {
        margin: 0;
        max-width: 420px;
        font-size: 12px;
        line-height: 1.55;
        color: var(--indexos-text-muted);
    }

    .empty-desc code {
        padding: 1px 5px;
        border-radius: 3px;
        background: var(--indexos-bg-surface);
        color: var(--indexos-text-main);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }

    .state-banner.error {
        padding: 10px 14px;
        border-radius: 6px;
        background: var(--indexos-bg-surface);
        border: 1px solid var(--indexos-status-error);
        color: var(--indexos-status-error);
        font-size: 12px;
    }
</style>
