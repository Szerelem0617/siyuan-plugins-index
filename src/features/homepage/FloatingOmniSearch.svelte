<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import type { App } from "siyuan";
    import { getLiveHeroSearchConfig, getLiveHomeThemeStyle, ht, onModalEscape } from "./home-ui";
    import HomeOmniSearch from "./HomeOmniSearch.svelte";

    export let app: App;

    const dispatch = createEventDispatcher<{ close: void }>();
    const cfg = getLiveHeroSearchConfig();
    const themeStyle = getLiveHomeThemeStyle();

    function close(): void {
        dispatch("close");
    }
</script>

<div
    class="omni-overlay"
    data-indexos-home-theme={themeStyle}
    role="dialog"
    aria-modal="true"
    aria-label={ht("快速搜索", "Quick Search")}
    tabindex="-1"
    on:mousedown|self={close}
    on:keydown={(ev) => onModalEscape(ev, close)}
>
    <HomeOmniSearch
        {app}
        shortcuts={cfg.shortcuts}
        dailyNotebookId={cfg.dailyNotebookId}
        urlOpenMode={cfg.urlOpenMode}
        searchEngine={cfg.searchEngine}
        autoFocus={true}
        floating={true}
        on:close={close}
    />
</div>

<style>
    .omni-overlay {
        position: fixed;
        inset: 0;
        z-index: 1200;
        display: flex;
        justify-content: center;
        align-items: flex-start;
        padding-top: 17vh;
        background: transparent;
    }
</style>
