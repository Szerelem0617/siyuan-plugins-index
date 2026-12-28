<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import { ht, onModalEscape, portalToBody } from "./home-ui";

    export let title = "";
    export let subtitle = "";
    export let compact = false;
    export let cardClass = "";

    const dispatch = createEventDispatcher<{ close: void }>();
    const close = () => dispatch("close");
</script>

<div
    use:portalToBody
    class="index-home-modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label={title}
    tabindex="-1"
    on:click|self={close}
    on:keydown={(ev) => onModalEscape(ev, close)}
>
    <div class="index-home-modal-card index-glass-panel {compact ? 'compact' : ''} {cardClass}">
        <div class="index-home-modal-header" class:with-sub={Boolean(subtitle)}>
            {#if subtitle}
                <div class="index-home-modal-head-text">
                    <span class="index-home-modal-title">{title}</span>
                    <span class="index-home-modal-sub">{subtitle}</span>
                </div>
            {:else}
                <span class="index-home-modal-title">{title}</span>
            {/if}
            <button type="button" class="index-home-modal-close" on:click={close} aria-label={ht("关闭", "Close")}>×</button>
        </div>
        <slot />
    </div>
</div>
