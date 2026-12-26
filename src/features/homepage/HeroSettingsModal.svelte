<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import {
        ht,
        onModalEscape,
        portalToBody,
        type HeroTitleMode,
        type OmniSearchEngine,
        type SubtitleMode
    } from "./home-ui";

    export let titleMode: HeroTitleMode = "clock";
    export let title = "";
    export let subtitle = "";
    export let subtitleMode: SubtitleMode = "greeting";
    export let searchEngine: OmniSearchEngine = "siyuan";

    const dispatch = createEventDispatcher<{
        close: void;
        save: {
            titleMode: HeroTitleMode;
            title: string;
            subtitle: string;
            subtitleMode: SubtitleMode;
            searchEngine: OmniSearchEngine;
        };
    }>();

    let draftTitleMode: HeroTitleMode = titleMode;
    let draftTitle = title;
    let draftSubtitle = subtitle;
    let draftSubtitleMode: SubtitleMode = subtitleMode;
    let draftSearchEngine: OmniSearchEngine = searchEngine;

    function close(): void {
        dispatch("close");
    }

    function save(): void {
        const cleanTitle = draftTitle.trim();
        const cleanSub = draftSubtitle.trim();
        dispatch("save", {
            titleMode: draftTitleMode === "custom" && !cleanTitle ? "clock" : draftTitleMode,
            title: cleanTitle,
            subtitle: cleanSub,
            subtitleMode: draftSubtitleMode === "custom" && !cleanSub ? "greeting" : draftSubtitleMode,
            searchEngine: draftSearchEngine
        });
    }
</script>

<div
    use:portalToBody
    class="indexos-home-modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label={ht("起始页头配置", "Hero Settings")}
    tabindex="-1"
    on:click|self={close}
    on:keydown={(ev) => onModalEscape(ev, close)}
>
    <div class="indexos-home-modal-card indexos-glass-panel">
        <div class="indexos-home-modal-header">
            <span class="indexos-home-modal-title">{ht("起始页头配置", "Hero Settings")}</span>
            <button type="button" class="indexos-home-modal-close" on:click={close} aria-label={ht("关闭", "Close")}>×</button>
        </div>

        <div class="indexos-home-field">
            <span class="indexos-home-label">{ht("主标题显示内容", "Hero Title Mode")}</span>
            <div class="indexos-seg-tabs tri">
                <button type="button" class="indexos-seg-tab" class:active={draftTitleMode === "clock"} on:click={() => { draftTitleMode = "clock"; }}>
                    {ht("实时时钟", "Live Clock")}
                </button>
                <button type="button" class="indexos-seg-tab" class:active={draftTitleMode === "brand"} on:click={() => { draftTitleMode = "brand"; }}>
                    {ht("Index 标识", "Index Brand")}
                </button>
                <button type="button" class="indexos-seg-tab" class:active={draftTitleMode === "custom"} on:click={() => { draftTitleMode = "custom"; }}>
                    {ht("自定义", "Custom")}
                </button>
            </div>
            {#if draftTitleMode === "custom"}
                <input
                    id="home-hero-title"
                    type="text"
                    class="indexos-glass-input"
                    placeholder={ht("输入自定义主标题…", "Enter custom title…")}
                    bind:value={draftTitle}
                />
            {/if}
        </div>

        <div class="indexos-home-field">
            <span class="indexos-home-label">{ht("副标题显示内容", "Subtitle Mode")}</span>
            <div class="indexos-seg-tabs tri">
                <button type="button" class="indexos-seg-tab" class:active={draftSubtitleMode === "greeting"} on:click={() => { draftSubtitleMode = "greeting"; }}>
                    {ht("问候与日期", "Greeting")}
                </button>
                <button type="button" class="indexos-seg-tab" class:active={draftSubtitleMode === "quote"} on:click={() => { draftSubtitleMode = "quote"; }}>
                    {ht("随机名言", "Quotes")}
                </button>
                <button type="button" class="indexos-seg-tab" class:active={draftSubtitleMode === "custom"} on:click={() => { draftSubtitleMode = "custom"; }}>
                    {ht("自定义", "Custom")}
                </button>
            </div>
            {#if draftSubtitleMode === "custom"}
                <input
                    id="home-hero-subtitle"
                    type="text"
                    class="indexos-glass-input"
                    placeholder={ht("输入自定义副标题或座右铭…", "Enter custom subtitle or motto…")}
                    bind:value={draftSubtitle}
                />
            {/if}
        </div>

        <div class="indexos-home-field">
            <span class="indexos-home-label">{ht("搜索栏默认回车搜索", "Default Enter Search")}</span>
            <div class="indexos-seg-tabs tri">
                <button type="button" class="indexos-seg-tab" class:active={draftSearchEngine === "siyuan"} on:click={() => { draftSearchEngine = "siyuan"; }}>
                    {ht("思源搜索", "SiYuan")}
                </button>
                <button type="button" class="indexos-seg-tab" class:active={draftSearchEngine === "baidu"} on:click={() => { draftSearchEngine = "baidu"; }}>
                    {ht("百度搜索", "Baidu")}
                </button>
                <button type="button" class="indexos-seg-tab" class:active={draftSearchEngine === "google"} on:click={() => { draftSearchEngine = "google"; }}>
                    {ht("谷歌搜索", "Google")}
                </button>
            </div>
        </div>

        <div class="indexos-home-modal-footer end">
            <button type="button" class="indexos-pill-btn" on:click={close}>{ht("取消", "Cancel")}</button>
            <button type="button" class="indexos-pill-btn primary" on:click={save}>{ht("保存", "Save")}</button>
        </div>
    </div>
</div>
