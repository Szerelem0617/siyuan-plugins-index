<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount, tick } from "svelte";
    import { openEmoji } from "siyuan";
    import { commandRegistry } from "../command/registry/command-registry";
    import { isDevInitSysEnabled } from "../command/registration";
    import { decodeDocIcon, searchWorkspaceDocuments, type WorkspaceDocSummary } from "./home-queries";
    import { extractDisplayHost, normalizeExternalUrl, parseSiYuanBlockId } from "./home-actions";
    import {
        ht,
        onModalEscape,
        portalToBody,
        type HomeShortcut,
        type ShortcutKind
    } from "./home-ui";

    interface SearchCandidate {
        key: string;
        kind: "doc" | "cmd";
        target: string;
        title: string;
        meta: string;
        icon: string;
        iconIsImage: boolean;
    }

    export let editingItem: HomeShortcut | null = null;

    const dispatch = createEventDispatcher<{
        close: void;
        save: HomeShortcut;
        delete: string;
        move: { id: string; delta: -1 | 1 };
    }>();

    let nameInputEl: HTMLInputElement | null = null;
    let linkInputEl: HTMLInputElement | null = null;
    let linkInput = editingItem?.kind === "url" ? editingItem.target : "";
    let pickedTarget: { kind: "doc" | "cmd"; target: string; title: string; meta: string } | null =
        editingItem && (editingItem.kind === "doc" || editingItem.kind === "cmd")
            ? {
                kind: editingItem.kind,
                target: editingItem.target,
                title: editingItem.label,
                meta: editingItem.kind === "cmd" ? editingItem.target : ht("思源文档", "Document")
            }
            : null;

    let formLabel = editingItem?.label || "";
    let labelTouched = Boolean(editingItem?.label);
    let formIcon = editingItem?.icon || "";
    let formIconIsImage = Boolean(editingItem?.iconIsImage);
    let iconTouched = Boolean(editingItem?.icon);

    let linkFocused = false;
    let searchLoading = false;
    let searchDocs: WorkspaceDocSummary[] = [];
    let activeCandidateIdx = 0;
    let searchDebounce: ReturnType<typeof setTimeout> | null = null;
    let blurTimer: ReturnType<typeof setTimeout> | null = null;
    let searchSeq = 0;
    let formError = "";

    function looksLikeDirectLinkOrId(raw: string): boolean {
        const trimmed = raw.trim();
        if (!trimmed) return false;
        if (parseSiYuanBlockId(trimmed)) return true;
        if (/\s/.test(trimmed)) return false;
        return /^https?:\/\//i.test(trimmed) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(trimmed);
    }

    async function runSearch(q: string): Promise<void> {
        const seq = ++searchSeq;
        searchLoading = true;
        try {
            const docs = await searchWorkspaceDocuments(q, 6);
            if (seq === searchSeq) {
                searchDocs = docs;
                activeCandidateIdx = 0;
            }
        } finally {
            if (seq === searchSeq) searchLoading = false;
        }
    }

    function scheduleSearch(q: string): void {
        if (searchDebounce) clearTimeout(searchDebounce);
        const trimmed = q.trim();
        if (!trimmed || looksLikeDirectLinkOrId(trimmed)) {
            searchSeq++;
            searchDocs = [];
            searchLoading = false;
            return;
        }
        searchDebounce = setTimeout(() => {
            void runSearch(trimmed);
        }, 140);
    }

    $: trimmedLinkQuery = linkInput.trim();

    $: candidates = ((): SearchCandidate[] => {
        if (pickedTarget || !trimmedLinkQuery || looksLikeDirectLinkOrId(trimmedLinkQuery)) return [];
        const items: SearchCandidate[] = searchDocs.map(doc => ({
            key: `doc:${doc.id}`,
            kind: "doc",
            target: doc.id,
            title: doc.title,
            meta: doc.notebookName,
            icon: doc.iconText || "📄",
            iconIsImage: doc.iconIsImage
        }));
        const q = trimmedLinkQuery.toLowerCase();
        if (isDevInitSysEnabled()) {
            const cmds = commandRegistry
                .getActiveCommands()
                .filter(c => c.name && (c.name.toLowerCase().includes(q) || c.id.toLowerCase().includes(q)))
                .slice(0, 3);
            for (const cmd of cmds) {
                items.push({
                    key: `cmd:${cmd.id}`,
                    kind: "cmd",
                    target: cmd.id,
                    title: cmd.name,
                    meta: ht("命令", "Command"),
                    icon: cmd.id === "index.openDailyNote" ? "📅" : "⚡",
                    iconIsImage: false
                });
            }
        }
        return items;
    })();

    $: showDropdown = !pickedTarget && linkFocused && Boolean(trimmedLinkQuery) && !looksLikeDirectLinkOrId(trimmedLinkQuery) && (searchLoading || candidates.length > 0);

    $: autoPreviewIcon = (() => {
        if (pickedTarget) return pickedTarget.kind === "cmd" ? (pickedTarget.target === "index.openDailyNote" ? "📅" : "⚡") : "📄";
        if (parseSiYuanBlockId(linkInput)) return "📄";
        return "🌐";
    })();

    function handleLinkInput(): void {
        formError = "";
        scheduleSearch(linkInput);
    }

    function handleLinkFocus(): void {
        if (blurTimer) {
            clearTimeout(blurTimer);
            blurTimer = null;
        }
        linkFocused = true;
    }

    function handleLinkBlur(): void {
        blurTimer = setTimeout(() => {
            linkFocused = false;
        }, 150);
    }

    function handleLinkKeydown(ev: KeyboardEvent): void {
        if (showDropdown && candidates.length > 0) {
            if (ev.key === "ArrowDown") {
                ev.preventDefault();
                activeCandidateIdx = (activeCandidateIdx + 1) % candidates.length;
                return;
            }
            if (ev.key === "ArrowUp") {
                ev.preventDefault();
                activeCandidateIdx = (activeCandidateIdx - 1 + candidates.length) % candidates.length;
                return;
            }
            if (ev.key === "Enter") {
                ev.preventDefault();
                const picked = candidates[activeCandidateIdx];
                if (picked) selectCandidate(picked);
                return;
            }
        } else if (ev.key === "Enter") {
            ev.preventDefault();
            save();
        }
    }

    function selectCandidate(item: SearchCandidate): void {
        pickedTarget = {
            kind: item.kind,
            target: item.target,
            title: item.title,
            meta: item.meta
        };
        linkInput = "";
        searchDocs = [];
        linkFocused = false;
        formError = "";
        if (!labelTouched || !formLabel.trim()) {
            formLabel = item.title;
        }
        if (!iconTouched) {
            formIcon = item.iconIsImage || item.icon !== "📄" ? item.icon : "";
            formIconIsImage = item.iconIsImage;
        }
    }

    async function clearPickedTarget(): Promise<void> {
        pickedTarget = null;
        searchDocs = [];
        formError = "";
        await tick();
        linkInputEl?.focus();
    }

    function openNativeIconPicker(ev: MouseEvent): void {
        const trigger = ev.currentTarget as HTMLElement;
        const rect = trigger.getBoundingClientRect();
        openEmoji({
            position: { x: rect.left, y: rect.bottom + 6 },
            hideDynamicIcon: true,
            selectedCB: (rawEmoji: string) => {
                if (!rawEmoji) {
                    formIcon = "";
                    formIconIsImage = false;
                    iconTouched = false;
                    return;
                }
                const decoded = decodeDocIcon(rawEmoji);
                formIcon = decoded.text;
                formIconIsImage = decoded.isImage;
                iconTouched = true;
            }
        });
    }

    function close(): void {
        dispatch("close");
    }

    function save(): void {
        let finalKind: ShortcutKind;
        let finalTarget: string;
        let finalLabel = formLabel.trim();

        if (pickedTarget) {
            finalKind = pickedTarget.kind;
            finalTarget = pickedTarget.target;
            if (!finalLabel) finalLabel = pickedTarget.title;
        } else {
            const raw = linkInput.trim();
            if (!raw) {
                formError = ht("请输入网址，或搜索选择文档", "Enter a URL or pick a document");
                return;
            }
            const parsedId = parseSiYuanBlockId(raw);
            if (parsedId) {
                finalKind = "doc";
                finalTarget = parsedId;
                if (!finalLabel) finalLabel = ht("未命名文档", "Untitled");
            } else {
                const url = normalizeExternalUrl(raw);
                if (!url) {
                    formError = ht("请输入有效网址、块 ID，或从下拉结果中选择文档", "Enter a valid URL, block ID, or pick from results");
                    return;
                }
                finalKind = "url";
                finalTarget = url;
                if (!finalLabel) finalLabel = extractDisplayHost(url) || ht("外部链接", "Web Link");
            }
        }

        const preservedOpenMode =
            finalKind === "url" && editingItem?.kind === "url" && editingItem.openMode && editingItem.openMode !== "inherit"
                ? { openMode: editingItem.openMode }
                : {};
        const preservedCmdParams =
            finalKind === "cmd" && editingItem?.kind === "cmd" && editingItem.target === finalTarget && editingItem.cmdParams
                ? { cmdParams: editingItem.cmdParams }
                : {};

        dispatch("save", {
            id: editingItem?.id || `sc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            kind: finalKind,
            label: finalLabel,
            target: finalTarget,
            ...(formIcon.trim() ? { icon: formIcon.trim(), iconIsImage: formIconIsImage } : {}),
            ...preservedOpenMode,
            ...preservedCmdParams
        });
    }

    onMount(() => {
        void tick().then(() => (pickedTarget ? nameInputEl : linkInputEl)?.focus());
    });

    onDestroy(() => {
        if (searchDebounce) clearTimeout(searchDebounce);
        if (blurTimer) clearTimeout(blurTimer);
    });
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
    <div class="sc-modal-card indexos-home-modal-card indexos-glass-panel">
        <div class="indexos-home-modal-header">
            <span class="indexos-home-modal-title">
                {editingItem ? ht("编辑快捷方式", "Edit Shortcut") : ht("添加快捷方式", "Add Shortcut")}
            </span>
            <button type="button" class="indexos-home-modal-close" on:click={close} aria-label={ht("关闭", "Close")}>×</button>
        </div>

        <!-- 1. 名称与图标（调用思源原生图标选择器） -->
        <div class="indexos-home-field">
            <label class="indexos-home-label" for="home-sc-label">{ht("名称与图标", "Name & Icon")}</label>
            <div class="name-icon-row">
                <button
                    type="button"
                    class="icon-trigger-btn"
                    on:click={openNativeIconPicker}
                    title={ht("选择图标", "Choose icon")}
                    aria-label={ht("选择图标", "Choose icon")}
                >
                    {#if formIcon.trim()}
                        {#if formIconIsImage}
                            <img src={`/emojis/${formIcon}`} alt="" />
                        {:else}
                            <span>{formIcon}</span>
                        {/if}
                    {:else}
                        <span class="icon-auto-glyph">{autoPreviewIcon}</span>
                    {/if}
                </button>

                <input
                    bind:this={nameInputEl}
                    id="home-sc-label"
                    type="text"
                    class="indexos-glass-input grow"
                    placeholder={ht("名称（留空自动命名）", "Name (auto if empty)")}
                    bind:value={formLabel}
                    on:input={() => { labelTouched = Boolean(formLabel.trim()); }}
                    on:keydown={(ev) => { if (ev.key === "Enter") { ev.preventDefault(); save(); } }}
                />
            </div>
        </div>

        <!-- 2. 链接或搜索文档（输入后才触发搜索） -->
        <div class="indexos-home-field link-field">
            <label class="indexos-home-label" for="home-sc-link">{ht("链接或文档", "Link or Document")}</label>
            {#if pickedTarget}
                <div class="picked-target-pill">
                    <span class="picked-badge">{pickedTarget.kind === "cmd" ? "⚡" : "📄"}</span>
                    <span class="picked-main">
                        <span class="picked-title">{pickedTarget.title}</span>
                        <span class="picked-meta">{pickedTarget.meta}</span>
                    </span>
                    <button
                        type="button"
                        class="picked-clear-btn"
                        on:click={() => void clearPickedTarget()}
                        title={ht("更换目标", "Change target")}
                        aria-label={ht("更换目标", "Change target")}
                    >
                        ×
                    </button>
                </div>
            {:else}
                <input
                    bind:this={linkInputEl}
                    id="home-sc-link"
                    type="text"
                    class="indexos-glass-input"
                    autocomplete="off"
                    placeholder={ht("输入网址、块 ID，或输入关键词搜索文档…", "Paste URL, block ID, or type to search docs…")}
                    bind:value={linkInput}
                    on:input={handleLinkInput}
                    on:focus={handleLinkFocus}
                    on:blur={handleLinkBlur}
                    on:keydown={handleLinkKeydown}
                />
                {#if showDropdown}
                    <div class="link-dropdown" role="listbox">
                        {#if searchLoading && candidates.length === 0}
                            <div class="link-dropdown-empty">{ht("搜索中…", "Searching…")}</div>
                        {:else}
                            {#each candidates as item, idx (item.key)}
                                <button
                                    type="button"
                                    role="option"
                                    aria-selected={idx === activeCandidateIdx}
                                    class="link-dropdown-item"
                                    class:is-active={idx === activeCandidateIdx}
                                    on:mousedown|preventDefault={() => selectCandidate(item)}
                                    on:mouseenter={() => { activeCandidateIdx = idx; }}
                                >
                                    <span class="cand-icon">
                                        {#if item.iconIsImage}
                                            <img src={`/emojis/${item.icon}`} alt="" />
                                        {:else}
                                            {item.icon}
                                        {/if}
                                    </span>
                                    <span class="cand-title">{item.title}</span>
                                    <span class="cand-meta">{item.meta}</span>
                                </button>
                            {/each}
                        {/if}
                    </div>
                {/if}
            {/if}
        </div>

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
                <button type="button" class="indexos-pill-btn primary" on:click={save}>{ht("保存", "Save")}</button>
            </div>
        </div>
    </div>
</div>

<style>
    .sc-modal-card {
        width: min(400px, 100%);
        overflow: visible;
    }

    .link-field {
        position: relative;
        z-index: 20;
    }

    .picked-target-pill {
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 36px;
        padding: 4px 8px 4px 10px;
        border-radius: 10px;
        border: 1px solid var(--home-glass-border-strong);
        background: var(--home-chip-active-bg);
        box-sizing: border-box;
    }

    .picked-badge {
        font-size: 14px;
        flex-shrink: 0;
    }

    .picked-main {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: baseline;
        gap: 6px;
    }

    .picked-title {
        font-size: 13px;
        font-weight: 600;
        color: var(--home-text-hero);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .picked-meta {
        font-size: 11px;
        color: var(--home-text-sub);
        flex-shrink: 0;
    }

    .picked-clear-btn {
        width: 22px;
        height: 22px;
        border: none;
        border-radius: 6px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 14px;
        line-height: 1;
        cursor: pointer;
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transition: background 0.12s ease, color 0.12s ease;
    }

    .picked-clear-btn:hover {
        background: var(--home-glass-strong);
        color: var(--home-text-hero);
    }

    .link-dropdown {
        position: absolute;
        top: calc(100% + 5px);
        left: 0;
        right: 0;
        z-index: 30;
        max-height: 196px;
        overflow-y: auto;
        padding: 4px;
        border-radius: 11px;
        border: 1px solid var(--home-glass-border-strong);
        background: var(--home-dropdown-bg);
        backdrop-filter: blur(22px) saturate(1.7);
        -webkit-backdrop-filter: blur(22px) saturate(1.7);
        box-shadow: var(--home-glass-specular), 0 12px 28px -6px rgba(15, 36, 59, 0.22);
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    .link-dropdown-item {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        padding: 7px 9px;
        border: 1px solid transparent;
        border-radius: 8px;
        background: transparent;
        color: var(--indexos-text-main);
        text-align: left;
        font-size: 12.5px;
        cursor: pointer;
    }

    .link-dropdown-item.is-active,
    .link-dropdown-item:hover {
        background: var(--home-chip-active-bg);
        border-color: var(--home-glass-border);
    }

    .cand-icon {
        width: 18px;
        height: 18px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
    }

    .cand-icon img {
        width: 15px;
        height: 15px;
        object-fit: contain;
    }

    .cand-title {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: 500;
        color: var(--home-text-hero);
    }

    .cand-meta {
        flex-shrink: 0;
        font-size: 11px;
        color: var(--home-text-sub);
    }

    .link-dropdown-empty {
        padding: 10px;
        text-align: center;
        font-size: 12px;
        color: var(--home-text-sub);
    }

    .name-icon-row {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .grow {
        flex: 1;
        min-width: 0;
    }

    .icon-trigger-btn {
        width: 36px;
        height: 36px;
        border-radius: 10px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 16px;
        cursor: pointer;
        flex-shrink: 0;
        transition: border-color 0.14s ease, background 0.14s ease;
    }

    .icon-trigger-btn:hover {
        border-color: var(--indexos-accent-primary);
        background: var(--home-glass-strong);
    }

    .icon-trigger-btn img {
        width: 18px;
        height: 18px;
        object-fit: contain;
    }

    .icon-auto-glyph {
        opacity: 0.62;
    }
</style>
