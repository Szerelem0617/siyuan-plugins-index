<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import { extractDisplayHost } from "./home-actions";
    import { homeClickOpenMode, ht, isGlanceDefaultForZone, type HomeShortcut } from "./home-ui";
    import { cancelHoverPreconnect, scheduleHoverPreconnect } from "./web-session";

    export let shortcuts: HomeShortcut[] = [];
    export let collapsed = false;

    const MONOGRAM_TONES = [
        { bg: "rgba(40, 81, 127, 0.14)", fg: "#28517F" },
        { bg: "rgba(56, 189, 248, 0.16)", fg: "#0284C7" },
        { bg: "rgba(5, 150, 105, 0.14)", fg: "#059669" },
        { bg: "rgba(99, 102, 241, 0.14)", fg: "#4F46E5" },
        { bg: "rgba(217, 167, 74, 0.18)", fg: "#B47B1E" },
        { bg: "rgba(14, 165, 233, 0.16)", fg: "#0369A1" }
    ];

    const dispatch = createEventDispatcher<{
        run: { item: HomeShortcut; altKey: boolean };
        add: void;
        edit: HomeShortcut;
        toggleCollapse: void;
    }>();

    function getTone(seed: string): { bg: string; fg: string } {
        let hash = 0;
        for (let i = 0; i < seed.length; i++) {
            hash = ((hash << 5) - hash) + seed.charCodeAt(i);
            hash |= 0;
        }
        return MONOGRAM_TONES[Math.abs(hash) % MONOGRAM_TONES.length];
    }

    function getMonogram(item: HomeShortcut): string {
        const clean = item.label.trim();
        if (clean) return Array.from(clean)[0].toUpperCase();
        const host = extractDisplayHost(item.target);
        return host ? host[0].toUpperCase() : "◈";
    }
</script>

<div class="shortcuts-dock">
    {#if !collapsed}
        {#each shortcuts as item (item.id)}
            {@const tone = getTone(item.label + item.target)}
            <div class="shortcut-slot">
                <button
                    type="button"
                    class="shortcut-btn"
                    on:mouseenter={() => {
                        if (item.kind === "url") scheduleHoverPreconnect(item.target);
                    }}
                    on:mouseleave={() => {
                        if (item.kind === "url") cancelHoverPreconnect();
                    }}
                    on:click={(ev) => {
                        if (ev.altKey) {
                            ev.preventDefault();
                            ev.stopPropagation();
                        }
                        dispatch("run", { item, altKey: ev.altKey });
                    }}
                    title={item.kind === "cmd"
                        ? item.target === "index.openDailyNote"
                            ? `${item.label} · ${isGlanceDefaultForZone($homeClickOpenMode, "jump") ? ht("点击悬浮预览 · ⌥+点击开页签", "Click Glance · Alt+Click Tab") : ht("⌥+点击悬浮预览", "Alt+Click to Glance")}`
                            : `${item.label} (${item.target})`
                        : item.kind === "url"
                            ? `${item.label} (${item.target}) · ${ht("⌥+点击悬浮预览", "Alt+Click to Glance")}`
                            : `${item.label} · ${isGlanceDefaultForZone($homeClickOpenMode, "jump") ? ht("点击悬浮预览 · ⌥+点击开页签", "Click Glance · Alt+Click Tab") : ht("⌥+点击悬浮预览", "Alt+Click to Glance")}`}
                >
                    <span class="droplet-circle" class:is-cmd={item.kind === "cmd"}>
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
                            <span class="ext-dot cmd" title={ht("快捷命令", "Command")}>⚡</span>
                        {/if}
                    </span>
                    <span class="shortcut-label">{item.label}</span>
                </button>
                <button
                    type="button"
                    class="shortcut-edit-trigger"
                    on:click|stopPropagation={() => dispatch("edit", item)}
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
                on:click={() => dispatch("add")}
                title={ht("添加快捷方式", "Add shortcut")}
            >
                <span class="droplet-circle utility">
                    <span class="droplet-plus">+</span>
                </span>
                <span class="shortcut-label">{ht("添加快捷方式", "Add Shortcut")}</span>
            </button>
        </div>
    {/if}

    {#if shortcuts.length >= 6 || collapsed}
        <div class="shortcut-slot">
            <button
                type="button"
                class="shortcut-btn"
                on:click={() => dispatch("toggleCollapse")}
                title={collapsed ? ht("展开快捷方式", "Expand") : ht("收起快捷方式", "Collapse")}
            >
                <span class="droplet-circle utility">
                    <span class="droplet-toggle">{collapsed ? "▾" : "▴"}</span>
                </span>
                <span class="shortcut-label">
                    {collapsed ? `${ht("展开", "Show")} (${shortcuts.length})` : ht("收起", "Hide")}
                </span>
            </button>
        </div>
    {/if}
</div>

<style>
    .shortcuts-dock {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 8px 14px;
        width: min(820px, 100%);
        padding-top: 2px;
    }

    .shortcut-slot { position: relative; width: 90px; }

    .shortcut-btn {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 7px;
        width: 100%;
        padding: 7px 4px;
        border: 1px solid transparent;
        border-radius: 12px;
        background: transparent;
        color: var(--index-text-main);
        cursor: pointer;
        transition: background 0.18s ease, border-color 0.18s ease;
    }

    .shortcut-btn:hover {
        background: var(--home-glass-soft);
        border-color: var(--home-glass-divider);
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
        border: 1px solid var(--home-glass-border);
        backdrop-filter: blur(18px) saturate(1.65);
        -webkit-backdrop-filter: blur(18px) saturate(1.65);
        box-shadow: var(--home-droplet-shadow);
        transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.2s ease, border-color 0.2s ease, background 0.2s ease;
    }

    .droplet-circle.is-cmd { border-color: rgba(217, 167, 74, 0.45); }

    .shortcut-btn:hover .droplet-circle {
        background: var(--home-droplet-hover);
        transform: translateY(-2.5px);
        box-shadow: var(--home-droplet-shadow-hover);
        border-color: var(--home-glass-border-hover);
    }

    .droplet-circle.utility {
        background: var(--home-glass-soft);
        border: 1px dashed var(--home-glass-border-strong);
        box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.65);
    }

    .shortcut-btn:hover .droplet-circle.utility {
        border-style: solid;
        border-color: var(--index-accent-primary);
    }

    .droplet-emoji { font-size: 21px; line-height: 1; }
    .droplet-img { width: 24px; height: 24px; object-fit: contain; }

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

    .droplet-plus { font-size: 21px; font-weight: 300; color: var(--home-text-sub); line-height: 1; }
    .droplet-toggle { font-size: 14px; color: var(--home-text-sub); line-height: 1; }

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
        color: var(--index-accent-primary);
        box-shadow: 0 2px 6px rgba(15, 36, 59, 0.12);
    }

    .ext-dot.cmd { border-color: rgba(217, 167, 74, 0.62); color: #B47B1E; }

    .shortcut-label {
        width: 100%;
        font-size: 12px;
        font-weight: 500;
        color: var(--index-text-main);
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
        border-radius: 6px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--home-text-sub);
        font-size: 11px;
        line-height: 1;
        cursor: pointer;
        opacity: 0;
        transition: opacity 0.14s ease, color 0.14s ease, border-color 0.14s ease;
    }

    .shortcut-slot:hover .shortcut-edit-trigger,
    .shortcut-edit-trigger:focus-visible { opacity: 1; }

    .shortcut-edit-trigger:hover {
        color: var(--index-accent-primary);
        border-color: var(--index-accent-primary);
    }
</style>
