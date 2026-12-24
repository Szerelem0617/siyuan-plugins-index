<script lang="ts">
    import { onMount } from "svelte";
    import { showMessage, type App } from "siyuan";
    import { commandRegistry } from "../command/registry/command-registry";
    import { dispatchCommand } from "../command/dispatcher/dispatcher-core";
    import {
        createDocWithOptionalTemplate,
        fetchOpenNotebooks,
        fetchWorkspaceTemplates,
        openTodayDailyNote,
        type WorkspaceNotebook,
        type WorkspaceTemplateItem
    } from "./root-data-source";

    type QuickActionKind = "daily-note" | "indexos-cmd" | "template-doc";

    export interface QuickActionItem {
        id: string;
        kind: QuickActionKind;
        label: string;
        icon: string;
        notebookId?: string;
        commandId?: string;
        templatePath?: string;
        docTitle?: string;
    }

    interface QuickActionsConfig {
        items?: QuickActionItem[];
    }

    export let app: App;
    export let content = "{}";
    export let setContent: ((next: string) => boolean) | undefined = undefined;

    const QUICK_ICONS = ["📅", "⚡", "📝", "✨", "🚀", "📚", "🧠", "🎯"];

    const DEFAULT_ITEMS: QuickActionItem[] = [
        {
            id: "qa-today-daily",
            kind: "daily-note",
            label: "打开今日日记",
            icon: "📅"
        }
    ];

    let items: QuickActionItem[] = [...DEFAULT_ITEMS];
    let runningId = "";
    let notebooks: WorkspaceNotebook[] = [];
    let templates: WorkspaceTemplateItem[] = [];
    let commands: { id: string; name: string }[] = [];

    let modalOpen = false;
    let editingId: string | null = null;
    let formKind: QuickActionKind = "daily-note";
    let formLabel = "";
    let formIcon = "⚡";
    let formNotebookId = "";
    let formCommandId = "";
    let formTemplatePath = "";
    let formDocTitle = "";
    let formError = "";

    function parseConfig(raw: string): void {
        try {
            const p = JSON.parse(raw || "{}") as QuickActionsConfig;
            if (p && Array.isArray(p.items)) {
                items = p.items.filter(it => it && it.id && it.kind && it.label);
            }
        } catch {
            // keep defaults
        }
    }

    function persistConfig(): void {
        setContent?.(JSON.stringify({ items }));
    }

    async function loadOptions(): Promise<void> {
        const [nbs, tpls] = await Promise.all([
            fetchOpenNotebooks(),
            fetchWorkspaceTemplates()
        ]);
        notebooks = nbs;
        templates = tpls;
        commands = commandRegistry.getAllCommands().map(c => ({
            id: c.id,
            name: c.name || c.id
        }));
    }

    async function executeAction(item: QuickActionItem): Promise<void> {
        if (runningId) return;
        runningId = item.id;
        try {
            if (item.kind === "daily-note") {
                const res = await openTodayDailyNote(app, item.notebookId);
                if (!res.ok) showMessage(`打开今日日记失败：${res.error || "未知错误"}`, 3000, "error");
            } else if (item.kind === "indexos-cmd") {
                if (!item.commandId) {
                    showMessage("该动作尚未绑定命令", 2500, "error");
                    return;
                }
                const res = await dispatchCommand(item.commandId, undefined, { executionMode: "foreground" });
                if (!res.success) {
                    showMessage(`命令执行失败：${res.detail || "未知错误"}`, 3000, "error");
                }
            } else if (item.kind === "template-doc") {
                const res = await createDocWithOptionalTemplate(
                    app,
                    item.notebookId || "",
                    item.docTitle || item.label,
                    item.templatePath
                );
                if (!res.ok) showMessage(`新建文档失败：${res.error || "未知错误"}`, 3000, "error");
            }
        } finally {
            runningId = "";
        }
    }

    function openAddModal(): void {
        editingId = null;
        formKind = "daily-note";
        formLabel = "";
        formIcon = "⚡";
        formNotebookId = "";
        formCommandId = "";
        formTemplatePath = "";
        formDocTitle = "";
        formError = "";
        modalOpen = true;
        void loadOptions();
    }

    function openEditModal(item: QuickActionItem, ev: MouseEvent): void {
        ev.stopPropagation();
        editingId = item.id;
        formKind = item.kind;
        formLabel = item.label;
        formIcon = item.icon || "⚡";
        formNotebookId = item.notebookId || "";
        formCommandId = item.commandId || "";
        formTemplatePath = item.templatePath || "";
        formDocTitle = item.docTitle || "";
        formError = "";
        modalOpen = true;
        void loadOptions();
    }

    function saveItem(): void {
        if (formKind === "indexos-cmd" && !formCommandId) {
            formError = "请选择要执行的 IndexOS 命令";
            return;
        }
        const defaultLabel =
            formKind === "daily-note"
                ? "打开今日日记"
                : formKind === "indexos-cmd"
                    ? (commands.find(c => c.id === formCommandId)?.name || formCommandId)
                    : (formDocTitle.trim() || "新建模板文档");

        const entry: QuickActionItem = {
            id: editingId || `qa-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
            kind: formKind,
            label: formLabel.trim() || defaultLabel,
            icon: formIcon.trim() || "⚡",
            ...(formNotebookId ? { notebookId: formNotebookId } : {}),
            ...(formKind === "indexos-cmd" ? { commandId: formCommandId } : {}),
            ...(formKind === "template-doc" && formTemplatePath ? { templatePath: formTemplatePath } : {}),
            ...(formKind === "template-doc" && formDocTitle.trim() ? { docTitle: formDocTitle.trim() } : {})
        };

        if (editingId) {
            items = items.map(it => (it.id === editingId ? entry : it));
        } else {
            items = [...items, entry];
        }
        persistConfig();
        modalOpen = false;
    }

    function deleteEditing(): void {
        if (!editingId) return;
        items = items.filter(it => it.id !== editingId);
        persistConfig();
        modalOpen = false;
    }

    function moveEditing(delta: -1 | 1): void {
        if (!editingId) return;
        const idx = items.findIndex(it => it.id === editingId);
        const nextIdx = idx + delta;
        if (idx === -1 || nextIdx < 0 || nextIdx >= items.length) return;
        const copy = [...items];
        const [moved] = copy.splice(idx, 1);
        copy.splice(nextIdx, 0, moved);
        items = copy;
        persistConfig();
    }

    function kindBadge(kind: QuickActionKind): string {
        if (kind === "daily-note") return "日记";
        if (kind === "indexos-cmd") return "命令";
        return "模板";
    }

    function portalToBody(node: HTMLElement) {
        document.body.appendChild(node);
        return { destroy() { node.remove(); } };
    }

    function handleModalKeydown(ev: KeyboardEvent): void {
        ev.stopPropagation();
        if (ev.key === "Escape") {
            ev.preventDefault();
            modalOpen = false;
        }
    }

    export function refresh(): void {
        void loadOptions();
    }

    parseConfig(content);

    onMount(() => {
        void loadOptions();
    });
</script>

<div class="qa-panel indexos-glass-panel">
    <div class="qa-header">
        <span class="qa-title">⚡ 快捷动作</span>
        <button
            type="button"
            class="qa-add-btn"
            on:click={openAddModal}
            title="添加快捷动作"
            aria-label="添加快捷动作"
        >
            +
        </button>
    </div>

    <div class="qa-list">
        {#if items.length === 0}
            <div class="qa-empty">点击右上角 <strong>+</strong> 添加常用动作（今日日记 / IndexOS 命令 / 模板建页）</div>
        {:else}
            {#each items as item (item.id)}
                <div class="qa-slot">
                    <button
                        type="button"
                        class="qa-chip"
                        disabled={runningId === item.id}
                        on:click={() => void executeAction(item)}
                        title={item.label}
                    >
                        <span class="qa-icon">{item.icon || "⚡"}</span>
                        <span class="qa-label">{item.label}</span>
                        <span class="qa-kind">{kindBadge(item.kind)}</span>
                    </button>
                    <button
                        type="button"
                        class="qa-edit-btn"
                        on:click={(ev) => openEditModal(item, ev)}
                        title="编辑或移除动作"
                        aria-label={`编辑 ${item.label}`}
                    >
                        ⋯
                    </button>
                </div>
            {/each}
        {/if}
    </div>
</div>

{#if modalOpen}
    <div
        use:portalToBody
        class="modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label={editingId ? "编辑快捷动作" : "添加快捷动作"}
        tabindex="-1"
        on:click|self={() => { modalOpen = false; }}
        on:keydown={handleModalKeydown}
    >
        <div class="modal-card indexos-glass-panel">
            <div class="modal-header">
                <span class="modal-title">{editingId ? "编辑快捷动作" : "添加快捷动作"}</span>
                <button type="button" class="modal-close" on:click={() => { modalOpen = false; }}>×</button>
            </div>

            <div class="kind-tabs">
                <button type="button" class="kind-tab" class:active={formKind === "daily-note"} on:click={() => { formKind = "daily-note"; formError = ""; }}>
                    📅 今日日记
                </button>
                <button type="button" class="kind-tab" class:active={formKind === "indexos-cmd"} on:click={() => { formKind = "indexos-cmd"; formError = ""; }}>
                    ⚡ IndexOS 命令
                </button>
                <button type="button" class="kind-tab" class:active={formKind === "template-doc"} on:click={() => { formKind = "template-doc"; formError = ""; }}>
                    📝 模板建页
                </button>
            </div>

            {#if formKind === "daily-note" || formKind === "template-doc"}
                <div class="field-group">
                    <label class="field-label" for="qa-nb">目标笔记本</label>
                    <select id="qa-nb" class="glass-input" bind:value={formNotebookId}>
                        <option value="">自动（{notebooks[0]?.name || "首个已打开笔记本"}）</option>
                        {#each notebooks as nb (nb.id)}
                            <option value={nb.id}>{nb.name}</option>
                        {/each}
                    </select>
                </div>
            {/if}

            {#if formKind === "indexos-cmd"}
                <div class="field-group">
                    <label class="field-label" for="qa-cmd">选择 IndexOS 命令</label>
                    <select id="qa-cmd" class="glass-input" bind:value={formCommandId}>
                        <option value="">请选择命令…</option>
                        {#each commands as cmd (cmd.id)}
                            <option value={cmd.id}>{cmd.name}</option>
                        {/each}
                    </select>
                </div>
            {/if}

            {#if formKind === "template-doc"}
                <div class="field-group">
                    <label class="field-label" for="qa-tpl">选择思源模板（可选）</label>
                    <select id="qa-tpl" class="glass-input" bind:value={formTemplatePath}>
                        <option value="">不套用模板（空白文档）</option>
                        {#each templates as tpl (tpl.path)}
                            <option value={tpl.path}>{tpl.name}</option>
                        {/each}
                    </select>
                </div>
                <div class="field-group">
                    <label class="field-label" for="qa-doctitle">新文档标题 / 路径（支持 {"{{date}}"}）</label>
                    <input
                        id="qa-doctitle"
                        type="text"
                        class="glass-input"
                        placeholder={"如 会议纪要/{{date}} 或 周报 {{date}}"}
                        bind:value={formDocTitle}
                    />
                </div>
            {/if}

            <div class="field-row">
                <div class="field-group grow">
                    <label class="field-label" for="qa-label">按钮显示名称</label>
                    <input id="qa-label" type="text" class="glass-input" placeholder="留空自动命名" bind:value={formLabel} />
                </div>
                <div class="field-group icon-field">
                    <label class="field-label" for="qa-icon">图标</label>
                    <input id="qa-icon" type="text" class="glass-input center" bind:value={formIcon} />
                </div>
            </div>

            <div class="quick-icons">
                {#each QUICK_ICONS as emoji}
                    <button
                        type="button"
                        class="quick-icon-btn"
                        class:active={formIcon === emoji}
                        on:click={() => { formIcon = emoji; }}
                    >
                        {emoji}
                    </button>
                {/each}
            </div>

            {#if formError}
                <div class="form-error">{formError}</div>
            {/if}

            <div class="modal-footer">
                {#if editingId}
                    <div class="left-acts">
                        <button type="button" class="pill-btn danger" on:click={deleteEditing}>删除</button>
                        <button type="button" class="pill-btn" on:click={() => moveEditing(-1)} title="左移">←</button>
                        <button type="button" class="pill-btn" on:click={() => moveEditing(1)} title="右移">→</button>
                    </div>
                {:else}
                    <div></div>
                {/if}
                <div class="right-acts">
                    <button type="button" class="pill-btn" on:click={() => { modalOpen = false; }}>取消</button>
                    <button type="button" class="pill-btn primary" on:click={saveItem}>保存</button>
                </div>
            </div>
        </div>
    </div>
{/if}

<style>
    .qa-panel {
        padding: 13px 16px 15px;
        display: flex;
        flex-direction: column;
        gap: 11px;
        user-select: none;
        font-family: var(--b3-font-family);
    }

    .qa-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
    }

    .qa-title {
        font-size: 13px;
        font-weight: 600;
        color: var(--home-text-hero);
    }

    .qa-add-btn {
        width: 24px;
        height: 24px;
        border-radius: 999px;
        border: 1px dashed var(--home-glass-border-strong);
        background: var(--home-glass-soft);
        color: var(--home-text-sub);
        font-size: 15px;
        line-height: 1;
        cursor: pointer;
    }

    .qa-add-btn:hover {
        border-style: solid;
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
    }

    .qa-list {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }

    .qa-slot {
        position: relative;
        display: inline-flex;
    }

    .qa-chip {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        height: 36px;
        padding: 0 13px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border-strong);
        background: var(--home-glass-strong);
        box-shadow: var(--home-glass-specular);
        color: var(--home-text-hero);
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
        transition: border-color 0.16s ease, transform 0.14s ease, box-shadow 0.16s ease;
    }

    .qa-chip:hover:not(:disabled) {
        border-color: var(--indexos-accent-primary);
        box-shadow: var(--home-glass-specular), var(--home-glass-shadow-hover);
        transform: translateY(-1px);
    }

    .qa-chip:disabled {
        opacity: 0.6;
        cursor: progress;
    }

    .qa-icon {
        font-size: 14px;
        line-height: 1;
    }

    .qa-kind {
        font-size: 10px;
        font-weight: 600;
        padding: 1px 6px;
        border-radius: 999px;
        background: var(--home-chip-active-bg);
        color: var(--indexos-accent-badge-text);
    }

    .qa-edit-btn {
        position: absolute;
        top: -5px;
        right: -5px;
        width: 18px;
        height: 18px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--home-text-sub);
        font-size: 10px;
        line-height: 1;
        cursor: pointer;
        opacity: 0;
        transition: opacity 0.15s ease;
    }

    .qa-slot:hover .qa-edit-btn,
    .qa-edit-btn:focus-visible {
        opacity: 1;
    }

    .qa-empty {
        font-size: 12px;
        color: var(--home-text-sub);
        padding: 6px 0;
    }

    .modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: 1000;
        background: rgba(11, 20, 38, 0.28);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
    }

    .modal-card {
        width: min(440px, 100%);
        padding: 18px 20px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        background: var(--home-dropdown-bg);
    }

    .modal-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
    }

    .modal-title {
        font-size: 15px;
        font-weight: 700;
        color: var(--indexos-text-main);
    }

    .modal-close {
        width: 26px;
        height: 26px;
        border: none;
        border-radius: 999px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 18px;
        cursor: pointer;
    }

    .kind-tabs {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 5px;
        padding: 3px;
        border-radius: 11px;
        background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-border);
    }

    .kind-tab {
        height: 29px;
        border: none;
        border-radius: 8px;
        background: transparent;
        color: var(--home-text-sub);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
    }

    .kind-tab.active {
        background: var(--home-glass-strong);
        color: var(--indexos-accent-primary);
        box-shadow: 0 2px 6px rgba(40, 81, 127, 0.10);
    }

    .field-group {
        display: flex;
        flex-direction: column;
        gap: 5px;
    }

    .field-row {
        display: flex;
        gap: 10px;
    }

    .field-group.grow {
        flex: 1;
        min-width: 0;
    }

    .field-group.icon-field {
        width: 84px;
        flex-shrink: 0;
    }

    .field-label {
        font-size: 11.5px;
        font-weight: 600;
        color: var(--home-text-sub);
    }

    .glass-input {
        height: 33px;
        padding: 0 10px;
        border-radius: 9px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-strong);
        color: var(--indexos-text-main);
        font-size: 12.5px;
        outline: none;
        box-sizing: border-box;
        width: 100%;
    }

    .glass-input.center {
        text-align: center;
    }

    .quick-icons {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
    }

    .quick-icon-btn {
        width: 30px;
        height: 30px;
        border-radius: 8px;
        border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft);
        cursor: pointer;
        font-size: 14px;
    }

    .quick-icon-btn.active {
        border-color: var(--indexos-accent-primary);
        background: var(--home-chip-active-bg);
    }

    .form-error {
        font-size: 12px;
        color: var(--indexos-status-error);
    }

    .modal-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }

    .left-acts,
    .right-acts {
        display: flex;
        gap: 6px;
    }

    .pill-btn {
        height: 30px;
        padding: 0 13px;
        border-radius: 999px;
        border: 1px solid var(--home-glass-border-strong);
        background: var(--home-glass-soft);
        color: var(--indexos-text-main);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
    }

    .pill-btn.primary {
        background: var(--indexos-accent-primary);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-btn-primary-text);
    }

    .pill-btn.danger {
        color: var(--indexos-status-error);
        border-color: rgba(220, 38, 38, 0.35);
    }
</style>
