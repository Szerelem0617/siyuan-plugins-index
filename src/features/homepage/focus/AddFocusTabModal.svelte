<script lang="ts">
    import { createEventDispatcher, onMount } from "svelte";
    import { isDevInitSysEnabled } from "../../command/registration";
    import { supertagStore } from "../../unified-attributes/store/supertag-store";
    import {
        fetchWorkspaceBookmarks,
        fetchWorkspaceSiYuanTags,
        ROOT_SUPERTAG_NAME,
        type WorkspaceNamedCount
    } from "../home-queries";
    import { ht, onModalEscape, portalToBody } from "../home-ui";
    import {
        BOOKMARKS_TAB,
        DEFAULT_RECENT_TAB,
        SPACES_TAB,
        TAGS_TAB,
        TODAY_TODOS_TAB,
        TODOS_TAB,
        makeSpecificTab,
        type FocusTabItem
    } from "./focus-types";

    export let existingTabIds: Set<string> = new Set();

    const dispatch = createEventDispatcher<{
        close: void;
        add: FocusTabItem;
    }>();

    const devEnabled = isDevInitSysEnabled();
    let pickerMode: "bookmark" | "tag" | "supertag" | "builtin" = "bookmark";
    let pickerFilter = "";
    let pickerLoading = true;
    let bookmarkOptions: WorkspaceNamedCount[] = [];
    let tagPickerOptions: WorkspaceNamedCount[] = [];
    let supertagOptions: Array<{ name: string; desc: string }> = [];

    $: filteredBookmarks = pickerFilter.trim()
        ? bookmarkOptions.filter(b => b.name.toLowerCase().includes(pickerFilter.trim().toLowerCase()))
        : bookmarkOptions;

    $: filteredTags = pickerFilter.trim()
        ? tagPickerOptions.filter(t => t.name.toLowerCase().includes(pickerFilter.trim().toLowerCase()))
        : tagPickerOptions;

    $: filteredSupertags = pickerFilter.trim()
        ? supertagOptions.filter(s =>
            s.name.toLowerCase().includes(pickerFilter.trim().toLowerCase()) ||
            s.desc.toLowerCase().includes(pickerFilter.trim().toLowerCase())
        )
        : supertagOptions;

    function close(): void {
        dispatch("close");
    }

    function pick(item: FocusTabItem): void {
        dispatch("add", item);
    }

    onMount(async () => {
        try {
            const [bms, tags] = await Promise.all([
                fetchWorkspaceBookmarks(),
                fetchWorkspaceSiYuanTags()
            ]);
            bookmarkOptions = bms;
            tagPickerOptions = tags;
            if (devEnabled) {
                await supertagStore.init();
                supertagOptions = supertagStore
                    .getAll()
                    .filter(s => s.enabled && s.name.toLowerCase() !== ROOT_SUPERTAG_NAME)
                    .map(s => ({ name: s.name, desc: s.description || "" }));
            }
        } finally {
            pickerLoading = false;
        }
    });
</script>

<div
    use:portalToBody
    class="indexos-home-modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label="添加展示页签"
    tabindex="-1"
    on:click|self={close}
    on:keydown={(ev) => onModalEscape(ev, close)}
>
    <div class="indexos-home-modal-card compact indexos-glass-panel">
        <div class="indexos-home-modal-header">
            <span class="indexos-home-modal-title">添加展示页签</span>
            <button type="button" class="indexos-home-modal-close" on:click={close} aria-label="关闭">×</button>
        </div>

        <div class="indexos-seg-tabs" class:tri={!devEnabled} class:quad={devEnabled}>
            <button
                type="button"
                class="indexos-seg-tab"
                class:active={pickerMode === "bookmark"}
                on:click={() => { pickerMode = "bookmark"; pickerFilter = ""; }}
            >
                🔖 {ht("书签", "Bookmarks")}
            </button>
            <button
                type="button"
                class="indexos-seg-tab"
                class:active={pickerMode === "tag"}
                on:click={() => { pickerMode = "tag"; pickerFilter = ""; }}
            >
                🏷️ {ht("标签", "Tags")}
            </button>
            {#if devEnabled}
                <button
                    type="button"
                    class="indexos-seg-tab"
                    class:active={pickerMode === "supertag"}
                    on:click={() => { pickerMode = "supertag"; pickerFilter = ""; }}
                >
                    ✦ Supertag
                </button>
            {/if}
            <button
                type="button"
                class="indexos-seg-tab"
                class:active={pickerMode === "builtin"}
                on:click={() => { pickerMode = "builtin"; pickerFilter = ""; }}
            >
                ⚡ {ht("内置", "Built-in")}
            </button>
        </div>

        {#if pickerMode === "bookmark" || pickerMode === "tag" || pickerMode === "supertag"}
            <input
                type="search"
                class="indexos-glass-input"
                autocomplete="off"
                placeholder={pickerMode === "bookmark"
                    ? ht("筛选工作区书签…", "Filter bookmarks…")
                    : pickerMode === "supertag"
                        ? ht("筛选 Supertag…", "Filter supertags…")
                        : ht("筛选工作区标签…", "Filter tags…")}
                bind:value={pickerFilter}
            />
            <div class="picker-list">
                {#if pickerLoading}
                    <div class="picker-empty">{ht("正在读取…", "Loading…")}</div>
                {:else if pickerMode === "supertag"}
                    {#if filteredSupertags.length === 0}
                        <div class="picker-empty">{ht("暂无可用 Supertag", "No supertags found")}</div>
                    {:else}
                        {#each filteredSupertags as st (st.name)}
                            {@const tabId = `supertag:${st.name}`}
                            {@const exists = existingTabIds.has(tabId)}
                            <button
                                type="button"
                                class="picker-option"
                                disabled={exists}
                                on:click={() => pick(makeSpecificTab("supertag", st.name))}
                                title={st.desc || `#${st.name}`}
                            >
                                <span class="opt-label">✦ #{st.name}</span>
                                <span class="opt-meta">{exists ? ht("已添加", "Added") : (st.desc ? st.desc.slice(0, 16) : "Supertag")}</span>
                            </button>
                        {/each}
                    {/if}
                {:else if pickerMode === "bookmark"}
                    {#if !pickerFilter.trim()}
                        {@const allBmExists = existingTabIds.has("bookmarks")}
                        <button
                            type="button"
                            class="picker-option picker-option--featured"
                            disabled={allBmExists}
                            on:click={() => pick({ ...BOOKMARKS_TAB })}
                        >
                            <span class="opt-label">🔖 全部书签（两步浏览）</span>
                            <span class="opt-meta">{allBmExists ? "已添加" : "可点击钻取或拖拽拆分"}</span>
                        </button>
                    {/if}
                    {#if filteredBookmarks.length === 0}
                        <div class="picker-empty">未找到匹配的思源书签</div>
                    {:else}
                        {#each filteredBookmarks as bm (bm.name)}
                            {@const tabId = `bookmark:${bm.name}`}
                            {@const exists = existingTabIds.has(tabId)}
                            <button
                                type="button"
                                class="picker-option"
                                disabled={exists}
                                on:click={() => pick(makeSpecificTab("bookmark", bm.name))}
                            >
                                <span class="opt-label">🔖 {bm.name}</span>
                                <span class="opt-meta">{exists ? "已添加" : `${bm.count} 个块`}</span>
                            </button>
                        {/each}
                    {/if}
                {:else}
                    {#if !pickerFilter.trim()}
                        {@const allTagExists = existingTabIds.has("tags")}
                        <button
                            type="button"
                            class="picker-option picker-option--featured"
                            disabled={allTagExists}
                            on:click={() => pick({ ...TAGS_TAB })}
                        >
                            <span class="opt-label">🏷️ 全部标签（两步浏览）</span>
                            <span class="opt-meta">{allTagExists ? "已添加" : "可点击钻取或拖拽拆分"}</span>
                        </button>
                    {/if}
                    {#if filteredTags.length === 0}
                        <div class="picker-empty">未找到匹配的思源标签</div>
                    {:else}
                        {#each filteredTags as tg (tg.name)}
                            {@const tabId = `tag:${tg.name}`}
                            {@const exists = existingTabIds.has(tabId)}
                            <button
                                type="button"
                                class="picker-option"
                                disabled={exists}
                                on:click={() => pick(makeSpecificTab("tag", tg.name))}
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
                    disabled={existingTabIds.has("recent")}
                    on:click={() => pick({ ...DEFAULT_RECENT_TAB })}
                >
                    <span class="opt-label">⏱ 最近编辑</span>
                    <span class="opt-meta">{existingTabIds.has("recent") ? "已添加" : "按更新时间排序"}</span>
                </button>
                <button
                    type="button"
                    class="picker-option"
                    disabled={existingTabIds.has("today-todos")}
                    on:click={() => pick({ ...TODAY_TODOS_TAB })}
                >
                    <span class="opt-label">📅 今日任务</span>
                    <span class="opt-meta">{existingTabIds.has("today-todos") ? "已添加" : "今日日记与今日新建分开聚合"}</span>
                </button>
                <button
                    type="button"
                    class="picker-option"
                    disabled={existingTabIds.has("todos")}
                    on:click={() => pick({ ...TODOS_TAB })}
                >
                    <span class="opt-label">☑ 未完成待办</span>
                    <span class="opt-meta">{existingTabIds.has("todos") ? "已添加" : "聚合全库未勾选任务"}</span>
                </button>
                <button
                    type="button"
                    class="picker-option"
                    disabled={existingTabIds.has("bookmarks")}
                    on:click={() => pick({ ...BOOKMARKS_TAB })}
                >
                    <span class="opt-label">🔖 全部书签</span>
                    <span class="opt-meta">{existingTabIds.has("bookmarks") ? "已添加" : "两步钻取 · 支持拖拽拆分"}</span>
                </button>
                <button
                    type="button"
                    class="picker-option"
                    disabled={existingTabIds.has("tags")}
                    on:click={() => pick({ ...TAGS_TAB })}
                >
                    <span class="opt-label">🏷️ 全部标签</span>
                    <span class="opt-meta">{existingTabIds.has("tags") ? "已添加" : "两步钻取 · 支持拖拽拆分"}</span>
                </button>
                {#if isDevInitSysEnabled()}
                    <button
                        type="button"
                        class="picker-option"
                        disabled={existingTabIds.has("spaces")}
                        on:click={() => pick({ ...SPACES_TAB })}
                    >
                        <span class="opt-label">◈ 核心空间 (#root)</span>
                        <span class="opt-meta">{existingTabIds.has("spaces") ? "已添加" : "聚合 #root 超级标签"}</span>
                    </button>
                {/if}
            </div>
        {/if}
    </div>
</div>

<style>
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

    .picker-option--featured {
        border-color: var(--home-glass-border-strong);
        background: var(--home-chip-active-bg);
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
