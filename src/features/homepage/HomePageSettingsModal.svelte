<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import type { WorkspaceNotebook } from "./home-queries";
    import {
        ht,
        onModalEscape,
        portalToBody,
        type HomeThemeStyle,
        type UrlOpenMode
    } from "./home-ui";

    export let openOnStartup = false;
    export let hideTabBarInHome = false;
    export let themeStyle: HomeThemeStyle = "crystal";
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
            urlOpenMode: UrlOpenMode;
            dailyNotebookId: string;
        };
    }>();

    let draftOpenOnStartup = openOnStartup;
    let draftHideTabBarInHome = hideTabBarInHome;
    let draftThemeStyle: HomeThemeStyle = themeStyle;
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
            urlOpenMode: draftUrlOpenMode,
            dailyNotebookId: draftDailyNotebookId
        });
    }
</script>

<div
    use:portalToBody
    class="indexos-home-modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label={ht("主页设置", "Homepage Settings")}
    tabindex="-1"
    on:click|self={close}
    on:keydown={(ev) => onModalEscape(ev, close)}
>
    <div class="indexos-home-modal-card indexos-glass-panel">
        <div class="indexos-home-modal-header">
            <span class="indexos-home-modal-title">{ht("主页设置", "Homepage Settings")}</span>
            <button type="button" class="indexos-home-modal-close" on:click={close} aria-label={ht("关闭", "Close")}>×</button>
        </div>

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

        <div class="indexos-home-field">
            <span class="indexos-home-label">{ht("主页视觉风格", "Homepage Theme Style")}</span>
            <div class="indexos-seg-tabs">
                <button
                    type="button"
                    class="indexos-seg-tab"
                    class:active={draftThemeStyle === "crystal"}
                    on:click={() => { draftThemeStyle = "crystal"; }}
                >
                    💧 {ht("天光云影", "Sky & Cloud")}
                </button>
                <button
                    type="button"
                    class="indexos-seg-tab"
                    class:active={draftThemeStyle === "native"}
                    on:click={() => { draftThemeStyle = "native"; }}
                >
                    ◐ {ht("跟随思源主题", "Native SiYuan")}
                </button>
            </div>
        </div>

        {#if canUseInAppWebview}
            <div class="indexos-home-field">
                <span class="indexos-home-label">{ht("外链默认打开方式（仅桌面端）", "External Link Open Mode (Desktop)")}</span>
                <div class="indexos-seg-tabs tri">
                    <button
                        type="button"
                        class="indexos-seg-tab"
                        class:active={draftUrlOpenMode === "external"}
                        on:click={() => { draftUrlOpenMode = "external"; }}
                    >
                        🌐 {ht("系统浏览器", "Browser")}
                    </button>
                    <button
                        type="button"
                        class="indexos-seg-tab"
                        class:active={draftUrlOpenMode === "tab"}
                        on:click={() => { draftUrlOpenMode = "tab"; }}
                    >
                        🗔 {ht("思源阅读器", "In-App Tab")}
                    </button>
                    <button
                        type="button"
                        class="indexos-seg-tab"
                        class:active={draftUrlOpenMode === "split"}
                        on:click={() => { draftUrlOpenMode = "split"; }}
                    >
                        ◫ {ht("右侧分屏", "Split Right")}
                    </button>
                </div>
            </div>
        {/if}

        {#if notebooks.length > 0}
            <div class="indexos-home-field">
                <label class="indexos-home-label" for="hps-daily-nb">
                    {ht("快记 / 剪藏 / 打卡默认日记笔记本", "Default Daily Note Notebook")}
                </label>
                <select id="hps-daily-nb" class="indexos-glass-input" bind:value={draftDailyNotebookId}>
                    <option value="">{ht(`自动（${notebooks[0].name}）`, `Auto (${notebooks[0].name})`)}</option>
                    {#each notebooks as nb (nb.id)}
                        <option value={nb.id}>{nb.name}</option>
                    {/each}
                </select>
            </div>
        {/if}

        <div class="indexos-home-modal-footer">
            <button
                type="button"
                class="indexos-pill-btn danger hps-unbind-btn"
                on:click={requestUnbind}
                title={ht("解除当前主页绑定（会自动备份布局快照）", "Unbind homepage (auto-saves layout snapshot)")}
            >
                {confirmUnbind ? ht("确认解除绑定？", "Confirm Unbind?") : ht("解除主页绑定", "Unbind Homepage")}
            </button>
            <div class="indexos-home-actions">
                <button type="button" class="indexos-pill-btn" on:click={close}>{ht("取消", "Cancel")}</button>
                <button type="button" class="indexos-pill-btn primary" on:click={save}>{ht("保存", "Save")}</button>
            </div>
        </div>
    </div>
</div>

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

    .hps-switch-input {
        width: 16px;
        height: 16px;
        accent-color: var(--indexos-accent-primary);
        cursor: pointer;
        flex-shrink: 0;
    }
</style>
