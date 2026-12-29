<script context="module" lang="ts">
    import { DECK_DEFINITIONS, DECK_ORDER, type DeckId } from "./deck/deck-types";

    export type WidgetPreviewKind = DeckId | "home-hero";

    export interface WidgetCatalogItem {
        key: WidgetPreviewKind;
        widgetId: string;
        name: string;
        nameEn: string;
        desc: string;
        descEn: string;
        content: string;
    }

    export const DEFAULT_HERO_WIDGET_CONTENT = JSON.stringify({
        shortcuts: [
            {
                id: "sc-default-daily-note",
                kind: "cmd",
                label: "今日笔记",
                target: "index.openDailyNote",
                icon: "📅"
            }
        ]
    });

    export const HOMEPAGE_WIDGET_CATALOG: readonly WidgetCatalogItem[] = [
        ...DECK_ORDER.map((id) => {
            const def = DECK_DEFINITIONS[id];
            return {
                key: id as WidgetPreviewKind,
                widgetId: id,
                name: def.name,
                nameEn: def.nameEn,
                desc: def.desc,
                descEn: def.descEn,
                content: "{}"
            };
        }),
        {
            key: "home-hero",
            widgetId: "home-hero",
            name: "起始页头与搜索",
            nameEn: "Hero & OmniSearch",
            desc: "时钟、天光云影控制器、全能搜索与快捷方式",
            descEn: "Clock, Sky & Cloud controls, OmniSearch, and shortcuts",
            content: DEFAULT_HERO_WIDGET_CONTENT
        }
    ];
</script>

<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount } from "svelte";
    import HomeModalShell from "./HomeModalShell.svelte";
    import { ht } from "./home-ui";

    export let existingKeys: Set<string> = new Set();
    export let onInsert: (item: WidgetCatalogItem) => Promise<boolean>;

    const dispatch = createEventDispatcher<{ close: void }>();

    let busy = false;
    let selectedIndex = 0;

    $: visibleCatalog = HOMEPAGE_WIDGET_CATALOG.filter(
        item => !(item.key === "home-hero" && existingKeys.has("home-hero"))
    );
    $: if (selectedIndex >= visibleCatalog.length) {
        selectedIndex = Math.max(0, visibleCatalog.length - 1);
    }

    function close(): void {
        if (busy) return;
        dispatch("close");
    }

    async function handleCardClick(item: WidgetCatalogItem): Promise<void> {
        if (busy) return;
        busy = true;
        try {
            const ok = await onInsert(item);
            if (ok) dispatch("close");
        } finally {
            busy = false;
        }
    }

    function handleKeyDown(ev: KeyboardEvent): void {
        const len = visibleCatalog.length;
        if (len === 0 || busy) return;
        const cols = typeof window !== "undefined" && window.innerWidth <= 560 ? 1 : 2;
        if (ev.key === "ArrowRight") {
            ev.preventDefault();
            selectedIndex = (selectedIndex + 1) % len;
        } else if (ev.key === "ArrowLeft") {
            ev.preventDefault();
            selectedIndex = (selectedIndex - 1 + len) % len;
        } else if (ev.key === "ArrowDown") {
            ev.preventDefault();
            selectedIndex = selectedIndex + cols < len ? selectedIndex + cols : selectedIndex % cols;
        } else if (ev.key === "ArrowUp") {
            ev.preventDefault();
            if (selectedIndex - cols >= 0) {
                selectedIndex -= cols;
            } else {
                const col = selectedIndex % cols;
                let lastInCol = col;
                while (lastInCol + cols < len) lastInCol += cols;
                selectedIndex = lastInCol;
            }
        } else if (ev.key === "Enter") {
            ev.preventDefault();
            const item = visibleCatalog[selectedIndex];
            if (item) void handleCardClick(item);
        }
    }

    onMount(() => {
        window.addEventListener("keydown", handleKeyDown, true);
    });

    onDestroy(() => {
        window.removeEventListener("keydown", handleKeyDown, true);
    });
</script>

<HomeModalShell
    title={ht("添加主页组件", "Add Homepage Widget")}
    subtitle={ht("方向键选取、回车或点击添加，可用思源拖拽自由分栏排版", "Use arrow keys + Enter or click to insert; drag blocks natively for columns")}
    cardClass="wide"
    on:close={close}
>

        <div class="picker-grid">
            {#each visibleCatalog as item, idx (item.key)}
                {@const alreadyInHome = existingKeys.has(item.key)}
                <button
                    type="button"
                    class="widget-card"
                    data-tone={item.key}
                    class:is-selected={idx === selectedIndex}
                    disabled={busy}
                    on:mouseenter={() => { selectedIndex = idx; }}
                    on:focus={() => { selectedIndex = idx; }}
                    on:click={() => void handleCardClick(item)}
                >
                    <div class="widget-thumb" aria-hidden="true">
                        {#if item.key === "quick-jump"}
                            <div class="mini-stack">
                                <div class="mini-tabs"><span class="mini-tab active"></span><span class="mini-tab"></span></div>
                                <div class="mini-cards-2x2">
                                    <span class="mini-tile"></span>
                                    <span class="mini-tile"></span>
                                    <span class="mini-tile"></span>
                                    <span class="mini-tile"></span>
                                </div>
                            </div>
                        {:else if item.key === "today-focus"}
                            <div class="mini-stack">
                                <div class="mini-tabs"><span class="mini-tab active"></span><span class="mini-tab"></span></div>
                                <div class="mini-habits">
                                    <div class="mini-habit"><span class="mini-dot done"></span><span class="mini-line sm"></span><span class="mini-dot done"></span></div>
                                    <div class="mini-habit"><span class="mini-dot done"></span><span class="mini-line md"></span><span class="mini-dot"></span></div>
                                </div>
                            </div>
                        {:else if item.key === "visual-board"}
                            <div class="mini-tm">
                                <div class="mini-heat">
                                    {#each [1, 3, 2, 0, 2, 4, 3, 1, 2, 0, 3, 4] as lvl}
                                        <span class={`mini-cell l${lvl}`}></span>
                                    {/each}
                                </div>
                                <div class="mini-bars">
                                    <div class="mini-bar-track"><span class="mini-bar-fill" style="width: 78%"></span></div>
                                    <div class="mini-bar-track"><span class="mini-bar-fill" style="width: 54%"></span></div>
                                </div>
                            </div>
                        {:else if item.key === "knowledge-review"}
                            <div class="mini-stack">
                                <div class="mini-tabs"><span class="mini-tab active"></span><span class="mini-tab"></span></div>
                                <div class="mini-seren">
                                    <span class="mini-line md"></span>
                                    <span class="mini-line lg muted"></span>
                                </div>
                            </div>
                        {:else}
                            <div class="mini-hero">
                                <span class="mini-clock">12:00</span>
                                <span class="mini-search-pill"></span>
                                <div class="mini-drops">
                                    <span class="mini-drop"></span>
                                    <span class="mini-drop"></span>
                                    <span class="mini-drop"></span>
                                </div>
                            </div>
                        {/if}

                        {#if alreadyInHome}
                            <span class="in-home-badge">{ht("已在主页", "Added")}</span>
                        {/if}
                    </div>

                    <div class="widget-info">
                        <span class="widget-name">{ht(item.name, item.nameEn)}</span>
                        <span class="widget-desc">{ht(item.desc, item.descEn)}</span>
                    </div>
                </button>
            {/each}
        </div>
</HomeModalShell>

<style>
    .picker-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px;
        overflow-y: auto;
        padding: 1px;
    }

    @media (max-width: 560px) {
        .picker-grid {
            grid-template-columns: 1fr;
        }
    }

    .widget-card {
        display: flex;
        flex-direction: column;
        gap: 9px;
        padding: 10px;
        border-radius: 11px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        color: var(--index-text-main);
        text-align: left;
        cursor: pointer;
        transition: border-color 0.14s ease, background 0.14s ease, transform 0.14s ease, box-shadow 0.16s ease;
    }

    .widget-card[data-tone="quick-jump"] { --card-accent: var(--home-season-ginkgo); }
    .widget-card[data-tone="today-focus"] { --card-accent: var(--home-season-maple); }
    .widget-card[data-tone="visual-board"] { --card-accent: var(--home-season-sakura); }
    .widget-card[data-tone="knowledge-review"] { --card-accent: var(--home-season-lake); }
    .widget-card[data-tone="home-hero"] { --card-accent: var(--index-accent-primary); }

    .widget-card:hover:not(:disabled),
    .widget-card.is-selected:not(:disabled) {
        border-color: var(--card-accent, var(--index-accent-primary));
        background: var(--home-glass-hover);
        box-shadow: var(--home-glass-specular), 0 0 0 2px var(--index-accent-glow), var(--home-glass-shadow-hover);
        transform: translateY(-1.5px);
    }

    .widget-card:disabled {
        opacity: 0.6;
        cursor: wait;
    }

    .widget-thumb {
        position: relative;
        height: 66px;
        padding: 8px 10px;
        box-sizing: border-box;
        border-radius: 8px;
        border: 1px solid var(--home-glass-divider);
        box-shadow: inset 0 2.5px 0 var(--card-accent, transparent);
        background: var(--home-glass-soft);
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
    }

    .in-home-badge {
        position: absolute;
        top: 6px;
        right: 6px;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 10px;
        font-weight: 600;
        line-height: 1.4;
        background: var(--home-glass-strong);
        border: 1px solid var(--home-glass-border);
        color: var(--home-text-sub);
    }

    .widget-info {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 0 2px;
    }

    .widget-name {
        font-size: 13px;
        font-weight: 700;
        color: var(--home-text-hero);
    }

    .widget-desc {
        font-size: 11px;
        line-height: 1.38;
        color: var(--home-text-sub);
    }

    /* ─── Bento 缩略图微件 ─── */
    .mini-stack {
        width: 100%;
        display: flex;
        flex-direction: column;
        gap: 5px;
    }

    .mini-tabs {
        display: flex;
        align-items: center;
        gap: 5px;
    }

    .mini-line {
        height: 5px;
        border-radius: 999px;
        background: var(--home-glass-border-strong);
    }

    .mini-line.xs { width: 22%; }
    .mini-line.sm { width: 42%; }
    .mini-line.md { width: 64%; }
    .mini-line.lg { width: 82%; }
    .mini-line.muted { opacity: 0.45; }

    .mini-tab {
        width: 28px;
        height: 7px;
        border-radius: 4px;
        background: var(--home-glass-divider);
    }

    .mini-tab.active {
        background: var(--card-accent, var(--index-accent-primary));
        opacity: 0.78;
    }

    .mini-cards-2x2 {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 5px;
    }

    .mini-tile {
        height: 15px;
        border-radius: 4px;
        background: var(--home-glass-strong);
        border: 1px solid var(--home-glass-border);
    }

    .mini-heat {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 3px;
        width: 44%;
        flex-shrink: 0;
    }

    .mini-cell {
        height: 9px;
        border-radius: 2px;
        background: var(--home-glass-divider);
    }

    .mini-cell.l1 { background: color-mix(in srgb, var(--card-accent, #6461DC) 26%, transparent); }
    .mini-cell.l2 { background: color-mix(in srgb, var(--card-accent, #6461DC) 48%, transparent); }
    .mini-cell.l3 { background: color-mix(in srgb, var(--card-accent, #6461DC) 72%, transparent); }
    .mini-cell.l4 { background: var(--card-accent, #6461DC); }

    .mini-habits {
        width: 100%;
        display: flex;
        flex-direction: column;
        gap: 6px;
    }

    .mini-habit {
        display: flex;
        align-items: center;
        gap: 6px;
    }

    .mini-dot {
        width: 9px;
        height: 9px;
        border-radius: 999px;
        border: 1.4px solid var(--home-glass-border-strong);
    }

    .mini-dot.done {
        background: var(--card-accent, var(--index-accent-primary));
        border-color: var(--card-accent, var(--index-accent-primary));
    }

    .mini-tm {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 90%;
    }

    .mini-bars {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .mini-bar-track {
        width: 100%;
        height: 6px;
        border-radius: 999px;
        background: var(--home-glass-divider);
        overflow: hidden;
    }

    .mini-bar-fill {
        display: block;
        height: 100%;
        border-radius: 999px;
        background: var(--card-accent, var(--index-accent-primary));
        opacity: 0.78;
    }

    .mini-seren {
        width: 88%;
        padding: 8px 10px;
        border-radius: 7px;
        background: var(--home-glass-strong);
        border: 1px solid var(--home-glass-border);
        display: flex;
        flex-direction: column;
        gap: 5px;
    }

    .mini-hero {
        width: 100%;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 5px;
    }

    .mini-clock {
        font-size: 13px;
        font-weight: 600;
        line-height: 1;
        color: var(--home-text-hero);
        font-variant-numeric: tabular-nums;
    }

    .mini-search-pill {
        width: 68%;
        height: 10px;
        border-radius: 999px;
        background: var(--home-glass-strong);
        border: 1px solid var(--home-glass-border-strong);
    }

    .mini-drops {
        display: flex;
        gap: 6px;
    }

    .mini-drop {
        width: 11px;
        height: 11px;
        border-radius: 999px;
        background: var(--home-glass-strong);
        border: 1px solid var(--home-glass-border);
    }
</style>
