<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount } from "svelte";
    import { isDevInitSysEnabled } from "../../command/registration";
    import { supertagStore } from "../../unified-attributes/store/supertag-store";
    import {
        fetchWorkspaceBookmarks,
        fetchWorkspaceSiYuanTags,
        ROOT_SUPERTAG_NAME,
        type WorkspaceNamedCount
    } from "../home-queries";
    import HomeModalShell from "../HomeModalShell.svelte";
    import { ht } from "../home-ui";
    import {
        BUILTIN_TABS,
        DECK_DEFINITIONS,
        getBuiltinOptionsForDeck,
        getTabIcon,
        makeSpecificTab,
        type DeckId,
        type DeckTabItem
    } from "./deck-types";

    export let deckId: DeckId;
    export let existingTabIds: Set<string> = new Set();

    const dispatch = createEventDispatcher<{
        close: void;
        add: DeckTabItem;
    }>();

    const deckDef = DECK_DEFINITIONS[deckId];
    const supportsDynamic = deckDef.supportsDynamicTabs;
    const devEnabled = isDevInitSysEnabled();
    const builtinOptions = getBuiltinOptionsForDeck(deckId);

    let pickerMode: "bookmark" | "tag" | "supertag" | "builtin" = supportsDynamic ? "bookmark" : "builtin";
    let pickerFilter = "";
    let pickerLoading = supportsDynamic;
    let bookmarkOptions: WorkspaceNamedCount[] = [];
    let tagPickerOptions: WorkspaceNamedCount[] = [];
    let supertagOptions: Array<{ name: string; desc: string }> = [];
    let selectedIndex = 0;

    interface PickEntry {
        item: DeckTabItem;
        disabled: boolean;
    }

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

    $: activeEntries = ((): PickEntry[] => {
        if (!supportsDynamic || pickerMode === "builtin") {
            return builtinOptions.map(o => ({ item: { ...o.tab }, disabled: existingTabIds.has(o.tab.id) }));
        }
        if (pickerMode === "supertag") {
            return filteredSupertags.map(s => {
                const it = makeSpecificTab("supertag", s.name);
                return { item: it, disabled: existingTabIds.has(it.id) };
            });
        }
        if (pickerMode === "bookmark") {
            const list: PickEntry[] = [];
            if (!pickerFilter.trim()) {
                list.push({ item: { ...BUILTIN_TABS.bookmarks.tab }, disabled: existingTabIds.has("bookmarks") });
            }
            for (const bm of filteredBookmarks) {
                const it = makeSpecificTab("bookmark", bm.name);
                list.push({ item: it, disabled: existingTabIds.has(it.id) });
            }
            return list;
        }
        const list: PickEntry[] = [];
        if (!pickerFilter.trim()) {
            list.push({ item: { ...BUILTIN_TABS.tags.tab }, disabled: existingTabIds.has("tags") });
        }
        for (const tg of filteredTags) {
            const it = makeSpecificTab("tag", tg.name);
            list.push({ item: it, disabled: existingTabIds.has(it.id) });
        }
        return list;
    })();

    $: {
        const firstEnabled = activeEntries.findIndex(e => !e.disabled);
        if (selectedIndex < 0 || selectedIndex >= activeEntries.length || activeEntries[selectedIndex]?.disabled) {
            selectedIndex = firstEnabled;
        }
    }

    function moveSelection(delta: 1 | -1): void {
        const len = activeEntries.length;
        if (len === 0) return;
        for (let step = 1; step <= len; step++) {
            const idx = (selectedIndex + delta * step + len) % len;
            if (!activeEntries[idx].disabled) {
                selectedIndex = idx;
                return;
            }
        }
    }

    function handleKeyDown(ev: KeyboardEvent): void {
        if (ev.isComposing) return;
        if (ev.key === "ArrowDown") {
            ev.preventDefault();
            moveSelection(1);
        } else if (ev.key === "ArrowUp") {
            ev.preventDefault();
            moveSelection(-1);
        } else if (ev.key === "Enter") {
            const entry = activeEntries[selectedIndex];
            if (entry && !entry.disabled) {
                ev.preventDefault();
                pick(entry.item);
            }
        }
    }

    function close(): void {
        dispatch("close");
    }

    function pick(item: DeckTabItem): void {
        dispatch("add", item);
    }

    onMount(async () => {
        window.addEventListener("keydown", handleKeyDown, true);
        if (!supportsDynamic) return;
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

    onDestroy(() => {
        window.removeEventListener("keydown", handleKeyDown, true);
    });
</script>

<HomeModalShell
    title={ht(`添加「${deckDef.name}」页签`, `Add ${deckDef.nameEn} Tab`)}
    compact
    on:close={close}
>
    {#if supportsDynamic}
        <div class="index-seg-tabs" class:tri={!devEnabled} class:quad={devEnabled}>
            <button
                type="button"
                class="index-seg-tab"
                class:active={pickerMode === "bookmark"}
                on:click={() => { pickerMode = "bookmark"; pickerFilter = ""; }}
            >
                🔖 {ht("书签", "Bookmarks")}
            </button>
            <button
                type="button"
                class="index-seg-tab"
                class:active={pickerMode === "tag"}
                on:click={() => { pickerMode = "tag"; pickerFilter = ""; }}
            >
                🏷️ {ht("标签", "Tags")}
            </button>
            {#if devEnabled}
                <button
                    type="button"
                    class="index-seg-tab"
                    class:active={pickerMode === "supertag"}
                    on:click={() => { pickerMode = "supertag"; pickerFilter = ""; }}
                >
                    ✦ Supertag
                </button>
            {/if}
            <button
                type="button"
                class="index-seg-tab"
                class:active={pickerMode === "builtin"}
                on:click={() => { pickerMode = "builtin"; pickerFilter = ""; }}
            >
                ⚡ {ht("内置", "Built-in")}
            </button>
        </div>
    {/if}

    {#if supportsDynamic && (pickerMode === "bookmark" || pickerMode === "tag" || pickerMode === "supertag")}
        <input
            type="search"
            class="index-glass-input"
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
                    {#each filteredSupertags as st, idx (st.name)}
                        {@const tabId = `supertag:${st.name}`}
                        {@const exists = existingTabIds.has(tabId)}
                        <button
                            type="button"
                            class="picker-option"
                            class:is-selected={!exists && selectedIndex === idx}
                            disabled={exists}
                            on:mouseenter={() => { if (!exists) selectedIndex = idx; }}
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
                        class:is-selected={!allBmExists && selectedIndex === 0}
                        disabled={allBmExists}
                        on:mouseenter={() => { if (!allBmExists) selectedIndex = 0; }}
                        on:click={() => pick({ ...BUILTIN_TABS.bookmarks.tab })}
                    >
                        <span class="opt-label">🔖 {ht("全部书签（两步浏览）", "All Bookmarks")}</span>
                        <span class="opt-meta">{allBmExists ? ht("已添加", "Added") : ht("可点击钻取或拖拽拆分", "Drill down or drag to split")}</span>
                    </button>
                {/if}
                {#if filteredBookmarks.length === 0}
                    <div class="picker-empty">{ht("未找到匹配的思源书签", "No matching bookmarks")}</div>
                {:else}
                    {#each filteredBookmarks as bm, i (bm.name)}
                        {@const idx = pickerFilter.trim() ? i : i + 1}
                        {@const tabId = `bookmark:${bm.name}`}
                        {@const exists = existingTabIds.has(tabId)}
                        <button
                            type="button"
                            class="picker-option"
                            class:is-selected={!exists && selectedIndex === idx}
                            disabled={exists}
                            on:mouseenter={() => { if (!exists) selectedIndex = idx; }}
                            on:click={() => pick(makeSpecificTab("bookmark", bm.name))}
                        >
                            <span class="opt-label">🔖 {bm.name}</span>
                            <span class="opt-meta">{exists ? ht("已添加", "Added") : ht(`${bm.count} 个块`, `${bm.count} blocks`)}</span>
                        </button>
                    {/each}
                {/if}
            {:else}
                {#if !pickerFilter.trim()}
                    {@const allTagExists = existingTabIds.has("tags")}
                    <button
                        type="button"
                        class="picker-option picker-option--featured"
                        class:is-selected={!allTagExists && selectedIndex === 0}
                        disabled={allTagExists}
                        on:mouseenter={() => { if (!allTagExists) selectedIndex = 0; }}
                        on:click={() => pick({ ...BUILTIN_TABS.tags.tab })}
                    >
                        <span class="opt-label">🏷️ {ht("全部标签（两步浏览）", "All Tags")}</span>
                        <span class="opt-meta">{allTagExists ? ht("已添加", "Added") : ht("可点击钻取或拖拽拆分", "Drill down or drag to split")}</span>
                    </button>
                {/if}
                {#if filteredTags.length === 0}
                    <div class="picker-empty">{ht("未找到匹配的思源标签", "No matching tags")}</div>
                {:else}
                    {#each filteredTags as tg, i (tg.name)}
                        {@const idx = pickerFilter.trim() ? i : i + 1}
                        {@const tabId = `tag:${tg.name}`}
                        {@const exists = existingTabIds.has(tabId)}
                        <button
                            type="button"
                            class="picker-option"
                            class:is-selected={!exists && selectedIndex === idx}
                            disabled={exists}
                            on:mouseenter={() => { if (!exists) selectedIndex = idx; }}
                            on:click={() => pick(makeSpecificTab("tag", tg.name))}
                        >
                            <span class="opt-label">🏷️ #{tg.name}#</span>
                            <span class="opt-meta">{exists ? ht("已添加", "Added") : ht(`${tg.count} 个块`, `${tg.count} blocks`)}</span>
                        </button>
                    {/each}
                {/if}
            {/if}
        </div>
    {:else}
        <div class="picker-list">
            {#each builtinOptions as opt, idx (opt.tab.id)}
                {@const exists = existingTabIds.has(opt.tab.id)}
                <button
                    type="button"
                    class="picker-option"
                    class:is-selected={!exists && selectedIndex === idx}
                    disabled={exists}
                    on:mouseenter={() => { if (!exists) selectedIndex = idx; }}
                    on:click={() => pick({ ...opt.tab })}
                >
                    <span class="opt-label">{getTabIcon(opt.tab)} {ht(opt.tab.label, opt.nameEn)}</span>
                    <span class="opt-meta">{exists ? ht("已添加", "Added") : ht(opt.desc, opt.descEn)}</span>
                </button>
            {/each}
        </div>
    {/if}
</HomeModalShell>

<style>
    .picker-list {
        max-height: 260px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 5px;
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
        color: var(--index-text-main);
        font-size: 12.5px;
        cursor: pointer;
        text-align: left;
        transition: border-color 0.14s ease, background 0.14s ease;
    }

    .picker-option:hover:not(:disabled),
    .picker-option.is-selected:not(:disabled) {
        border-color: var(--index-accent-primary);
        background: var(--home-glass-hover);
        box-shadow: 0 0 0 1.5px var(--index-accent-glow);
    }

    .picker-option:disabled {
        opacity: 0.48;
        cursor: default;
    }

    .picker-option--featured {
        border-style: dashed;
        border-color: var(--home-glass-border-strong);
    }

    .opt-label {
        font-weight: 600;
        color: var(--home-text-hero);
        white-space: nowrap;
        flex-shrink: 0;
    }

    .opt-meta {
        font-size: 11px;
        color: var(--home-text-sub);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .picker-empty {
        padding: 20px 10px;
        text-align: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }
</style>
