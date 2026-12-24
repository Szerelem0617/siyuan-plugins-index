<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import type { WorkspaceNotebook } from "./home-queries";
    import {
        ht,
        onModalEscape,
        portalToBody,
        type SearchEnterAction,
        type SubtitleMode,
        type UrlOpenMode
    } from "./home-ui";

    export let title = "";
    export let subtitle = "";
    export let subtitleMode: SubtitleMode = "greeting";
    export let enterAction: SearchEnterAction = "daily";
    export let dailyNotebookId = "";
    export let urlOpenMode: UrlOpenMode = "external";
    export let notebooks: WorkspaceNotebook[] = [];
    export let canUseInAppWebview = false;

    const dispatch = createEventDispatcher<{
        close: void;
        save: {
            title: string;
            subtitle: string;
            subtitleMode: SubtitleMode;
            enterAction: SearchEnterAction;
            dailyNotebookId: string;
            urlOpenMode: UrlOpenMode;
        };
    }>();

    let draftTitle = title;
    let draftSubtitle = subtitle;
    let draftSubtitleMode: SubtitleMode = subtitleMode;
    let draftEnterAction: SearchEnterAction = enterAction;
    let draftDailyNotebookId = dailyNotebookId;
    let draftUrlOpenMode: UrlOpenMode = urlOpenMode;

    function close(): void {
        dispatch("close");
    }

    function save(): void {
        const cleanSub = draftSubtitle.trim();
        dispatch("save", {
            title: draftTitle.trim(),
            subtitle: cleanSub,
            subtitleMode: draftSubtitleMode === "custom" && !cleanSub ? "greeting" : draftSubtitleMode,
            enterAction: draftEnterAction,
            dailyNotebookId: draftDailyNotebookId,
            urlOpenMode: draftUrlOpenMode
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
            <label class="indexos-home-label" for="home-hero-title">{ht("自定义主标题", "Custom Title")}</label>
            <input
                id="home-hero-title"
                type="text"
                class="indexos-glass-input"
                placeholder={ht("留空显示实时时钟", "Leave empty to show live clock")}
                bind:value={draftTitle}
            />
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
            <span class="indexos-home-label">{ht("搜索无匹配时直接回车", "When No Doc Matches (Enter)")}</span>
            <div class="indexos-seg-tabs tri">
                <button type="button" class="indexos-seg-tab" class:active={draftEnterAction === "daily"} on:click={() => { draftEnterAction = "daily"; }}>
                    ✎ {ht("记入日记", "Daily Note")}
                </button>
                <button type="button" class="indexos-seg-tab" class:active={draftEnterAction === "agent"} on:click={() => { draftEnterAction = "agent"; }}>
                    ✦ {ht("问 Agent", "Ask Agent")}
                </button>
                <button type="button" class="indexos-seg-tab" class:active={draftEnterAction === "none"} on:click={() => { draftEnterAction = "none"; }}>
                    ⊘ {ht("仅搜索", "Search Only")}
                </button>
            </div>
        </div>

        {#if draftEnterAction === "daily" && notebooks.length > 0}
            <div class="indexos-home-field">
                <label class="indexos-home-label" for="home-hero-nb">{ht("日记目标笔记本", "Daily Note Notebook")}</label>
                <select id="home-hero-nb" class="indexos-glass-input" bind:value={draftDailyNotebookId}>
                    <option value="">{ht(`自动（${notebooks[0].name}）`, `Auto (${notebooks[0].name})`)}</option>
                    {#each notebooks as nb (nb.id)}
                        <option value={nb.id}>{nb.name}</option>
                    {/each}
                </select>
            </div>
        {/if}

        {#if canUseInAppWebview}
            <div class="indexos-home-field">
                <span class="indexos-home-label">{ht("外部链接默认打开方式（仅桌面端）", "External Link Open Mode (Desktop)")}</span>
                <div class="indexos-seg-tabs">
                    <button type="button" class="indexos-seg-tab" class:active={draftUrlOpenMode === "external"} on:click={() => { draftUrlOpenMode = "external"; }}>
                        🌐 {ht("外部浏览器", "Browser")}
                    </button>
                    <button type="button" class="indexos-seg-tab" class:active={draftUrlOpenMode === "tab"} on:click={() => { draftUrlOpenMode = "tab"; }}>
                        🗔 {ht("思源右侧页签", "SiYuan Tab")}
                    </button>
                </div>
            </div>
        {/if}

        <div class="indexos-home-modal-footer end">
            <button type="button" class="indexos-pill-btn" on:click={close}>{ht("取消", "Cancel")}</button>
            <button type="button" class="indexos-pill-btn primary" on:click={save}>{ht("保存", "Save")}</button>
        </div>
    </div>
</div>
