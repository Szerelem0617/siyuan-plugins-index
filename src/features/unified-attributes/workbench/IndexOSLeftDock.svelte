<script lang="ts">
    import { onMount, onDestroy } from "svelte";
    import { showMessage } from "siyuan";
    import { commandRegistry, type CommandDef } from "../../command/registry/command-registry";
    import { dispatchCommand } from "../../command/command-dispatcher";
    import { encodeBtnHref } from "../../command/global-registration/inline-button";
    import { getUnifiedSupertagList, type UnifiedSupertagDefinition } from "../core/supertag-entity";
    import { activeBlockTracker, type ActiveBlockContext } from "../inspector/active-block-tracker";
    import { openSupertagManagerDialog } from "../manager/supertag-manager";
    import { openHostedAvSubdoc, createHostedAvForTag } from "../projection/av-vault";
    import { post } from "../../../shared/api-client/request";

    let activeTab: "commands" | "supertags" = "commands";
    let searchQuery = "";
    let cmdFilter: "all" | "composite" | "builtin" = "all";

    let commands: CommandDef[] = [];
    let supertags: UnifiedSupertagDefinition[] = [];
    let tagCounts = new Map<string, number>();
    let loadingTags = false;

    let currentContext: ActiveBlockContext | null = null;
    let unsubscribeTracker: (() => void) | null = null;

    let tooltipVisible = false;
    let tooltipX = 0;
    let tooltipY = 0;
    let tooltipTitle = "";
    let tooltipDesc = "";
    let tooltipMeta = "";

    function showCardTooltip(e: MouseEvent, title: string, desc: string, meta = "") {
        const el = e.currentTarget as HTMLElement | null;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        tooltipTitle = title;
        tooltipDesc = desc;
        tooltipMeta = meta;
        tooltipX = Math.min(rect.left, window.innerWidth - 250);
        tooltipY = rect.bottom + 6;
        if (tooltipY + 90 > window.innerHeight) {
            tooltipY = Math.max(8, rect.top - 78);
        }
        tooltipVisible = true;
    }

    function hideCardTooltip() {
        tooltipVisible = false;
    }

    onMount(async () => {
        activeBlockTracker.init();
        unsubscribeTracker = activeBlockTracker.subscribe((ctx) => {
            currentContext = ctx;
        });
        await reloadAll();
    });

    onDestroy(() => {
        if (unsubscribeTracker) unsubscribeTracker();
    });

    async function reloadAll() {
        commands = commandRegistry.getAllCommands();
        await reloadSupertags();
    }

    async function reloadSupertags() {
        loadingTags = true;
        try {
            supertags = await getUnifiedSupertagList();
            await refreshTagCounts();
        } catch (err) {
            console.error("[IndexOSLeftDock] 加载 Supertag 列表失败:", err);
        } finally {
            loadingTags = false;
        }
    }

    async function refreshTagCounts() {
        try {
            const rows = await post("/api/query/sql", {
                stmt: `SELECT ial FROM blocks WHERE ial LIKE '%custom-supertags%'`
            });
            const counts = new Map<string, number>();
            const list = Array.isArray(rows) ? rows : (rows?.data || []);
            for (const row of list) {
                const ial: string = row?.ial || "";
                const match = ial.match(/custom-supertags="([^"]+)"/);
                if (!match || !match[1]) continue;
                const tags = match[1].split(",").map(s => s.replace(/^#/, "").trim().toLowerCase()).filter(Boolean);
                for (const t of tags) {
                    counts.set(t, (counts.get(t) || 0) + 1);
                }
            }
            tagCounts = counts;
        } catch {
            // 忽略统计查询异常，保持已有计数
        }
    }

    function resolveActiveTarget(): { targetBlockId: string; blockEl: HTMLElement | null; protyleEl: HTMLElement | null } {
        const targetBlockId = currentContext?.blockId || "";
        const blockEl = targetBlockId
            ? (document.querySelector(`[data-node-id="${targetBlockId}"]`) as HTMLElement | null)
            : null;
        const protyleEl = (blockEl?.closest(".protyle") as HTMLElement | null)
            || ((window as any).activeProtyleInstance?.element as HTMLElement | null)
            || null;
        return { targetBlockId, blockEl, protyleEl };
    }

    function buildDefaultParams(cmd: CommandDef): Record<string, any> {
        const params: Record<string, any> = {};
        for (const p of cmd.params || []) {
            if (p.default !== undefined && p.default !== "") {
                params[p.key] = p.default;
            }
        }
        return params;
    }

    function buildCommandHref(cmd: CommandDef): string {
        const defaults = buildDefaultParams(cmd);
        const hasParams = Object.keys(defaults).length > 0;
        return encodeBtnHref({
            command: cmd.id,
            param: hasParams ? JSON.stringify(defaults) : undefined
        });
    }

    async function handleCopyCommandLink(cmd: CommandDef) {
        const href = buildCommandHref(cmd);
        const markdown = `[⚡ ${cmd.name}](${href})`;
        try {
            await navigator.clipboard.writeText(markdown);
            showMessage(`🔗 已复制「${cmd.name}」命令链接，可直接粘贴到正文`);
        } catch {
            showMessage("复制失败，请检查剪贴板权限", 3000, "error");
        }
    }

    async function handleRunCommand(cmd: CommandDef) {
        const { targetBlockId, blockEl, protyleEl } = resolveActiveTarget();
        const params = buildDefaultParams(cmd);
        if (targetBlockId && !params.id) {
            params.id = targetBlockId;
        }
        const context = {
            blockEl: blockEl || document.body,
            protyleEl,
            targetBlockId,
            vars: { target_id: targetBlockId, ...params }
        };
        const res = await dispatchCommand(cmd.id, params, context);
        if (!res.success && res.detail) {
            showMessage(res.detail, 3000, "error");
        }
    }

    async function handleApplySupertag(tag: UnifiedSupertagDefinition) {
        const { targetBlockId, blockEl, protyleEl } = resolveActiveTarget();
        if (!targetBlockId) {
            showMessage("请先在正文点击选中一个块或页面，再打标", 3000, "info");
            return;
        }
        const res = await dispatchCommand("index.addSupertag", { tag: tag.typeName, id: targetBlockId }, {
            blockEl: blockEl || document.body,
            protyleEl,
            targetBlockId,
            vars: { target_id: targetBlockId, tag: tag.typeName }
        });
        if (res.success) {
            setTimeout(() => void refreshTagCounts(), 300);
        } else if (res.detail) {
            showMessage(res.detail, 3000, "error");
        }
    }

    async function handleOpenSupertagDb(tag: UnifiedSupertagDefinition) {
        try {
            if (tag.selectedAvId) {
                const opened = await openHostedAvSubdoc(tag.selectedAvId, tag.typeName);
                if (opened) return;
            }
            const created = await createHostedAvForTag(tag.typeName);
            if (created?.avId) {
                await openHostedAvSubdoc(created.avId, tag.typeName);
            } else {
                showMessage(`无法打开 #${tag.typeName} 数据库`, 3000, "error");
            }
        } catch (err) {
            console.error("[IndexOSLeftDock] 打开标签数据库失败:", err);
            showMessage("打开标签数据库失败", 3000, "error");
        }
    }

    function isComposite(cmd: CommandDef): boolean {
        return cmd.id.startsWith("composite.") || cmd.meta?.source === "composite";
    }

    $: normalizedQuery = searchQuery.trim().toLowerCase();

    $: filteredCommands = commands.filter(cmd => {
        if (cmdFilter === "composite" && !isComposite(cmd)) return false;
        if (cmdFilter === "builtin" && isComposite(cmd)) return false;
        if (!normalizedQuery) return true;
        return (
            cmd.name.toLowerCase().includes(normalizedQuery) ||
            cmd.id.toLowerCase().includes(normalizedQuery) ||
            (cmd.description || "").toLowerCase().includes(normalizedQuery)
        );
    });

    $: filteredSupertags = supertags.filter(tag => {
        if (!normalizedQuery) return true;
        return (
            tag.typeName.toLowerCase().includes(normalizedQuery) ||
            (tag.description || "").toLowerCase().includes(normalizedQuery)
        );
    });

    function tagRuleSummary(tag: UnifiedSupertagDefinition): string {
        if (!tag.enabled) return "已禁用";
        const parts: string[] = [];
        if (tag.hasBehavior) parts.push("自动化反应堆");
        if (tag.hasDataSchema) parts.push("标签数据视图");
        return parts.length > 0 ? parts.join(" · ") : "基础超级标签";
    }
</script>

<div class="indexos-left-workbench">
    <!-- 顶部品牌标题与快捷管理入口 -->
    <div class="workbench-header">
        <div class="header-top">
            <div class="brand-title">
                <span class="brand-badge">INDEXOS</span>
                <span class="brand-text">工作台</span>
            </div>
            <div class="header-actions">
                <button class="icon-btn" title="刷新列表" on:click={reloadAll}>🔄</button>
                <button class="icon-btn" title="打开命令与超级标签管理" on:click={() => openSupertagManagerDialog(activeTab)}>⚙️</button>
            </div>
        </div>

        <!-- Tab 切换 -->
        <div class="workbench-tabs">
            <button
                class="tab-btn"
                class:active={activeTab === "commands"}
                on:click={() => activeTab = "commands"}
            >
                <span>⚡ 命令</span>
                <span class="count-pill">{commands.length}</span>
            </button>
            <button
                class="tab-btn"
                class:active={activeTab === "supertags"}
                on:click={() => activeTab = "supertags"}
            >
                <span>🏷️ Supertag</span>
                <span class="count-pill">{supertags.length}</span>
            </button>
        </div>

        <!-- 搜索框 -->
        <div class="search-box">
            <span class="search-icon">🔍</span>
            <input
                type="text"
                class="search-input"
                placeholder={activeTab === "commands" ? "搜索命令名称 / ID..." : "搜索 #标签名..."}
                bind:value={searchQuery}
            />
            {#if searchQuery}
                <button class="clear-btn" title="清空" on:click={() => searchQuery = ""}>✕</button>
            {/if}
        </div>

        {#if activeTab === "commands"}
            <div class="filter-pills">
                <button class="filter-pill" class:active={cmdFilter === "all"} on:click={() => cmdFilter = "all"}>全部</button>
                <button class="filter-pill" class:active={cmdFilter === "composite"} on:click={() => cmdFilter = "composite"}>复合</button>
                <button class="filter-pill" class:active={cmdFilter === "builtin"} on:click={() => cmdFilter = "builtin"}>内置</button>
            </div>
        {/if}
    </div>

    <!-- 列表主体 -->
    <div class="workbench-body">
        {#if activeTab === "commands"}
            {#if filteredCommands.length === 0}
                <div class="empty-state">
                    <span>🔍 没有匹配的命令</span>
                </div>
            {:else}
                <div class="card-list">
                    {#each filteredCommands as cmd (cmd.id)}
                        <div
                            class="workbench-card"
                            class:composite-card={isComposite(cmd)}
                            on:mouseenter={(e) => showCardTooltip(e, cmd.name, cmd.description || "暂无描述", cmd.id)}
                            on:mouseleave={hideCardTooltip}
                        >
                            <div class="card-top">
                                <span class="card-name">{cmd.name}</span>
                                {#if isComposite(cmd)}
                                    <span class="type-tag gold-tag">复合</span>
                                {/if}
                            </div>
                            <div class="card-actions">
                                <button
                                    class="card-btn primary"
                                    on:click|stopPropagation={() => handleCopyCommandLink(cmd)}
                                >
                                    🔗 复制
                                </button>
                                <button
                                    class="card-btn"
                                    on:click|stopPropagation={() => handleRunCommand(cmd)}
                                >
                                    ▶ 执行
                                </button>
                            </div>
                        </div>
                    {/each}
                </div>
            {/if}
        {:else}
            {#if loadingTags && supertags.length === 0}
                <div class="empty-state"><span>⏳ 加载标签中...</span></div>
            {:else if filteredSupertags.length === 0}
                <div class="empty-state"><span>🏷️ 没有匹配的 Supertag</span></div>
            {:else}
                <div class="card-list">
                    {#each filteredSupertags as tag (tag.typeName)}
                        {@const count = tagCounts.get(tag.typeName.toLowerCase()) || 0}
                        <div
                            class="workbench-card"
                            class:disabled-card={!tag.enabled}
                            on:mouseenter={(e) => showCardTooltip(e, `#${tag.typeName}`, tagRuleSummary(tag), `已打标 ${count} 个块`)}
                            on:mouseleave={hideCardTooltip}
                        >
                            <div class="card-top">
                                <span class="supertag-pill">#{tag.typeName}</span>
                                <span class="count-pill">{count}</span>
                            </div>
                            <div class="card-actions">
                                <button
                                    class="card-btn primary"
                                    on:click|stopPropagation={() => handleApplySupertag(tag)}
                                >
                                    🏷️ 打标
                                </button>
                                <button
                                    class="card-btn"
                                    on:click|stopPropagation={() => handleOpenSupertagDb(tag)}
                                >
                                    🗄️ 数据
                                </button>
                            </div>
                        </div>
                    {/each}
                </div>
            {/if}
        {/if}
    </div>

    <!-- 底部当前目标块提示 -->
    <div class="workbench-footer">
        {#if currentContext?.blockId}
            <span class="target-chip">🎯 {currentContext.typeName || "块"}</span>
            <span class="target-snippet" title={currentContext.snippet}>{currentContext.snippet || currentContext.blockId}</span>
        {:else}
            <span class="target-empty">未选中正文块（点击正文以锁定目标）</span>
        {/if}
    </div>

    {#if tooltipVisible}
        <div class="hover-tooltip" style="left: {tooltipX}px; top: {tooltipY}px;">
            <div class="tooltip-title">{tooltipTitle}</div>
            {#if tooltipDesc}
                <div class="tooltip-desc">{tooltipDesc}</div>
            {/if}
            {#if tooltipMeta}
                <div class="tooltip-meta">{tooltipMeta}</div>
            {/if}
        </div>
    {/if}
</div>

<style>
    .indexos-left-workbench {
        display: flex;
        flex-direction: column;
        height: 100%;
        background: var(--indexos-bg-surface, var(--b3-theme-surface));
        color: var(--indexos-text-main, var(--b3-theme-on-background));
        font-size: 12px;
        overflow: hidden;
    }

    .workbench-header {
        padding: 10px 10px 8px;
        background: var(--indexos-bg-base, var(--b3-theme-surface));
        border-bottom: 1px solid var(--indexos-border-light, var(--b3-border-color));
        display: flex;
        flex-direction: column;
        gap: 8px;
        flex-shrink: 0;
    }

    .header-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
    }

    .brand-title {
        display: flex;
        align-items: center;
        gap: 6px;
    }

    .brand-badge {
        font-family: ui-monospace, monospace;
        font-size: 10px;
        font-weight: 700;
        letter-spacing: 0.06em;
        padding: 2px 6px;
        border-radius: 4px;
        background: var(--indexos-accent-badge-bg, #DCEEFA);
        color: var(--indexos-accent-badge-text, #28517F);
        border: 1px solid var(--indexos-border-light, rgba(161, 196, 230, 0.45));
    }

    .brand-text {
        font-size: 12px;
        font-weight: 600;
        color: var(--indexos-text-main);
    }

    .header-actions {
        display: flex;
        align-items: center;
        gap: 2px;
    }

    .icon-btn {
        background: transparent;
        border: none;
        cursor: pointer;
        padding: 3px 5px;
        border-radius: 4px;
        font-size: 12px;
        opacity: 0.7;
        transition: all 0.15s;
    }

    .icon-btn:hover {
        opacity: 1;
        background: var(--indexos-bg-highlight);
    }

    .workbench-tabs {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
    }

    .tab-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        padding: 5px 8px;
        border-radius: 6px;
        border: 1px solid var(--indexos-border-light);
        background: var(--indexos-bg-card);
        color: var(--indexos-text-muted);
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.15s;
    }

    .tab-btn:hover {
        background: var(--indexos-bg-card-hover);
        color: var(--indexos-text-main);
    }

    .tab-btn.active {
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-badge-text);
        border-color: var(--indexos-index-blue, #A1C4E6);
        font-weight: 600;
    }

    .count-pill {
        font-family: ui-monospace, monospace;
        font-size: 10px;
        font-weight: 700;
        padding: 1px 5px;
        border-radius: 999px;
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-badge-text);
    }

    .search-box {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 4px 8px;
        border-radius: 6px;
        border: 1px solid var(--indexos-border-light);
        background: var(--indexos-bg-card);
    }

    .search-box:focus-within {
        border-color: var(--indexos-accent-primary);
    }

    .search-icon {
        font-size: 11px;
        opacity: 0.7;
    }

    .search-input {
        flex: 1;
        min-width: 0;
        border: none;
        outline: none;
        background: transparent;
        color: var(--indexos-text-main);
        font-size: 12px;
    }

    .clear-btn {
        background: transparent;
        border: none;
        cursor: pointer;
        color: var(--indexos-text-muted);
        font-size: 11px;
        padding: 0 2px;
    }

    .filter-pills {
        display: flex;
        gap: 4px;
    }

    .filter-pill {
        padding: 2px 8px;
        border-radius: 4px;
        border: 1px solid var(--indexos-border-subtle);
        background: transparent;
        color: var(--indexos-text-muted);
        font-size: 11px;
        cursor: pointer;
        transition: all 0.15s;
    }

    .filter-pill.active {
        background: var(--indexos-accent-primary);
        color: var(--indexos-btn-primary-text);
        border-color: var(--indexos-accent-primary);
        font-weight: 600;
    }

    .workbench-body {
        flex: 1;
        overflow-y: auto;
        padding: 6px;
    }

    .card-list {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(124px, 1fr));
        gap: 6px;
    }

    .workbench-card {
        background: var(--indexos-bg-card);
        border: 1px solid var(--indexos-border-light);
        border-top: 2px solid var(--indexos-index-blue, #A1C4E6);
        border-radius: 6px;
        padding: 7px 8px;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 6px;
        min-width: 0;
        transition: background 0.15s, border-color 0.15s, transform 0.12s;
    }

    .workbench-card:hover {
        background: var(--indexos-bg-card-hover);
        border-color: var(--indexos-index-blue, #A1C4E6);
    }

    .workbench-card.composite-card {
        border-top-color: var(--indexos-detached-gold, #D9A74A);
    }

    .workbench-card.disabled-card {
        opacity: 0.55;
    }

    .card-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
        min-width: 0;
    }

    .card-name {
        font-size: 12px;
        font-weight: 600;
        color: var(--indexos-text-main);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex: 1;
        min-width: 0;
    }

    .type-tag {
        font-size: 10px;
        font-weight: 600;
        padding: 1px 4px;
        border-radius: 3px;
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-badge-text);
        flex-shrink: 0;
    }

    .type-tag.gold-tag {
        background: var(--indexos-detached-gold-bg);
        color: var(--indexos-detached-gold, #D9A74A);
        border: 1px solid var(--indexos-detached-gold-border);
    }

    .supertag-pill {
        font-size: 11px;
        font-weight: 600;
        color: var(--indexos-accent-badge-text);
        background: var(--indexos-accent-badge-bg);
        padding: 1px 6px;
        border-radius: 4px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        min-width: 0;
    }

    .card-actions {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 4px;
    }

    .card-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 2px;
        padding: 3px 4px;
        border-radius: 4px;
        border: 1px solid var(--indexos-border-light);
        background: var(--indexos-bg-surface);
        color: var(--indexos-text-main);
        font-size: 11px;
        line-height: 1.3;
        cursor: pointer;
        transition: all 0.15s;
        white-space: nowrap;
    }

    .card-btn:hover {
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-badge-text);
        border-color: var(--indexos-index-blue, #A1C4E6);
    }

    .card-btn.primary {
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-badge-text);
        border-color: var(--indexos-border-light);
        font-weight: 600;
    }

    .card-btn.primary:hover {
        background: var(--indexos-accent-primary);
        color: var(--indexos-btn-primary-text);
        border-color: var(--indexos-accent-primary);
    }

    .empty-state {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 32px 12px;
        color: var(--indexos-text-muted);
        font-size: 12px;
    }

    .workbench-footer {
        padding: 6px 10px;
        background: var(--indexos-bg-base);
        border-top: 1px solid var(--indexos-border-light);
        display: flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
        min-height: 28px;
    }

    .target-chip {
        font-size: 10px;
        font-weight: 600;
        padding: 1px 5px;
        border-radius: 4px;
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-badge-text);
        flex-shrink: 0;
    }

    .target-snippet,
    .target-empty {
        font-size: 11px;
        color: var(--indexos-text-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .hover-tooltip {
        position: fixed;
        z-index: 9999;
        width: 230px;
        padding: 8px 10px;
        border-radius: 6px;
        background: var(--indexos-bg-card);
        border: 1px solid var(--indexos-index-blue, #A1C4E6);
        box-shadow: 0 6px 18px rgba(15, 36, 59, 0.16);
        pointer-events: none;
        display: flex;
        flex-direction: column;
        gap: 4px;
    }

    .tooltip-title {
        font-size: 12px;
        font-weight: 600;
        color: var(--indexos-text-main);
        word-break: break-word;
    }

    .tooltip-desc {
        font-size: 11px;
        color: var(--indexos-text-muted);
        line-height: 1.45;
        word-break: break-word;
    }

    .tooltip-meta {
        font-family: ui-monospace, monospace;
        font-size: 10px;
        color: var(--indexos-text-accent);
        opacity: 0.9;
        word-break: break-all;
    }
</style>
