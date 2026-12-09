<script lang="ts">
    import { onMount } from "svelte";
    import { refreshSupertagRegistry } from "../../command/utils/sync-service";
    import { showMessage, confirm } from "siyuan";
    import { commandRegistry } from "../../command/registry/command-registry";
    import { encodeBtnHref } from "../../command/global-registration/inline-button";
    import { openConfigForCommand, openRegistryCommandSelectorDialog, openCustomUserCommandDialog } from "../../command/av-interaction/command-db-handler";
    import { openCompositeEditor, openCompositeEditorForRow } from "../../command/composite/manager";
    import { i18n } from "../../../shared/utils";
    import { dispatchCommand } from "../../command/command-dispatcher";
    import { getSeedCommandRows } from "../../command/indexos/seed-data";
    import { COMMAND_BINDINGS } from "../../command/registration";

    let loading = true;
    export let searchQuery = "";

    interface CmdCard {
        id: string;
        name: string;
        description: string;
        category: "atomic" | "composite";
        isDefault: boolean;
        params?: any[];
        outputs?: any[];
        inputMapping?: string;
        outputMapping?: string;
        rowId?: string;
        script?: string;
    }

    let commandsList: CmdCard[] = [];

    async function loadData() {
        loading = true;
        try {
            const seedRows = getSeedCommandRows();
            const seedMap = new Map(seedRows.map(r => [r.commandID, r]));
            const map = new Map<string, CmdCard>();

            // 1. 优先从 SQLite command-db 读取当前已装载/导入的命令 (单一真理源)
            let hasDbRows = false;
            try {
                const { initSystemTables } = await import("../../command/indexos/command-sqlite");
                await initSystemTables();
                const { getSqliteEngine } = await import("../sqlite-manager");
                const { db } = await getSqliteEngine();
                const pragma = db.exec(`PRAGMA table_info("command-db");`);
                const cols = (pragma[0]?.values || []).map((v: any) => String(v[1]));
                const hasComposite = cols.includes("Composite");
                const selectSql = hasComposite
                    ? `SELECT rowID, "主键", "Command ID", "Input", "Output", "Composite" FROM "command-db";`
                    : `SELECT rowID, "主键", "Command ID", "Input", "Output" FROM "command-db";`;
                const sqlRes = db.exec(selectSql);
                if (sqlRes.length > 0 && sqlRes[0].values.length > 0) {
                    hasDbRows = true;
                    for (const r of sqlRes[0].values) {
                        const rowID = String(r[0]);
                        const label = String(r[1] || "");
                        const commandID = String(r[2] || "");
                        const inputMapping = String(r[3] || "");
                        const outputMapping = String(r[4] || "");
                        const script = hasComposite ? String(r[5] || "") : "";
                        if (commandID) {
                            const isComposite = commandID.startsWith("composite.") || commandID.startsWith("pipeline.") || Boolean(script && script.trim());
                            const def = commandRegistry.getCommand(commandID);
                            map.set(commandID, {
                                id: commandID,
                                name: label || def?.name || commandID,
                                description: def?.description || (isComposite ? "多步骤工作流与管道编排" : "原生原子系统操作"),
                                category: isComposite ? "composite" : "atomic",
                                isDefault: seedMap.has(commandID),
                                params: def?.params || [],
                                outputs: def?.outputs || [],
                                inputMapping,
                                outputMapping,
                                rowId: rowID,
                                script: script || undefined
                            });
                        }
                    }
                }
            } catch (_) {}

            // 2. 若 SQLite 尚未有数据，加载系统默认种子命令
            if (!hasDbRows) {
                for (const row of seedRows) {
                    const isComposite = row.commandID.startsWith("composite.") || row.commandID.startsWith("pipeline.");
                    const def = commandRegistry.getCommand(row.commandID);
                    const binding = Object.values(COMMAND_BINDINGS).find(b => b.commandRef === row.commandID || b.methodName === row.label);
                    map.set(row.commandID, {
                        id: row.commandID,
                        name: binding?.methodName || row.label || def?.name || row.commandID,
                        description: def?.description || (isComposite ? "多步骤工作流与管道编排" : "原生原子系统操作"),
                        category: isComposite ? "composite" : "atomic",
                        isDefault: true,
                        params: def?.params || [],
                        outputs: def?.outputs || [],
                        inputMapping: binding?.inputMapping || row.inputMapping,
                        outputMapping: binding?.outputMapping || row.outputMapping,
                        rowId: row.rowID
                    });
                }
            }

            // 3. 补充运行时注册的复合命令 / 自定义 user. 命令（如未同步进 db）
            for (const c of commandRegistry.getAllCommands()) {
                const isCustomRuntime = c.id.startsWith("composite.") || c.id.startsWith("pipeline.") || c.id.startsWith("user.");
                if (isCustomRuntime && !map.has(c.id)) {
                    const isComposite = c.id.startsWith("composite.") || c.id.startsWith("pipeline.");
                    map.set(c.id, {
                        id: c.id,
                        name: c.name || c.id,
                        description: c.description || (isComposite ? "多步骤工作流与管道编排" : "自定义用户命令"),
                        category: isComposite ? "composite" : "atomic",
                        isDefault: false,
                        params: c.params || [],
                        outputs: c.outputs || []
                    });
                }
            }

            commandsList = Array.from(map.values()).sort((a, b) => {
                if (a.category !== b.category) return a.category === "composite" ? -1 : 1;
                return a.name.localeCompare(b.name, "zh");
            });
        } catch (e) {
            console.error("[CommandsPanel] Failed to load commands:", e);
            commandsList = [];
        } finally {
            loading = false;
        }
    }

    function formatCmdLinkLabel(name: string): string {
        const clean = name.trim();
        return /^[\p{Extended_Pictographic}\u2600-\u27BF]/u.test(clean) ? clean : `⚡ ${clean}`;
    }

    function copyButtonLink(card: CmdCard) {
        if (!card.id) return;
        try {
            const href = encodeBtnHref({ command: card.id });
            const markdown = `[${formatCmdLinkLabel(card.name)}](${href})`;
            navigator.clipboard.writeText(markdown).then(() => {
                showMessage(`📋 已复制命令按钮链接: ${card.name}`);
            }).catch(err => {
                console.error("Failed to copy link:", err);
                showMessage("复制链接失败", 5000, "error");
            });
        } catch (e: any) {
            console.error("Failed to copy button link:", e);
            showMessage(`复制出错: ${e.message}`, 5000, "error");
        }
    }

    async function handleRunCommand(card: CmdCard) {
        try {
            showMessage(`⚡ 正在执行命令: ${card.name}...`, 2000, "info");
            await dispatchCommand(card.id, {}, { blockEl: document.body, protyleEl: null });
            showMessage(`✓ 命令 "${card.name}" 执行成功`, 3000);
        } catch (e: any) {
            console.error("Execute command test error:", e);
            showMessage(`执行失败: ${e.message || e}`, 4000, "error");
        }
    }

    function handleConfigureCommand(card: CmdCard) {
        if (card.category === "composite") {
            if (card.rowId) {
                openCompositeEditorForRow(card.rowId, card.script || "", "steps", () => loadData());
            } else {
                openCompositeEditor("steps", () => loadData());
            }
        } else {
            const def = commandRegistry.getCommand(card.id) || { name: card.name, params: card.params, outputs: card.outputs };
            openConfigForCommand(def, card.name);
        }
    }

    function handleCreateComposite() {
        openCompositeEditor("steps", () => loadData());
    }

    function handleImportCommand() {
        openRegistryCommandSelectorDialog(() => loadData());
    }

    function handleCreateAtomicCommand() {
        openCustomUserCommandDialog(() => loadData());
    }

    let editingCardId: string | null = null;
    let editingName = "";

    function startRename(card: CmdCard) {
        if (card.isDefault) return;
        editingCardId = card.id;
        editingName = card.name;
    }

    function cancelRename() {
        editingCardId = null;
        editingName = "";
    }

    async function commitRename(card: CmdCard) {
        if (editingCardId !== card.id) return;
        const trimmed = editingName.trim();
        editingCardId = null;
        if (!trimmed || trimmed === card.name) return;

        try {
            const { initSystemTables, saveMetaToStorage } = await import("../../command/indexos/command-sqlite");
            await initSystemTables();
            const { getSqliteEngine } = await import("../sqlite-manager");
            const { db } = await getSqliteEngine();

            if (card.rowId) {
                db.run(`UPDATE "command-db" SET "主键" = ?, _updated = ? WHERE rowID = ?;`, [trimmed, Date.now(), card.rowId]);
            } else {
                db.run(`UPDATE "command-db" SET "主键" = ?, _updated = ? WHERE "Command ID" = ?;`, [trimmed, Date.now(), card.id]);
            }

            const def = commandRegistry.getCommand(card.id);
            if (def) {
                def.name = trimmed;
            }

            await saveMetaToStorage();
            await refreshSupertagRegistry();
            window.dispatchEvent(new CustomEvent("index-plugin-refresh-commands"));
            await loadData();
            showMessage(`✓ 已重命名为: ${trimmed}`);
        } catch (e: any) {
            console.error("[CommandsPanel] 重命名命令失败:", e);
            showMessage(`重命名失败: ${e.message || e}`, 4000, "error");
        }
    }

    function handleDeleteCommand(card: CmdCard) {
        if (card.isDefault) return;
        confirm(
            "确认删除命令",
            `确定要删除「${card.name}」(${card.id}) 吗？删除后将从命令管理与快捷入口中移除。`,
            async () => {
                try {
                    const { getSqliteEngine } = await import("../sqlite-manager");
                    const { db } = await getSqliteEngine();

                    if (card.rowId) {
                        db.run(`DELETE FROM "command-db" WHERE rowID = ?;`, [card.rowId]);
                    }
                    db.run(`DELETE FROM "command-db" WHERE "Command ID" = ?;`, [card.id]);

                    if (card.id.startsWith("composite.") || card.id.startsWith("pipeline.") || card.id.startsWith("user.")) {
                        commandRegistry.unregisterCommand(card.id);
                    }

                    const { saveMetaToStorage } = await import("../../command/indexos/command-sqlite");
                    await saveMetaToStorage();
                    await refreshSupertagRegistry();
                    await loadData();
                    showMessage(`✓ 已删除命令: ${card.name}`);
                } catch (e: any) {
                    console.error("[CommandsPanel] 删除命令失败:", e);
                    showMessage(`删除失败: ${e.message || e}`, 4000, "error");
                }
            }
        );
    }

    $: filteredList = commandsList.filter(card => {
        if (!searchQuery.trim()) return true;
        const q = searchQuery.toLowerCase().trim();
        return card.name.toLowerCase().includes(q) ||
               card.id.toLowerCase().includes(q) ||
               card.description.toLowerCase().includes(q);
    });

    onMount(() => {
        loadData();
    });
</script>

<div class="commands-db-panel" style="display: flex; flex-direction: column; gap: 12px; height: 100%;">
    <!-- 命令列表 / 卡片网格 -->
    <div style="flex: 1; overflow-y: auto; min-height: 0;">
        {#if loading}
            <div class="fn__flex-center" style="height: 120px;">
                <span class="loading fn__flex-center">
                    <svg class="fn__rotate" style="width: 24px; height: 24px;"><use xlink:href="#iconRefresh"></use></svg>
                </span>
            </div>
        {:else}
            <div class="cmd-cards-grid">
                <!-- 第一张卡片：操作卡片 (Action Card) -->
                <div class="cmd-item-card cmd-action-card cmd-action-card--gold">
                    <div class="cmd-card-header">
                        <div class="fn__flex" style="align-items: center; gap: 6px;">
                            <span class="cmd-icon-badge cmd-icon-badge--gold" title="命令管理控制台">
                                <svg style="width: 13px; height: 13px; fill: currentColor;"><use xlink:href="#iconSettings"></use></svg>
                            </span>
                            <span class="cmd-name-label">命令管理</span>
                        </div>
                    </div>
                    <div class="cmd-card-body">
                        <div class="cmd-desc-text">
                            从系统内置注册表导入指令，或创建原子命令与多步骤复合命令。
                        </div>
                    </div>
                    <div class="cmd-card-actions cmd-card-actions--action">
                        <button
                            class="indexos-btn-bordered cmd-action-btn cmd-action-btn--gold"
                            title="从系统内置注册表导入命令"
                            on:click={handleImportCommand}
                        >
                            <svg class="cmd-action-icon"><use xlink:href="#iconInbox"></use></svg>
                            <span>导入</span>
                        </button>
                        <button
                            class="indexos-btn-bordered cmd-action-btn cmd-action-btn--gold"
                            title="创建新的原子命令"
                            on:click={handleCreateAtomicCommand}
                        >
                            <svg class="cmd-action-icon"><use xlink:href="#iconAdd"></use></svg>
                            <span>创建</span>
                        </button>
                        <button
                            class="indexos-btn-bordered cmd-action-btn cmd-action-btn--gold"
                            title="创建多步骤流式复合命令管道"
                            on:click={handleCreateComposite}
                        >
                            <svg class="cmd-action-icon"><use xlink:href="#iconAdd"></use></svg>
                            <span>复合命令</span>
                        </button>
                    </div>
                </div>

                {#if filteredList.length === 0}
                    <div class="fn__flex-column fn__flex-center" style="grid-column: 1 / -1; height: 120px; color: var(--b3-theme-on-surface-light);">
                        <p style="font-size: 13px;">未找到匹配的命令</p>
                    </div>
                {/if}

                {#each filteredList as card}
                    <div class="cmd-item-card">
                        <!-- 卡片头部：图标 + 标题(非系统命令支持重命名) + 分类徽标 + 删除按钮 -->
                        <div class="cmd-card-header">
                            <div class="fn__flex" style="align-items: center; gap: 6px; overflow: hidden; flex: 1; min-width: 0;">
                                <span
                                    class="cmd-icon-badge {card.category === 'composite' ? 'cmd-icon-badge--composite' : 'cmd-icon-badge--atomic'}"
                                    title={card.category === 'composite' ? '复合命令管道' : '原子命令'}
                                >
                                    {#if card.category === 'composite'}
                                        <svg viewBox="0 0 24 24" style="width: 14px; height: 14px;" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                            <circle cx="6" cy="6" r="2.5"></circle>
                                            <circle cx="6" cy="18" r="2.5"></circle>
                                            <circle cx="18" cy="12" r="2.5"></circle>
                                            <path d="M8.5 7.2L15.5 10.8M8.5 16.8L15.5 13.2"></path>
                                        </svg>
                                    {:else}
                                        ⚡
                                    {/if}
                                </span>
                                {#if editingCardId === card.id}
                                    <!-- svelte-ignore a11y-autofocus -->
                                    <input
                                        type="text"
                                        class="cmd-rename-input"
                                        bind:value={editingName}
                                        autofocus
                                        on:keydown={(e) => {
                                            if (e.key === 'Enter') commitRename(card);
                                            else if (e.key === 'Escape') cancelRename();
                                        }}
                                        on:blur={() => commitRename(card)}
                                    />
                                {:else}
                                    <span
                                        class="cmd-name-label"
                                        title={card.isDefault ? card.name : `${card.name}（双击可重命名）`}
                                        on:dblclick={() => startRename(card)}
                                    >
                                        {card.name}
                                    </span>
                                    {#if !card.isDefault}
                                        <button
                                            type="button"
                                            class="cmd-rename-btn"
                                            title="重命名命令"
                                            on:click|stopPropagation={() => startRename(card)}
                                        >
                                            <svg style="width: 11px; height: 11px; fill: currentColor;"><use xlink:href="#iconEdit"></use></svg>
                                        </button>
                                    {/if}
                                {/if}
                            </div>

                            {#if !card.isDefault}
                                <div class="fn__flex" style="align-items: center; gap: 4px; flex-shrink: 0;">
                                    <button
                                        type="button"
                                        class="cmd-delete-btn"
                                        title="删除此非默认命令"
                                        on:click|stopPropagation={() => handleDeleteCommand(card)}
                                    >
                                        ✕
                                    </button>
                                </div>
                            {/if}
                        </div>

                        <!-- 卡片中部：ID + 描述 -->
                        <div class="cmd-card-body">
                            <div class="cmd-id-code" title={card.id}>
                                {card.id}
                            </div>
                            <div class="cmd-desc-text" title={card.description}>
                                {card.description}
                            </div>
                            
                            <!-- 参数提示 -->
                            {#if card.params && card.params.length > 0}
                                <div class="fn__flex" style="gap: 4px; flex-wrap: wrap; margin-top: 2px;">
                                    <span class="param-chip" title="支持参数自定义配置">
                                        ⚙️ {card.params.length} 个参数
                                    </span>
                                </div>
                            {/if}
                        </div>

                        <!-- 卡片底部操作栏 -->
                        <div class="cmd-card-actions">
                            <button
                                class="indexos-btn-bordered"
                                style="font-size: 11px; padding: 2px 7px;"
                                title="复制可粘贴于笔记中的 Markdown 命令按钮链接"
                                on:click={() => copyButtonLink(card)}
                            >
                                <svg style="width: 11px; height: 11px; fill: currentColor;"><use xlink:href="#iconLink"></use></svg>
                                <span>复制链接</span>
                            </button>

                            {#if (card.params && card.params.length > 0) || card.category === 'composite'}
                                <button
                                    class="indexos-btn-bordered"
                                    style="font-size: 11px; padding: 2px 7px;"
                                    title="配置参数映射与执行规则"
                                    on:click={() => handleConfigureCommand(card)}
                                >
                                    <svg style="width: 11px; height: 11px; fill: currentColor;"><use xlink:href="#iconSettings"></use></svg>
                                    <span>配置</span>
                                </button>
                            {/if}

                            <button
                                class="indexos-btn-bordered"
                                style="font-size: 11px; padding: 2px 7px; color: var(--indexos-accent-primary); border-color: rgba(59, 130, 246, 0.4);"
                                title="在当前环境测试执行此命令"
                                on:click={() => handleRunCommand(card)}
                            >
                                <svg style="width: 11px; height: 11px; fill: currentColor;"><use xlink:href="#iconPlay"></use></svg>
                                <span>运行</span>
                            </button>
                        </div>
                    </div>
                {/each}
            </div>
        {/if}
    </div>
</div>

<style>
    .cmd-cards-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
        gap: 12px;
        align-content: start;
        padding: 2px;
    }
    .cmd-item-card {
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        padding: 12px;
        background: var(--indexos-bg-base, var(--b3-theme-surface));
        border: 1px solid var(--indexos-border-subtle, var(--b3-border-color));
        border-radius: var(--indexos-radius-md, 8px);
        transition: all 0.2s ease;
        gap: 10px;
        min-height: 120px;
    }
    .cmd-item-card:hover {
        border-color: var(--indexos-accent-primary, #3B82F6);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
        transform: translateY(-1px);
    }
    .cmd-action-card--gold {
        border: 1.5px solid var(--indexos-detached-gold-border, rgba(217, 167, 74, 0.60)) !important;
        background: var(--indexos-detached-gold-bg, rgba(217, 167, 74, 0.09)) !important;
        box-shadow: 0 2px 10px var(--indexos-detached-gold-glow, rgba(217, 167, 74, 0.15));
    }
    .cmd-action-card--gold:hover {
        border-color: var(--indexos-detached-gold, #D9A74A) !important;
        box-shadow: 0 4px 14px var(--indexos-detached-gold-glow, rgba(217, 167, 74, 0.28));
    }
    .cmd-icon-badge--gold {
        background: rgba(217, 167, 74, 0.16);
        color: var(--indexos-detached-gold, #D9A74A);
    }
    .indexos-tag-badge--gold {
        background: rgba(217, 167, 74, 0.14);
        color: var(--indexos-detached-gold, #D9A74A);
        border: 1px solid rgba(217, 167, 74, 0.45);
    }
    .cmd-action-btn--gold {
        color: var(--indexos-detached-gold, #D9A74A) !important;
        border-color: var(--indexos-detached-gold-border, rgba(217, 167, 74, 0.60)) !important;
        background: transparent !important;
    }
    .cmd-action-btn--gold:hover {
        background: var(--indexos-detached-gold-bg, rgba(217, 167, 74, 0.12)) !important;
        border-color: var(--indexos-detached-gold, #D9A74A) !important;
    }
    .cmd-rename-btn {
        appearance: none;
        border: none;
        background: transparent;
        color: var(--indexos-text-muted, var(--b3-theme-on-surface-light));
        padding: 2px 4px;
        border-radius: 4px;
        cursor: pointer;
        opacity: 0.55;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        transition: all 0.15s ease;
    }
    .cmd-rename-btn:hover {
        opacity: 1;
        color: var(--indexos-accent-primary, #3B82F6);
        background: var(--indexos-bg-highlight, rgba(59, 130, 246, 0.1));
    }
    .cmd-rename-input {
        flex: 1;
        min-width: 0;
        font-size: 12.5px;
        font-weight: 600;
        padding: 2px 6px;
        border-radius: 4px;
        border: 1px solid var(--indexos-accent-primary, #3B82F6);
        background: var(--indexos-bg-card, var(--b3-theme-background));
        color: var(--indexos-text-main, var(--b3-theme-on-background));
        outline: none;
    }
    .cmd-card-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }
    .cmd-icon-badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 22px;
        height: 22px;
        border-radius: 4px;
        font-size: 11px;
        flex-shrink: 0;
    }
    .cmd-icon-badge--atomic {
        background: rgba(59, 130, 246, 0.1);
        color: var(--indexos-accent-primary, #3B82F6);
    }
    .cmd-icon-badge--composite {
        background: rgba(124, 58, 237, 0.14);
        color: #6D28D9;
        border: 1.5px solid rgba(124, 58, 237, 0.65);
        box-shadow: 0 0 0 1px rgba(124, 58, 237, 0.12);
    }
    :global(html[data-theme-mode="dark"]) .cmd-icon-badge--composite,
    :global(.theme-dark) .cmd-icon-badge--composite {
        background: rgba(139, 92, 246, 0.22);
        color: #C4B5FD;
        border: 1.5px solid rgba(167, 139, 250, 0.75);
        box-shadow: 0 0 0 1px rgba(139, 92, 246, 0.2);
    }
    .indexos-tag-badge--composite {
        background: rgba(30, 64, 175, 0.1) !important;
        color: #1E40AF !important;
        border: 1px solid rgba(30, 64, 175, 0.3) !important;
        font-weight: 600;
    }
    :global(html[data-theme-mode="dark"]) .indexos-tag-badge--composite,
    :global(.theme-dark) .indexos-tag-badge--composite {
        background: rgba(59, 130, 246, 0.2) !important;
        color: #93C5FD !important;
        border-color: rgba(59, 130, 246, 0.4) !important;
    }
    .cmd-name-label {
        font-weight: 600;
        font-size: 13px;
        color: var(--indexos-text-main, #0F243B);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .cmd-card-body {
        display: flex;
        flex-direction: column;
        gap: 4px;
        flex: 1;
    }
    .cmd-id-code {
        font-family: var(--b3-font-family-code, monospace);
        font-size: 10px;
        color: var(--indexos-text-muted, #5A6D82);
        opacity: 0.8;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .cmd-desc-text {
        font-size: 11px;
        color: var(--indexos-text-muted, #5A6D82);
        line-height: 1.4;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
    }
    .param-chip {
        font-size: 10px;
        padding: 1px 5px;
        border-radius: 3px;
        background: var(--indexos-bg-container, rgba(0, 0, 0, 0.04));
        color: var(--indexos-text-muted, #5A6D82);
    }
    .cmd-card-actions {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 6px;
        padding-top: 6px;
        border-top: 1px dashed var(--indexos-border-subtle, var(--b3-border-color));
    }
    .cmd-card-actions--action {
        justify-content: space-between;
        flex-wrap: nowrap;
        gap: 4px;
        width: 100%;
        box-sizing: border-box;
    }
    .cmd-action-btn {
        flex: 1 1 auto;
        min-width: 0;
        padding: 3px 5px;
        font-size: 11px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        white-space: nowrap;
        box-sizing: border-box;
    }
    .cmd-action-btn span {
        white-space: nowrap;
    }
    .cmd-action-btn--atomic {
        color: var(--indexos-accent-primary, #3B82F6);
        border-color: rgba(59, 130, 246, 0.4);
    }
    .cmd-action-icon {
        width: 11px;
        height: 11px;
        fill: currentColor;
        flex-shrink: 0;
        margin-right: 2px;
    }
    .cmd-delete-btn {
        appearance: none;
        border: 1px solid transparent;
        background: transparent;
        color: var(--indexos-text-muted, var(--b3-theme-on-surface-light));
        width: 20px;
        height: 20px;
        border-radius: 4px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 11px;
        line-height: 1;
        opacity: 0.65;
        transition: all 0.15s ease;
    }
    .cmd-delete-btn:hover {
        opacity: 1;
        color: var(--indexos-status-error, #DC2626);
        background: rgba(220, 38, 38, 0.1);
        border-color: rgba(220, 38, 38, 0.25);
    }
</style>
