<script context="module" lang="ts">
    import {
        DECK_DEFINITIONS,
        QUADRANT_DECK_ORDER,
        type BuiltinDeckTabKind,
        type DeckId
    } from "./deck/deck-types";

    export type BuiltinWidgetKind = BuiltinDeckTabKind;
</script>

<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount } from "svelte";
    import HomeModalShell from "./HomeModalShell.svelte";
    import { ht } from "./home-ui";
    import { BUILTIN_TABS, getTabIcon } from "./deck/deck-types";
    import type { HomepageWidgetInventory } from "./home-snapshot";

    export let inventory: HomepageWidgetInventory;
    export let onCreateDefault: (groupId: DeckId) => Promise<HomepageWidgetInventory | null>;
    export let onToggleWidget: (groupId: DeckId, kind: BuiltinWidgetKind) => Promise<HomepageWidgetInventory | null>;
    export let onAddAllGroup: (groupId: DeckId) => Promise<HomepageWidgetInventory | null>;
    export let onInsertHero: () => Promise<HomepageWidgetInventory | null>;

    const dispatch = createEventDispatcher<{ close: void }>();

    let busy = false;
    let hoveredQuadIdx: number | null = null;
    let focusQuadIdx = 0;
    let focusChipIdx = -1;
    let keyboardActive = false;

    function activeCountOf(deckId: DeckId): number {
        return DECK_DEFINITIONS[deckId].builtinOptions.filter(k => inventory.presentTabKinds.has(k)).length;
    }

    function close(): void {
        if (busy) return;
        dispatch("close");
    }

    async function handleCreateDefault(qIdx: number, deckId: DeckId): Promise<void> {
        if (busy) return;
        busy = true;
        try {
            const next = await onCreateDefault(deckId);
            if (next) {
                inventory = next;
                focusQuadIdx = qIdx;
                hoveredQuadIdx = qIdx;
            }
        } finally {
            busy = false;
        }
    }

    async function handleToggleChip(deckId: DeckId, kind: BuiltinWidgetKind): Promise<void> {
        if (busy) return;
        busy = true;
        try {
            const next = await onToggleWidget(deckId, kind);
            if (next) {
                inventory = next;
                if (activeCountOf(deckId) === 0) {
                    focusChipIdx = -1;
                }
            }
        } finally {
            busy = false;
        }
    }

    async function handleAddAllGroup(deckId: DeckId): Promise<void> {
        if (busy) return;
        busy = true;
        try {
            const next = await onAddAllGroup(deckId);
            if (next) inventory = next;
        } finally {
            busy = false;
        }
    }

    async function handleInsertHero(): Promise<void> {
        if (busy) return;
        busy = true;
        try {
            const next = await onInsertHero();
            if (next) inventory = next;
        } finally {
            busy = false;
        }
    }

    function moveQuad(dRow: number, dCol: number): void {
        const qRow = (Math.floor(focusQuadIdx / 2) + dRow + 2) % 2;
        const qCol = ((focusQuadIdx % 2) + dCol + 2) % 2;
        focusQuadIdx = qRow * 2 + qCol;
        const nextDeck = QUADRANT_DECK_ORDER[focusQuadIdx];
        focusChipIdx = activeCountOf(nextDeck) > 0 ? 0 : -1;
    }

    function handleKeyDown(ev: KeyboardEvent): void {
        if (busy) return;
        if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Enter", " "].includes(ev.key)) return;
        ev.preventDefault();
        keyboardActive = true;
        hoveredQuadIdx = null;

        const curDeck = QUADRANT_DECK_ORDER[focusQuadIdx];
        const hasAny = activeCountOf(curDeck) > 0;

        if (ev.key === "Enter" || ev.key === " ") {
            if (!hasAny) {
                void handleCreateDefault(focusQuadIdx, curDeck);
            } else if (focusChipIdx < 0) {
                focusChipIdx = 0;
            } else {
                const kind = DECK_DEFINITIONS[curDeck].builtinOptions[focusChipIdx];
                if (kind) void handleToggleChip(curDeck, kind);
            }
            return;
        }

        if (!hasAny || focusChipIdx < 0) {
            if (ev.key === "ArrowRight") moveQuad(0, 1);
            else if (ev.key === "ArrowLeft") moveQuad(0, -1);
            else if (ev.key === "ArrowDown") moveQuad(1, 0);
            else if (ev.key === "ArrowUp") moveQuad(-1, 0);
            return;
        }

        const lRow = Math.floor(focusChipIdx / 2);
        const lCol = focusChipIdx % 2;
        if (ev.key === "ArrowRight") {
            if (lCol === 0) focusChipIdx = lRow * 2 + 1;
            else moveQuad(0, 1);
        } else if (ev.key === "ArrowLeft") {
            if (lCol === 1) focusChipIdx = lRow * 2;
            else moveQuad(0, -1);
        } else if (ev.key === "ArrowDown") {
            if (lRow === 0) focusChipIdx = 2 + lCol;
            else moveQuad(1, 0);
        } else if (ev.key === "ArrowUp") {
            if (lRow === 1) focusChipIdx = lCol;
            else moveQuad(-1, 0);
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
    title={ht("主页组件", "Homepage Widgets")}
    subtitle={ht("点击一键创建卡片，悬停已有卡片即可勾选编辑组内全部功能", "Click to create a card; hover an added card to edit its 4 widgets")}
    cardClass="wide ix-widget-hub-modal"
    on:close={close}
>
    <div
        class="quad-grid"
        role="presentation"
        on:mouseleave={() => { hoveredQuadIdx = null; }}
    >
        {#each QUADRANT_DECK_ORDER as deckId, qIdx (deckId)}
            {@const def = DECK_DEFINITIONS[deckId]}
            {@const kinds = def.builtinOptions}
            {@const activeCount = kinds.filter(k => inventory.presentTabKinds.has(k)).length}
            {@const allActive = activeCount === kinds.length}
            {@const expanded = activeCount > 0 && (hoveredQuadIdx === qIdx || (keyboardActive && focusQuadIdx === qIdx && focusChipIdx >= 0))}

            {#if activeCount === 0}
                <button
                    type="button"
                    class="quad-card is-create"
                    class:is-kbd-focus={keyboardActive && focusQuadIdx === qIdx}
                    data-tone={deckId}
                    disabled={busy}
                    on:mouseenter={() => { keyboardActive = false; hoveredQuadIdx = qIdx; focusQuadIdx = qIdx; focusChipIdx = -1; }}
                    on:mouseleave={() => { if (hoveredQuadIdx === qIdx) hoveredQuadIdx = null; }}
                    on:click={() => void handleCreateDefault(qIdx, deckId)}
                >
                    <div class="quad-aura" aria-hidden="true"></div>
                    <div class="quad-rest-layer">
                        <div class="quad-rest-head">
                            <span class="quad-dot" aria-hidden="true"></span>
                            <span class="quad-rest-title">{ht(def.name, def.nameEn)}</span>
                        </div>
                        <span class="quad-create-pill">+ {ht("创建", "Create")}</span>
                    </div>
                </button>
            {:else}
                <section
                    class="quad-card is-added"
                    class:is-expanded={expanded}
                    class:is-kbd-focus={keyboardActive && focusQuadIdx === qIdx}
                    data-tone={deckId}
                    on:mouseenter={() => { keyboardActive = false; hoveredQuadIdx = qIdx; focusQuadIdx = qIdx; }}
                    on:mouseleave={() => { if (hoveredQuadIdx === qIdx) hoveredQuadIdx = null; }}
                >
                    <div class="quad-aura" aria-hidden="true"></div>

                    <!-- 静置态：极简 Bento 分类名 + 4 格状态点阵（悬停时平滑淡出，零高度跳动） -->
                    <div class="quad-rest-layer" class:is-hidden={expanded} aria-hidden={expanded}>
                        <div class="quad-rest-head">
                            <span class="quad-dot" aria-hidden="true"></span>
                            <span class="quad-rest-title">{ht(def.name, def.nameEn)}</span>
                        </div>
                        <div class="quad-progress-row">
                            <span class="quad-pips" aria-hidden="true">
                                {#each kinds as k (k)}
                                    <span class="quad-pip" class:is-lit={inventory.presentTabKinds.has(k)}></span>
                                {/each}
                            </span>
                            <span class="quad-count-mini">{activeCount}/{kinds.length}</span>
                        </div>
                    </div>

                    <!-- 悬停编辑态：1:1 微缩 Bento 结构（顶栏色晕 + 分割线 + 2×2 卡片芯片） -->
                    <div class="quad-edit-layer" class:is-visible={expanded} aria-hidden={!expanded}>
                        <header class="quad-head">
                            <div class="quad-title-wrap">
                                <span class="quad-dot sm" aria-hidden="true"></span>
                                <span class="quad-title">{ht(def.name, def.nameEn)}</span>
                                <span class="quad-badge">{activeCount}/{kinds.length}</span>
                            </div>
                            {#if !allActive}
                                <button
                                    type="button"
                                    class="quad-all-btn"
                                    disabled={busy}
                                    tabindex={expanded ? 0 : -1}
                                    on:click={() => void handleAddAllGroup(deckId)}
                                >
                                    + {ht("全选", "All")}
                                </button>
                            {:else}
                                <span class="quad-full-tag">✓ {ht("已全选", "All on")}</span>
                            {/if}
                        </header>

                        <div class="quad-chips">
                            {#each kinds as kind, itemIdx (kind)}
                                {@const meta = BUILTIN_TABS[kind]}
                                {@const present = inventory.presentTabKinds.has(kind)}
                                {@const selected = keyboardActive && focusQuadIdx === qIdx && focusChipIdx === itemIdx}
                                <button
                                    type="button"
                                    class="widget-chip"
                                    class:is-present={present}
                                    class:is-selected={selected}
                                    disabled={busy}
                                    tabindex={expanded ? 0 : -1}
                                    title={ht(meta.desc, meta.descEn)}
                                    on:mouseenter={() => { focusQuadIdx = qIdx; focusChipIdx = itemIdx; }}
                                    on:click={() => void handleToggleChip(deckId, kind)}
                                >
                                    <span class="chip-ico" aria-hidden="true">{getTabIcon(meta.tab)}</span>
                                    <span class="chip-label">{ht(meta.tab.label, meta.nameEn)}</span>
                                    <span class="chip-state" aria-hidden="true">{present ? "✓" : "+"}</span>
                                </button>
                            {/each}
                        </div>
                    </div>
                </section>
            {/if}
        {/each}
    </div>

    {#if !inventory.hasHero}
        <button
            type="button"
            class="hero-restore-bar"
            disabled={busy}
            on:click={() => void handleInsertHero()}
        >
            <span class="hero-restore-main">
                <span aria-hidden="true">✨</span>
                <strong>{ht("添加起始页头与全能搜索", "Add Hero Header & OmniSearch")}</strong>
                <span class="hero-restore-desc">{ht("时钟、天光云影控制器与快捷方式", "Clock, Sky controls & shortcuts")}</span>
            </span>
            <span class="hero-restore-act">+ {ht("添加", "Add")}</span>
        </button>
    {/if}
</HomeModalShell>

<style>
    .quad-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 12px;
    }

    @media (max-width: 580px) {
        .quad-grid {
            grid-template-columns: 1fr;
        }
    }

    /* 四季语义色令牌：与主页四大 Bento 卡片 1:1 同源对齐 */
    .quad-card[data-tone="quick-jump"] {
        --deck-accent: var(--home-season-ginkgo);
        --deck-top-bar: rgba(198, 176, 28, 0.88);
        --deck-head-tint: rgba(218, 198, 42, 0.16);
        --deck-border-tint: rgba(198, 176, 28, 0.46);
        --deck-chip-bg: rgba(218, 198, 42, 0.20);
        --deck-chip-text: #6F6008;
        --chip-check-ink: #241E04;
    }

    .quad-card[data-tone="today-focus"] {
        --deck-accent: var(--home-season-maple);
        --deck-top-bar: rgba(200, 62, 43, 0.86);
        --deck-head-tint: rgba(200, 62, 43, 0.13);
        --deck-border-tint: rgba(200, 62, 43, 0.44);
        --deck-chip-bg: rgba(200, 62, 43, 0.15);
        --deck-chip-text: #962619;
        --chip-check-ink: #FFFFFF;
    }

    .quad-card[data-tone="knowledge-review"] {
        --deck-accent: var(--home-season-lake);
        --deck-top-bar: rgba(37, 99, 235, 0.88);
        --deck-head-tint: rgba(37, 99, 235, 0.14);
        --deck-border-tint: rgba(37, 99, 235, 0.46);
        --deck-chip-bg: rgba(37, 99, 235, 0.14);
        --deck-chip-text: #1D4ED8;
        --chip-check-ink: #FFFFFF;
    }

    .quad-card[data-tone="visual-board"] {
        --deck-accent: var(--home-season-sakura);
        --deck-top-bar: rgba(234, 91, 153, 0.90);
        --deck-head-tint: rgba(234, 91, 153, 0.17);
        --deck-border-tint: rgba(234, 91, 153, 0.48);
        --deck-chip-bg: rgba(234, 91, 153, 0.16);
        --deck-chip-text: #A82863;
        --chip-check-ink: #FFFFFF;
    }

    :global(html[data-theme-mode="dark"]) .quad-card[data-tone="quick-jump"],
    :global(.theme-dark) .quad-card[data-tone="quick-jump"] {
        --deck-top-bar: rgba(234, 216, 74, 0.84);
        --deck-head-tint: rgba(234, 216, 74, 0.15);
        --deck-border-tint: rgba(234, 216, 74, 0.42);
        --deck-chip-bg: rgba(234, 216, 74, 0.22);
        --deck-chip-text: #FAF09B;
    }

    :global(html[data-theme-mode="dark"]) .quad-card[data-tone="today-focus"],
    :global(.theme-dark) .quad-card[data-tone="today-focus"] {
        --deck-top-bar: rgba(240, 106, 86, 0.84);
        --deck-head-tint: rgba(240, 106, 86, 0.15);
        --deck-border-tint: rgba(240, 106, 86, 0.44);
        --deck-chip-bg: rgba(240, 106, 86, 0.22);
        --deck-chip-text: #FECACA;
    }

    :global(html[data-theme-mode="dark"]) .quad-card[data-tone="knowledge-review"],
    :global(.theme-dark) .quad-card[data-tone="knowledge-review"] {
        --deck-top-bar: rgba(56, 189, 248, 0.88);
        --deck-head-tint: rgba(56, 189, 248, 0.16);
        --deck-border-tint: rgba(56, 189, 248, 0.44);
        --deck-chip-bg: rgba(56, 189, 248, 0.22);
        --deck-chip-text: #BAE6FD;
    }

    :global(html[data-theme-mode="dark"]) .quad-card[data-tone="visual-board"],
    :global(.theme-dark) .quad-card[data-tone="visual-board"] {
        --deck-top-bar: rgba(255, 122, 184, 0.88);
        --deck-head-tint: rgba(255, 122, 184, 0.17);
        --deck-border-tint: rgba(255, 122, 184, 0.46);
        --deck-chip-bg: rgba(255, 122, 184, 0.22);
        --deck-chip-text: #FBCFE8;
    }

    /* 微缩 Bento 玻璃面板：浮在 Index Blue 底盘之上，与主页四卡同款圆角 / 顶条 / 镜面高光 */
    .quad-card {
        position: relative;
        overflow: hidden;
        width: 100%;
        height: 146px;
        padding: 0;
        border-radius: 14px;
        border: 1px solid var(--deck-border-tint);
        background: linear-gradient(155deg, rgba(255, 255, 255, 0.88) 0%, rgba(246, 251, 255, 0.72) 100%);
        box-shadow:
            inset 0 3px 0 var(--deck-top-bar),
            inset 0 1px 0 rgba(255, 255, 255, 0.94),
            0 1px 2px rgba(15, 36, 59, 0.04),
            0 10px 26px -10px rgba(24, 58, 98, 0.14);
        color: #0B2038;
        text-align: left;
        box-sizing: border-box;
        transition:
            transform 200ms cubic-bezier(0.22, 1, 0.36, 1),
            border-color 180ms ease,
            box-shadow 200ms cubic-bezier(0.22, 1, 0.36, 1),
            background 180ms ease;
    }

    .quad-card[data-tone="visual-board"] {
        background: linear-gradient(155deg, rgba(255, 248, 252, 0.90) 0%, rgba(255, 239, 247, 0.74) 100%);
    }

    :global(html[data-theme-mode="dark"]) .quad-card,
    :global(.theme-dark) .quad-card {
        background: linear-gradient(155deg, rgba(24, 41, 70, 0.84) 0%, rgba(15, 27, 48, 0.74) 100%);
        box-shadow:
            inset 0 3px 0 var(--deck-top-bar),
            inset 0 1px 0 rgba(224, 242, 254, 0.14),
            0 10px 28px -10px rgba(0, 0, 0, 0.44);
        color: #F2F8FF;
    }

    :global(html[data-theme-mode="dark"]) .quad-card[data-tone="visual-board"],
    :global(.theme-dark) .quad-card[data-tone="visual-board"] {
        background: linear-gradient(155deg, rgba(54, 28, 52, 0.78) 0%, rgba(28, 18, 36, 0.72) 100%);
    }

    /* 顶部极柔四季氛围光晕，贴合 Bento 卡片色阶层次 */
    .quad-aura {
        position: absolute;
        inset: 0;
        pointer-events: none;
        background: radial-gradient(ellipse 90% 62% at 50% 0%, var(--deck-head-tint) 0%, transparent 74%);
        opacity: 0.9;
        transition: opacity 200ms ease;
    }

    .quad-card.is-create {
        cursor: pointer;
    }

    .quad-card.is-create:hover:not(:disabled),
    .quad-card.is-expanded,
    .quad-card.is-kbd-focus {
        transform: translateY(-2px);
        border-color: var(--deck-accent);
        box-shadow:
            inset 0 3px 0 var(--deck-top-bar),
            inset 0 1px 0 rgba(255, 255, 255, 0.96),
            0 14px 32px -12px color-mix(in srgb, var(--deck-accent) 34%, rgba(15, 36, 59, 0.22)),
            0 0 0 1px color-mix(in srgb, var(--deck-accent) 26%, transparent);
    }

    :global(html[data-theme-mode="dark"]) .quad-card.is-create:hover:not(:disabled),
    :global(.theme-dark) .quad-card.is-create:hover:not(:disabled),
    :global(html[data-theme-mode="dark"]) .quad-card.is-expanded,
    :global(.theme-dark) .quad-card.is-expanded,
    :global(html[data-theme-mode="dark"]) .quad-card.is-kbd-focus,
    :global(.theme-dark) .quad-card.is-kbd-focus {
        box-shadow:
            inset 0 3px 0 var(--deck-top-bar),
            inset 0 1px 0 rgba(224, 242, 254, 0.20),
            0 16px 34px -10px rgba(0, 0, 0, 0.56),
            0 0 0 1px color-mix(in srgb, var(--deck-accent) 34%, transparent);
    }

    .quad-card:disabled {
        opacity: 0.62;
        cursor: wait;
    }

    /* ─── 静置态居中层（仅显示分类名 + 4 点阵进度 / 创建胶囊） ─── */
    .quad-rest-layer {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 11px;
        padding: 16px;
        opacity: 1;
        transform: translateY(0) scale(1);
        transition:
            opacity 170ms cubic-bezier(0.22, 1, 0.36, 1),
            transform 190ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    .quad-rest-layer.is-hidden {
        opacity: 0;
        transform: translateY(-6px) scale(0.96);
        pointer-events: none;
    }

    .quad-rest-head {
        display: inline-flex;
        align-items: center;
        gap: 8px;
    }

    .quad-dot {
        width: 9px;
        height: 9px;
        border-radius: 999px;
        background: var(--deck-accent);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--deck-accent) 22%, transparent);
        flex-shrink: 0;
    }

    .quad-dot.sm {
        width: 7px;
        height: 7px;
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--deck-accent) 20%, transparent);
    }

    .quad-rest-title {
        font-size: 16px;
        font-weight: 700;
        color: inherit;
        letter-spacing: 0.015em;
    }

    .quad-progress-row {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 4px 10px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--deck-accent) 10%, rgba(255, 255, 255, 0.62));
        border: 1px solid color-mix(in srgb, var(--deck-accent) 22%, transparent);
    }

    :global(html[data-theme-mode="dark"]) .quad-progress-row,
    :global(.theme-dark) .quad-progress-row {
        background: color-mix(in srgb, var(--deck-accent) 12%, rgba(15, 26, 46, 0.65));
    }

    .quad-pips {
        display: inline-flex;
        align-items: center;
        gap: 4px;
    }

    .quad-pip {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--deck-accent) 24%, transparent);
        transition: background-color 180ms ease, transform 180ms ease;
    }

    .quad-pip.is-lit {
        background: var(--deck-accent);
        box-shadow: 0 0 6px color-mix(in srgb, var(--deck-accent) 45%, transparent);
    }

    .quad-count-mini {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 700;
        color: var(--deck-chip-text);
        line-height: 1;
    }

    .quad-create-pill {
        height: 26px;
        padding: 0 13px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        font-size: 11.5px;
        font-weight: 700;
        color: var(--chip-check-ink);
        background: var(--deck-accent);
        box-shadow: 0 4px 12px -3px color-mix(in srgb, var(--deck-accent) 55%, transparent);
        transition: transform 150ms ease, filter 150ms ease;
    }

    .quad-card.is-create:hover:not(:disabled) .quad-create-pill {
        transform: scale(1.04);
        filter: brightness(1.05);
    }

    /* ─── 悬停编辑层（1:1 复刻主页 Bento 顶栏 + 内容区） ─── */
    .quad-edit-layer {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        opacity: 0;
        transform: translateY(7px) scale(0.985);
        pointer-events: none;
        transition:
            opacity 190ms cubic-bezier(0.22, 1, 0.36, 1),
            transform 210ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    .quad-edit-layer.is-visible {
        opacity: 1;
        transform: translateY(0) scale(1);
        pointer-events: auto;
    }

    .quad-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        height: 41px;
        padding: 3px 13px 0;
        box-sizing: border-box;
        background: linear-gradient(180deg, var(--deck-head-tint) 0%, transparent 100%);
        border-bottom: 1px solid rgba(161, 196, 230, 0.28);
        flex-shrink: 0;
    }

    :global(html[data-theme-mode="dark"]) .quad-head,
    :global(.theme-dark) .quad-head {
        border-bottom-color: rgba(161, 196, 230, 0.14);
    }

    .quad-title-wrap {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
    }

    .quad-title {
        font-size: 13px;
        font-weight: 700;
        color: inherit;
        white-space: nowrap;
    }

    .quad-badge {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        font-weight: 700;
        padding: 1px 6px;
        border-radius: 999px;
        background: var(--deck-chip-bg);
        color: var(--deck-chip-text);
    }

    .quad-all-btn {
        height: 23px;
        padding: 0 9px;
        border-radius: 7px;
        border: 1px solid var(--deck-border-tint);
        background: rgba(255, 255, 255, 0.72);
        color: var(--deck-chip-text);
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
        flex-shrink: 0;
        transition: background-color 140ms ease, border-color 140ms ease, transform 120ms ease;
    }

    :global(html[data-theme-mode="dark"]) .quad-all-btn,
    :global(.theme-dark) .quad-all-btn {
        background: rgba(15, 26, 46, 0.56);
    }

    .quad-all-btn:hover:not(:disabled) {
        border-color: var(--deck-accent);
        background: var(--deck-chip-bg);
        transform: translateY(-0.5px);
    }

    .quad-all-btn:disabled {
        opacity: 0.5;
        cursor: wait;
    }

    .quad-full-tag {
        font-size: 10.5px;
        font-weight: 700;
        color: var(--deck-chip-text);
        opacity: 0.85;
        white-space: nowrap;
    }

    .quad-chips {
        flex: 1;
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        align-content: center;
        gap: 8px;
        padding: 10px 12px 12px;
        box-sizing: border-box;
    }

    .widget-chip {
        display: flex;
        align-items: center;
        gap: 6px;
        height: 36px;
        padding: 0 9px;
        border-radius: 9px;
        border: 1px solid rgba(161, 196, 230, 0.44);
        background: rgba(255, 255, 255, 0.68);
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.85);
        color: #0B2038;
        font-size: 12px;
        font-weight: 600;
        text-align: left;
        cursor: pointer;
        min-width: 0;
        transition:
            border-color 140ms ease,
            background-color 140ms ease,
            box-shadow 140ms ease,
            transform 120ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    :global(html[data-theme-mode="dark"]) .widget-chip,
    :global(.theme-dark) .widget-chip {
        border-color: rgba(161, 196, 230, 0.20);
        background: rgba(15, 26, 46, 0.54);
        box-shadow: inset 0 1px 0 rgba(224, 242, 254, 0.08);
        color: #E8F2FC;
    }

    .widget-chip:hover:not(:disabled),
    .widget-chip.is-selected:not(:disabled) {
        border-color: var(--deck-accent);
        background: color-mix(in srgb, var(--deck-accent) 12%, rgba(255, 255, 255, 0.92));
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--deck-accent) 22%, transparent);
        transform: translateY(-1px);
    }

    :global(html[data-theme-mode="dark"]) .widget-chip:hover:not(:disabled),
    :global(.theme-dark) .widget-chip:hover:not(:disabled),
    :global(html[data-theme-mode="dark"]) .widget-chip.is-selected:not(:disabled),
    :global(.theme-dark) .widget-chip.is-selected:not(:disabled) {
        background: color-mix(in srgb, var(--deck-accent) 18%, rgba(22, 38, 66, 0.90));
    }

    .widget-chip:active:not(:disabled) {
        transform: scale(0.97);
    }

    .widget-chip.is-present {
        border-color: color-mix(in srgb, var(--deck-accent) 68%, transparent);
        background: color-mix(in srgb, var(--deck-accent) 13%, rgba(255, 255, 255, 0.92));
    }

    :global(html[data-theme-mode="dark"]) .widget-chip.is-present,
    :global(.theme-dark) .widget-chip.is-present {
        background: color-mix(in srgb, var(--deck-accent) 18%, rgba(22, 38, 66, 0.86));
    }

    .widget-chip:disabled {
        opacity: 0.56;
        cursor: wait;
    }

    .chip-ico {
        font-size: 13px;
        line-height: 1;
        flex-shrink: 0;
    }

    .chip-label {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .chip-state {
        width: 17px;
        height: 17px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 10.5px;
        font-weight: 700;
        flex-shrink: 0;
        color: #5A7A95;
        opacity: 0.52;
        transition: opacity 140ms ease, background-color 150ms ease, color 150ms ease, transform 150ms ease;
    }

    :global(html[data-theme-mode="dark"]) .chip-state,
    :global(.theme-dark) .chip-state {
        color: #9BC0E6;
    }

    .widget-chip:hover .chip-state,
    .widget-chip.is-selected .chip-state {
        opacity: 0.95;
    }

    .widget-chip.is-present .chip-state {
        opacity: 1;
        background: var(--deck-accent);
        color: var(--chip-check-ink);
        box-shadow: 0 2px 6px -1px color-mix(in srgb, var(--deck-accent) 55%, transparent);
    }

    .hero-restore-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        width: 100%;
        padding: 10px 14px;
        border-radius: 12px;
        border: 1px dashed rgba(40, 81, 127, 0.34);
        background: rgba(255, 255, 255, 0.62);
        color: #0B2038;
        font-size: 12px;
        cursor: pointer;
        transition: border-color 150ms ease, background-color 150ms ease, transform 140ms ease;
    }

    :global(html[data-theme-mode="dark"]) .hero-restore-bar,
    :global(.theme-dark) .hero-restore-bar {
        border-color: rgba(124, 196, 250, 0.34);
        background: rgba(20, 34, 58, 0.68);
        color: #F2F8FF;
    }

    .hero-restore-bar:hover:not(:disabled) {
        border-style: solid;
        border-color: #28517F;
        background: rgba(255, 255, 255, 0.88);
        transform: translateY(-1px);
    }

    :global(html[data-theme-mode="dark"]) .hero-restore-bar:hover:not(:disabled),
    :global(.theme-dark) .hero-restore-bar:hover:not(:disabled) {
        border-color: #38BDF8;
        background: rgba(28, 48, 82, 0.88);
    }

    .hero-restore-main {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
        flex-wrap: wrap;
    }

    .hero-restore-desc {
        font-size: 11px;
        color: #3A5A7B;
    }

    :global(html[data-theme-mode="dark"]) .hero-restore-desc,
    :global(.theme-dark) .hero-restore-desc {
        color: #A6C8EA;
    }

    .hero-restore-act {
        font-size: 11.5px;
        font-weight: 700;
        color: #28517F;
        flex-shrink: 0;
    }

    :global(html[data-theme-mode="dark"]) .hero-restore-act,
    :global(.theme-dark) .hero-restore-act {
        color: #38BDF8;
    }

    @media (prefers-reduced-motion: reduce) {
        .quad-card,
        .quad-rest-layer,
        .quad-edit-layer,
        .widget-chip,
        .quad-create-pill {
            transition: none;
        }
    }
</style>
