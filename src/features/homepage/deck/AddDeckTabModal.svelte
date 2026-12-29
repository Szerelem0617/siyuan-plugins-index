<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount } from "svelte";
    import HomeModalShell from "../HomeModalShell.svelte";
    import { ht } from "../home-ui";
    import {
        DECK_DEFINITIONS,
        getAllGroupedBuiltinOptions,
        getBuiltinOptionsForDeck,
        getTabIcon,
        type BuiltinTabMeta,
        type DeckId,
        type DeckTabItem,
        type DeckVisualTone
    } from "./deck-types";

    export let tone: DeckVisualTone;
    export let existingTabIds: Set<string> = new Set();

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

    let selectedIndex = 0;

    $: {
        const firstEnabled = flatItems.findIndex(m => !existingTabIds.has(m.tab.id));
        if (selectedIndex < 0 || selectedIndex >= flatItems.length || existingTabIds.has(flatItems[selectedIndex]?.tab.id)) {
            selectedIndex = firstEnabled;
        }
    }

    function moveSelection(delta: 1 | -1): void {
        const len = flatItems.length;
        if (len === 0) return;
        for (let step = 1; step <= len; step++) {
            const idx = (selectedIndex + delta * step + len) % len;
            if (!existingTabIds.has(flatItems[idx].tab.id)) {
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
            if (meta && !existingTabIds.has(meta.tab.id)) {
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
                {@const exists = existingTabIds.has(opt.tab.id)}
                {@const flatIdx = getFlatIndex(opt.tab.id)}
                <button
                    type="button"
                    class="picker-option"
                    class:is-selected={!exists && selectedIndex === flatIdx}
                    disabled={exists}
                    on:mouseenter={() => { if (!exists && flatIdx >= 0) selectedIndex = flatIdx; }}
                    on:click={() => pick(opt)}
                >
                    <span class="opt-label">{getTabIcon(opt.tab)} {ht(opt.tab.label, opt.nameEn)}</span>
                    <span class="opt-meta">{exists ? ht("已添加", "Added") : ht(opt.desc, opt.descEn)}</span>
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
</style>
