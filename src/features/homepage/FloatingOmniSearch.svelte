<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import type { App } from "siyuan";
    import { getLiveHeroSearchConfig, ht, onModalEscape } from "./home-ui";
    import HomeOmniSearch from "./HomeOmniSearch.svelte";

    export let app: App;

    const dispatch = createEventDispatcher<{ close: void }>();
    const cfg = getLiveHeroSearchConfig();

    function close(): void {
        dispatch("close");
    }
</script>

<div
    class="omni-overlay"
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
        enterAction={cfg.enterAction}
        dailyNotebookId={cfg.dailyNotebookId}
        urlOpenMode={cfg.urlOpenMode}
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
        background: rgba(11, 20, 38, 0.24);
        backdrop-filter: blur(6px);
        -webkit-backdrop-filter: blur(6px);
    }
</style>
