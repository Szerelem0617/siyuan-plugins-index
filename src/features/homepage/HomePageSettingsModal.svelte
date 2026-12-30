<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import type { WorkspaceNotebook } from "./home-queries";
    import HomeModalShell from "./HomeModalShell.svelte";
    import {
        ht,
        type HomeClickOpenMode,
        type HomeThemeStyle,
        type UrlOpenMode
    } from "./home-ui";

    export let openOnStartup = false;
    export let hideTabBarInHome = false;
    export let themeStyle: HomeThemeStyle = "crystal";
    export let clickOpenMode: HomeClickOpenMode = "smart";
    export let urlOpenMode: UrlOpenMode = "external";
    export let dailyNotebookId = "";
    export let notebooks: WorkspaceNotebook[] = [];
    export let canUseInAppWebview = false;

    const dispatch = createEventDispatcher<{
        close: void;
        unbind: void;
        save: {
            openOnStartup: boolean;
            hideTabBarInHome: boolean;
            themeStyle: HomeThemeStyle;
            clickOpenMode: HomeClickOpenMode;
            urlOpenMode: UrlOpenMode;
            dailyNotebookId: string;
        };
    }>();

    let draftOpenOnStartup = openOnStartup;
    let draftHideTabBarInHome = hideTabBarInHome;
    let draftThemeStyle: HomeThemeStyle = themeStyle;
    let draftClickOpenMode: HomeClickOpenMode = clickOpenMode;
    let draftUrlOpenMode: UrlOpenMode = urlOpenMode;
    let draftDailyNotebookId = dailyNotebookId;
    let confirmUnbind = false;

    function close(): void {
        dispatch("close");
    }

    function requestUnbind(): void {
        if (!confirmUnbind) {
            confirmUnbind = true;
            return;
        }
        dispatch("unbind");
    }

    function save(): void {
        dispatch("save", {
            openOnStartup: draftOpenOnStartup,
            hideTabBarInHome: draftHideTabBarInHome,
            themeStyle: draftThemeStyle,
            clickOpenMode: draftClickOpenMode,
            urlOpenMode: draftUrlOpenMode,
            dailyNotebookId: draftDailyNotebookId
        });
    }
</script>

<HomeModalShell title={ht("主页设置", "Homepage Settings")} on:close={close}>

        <label class="hps-switch-row">
            <span class="hps-switch-text">
                <span class="hps-switch-title">{ht("打开思源时自动打开主页", "Open homepage on startup")}</span>
                <span class="hps-switch-desc">{ht("启动桌面端后自动切换到已绑定的主页文档", "Automatically open your bound homepage when SiYuan starts")}</span>
            </span>
            <input type="checkbox" class="hps-switch-input" bind:checked={draftOpenOnStartup} />
        </label>

        <label class="hps-switch-row">
            <span class="hps-switch-text">
                <span class="hps-switch-title">{ht("主页全屏沉浸", "Immersive homepage")}</span>
                <span class="hps-switch-desc">{ht("会隐藏顶部页签栏", "Hides the top tab bar")}</span>
            </span>
            <input type="checkbox" class="hps-switch-input" bind:checked={draftHideTabBarInHome} />
        </label>

        <div class="index-home-field">
            <span class="index-home-label">{ht("主页视觉风格", "Homepage Theme Style")}</span>
            <div class="index-seg-tabs tri">
                <button
                    type="button"
                    class="index-seg-tab"
                    class:active={draftThemeStyle === "crystal"}
                    on:click={() => { draftThemeStyle = "crystal"; }}
                >
                    💧 {ht("天光云影", "Sky & Cloud")}
                </button>
                <button
                    type="button"
                    class="index-seg-tab"
                    class:active={draftThemeStyle === "calm-blue"}
                    on:click={() => { draftThemeStyle = "calm-blue"; }}
                >
                    ☁️ {ht("静谧浅蓝", "Calm Blue")}
                </button>
                <button
                    type="button"
                    class="index-seg-tab"
                    class:active={draftThemeStyle === "native"}
                    on:click={() => { draftThemeStyle = "native"; }}
                >
                    ◐ {ht("跟随思源主题", "Native SiYuan")}
                </button>
            </div>
        </div>

        <div class="index-home-field">
            <span class="index-home-label">{ht("卡片条目默认点击方式", "Default Click Action")}</span>
            <div class="index-seg-tabs tri">
                <button
                    type="button"
                    class="index-seg-tab"
                    class:active={draftClickOpenMode === "smart"}
                    on:click={() => { draftClickOpenMode = "smart"; }}
                >
                    🧭 {ht("智能分流", "Smart")}
                </button>
                <button
                    type="button"
                    class="index-seg-tab"
                    class:active={draftClickOpenMode === "glance"}
                    on:click={() => { draftClickOpenMode = "glance"; }}
                >
                    ✨ {ht("全部悬浮", "All Glance")}
                </button>
                <button
                    type="button"
                    class="index-seg-tab"
                    class:active={draftClickOpenMode === "tab"}
                    on:click={() => { draftClickOpenMode = "tab"; }}
                >
                    🗔 {ht("全部页签", "All Tab")}
                </button>
            </div>
            <span class="hps-field-hint">
                {#if draftClickOpenMode === "smart"}
                    {ht("快速跳转栏与快捷方式直接开页签，其余栏位悬浮预览/复习；⌥+点击切换另一种方式", "Quick Jump & shortcuts open tabs; other decks open floating Glance/Review; Alt+Click toggles")}
                {:else if draftClickOpenMode === "glance"}
                    {ht("所有卡片条目与闪卡均悬浮打开不离开主页；按住 ⌥+点击 改为打开页签", "All items & flashcards open floating on homepage; Alt+Click opens a tab")}
                {:else}
                    {ht("所有卡片条目与闪卡均直接在思源页签打开；按住 ⌥+点击 改为悬浮打开", "All items & flashcards open in a SiYuan tab; Alt+Click opens floating")}
                {/if}
            </span>
        </div>

        {#if canUseInAppWebview}
            <div class="index-home-field">
                <span class="index-home-label">{ht("外链默认打开方式（仅桌面端）", "External Link Open Mode (Desktop)")}</span>
                <div class="index-seg-tabs tri">
                    <button
                        type="button"
                        class="index-seg-tab"
                        class:active={draftUrlOpenMode === "external"}
                        on:click={() => { draftUrlOpenMode = "external"; }}
                    >
                        🌐 {ht("系统浏览器", "Browser")}
                    </button>
                    <button
                        type="button"
                        class="index-seg-tab"
                        class:active={draftUrlOpenMode === "tab"}
                        on:click={() => { draftUrlOpenMode = "tab"; }}
                    >
                        🗔 {ht("思源阅读器", "In-App Tab")}
                    </button>
                    <button
                        type="button"
                        class="index-seg-tab"
                        class:active={draftUrlOpenMode === "split"}
                        on:click={() => { draftUrlOpenMode = "split"; }}
                    >
                        ◫ {ht("右侧分屏", "Split Right")}
                    </button>
                </div>
            </div>
        {/if}

        {#if notebooks.length > 0}
            <div class="index-home-field">
                <label class="index-home-label" for="hps-daily-nb">
                    {ht("快记 / 剪藏 / 打卡默认日记笔记本", "Default Daily Note Notebook")}
                </label>
                <select id="hps-daily-nb" class="index-glass-input" bind:value={draftDailyNotebookId}>
                    <option value="">{ht(`自动（${notebooks[0].name}）`, `Auto (${notebooks[0].name})`)}</option>
                    {#each notebooks as nb (nb.id)}
                        <option value={nb.id}>{nb.name}</option>
                    {/each}
                </select>
            </div>
        {/if}

        <div class="index-home-modal-footer">
            <button
                type="button"
                class="index-pill-btn danger hps-unbind-btn"
                on:click={requestUnbind}
                title={ht("解除当前主页绑定（会自动备份布局快照）", "Unbind homepage (auto-saves layout snapshot)")}
            >
                {confirmUnbind ? ht("确认解除绑定？", "Confirm Unbind?") : ht("解除主页绑定", "Unbind Homepage")}
            </button>
            <div class="index-home-actions">
                <button type="button" class="index-pill-btn" on:click={close}>{ht("取消", "Cancel")}</button>
                <button type="button" class="index-pill-btn primary" on:click={save}>{ht("保存", "Save")}</button>
            </div>
        </div>
</HomeModalShell>

<style>
    .hps-switch-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 12px;
        border-radius: 10px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        cursor: pointer;
    }

    .hps-switch-text {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
    }

    .hps-switch-title {
        font-size: 13px;
        font-weight: 600;
        color: var(--home-text-hero);
    }

    .hps-switch-desc {
        font-size: 11px;
        color: var(--home-text-sub);
    }

    .hps-field-hint {
        font-size: 11px;
        color: var(--home-text-sub);
        line-height: 1.45;
    }

    .hps-switch-input {
        width: 16px;
        height: 16px;
        accent-color: var(--index-accent-primary);
        cursor: pointer;
        flex-shrink: 0;
    }
</style>
