<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount } from "svelte";
    import { commandRegistry } from "../command/registry/command-registry";
    import { isDevInitSysEnabled } from "../command/registration";
    import {
        searchWorkspaceDocuments,
        type WorkspaceDocSummary,
        type WorkspaceNotebook
    } from "./home-queries";
    import { extractDisplayHost, normalizeExternalUrl, parseSiYuanBlockId } from "./home-actions";
    import {
        ht,
        onModalEscape,
        portalToBody,
        type HomeShortcut,
        type ShortcutKind,
        type ShortcutUrlOpenMode
    } from "./home-ui";

    export let editingItem: HomeShortcut | null = null;
    export let notebooks: WorkspaceNotebook[] = [];
    export let canUseInAppWebview = false;

    const QUICK_ICONS = ["🌐", "⚡", "📚", "🧠", "🎯", "🔖", "✨", "🛠️"];

    const dispatch = createEventDispatcher<{
        close: void;
        save: HomeShortcut;
        delete: string;
        move: { id: string; delta: -1 | 1 };
    }>();

    let formKind: ShortcutKind = editingItem?.kind || "doc";
    let formLabel = editingItem?.label || "";
    let formTarget = editingItem?.target || "";
    let formIcon = editingItem?.icon || "";
    let formIconIsImage = Boolean(editingItem?.iconIsImage);
    let formOpenMode: ShortcutUrlOpenMode = editingItem?.openMode || "inherit";
    let formCmdNotebook = typeof editingItem?.cmdParams?.notebook === "string" ? editingItem.cmdParams.notebook : "";
    let pickerQuery = "";
    let pickerDocs: WorkspaceDocSummary[] = [];
    let pickerLoading = false;
    let pickerDebounce: ReturnType<typeof setTimeout> | null = null;
    let cmdQuery = "";
    let availableCommands: { id: string; name: string }[] = [];
    let devModeEnabled = isDevInitSysEnabled();
    let formError = "";

    function refreshCommands(): void {
        devModeEnabled = isDevInitSysEnabled();
        if (!devModeEnabled) return;
        availableCommands = commandRegistry.getAllCommands().map(c => ({
            id: c.id,
            name: c.name || c.id
        }));
    }

    $: filteredCommands = (() => {
        const q = cmdQuery.trim().toLowerCase();
        if (!q) return availableCommands;
        return availableCommands.filter(
            c => c.name.toLowerCase().includes(q) || c.id.toLowerCase().includes(q)
        );
    })();

    async function loadPickerDocs(q: string): Promise<void> {
        pickerLoading = true;
        try {
            pickerDocs = await searchWorkspaceDocuments(q, 8);
        } finally {
            pickerLoading = false;
        }
    }

    function handlePickerInput(): void {
        if (pickerDebounce) clearTimeout(pickerDebounce);
        pickerDebounce = setTimeout(() => {
            void loadPickerDocs(pickerQuery);
        }, 160);
    }

    function switchKind(next: ShortcutKind): void {
        if (formKind === next) return;
        formKind = next;
        formError = "";
        if (next === "doc" && pickerDocs.length === 0) {
            void loadPickerDocs(pickerQuery);
        } else if (next === "cmd") {
            refreshCommands();
        }
    }

    function selectDoc(doc: WorkspaceDocSummary): void {
        formTarget = doc.id;
        formLabel = doc.title;
        formIcon = doc.iconText || "";
        formIconIsImage = doc.iconIsImage;
        formError = "";
    }

    function selectCmd(cmd: { id: string; name: string }): void {
        formTarget = cmd.id;
        if (!formLabel.trim()) formLabel = cmd.name;
        if (!formIcon.trim()) formIcon = cmd.id === "index.openDailyNote" ? "📅" : "⚡";
        formIconIsImage = false;
        formError = "";
    }

    function close(): void {
        dispatch("close");
    }

    function save(): void {
        const rawTarget = formTarget.trim();
        if (!rawTarget) {
            formError =
                formKind === "doc"
                    ? ht("请选择思源文档或输入文档 ID", "Select a document or enter its ID")
                    : formKind === "cmd"
                        ? ht("请选择要执行的命令", "Select a command")
                        : ht("请输入目标网址", "Enter a URL");
            return;
        }

        let finalTarget = rawTarget;
        let finalLabel = formLabel.trim();

        if (formKind === "doc") {
            const parsedId = parseSiYuanBlockId(rawTarget);
            if (!parsedId) {
                formError = ht("文档 ID 格式不正确", "Invalid document or block ID");
                return;
            }
            finalTarget = parsedId;
            if (!finalLabel) finalLabel = ht("未命名文档", "Untitled");
        } else if (formKind === "cmd") {
            if (!finalLabel) {
                finalLabel = availableCommands.find(c => c.id === rawTarget)?.name || rawTarget;
            }
        } else {
            finalTarget = normalizeExternalUrl(rawTarget);
            if (!finalLabel) finalLabel = extractDisplayHost(finalTarget) || ht("外部链接", "Web Link");
        }

        const cmdParams =
            formKind === "cmd" && finalTarget === "index.openDailyNote" && formCmdNotebook
                ? { notebook: formCmdNotebook }
                : undefined;

        dispatch("save", {
            id: editingItem?.id || `sc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            kind: formKind,
            label: finalLabel,
            target: finalTarget,
            ...(formIcon.trim() ? { icon: formIcon.trim(), iconIsImage: formIconIsImage } : {}),
            ...(formKind === "url" && formOpenMode !== "inherit" ? { openMode: formOpenMode } : {}),
            ...(cmdParams ? { cmdParams } : {})
        });
    }

    onMount(() => {
        refreshCommands();
        if (formKind === "doc") {
            void loadPickerDocs("");
        }
    });

    onDestroy(() => {
        if (pickerDebounce) clearTimeout(pickerDebounce);
    });

    $: cmdGatedForCreate = formKind === "cmd" && !devModeEnabled && !editingItem;
</script>

<div
    use:portalToBody
    class="indexos-home-modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label={editingItem ? ht("编辑快捷方式", "Edit Shortcut") : ht("添加快捷方式", "Add Shortcut")}
    tabindex="-1"
    on:click|self={close}
    on:keydown={(ev) => onModalEscape(ev, close)}
>
    <div class="indexos-home-modal-card indexos-glass-panel">
        <div class="indexos-home-modal-header">
            <span class="indexos-home-modal-title">
                {editingItem ? ht("编辑快捷方式", "Edit Shortcut") : ht("添加快捷方式", "Add Shortcut")}
            </span>
            <button type="button" class="indexos-home-modal-close" on:click={close} aria-label={ht("关闭", "Close")}>×</button>
        </div>

        <div class="indexos-seg-tabs tri">
            <button type="button" class="indexos-seg-tab" class:active={formKind === "doc"} on:click={() => switchKind("doc")}>
                📄 {ht("思源文档", "Document")}
            </button>
            <button type="button" class="indexos-seg-tab" class:active={formKind === "url"} on:click={() => switchKind("url")}>
                🌐 {ht("外部链接", "URL")}
            </button>
            <button type="button" class="indexos-seg-tab" class:active={formKind === "cmd"} on:click={() => switchKind("cmd")}>
                ⚡ {ht("执行命令", "Command")}
            </button>
        </div>

        {#if formKind === "doc"}
            <div class="indexos-home-field">
                <label class="indexos-home-label" for="home-sc-picker">{ht("搜索并选择文档", "Search Document")}</label>
                <input
                    id="home-sc-picker"
                    type="search"
                    class="indexos-glass-input"
                    placeholder={ht("输入文档名称筛选…", "Filter documents…")}
                    bind:value={pickerQuery}
                    on:input={handlePickerInput}
                />
                <div class="picker-list">
                    {#if pickerLoading && pickerDocs.length === 0}
                        <div class="picker-empty">{ht("加载中…", "Loading…")}</div>
                    {:else if pickerDocs.length === 0}
                        <div class="picker-empty">{ht("无匹配文档", "No matching documents")}</div>
                    {:else}
                        {#each pickerDocs as doc (doc.id)}
                            <button
                                type="button"
                                class="picker-item"
                                class:selected={formTarget === doc.id}
                                on:click={() => selectDoc(doc)}
                            >
                                <span class="picker-icon">
                                    {#if doc.iconIsImage}
                                        <img src={`/emojis/${doc.iconText}`} alt="" />
                                    {:else}
                                        {doc.iconText || "📄"}
                                    {/if}
                                </span>
                                <span class="picker-name">{doc.title}</span>
                                <span class="picker-nb">{doc.notebookName}</span>
                            </button>
                        {/each}
                    {/if}
                </div>
            </div>
        {/if}

        {#if formKind === "cmd"}
            {#if !devModeEnabled}
                <div class="dev-gate-notice">
                    <span class="dev-gate-title">⚡ {ht("需要开启开发者模式", "Developer Mode Required")}</span>
                    <span class="dev-gate-desc">
                        {ht(
                            "请在「插件设置 → 测试功能」中开启开发者模式后再选择或添加自定义命令快捷方式。",
                            "Enable Developer Mode in Plugin Settings → Experimental to add custom command shortcuts."
                        )}
                    </span>
                </div>
            {:else}
                <div class="indexos-home-field">
                    <label class="indexos-home-label" for="home-sc-cmd-picker">{ht("搜索并选择命令", "Search Command")}</label>
                    <input
                        id="home-sc-cmd-picker"
                        type="search"
                        class="indexos-glass-input"
                        placeholder={ht("输入命令名称筛选（如 打开今日笔记）…", "Filter commands…")}
                        bind:value={cmdQuery}
                    />
                    <div class="picker-list">
                        {#if filteredCommands.length === 0}
                            <div class="picker-empty">{ht("无匹配命令", "No matching commands")}</div>
                        {:else}
                            {#each filteredCommands as cmd (cmd.id)}
                                <button
                                    type="button"
                                    class="picker-item"
                                    class:selected={formTarget === cmd.id}
                                    on:click={() => selectCmd(cmd)}
                                >
                                    <span class="picker-icon">{cmd.id === "index.openDailyNote" ? "📅" : "⚡"}</span>
                                    <span class="picker-name">{cmd.name}</span>
                                    <span class="picker-nb">{cmd.id}</span>
                                </button>
                            {/each}
                        {/if}
                    </div>
                </div>
            {/if}

            {#if formTarget === "index.openDailyNote" && notebooks.length > 0 && (devModeEnabled || editingItem)}
                <div class="indexos-home-field">
                    <label class="indexos-home-label" for="home-sc-cmd-nb">{ht("日记目标笔记本", "Daily Note Notebook")}</label>
                    <select id="home-sc-cmd-nb" class="indexos-glass-input" bind:value={formCmdNotebook}>
                        <option value="">{ht(`自动（${notebooks[0].name}）`, `Auto (${notebooks[0].name})`)}</option>
                        {#each notebooks as nb (nb.id)}
                            <option value={nb.id}>{nb.name}</option>
                        {/each}
                    </select>
                </div>
            {/if}
        {/if}

        {#if !(formKind === "cmd" && !devModeEnabled)}
            <div class="indexos-home-field">
                <label class="indexos-home-label" for="home-sc-target">
                    {formKind === "doc"
                        ? ht("文档 / 块 ID（或 siyuan://blocks/... 链接）", "Document / Block ID")
                        : formKind === "cmd"
                            ? ht("命令 ID", "Command ID")
                            : ht("网址 URL", "URL")}
                </label>
                <input
                    id="home-sc-target"
                    type="text"
                    class="indexos-glass-input mono"
                    placeholder={formKind === "doc" ? "20261224154500-xxxxxxx" : formKind === "cmd" ? "index.openDailyNote" : "https://github.com"}
                    bind:value={formTarget}
                />
            </div>
        {/if}

        {#if formKind === "url" && canUseInAppWebview}
            <div class="indexos-home-field">
                <span class="indexos-home-label">{ht("打开方式（覆盖页头默认）", "Open Mode Override")}</span>
                <div class="indexos-seg-tabs quad">
                    <button type="button" class="indexos-seg-tab" class:active={formOpenMode === "inherit"} on:click={() => { formOpenMode = "inherit"; }}>
                        {ht("跟随默认", "Default")}
                    </button>
                    <button type="button" class="indexos-seg-tab" class:active={formOpenMode === "external"} on:click={() => { formOpenMode = "external"; }}>
                        {ht("外部浏览器", "Browser")}
                    </button>
                    <button type="button" class="indexos-seg-tab" class:active={formOpenMode === "tab"} on:click={() => { formOpenMode = "tab"; }}>
                        {ht("新页签", "New Tab")}
                    </button>
                    <button type="button" class="indexos-seg-tab" class:active={formOpenMode === "split"} on:click={() => { formOpenMode = "split"; }}>
                        {ht("右侧分屏", "Split")}
                    </button>
                </div>
            </div>
        {/if}

        {#if !cmdGatedForCreate}
            <div class="indexos-home-field-row">
                <div class="indexos-home-field grow">
                    <label class="indexos-home-label" for="home-sc-label">{ht("显示名称", "Label")}</label>
                    <input
                        id="home-sc-label"
                        type="text"
                        class="indexos-glass-input"
                        placeholder={ht("留空自动命名", "Auto-filled if empty")}
                        bind:value={formLabel}
                    />
                </div>
                <div class="indexos-home-field icon-col">
                    <label class="indexos-home-label" for="home-sc-icon">{ht("图标", "Icon")}</label>
                    <input
                        id="home-sc-icon"
                        type="text"
                        class="indexos-glass-input center"
                        placeholder={ht("自动", "Auto")}
                        bind:value={formIcon}
                        on:input={() => { formIconIsImage = false; }}
                    />
                </div>
            </div>

            <div class="indexos-quick-icons">
                {#each QUICK_ICONS as emoji}
                    <button
                        type="button"
                        class="indexos-quick-icon-btn"
                        class:active={formIcon === emoji && !formIconIsImage}
                        on:click={() => { formIcon = emoji; formIconIsImage = false; }}
                    >
                        {emoji}
                    </button>
                {/each}
            </div>
        {/if}

        {#if formError}
            <div class="indexos-form-error">{formError}</div>
        {/if}

        <div class="indexos-home-modal-footer">
            {#if editingItem}
                <div class="indexos-home-actions">
                    <button type="button" class="indexos-pill-btn danger" on:click={() => dispatch("delete", editingItem.id)}>
                        {ht("删除", "Delete")}
                    </button>
                    <button type="button" class="indexos-pill-btn" on:click={() => dispatch("move", { id: editingItem.id, delta: -1 })} title={ht("左移", "Move Left")}>←</button>
                    <button type="button" class="indexos-pill-btn" on:click={() => dispatch("move", { id: editingItem.id, delta: 1 })} title={ht("右移", "Move Right")}>→</button>
                </div>
            {:else}
                <div></div>
            {/if}
            <div class="indexos-home-actions">
                <button type="button" class="indexos-pill-btn" on:click={close}>{ht("取消", "Cancel")}</button>
                {#if !cmdGatedForCreate}
                    <button type="button" class="indexos-pill-btn primary" on:click={save}>{ht("保存", "Save")}</button>
                {/if}
            </div>
        </div>
    </div>
</div>

<style>
    .picker-list {
        max-height: 150px;
        overflow-y: auto;
        border-radius: 10px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        padding: 4px;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    .picker-item {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        padding: 6px 8px;
        border: 1px solid transparent;
        border-radius: 8px;
        background: transparent;
        color: var(--indexos-text-main);
        text-align: left;
        cursor: pointer;
        font-size: 12px;
    }

    .picker-item:hover,
    .picker-item.selected {
        background: var(--home-glass-strong);
        border-color: var(--indexos-accent-primary);
    }

    .picker-icon {
        width: 18px;
        height: 18px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
    }

    .picker-icon img {
        width: 15px;
        height: 15px;
        object-fit: contain;
    }

    .picker-name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: 500;
    }

    .picker-nb {
        flex-shrink: 0;
        font-size: 10.5px;
        color: var(--home-text-sub);
    }

    .picker-empty {
        padding: 12px;
        text-align: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }

    .dev-gate-notice {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 12px 14px;
        border-radius: 12px;
        border: 1px dashed var(--home-glass-border-strong);
        background: var(--home-glass-soft);
        text-align: center;
    }

    .dev-gate-title {
        font-size: 13px;
        font-weight: 700;
        color: var(--home-text-hero);
    }

    .dev-gate-desc {
        font-size: 12px;
        line-height: 1.5;
        color: var(--home-text-sub);
    }
</style>
