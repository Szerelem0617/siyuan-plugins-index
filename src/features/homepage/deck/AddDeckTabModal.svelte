<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount } from "svelte";
    import HomeModalShell from "../HomeModalShell.svelte";
    import { ht } from "../home-ui";
    import {
        DECK_DEFINITIONS,
        getAllGroupedBuiltinOptions,
        getBuiltinOptionsForDeck,
        getTabIcon,
        getTabSvgSymbol,
        type BuiltinTabMeta,
        type DeckId,
        type DeckTabItem,
        type DeckVisualTone,
        type OtherCardTabStatus
    } from "./deck-types";

    export let tone: DeckVisualTone;
    export let existingTabIds: Set<string> = new Set();
    export let otherCardTabs: Map<string, OtherCardTabStatus> = new Map();

    const dispatch = createEventDispatcher<{
        close: void;
        add: DeckTabItem;
    }>();

    $: isMixed = tone === "mixed";
    $: activeDeckDef = isMixed ? null : DECK_DEFINITIONS[tone];
    $: groupedOptions = isMixed
        ? getAllGroupedBuiltinOptions()
        : [{
            deckId: tone as DeckId,
            groupName: DECK_DEFINITIONS[tone as DeckId].name,
            groupNameEn: DECK_DEFINITIONS[tone as DeckId].nameEn,
            items: getBuiltinOptionsForDeck(tone as DeckId)
        }];

    $: flatItems = groupedOptions.flatMap(g => g.items);

    function isDisabled(tabId: string): boolean {
        if (existingTabIds.has(tabId)) return true;
        const other = otherCardTabs.get(tabId);
        return Boolean(other && !other.canMove);
    }

    let selectedIndex = 0;

    $: {
        const firstEnabled = flatItems.findIndex(m => !isDisabled(m.tab.id));
        if (selectedIndex < 0 || selectedIndex >= flatItems.length || isDisabled(flatItems[selectedIndex]?.tab.id)) {
            selectedIndex = firstEnabled;
        }
    }

    function moveSelection(delta: 1 | -1): void {
        const len = flatItems.length;
        if (len === 0) return;
        for (let step = 1; step <= len; step++) {
            const idx = (selectedIndex + delta * step + len) % len;
            if (!isDisabled(flatItems[idx].tab.id)) {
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
            const meta = flatItems[selectedIndex];
            if (meta && !isDisabled(meta.tab.id)) {
                ev.preventDefault();
                pick(meta);
            }
        }
    }

    function close(): void {
        dispatch("close");
    }

    function pick(meta: BuiltinTabMeta): void {
        dispatch("add", { ...meta.tab });
    }

    function getFlatIndex(tabId: string): number {
        return flatItems.findIndex(m => m.tab.id === tabId);
    }

    onMount(() => {
        window.addEventListener("keydown", handleKeyDown, true);
    });

    onDestroy(() => {
        window.removeEventListener("keydown", handleKeyDown, true);
    });
</script>

<HomeModalShell
    title={isMixed
        ? ht("添加自由组合页签", "Add Mixed Deck Tab")
        : ht(`添加「${activeDeckDef?.name}」页签`, `Add ${activeDeckDef?.nameEn} Tab`)}
    compact
    on:close={close}
>
    <div class="picker-list">
        {#each groupedOptions as group (group.deckId)}
            {#if isMixed}
                <div class="group-heading" data-tone={group.deckId}>
                    <span class="group-dot" aria-hidden="true"></span>
                    <span>{ht(group.groupName, group.groupNameEn)}</span>
                </div>
            {/if}
            {#each group.items as opt (opt.tab.id)}
                {@const inSelf = existingTabIds.has(opt.tab.id)}
                {@const other = otherCardTabs.get(opt.tab.id)}
                {@const disabled = inSelf || Boolean(other && !other.canMove)}
                {@const flatIdx = getFlatIndex(opt.tab.id)}
                {@const srcDef = other ? DECK_DEFINITIONS[other.sourceDeckId] : null}
                <button
                    type="button"
                    class="picker-option"
                    class:is-selected={!disabled && selectedIndex === flatIdx}
                    class:is-move={Boolean(!inSelf && other?.canMove)}
                    {disabled}
                    on:mouseenter={() => { if (!disabled && flatIdx >= 0) selectedIndex = flatIdx; }}
                    on:click={() => pick(opt)}
                >
                    <span class="opt-label">
                        {getTabIcon(opt.tab)}
                        {#if getTabSvgSymbol(opt.tab)}
                            <svg class="ix-tab-svg-ico" aria-hidden="true"><use xlink:href={getTabSvgSymbol(opt.tab)}></use></svg>
                        {/if}
                        {ht(opt.tab.label, opt.nameEn)}
                    </span>
                    {#if inSelf}
                        <span class="opt-meta">{ht("已在本卡", "In this card")}</span>
                    {:else if other?.canMove}
                        <span class="opt-move-pill">
                            {ht(`移自「${srcDef?.name}」→`, `Move from ${srcDef?.nameEn} →`)}
                        </span>
                    {:else if other}
                        <span class="opt-meta">{ht(`已在「${srcDef?.name}」（单卡锁定）`, `In ${srcDef?.nameEn} (locked)`)}</span>
                    {:else}
                        <span class="opt-meta">{ht(opt.desc, opt.descEn)}</span>
                    {/if}
                </button>
            {/each}
        {/each}
    </div>
</HomeModalShell>

<style>
    .picker-list {
        max-height: 310px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 5px;
    }

    .group-heading {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-top: 6px;
        padding: 2px 4px;
        font-size: 11px;
        font-weight: 700;
        color: var(--home-text-sub);
    }

    .group-heading:first-child {
        margin-top: 0;
    }

    .group-dot {
        width: 7px;
        height: 7px;
        border-radius: 999px;
        background: var(--home-deck-dot, var(--index-accent-primary));
    }

    .group-heading[data-tone="quick-jump"] { --home-deck-dot: var(--home-season-ginkgo); }
    .group-heading[data-tone="today-focus"] { --home-deck-dot: var(--home-season-maple); }
    .group-heading[data-tone="visual-board"] { --home-deck-dot: var(--home-season-sakura); }
    .group-heading[data-tone="knowledge-review"] { --home-deck-dot: var(--home-season-lake); }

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
        transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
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

    .opt-move-pill {
        flex-shrink: 0;
        padding: 2px 8px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border-strong);
        background: var(--home-glass-soft);
        color: var(--index-accent-primary);
        font-size: 10.5px;
        font-weight: 700;
        white-space: nowrap;
    }

    .picker-option.is-move:hover .opt-move-pill,
    .picker-option.is-move.is-selected .opt-move-pill {
        border-color: var(--index-accent-primary);
        background: var(--home-chip-active-bg);
    }
</style>
