<script lang="ts">
    import { onMount, onDestroy } from "svelte";
    import { showMessage } from "siyuan";
    import { commandRegistry, type CommandDef, type CommandCategory } from "../../command/registry/command-registry";
    import { getLayer2CommandDisplayName } from "../../command/registration";
    import { encodeBtnHref } from "../../command/global-registration/inline-button";
    import { getUnifiedSupertagList, type UnifiedSupertagDefinition } from "../core/supertag-entity";
    import { getAllSupertagDefaultsMap, updateSupertagLayout, getCommandLayoutMap, updateCommandLayout, normalizeCommandCategory } from "../../command/indexos/command-sqlite";
    import type { SupertagScope } from "../../command/indexos/seed-data";
    import { parseSupertags } from "../core/supertag-diff";
    import { openSupertagManagerDialog } from "../manager/supertag-manager";
    import { openHostedAvSubdoc, ensureHostedDatabaseForTag } from "../projection/av-vault";
    import { post } from "../../../shared/api-client/request";

    let commandsExpanded = true;
    let supertagsExpanded = true;
    let searchQuery = "";
    let supertags: UnifiedSupertagDefinition[] = [];
    let subtagsByRoot = new Map<string, string[]>();
    let tagCounts = new Map<string, number>();
    let loadingTags = false;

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
        tooltipX = Math.min(rect.left, window.innerWidth - 245);
        tooltipY = rect.bottom + 6;
        if (tooltipY + 95 > window.innerHeight) {
            tooltipY = Math.max(8, rect.top - 80);
        }
        tooltipVisible = true;
    }

    function hideCardTooltip() {
        tooltipVisible = false;
    }

    const handleExternalRefresh = () => {
        void reloadSupertags();
    };

    const handleCommandsRefresh = () => {
        void reloadCommands();
    };

    onMount(async () => {
        window.addEventListener("index-plugin-refresh-supertags", handleExternalRefresh);
        window.addEventListener("index-plugin-refresh-commands", handleCommandsRefresh);
        await reloadAll();
    });

    onDestroy(() => {
        window.removeEventListener("index-plugin-refresh-supertags", handleExternalRefresh);
        window.removeEventListener("index-plugin-refresh-commands", handleCommandsRefresh);
    });

    type WorkbenchCommandItem = {
        cmd: CommandDef;
        displayName: string;
        category: CommandCategory;
        sortOrder: number;
    };

    let commands: WorkbenchCommandItem[] = [];

    async function reloadCommands() {
        const rawCmds = commandRegistry.getAllCommands();
        const layoutMap = await getCommandLayoutMap().catch(() => new Map());
        commands = rawCmds
            .map((cmd, idx) => {
                const saved = layoutMap.get(cmd.id.toLowerCase());
                const category = saved?.category
                    ? normalizeCommandCategory(saved.category)
                    : normalizeCommandCategory(cmd.meta?.category);
                const sortOrder = saved?.sortOrder ?? (idx + 1) * 10;
                const displayName = getLayer2CommandDisplayName(cmd.id, cmd.name);
                return { cmd, displayName, category, sortOrder };
            })
            .sort((a, b) => a.sortOrder - b.sortOrder);
    }

    async function reloadAll() {
        await reloadCommands();
        await reloadSupertags();
    }

    async function reloadSupertags() {
        loadingTags = true;
        try {
            const [list, defaultsMap] = await Promise.all([
                getUnifiedSupertagList(),
                getAllSupertagDefaultsMap()
            ]);
            supertags = list;
            const map = new Map<string, string[]>();
            for (const [rootTag, info] of defaultsMap.entries()) {
                const subs: string[] = [];
                for (const rule of info.rules) {
                    const pat = (rule.tagPattern || "").replace(/^#+/, "").trim().toLowerCase();
                    if (!pat) continue;
                    const full = pat.includes(".") ? pat : `${rootTag}.${pat}`;
                    if (!subs.includes(full)) subs.push(full);
                }
                if (subs.length > 0) map.set(rootTag, subs);
            }
            subtagsByRoot = map;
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
                stmt: `SELECT value FROM attributes WHERE name = 'custom-supertags' LIMIT 99999`
            });
            const counts = new Map<string, number>();
            const list = Array.isArray(rows) ? rows : (rows?.data || []);
            for (const row of list) {
                const tags = parseSupertags(row?.value);
                for (const t of tags) {
                    const clean = t.replace(/^#/, "").trim().toLowerCase();
                    if (clean) {
                        counts.set(clean, (counts.get(clean) || 0) + 1);
                    }
                }
            }
            tagCounts = counts;
        } catch {
            // 忽略统计查询异常，保持已有计数
        }
    }

    function formatCmdLinkLabel(name: string): string {
        const clean = name.trim();
        return /^[\p{Extended_Pictographic}\u2600-\u27BF]/u.test(clean) ? clean : `⚡ ${clean}`;
    }

    async function handleCopyCommandLink(item: WorkbenchCommandItem) {
        const href = encodeBtnHref({ command: item.cmd.id });
        const markdown = `[${formatCmdLinkLabel(item.displayName)}](${href})`;
        try {
            await navigator.clipboard.writeText(markdown);
            showMessage(`🔗 已复制「${item.displayName}」命令链接，在正文粘贴即可`);
        } catch {
            showMessage("复制失败，请检查剪贴板权限", 3000, "error");
        }
    }

    async function handleCopySupertagLink(tagName: string) {
        const cleanTag = tagName.replace(/^#+/, "").trim();
        const tagHref = `siyuan://plugins/siyuan-plugins-index/tag/${encodeURIComponent(cleanTag)}`;
        try {
            await navigator.clipboard.writeText(tagHref);
            showMessage(`📋 已复制 #${cleanTag}，在正文块中粘贴即可静默打标`);
        } catch {
            showMessage("复制失败，请检查剪贴板权限", 3000, "error");
        }
    }

    async function handleOpenSupertagDb(tag: UnifiedSupertagDefinition) {
        try {
            if (tag.selectedAvId) {
                const opened = await openHostedAvSubdoc(tag.selectedAvId, tag.typeName);
                if (opened) return;
            }
            const ensured = await ensureHostedDatabaseForTag(tag.typeName);
            if (ensured?.avId) {
                await openHostedAvSubdoc(ensured.avId, tag.typeName, ensured.docId || undefined);
            } else {
                showMessage(`无法打开 #${tag.typeName} 数据库`, 3000, "error");
            }
        } catch (err) {
            console.error("[IndexOSLeftDock] 打开标签数据库失败:", err);
            showMessage("打开标签数据库失败", 3000, "error");
        }
    }

    $: normalizedQuery = searchQuery.trim().toLowerCase();

    $: filteredCommands = commands.filter(({ cmd, displayName }) => {
        if (!normalizedQuery) return true;
        return (
            displayName.toLowerCase().includes(normalizedQuery) ||
            cmd.name.toLowerCase().includes(normalizedQuery) ||
            cmd.id.toLowerCase().includes(normalizedQuery) ||
            (cmd.description || "").toLowerCase().includes(normalizedQuery)
        );
    });

    const CMD_CATEGORY_GROUPS: Array<{ category: CommandCategory; label: string }> = [
        { category: "content", label: "📝 内容" },
        { category: "attribute", label: "🏷️ 属性" },
        { category: "view", label: "✨ 交互" }
    ];

    let draggedCmdId: string | null = null;
    let dragOverCmdId: string | null = null;
    let cmdDragOverPos: "before" | "after" = "before";
    let cmdDragOverAxis: "vertical" | "horizontal" = "vertical";
    let dragOverCategory: CommandCategory | null = null;

    function detectDropAxisAndPos(e: DragEvent): { axis: "vertical" | "horizontal"; pos: "before" | "after" } {
        const el = e.currentTarget as HTMLElement | null;
        if (!el) return { axis: "vertical", pos: "before" };
        const rect = el.getBoundingClientRect();
        const grid = el.parentElement;
        const colCount = grid
            ? getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).filter(Boolean).length
            : 1;
        if (colCount > 1) {
            return { axis: "horizontal", pos: e.clientX < rect.left + rect.width / 2 ? "before" : "after" };
        }
        return { axis: "vertical", pos: e.clientY < rect.top + rect.height / 2 ? "before" : "after" };
    }

    function handleCmdDragStart(e: DragEvent, cmdId: string) {
        draggedCmdId = cmdId;
        if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", cmdId);
        }
    }

    function handleCmdDragEnd() {
        draggedCmdId = null;
        dragOverCmdId = null;
        dragOverCategory = null;
        cmdDragOverPos = "before";
        cmdDragOverAxis = "vertical";
    }

    function handleCmdCardDragOver(e: DragEvent, cmdId: string, category: CommandCategory) {
        if (!draggedCmdId || draggedCmdId === cmdId) return;
        const { axis, pos } = detectDropAxisAndPos(e);
        cmdDragOverAxis = axis;
        cmdDragOverPos = pos;
        dragOverCmdId = cmdId;
        dragOverCategory = category;
    }

    async function commitCommandOrder(nextList: WorkbenchCommandItem[]) {
        const reindexed = nextList.map((item, idx) => ({
            ...item,
            sortOrder: (idx + 1) * 10
        }));
        commands = reindexed;
        await updateCommandLayout(
            reindexed.map(item => ({
                commandId: item.cmd.id,
                category: item.category,
                sortOrder: item.sortOrder
            }))
        );
    }

    async function handleDropOnCmd(targetCmdId: string, targetCategory: CommandCategory) {
        if (!draggedCmdId || draggedCmdId === targetCmdId) {
            handleCmdDragEnd();
            return;
        }
        const pos = cmdDragOverPos;
        const list = [...commands];
        const fromIdx = list.findIndex(item => item.cmd.id === draggedCmdId);
        if (fromIdx === -1) {
            handleCmdDragEnd();
            return;
        }
        const [moved] = list.splice(fromIdx, 1);
        moved.category = targetCategory;
        const toIdx = list.findIndex(item => item.cmd.id === targetCmdId);
        if (toIdx === -1) {
            list.push(moved);
        } else {
            list.splice(pos === "after" ? toIdx + 1 : toIdx, 0, moved);
        }
        handleCmdDragEnd();
        await commitCommandOrder(list);
    }

    async function handleDropOnCmdGroup(targetCategory: CommandCategory) {
        if (!draggedCmdId) {
            handleCmdDragEnd();
            return;
        }
        const list = [...commands];
        const fromIdx = list.findIndex(item => item.cmd.id === draggedCmdId);
        if (fromIdx === -1) {
            handleCmdDragEnd();
            return;
        }
        const [moved] = list.splice(fromIdx, 1);
        moved.category = targetCategory;
        let insertIdx = list.length;
        for (let i = list.length - 1; i >= 0; i--) {
            if (list[i].category === targetCategory) {
                insertIdx = i + 1;
                break;
            }
        }
        list.splice(insertIdx, 0, moved);
        handleCmdDragEnd();
        await commitCommandOrder(list);
    }

    function handleCmdGroupDragLeave(e: DragEvent, category: CommandCategory) {
        const rel = e.relatedTarget as Node | null;
        const cur = e.currentTarget as HTMLElement | null;
        if (!rel || !cur?.contains(rel)) {
            if (dragOverCategory === category) dragOverCategory = null;
        }
    }

    $: groupedCommands = CMD_CATEGORY_GROUPS.map(g => ({
        ...g,
        items: filteredCommands.filter(item => item.category === g.category)
    }));

    $: filteredSupertags = supertags.filter(tag => {
        if (!tag.enabled) return false;
        if (!normalizedQuery) return true;
        const subs = subtagsByRoot.get(tag.typeName.toLowerCase()) || [];
        return (
            tag.typeName.toLowerCase().includes(normalizedQuery) ||
            (tag.description || "").toLowerCase().includes(normalizedQuery) ||
            subs.some(s => s.includes(normalizedQuery))
        );
    });

    const SCOPE_GROUPS: Array<{ scope: SupertagScope; label: string }> = [
        { scope: "entity", label: "📄 实体" },
        { scope: "both", label: "⚡ 通用" },
        { scope: "block", label: "🧩 捕捉" }
    ];

    let draggedTag: string | null = null;
    let dragOverTag: string | null = null;
    let dragOverPos: "before" | "after" = "before";
    let dragOverAxis: "vertical" | "horizontal" = "vertical";
    let dragOverScope: SupertagScope | null = null;

    let openCopyMenuTag: string | null = null;
    let copyMenuCloseTimer: any = null;

    function showCopySubtagMenu(tagName: string) {
        if (copyMenuCloseTimer) {
            clearTimeout(copyMenuCloseTimer);
            copyMenuCloseTimer = null;
        }
        openCopyMenuTag = tagName;
    }

    function scheduleCloseCopySubtagMenu(tagName: string) {
        if (copyMenuCloseTimer) clearTimeout(copyMenuCloseTimer);
        copyMenuCloseTimer = setTimeout(() => {
            if (openCopyMenuTag === tagName) openCopyMenuTag = null;
        }, 120);
    }

    function handleTagDragStart(e: DragEvent, tagName: string) {
        draggedTag = tagName;
        openCopyMenuTag = null;
        if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", tagName);
        }
    }

    function handleTagDragEnd() {
        draggedTag = null;
        dragOverTag = null;
        dragOverScope = null;
        dragOverPos = "before";
        dragOverAxis = "vertical";
    }

    function handleCardDragOver(e: DragEvent, tagName: string, scope: SupertagScope) {
        if (!draggedTag || draggedTag === tagName) return;
        const el = e.currentTarget as HTMLElement | null;
        if (el) {
            const rect = el.getBoundingClientRect();
            const grid = el.parentElement;
            const colCount = grid
                ? getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).filter(Boolean).length
                : 1;
            if (colCount > 1) {
                dragOverAxis = "horizontal";
                dragOverPos = e.clientX < rect.left + rect.width / 2 ? "before" : "after";
            } else {
                dragOverAxis = "vertical";
                dragOverPos = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
            }
        }
        dragOverTag = tagName;
        dragOverScope = scope;
    }

    async function commitSupertagOrder(nextList: UnifiedSupertagDefinition[]) {
        const reindexed = nextList.map((item, idx) => ({
            ...item,
            sortOrder: (idx + 1) * 10
        }));
        supertags = reindexed;
        await updateSupertagLayout(
            reindexed.map(item => ({
                tagName: item.typeName,
                scope: item.scope,
                sortOrder: item.sortOrder
            }))
        );
        window.dispatchEvent(new CustomEvent("index-plugin-refresh-supertags"));
    }

    async function handleDropOnTag(targetTagName: string, targetScope: SupertagScope) {
        if (!draggedTag || draggedTag === targetTagName) {
            handleTagDragEnd();
            return;
        }
        const pos = dragOverPos;
        const list = [...supertags];
        const fromIdx = list.findIndex(t => t.typeName === draggedTag);
        if (fromIdx === -1) {
            handleTagDragEnd();
            return;
        }
        const [moved] = list.splice(fromIdx, 1);
        moved.scope = targetScope;
        const toIdx = list.findIndex(t => t.typeName === targetTagName);
        if (toIdx === -1) {
            list.push(moved);
        } else {
            list.splice(pos === "after" ? toIdx + 1 : toIdx, 0, moved);
        }

        handleTagDragEnd();
        await commitSupertagOrder(list);
    }

    async function handleDropOnGroup(targetScope: SupertagScope) {
        if (!draggedTag) {
            handleTagDragEnd();
            return;
        }
        const list = [...supertags];
        const fromIdx = list.findIndex(t => t.typeName === draggedTag);
        if (fromIdx === -1) {
            handleTagDragEnd();
            return;
        }
        const [moved] = list.splice(fromIdx, 1);
        moved.scope = targetScope;
        // 放到目标分类最后一个成员之后
        let insertIdx = list.length;
        for (let i = list.length - 1; i >= 0; i--) {
            if (list[i].scope === targetScope) {
                insertIdx = i + 1;
                break;
            }
        }
        list.splice(insertIdx, 0, moved);

        handleTagDragEnd();
        await commitSupertagOrder(list);
    }

    function handleGroupDragLeave(e: DragEvent, scope: SupertagScope) {
        const rel = e.relatedTarget as Node | null;
        const cur = e.currentTarget as HTMLElement | null;
        if (!rel || !cur?.contains(rel)) {
            if (dragOverScope === scope) dragOverScope = null;
        }
    }

    $: groupedSupertags = SCOPE_GROUPS.map(g => ({
        ...g,
        items: filteredSupertags.filter(t => t.scope === g.scope)
    }));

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
                <span class="brand-text">快捷面板</span>
            </div>
            <div class="header-actions">
                <button class="icon-btn" title="打开命令与超级标签管理" on:click={() => openSupertagManagerDialog("commands")}>⚙️</button>
            </div>
        </div>

        <!-- 统一搜索框（同时过滤命令与 Supertag） -->
        <div class="search-box">
            <span class="search-icon">🔍</span>
            <input
                type="text"
                class="search-input"
                placeholder="搜索命令或 #标签..."
                bind:value={searchQuery}
            />
            {#if searchQuery}
                <button class="clear-btn" title="清空" on:click={() => searchQuery = ""}>✕</button>
            {/if}
        </div>
    </div>

    <!-- 列表主体（上半区命令，下半区 Supertag，均支持折叠） -->
    <div class="workbench-body">
        <!-- 上半区：⚡ 命令 -->
        <div class="workbench-section">
            <button
                type="button"
                class="section-header"
                on:click={() => commandsExpanded = !commandsExpanded}
            >
                <span class="section-title">
                    <span>⚡ 命令</span>
                    <span class="count-pill">{filteredCommands.length}</span>
                </span>
                <span class="section-arrow">{commandsExpanded ? "▾" : "▸"}</span>
            </button>

            {#if commandsExpanded}
                <div class="section-content">
                    {#if filteredCommands.length === 0}
                        <div class="empty-state">
                            <span>🔍 没有匹配的命令</span>
                        </div>
                    {:else}
                        <div class="scope-sections">
                            {#each groupedCommands as group, idx (group.category)}
                                <div
                                    class="scope-group"
                                    class:has-divider={idx > 0}
                                    class:drag-over-group={draggedCmdId && dragOverCategory === group.category}
                                    on:dragover|preventDefault={() => {
                                        if (draggedCmdId) dragOverCategory = group.category;
                                    }}
                                    on:dragleave={(e) => handleCmdGroupDragLeave(e, group.category)}
                                    on:drop|preventDefault={() => handleDropOnCmdGroup(group.category)}
                                >
                                    <div class="scope-group-header">
                                        <span class="scope-group-title">{group.label}</span>
                                        <span class="scope-group-count">{group.items.length}</span>
                                    </div>

                                    {#if group.items.length === 0}
                                        <div class="scope-empty-drop" class:is-active={draggedCmdId && dragOverCategory === group.category}>
                                            {draggedCmdId ? "松手移入" : "空（可拖入）"}
                                        </div>
                                    {:else}
                                        <div class="scope-card-grid">
                                            {#each group.items as item (item.cmd.id)}
                                                <div
                                                    class="workbench-card"
                                                    class:dragging-card={draggedCmdId === item.cmd.id}
                                                    class:drag-over-top={dragOverCmdId === item.cmd.id && draggedCmdId !== item.cmd.id && cmdDragOverAxis === "vertical" && cmdDragOverPos === "before"}
                                                    class:drag-over-bottom={dragOverCmdId === item.cmd.id && draggedCmdId !== item.cmd.id && cmdDragOverAxis === "vertical" && cmdDragOverPos === "after"}
                                                    class:drag-over-left={dragOverCmdId === item.cmd.id && draggedCmdId !== item.cmd.id && cmdDragOverAxis === "horizontal" && cmdDragOverPos === "before"}
                                                    class:drag-over-right={dragOverCmdId === item.cmd.id && draggedCmdId !== item.cmd.id && cmdDragOverAxis === "horizontal" && cmdDragOverPos === "after"}
                                                    draggable="true"
                                                    on:dragstart={(e) => handleCmdDragStart(e, item.cmd.id)}
                                                    on:dragend={handleCmdDragEnd}
                                                    on:dragover|preventDefault={(e) => handleCmdCardDragOver(e, item.cmd.id, group.category)}
                                                    on:dragleave={() => {
                                                        if (dragOverCmdId === item.cmd.id) dragOverCmdId = null;
                                                    }}
                                                    on:drop|preventDefault|stopPropagation={() => handleDropOnCmd(item.cmd.id, group.category)}
                                                    on:mouseenter={(e) => showCardTooltip(e, item.displayName, item.cmd.description || "暂无描述", item.cmd.id)}
                                                    on:mouseleave={hideCardTooltip}
                                                >
                                                    <div class="card-top">
                                                        <span class="card-name">{item.displayName}</span>
                                                    </div>
                                                    <div class="card-actions single-action">
                                                        <button
                                                            class="card-btn primary"
                                                            on:click|stopPropagation={() => handleCopyCommandLink(item)}
                                                        >
                                                            <svg style="width: 11px; height: 11px; fill: currentColor; flex-shrink: 0;"><use xlink:href="#iconLink"></use></svg>
                                                            <span>复制</span>
                                                        </button>
                                                    </div>
                                                </div>
                                            {/each}
                                        </div>
                                    {/if}
                                </div>
                            {/each}
                        </div>
                    {/if}
                </div>
            {/if}
        </div>

        <!-- 下半区：🏷️ Supertag -->
        <div class="workbench-section">
            <button
                type="button"
                class="section-header"
                on:click={() => supertagsExpanded = !supertagsExpanded}
            >
                <span class="section-title">
                    <span>🏷️ Supertag</span>
                    <span class="count-pill">{filteredSupertags.length}</span>
                </span>
                <span class="section-arrow">{supertagsExpanded ? "▾" : "▸"}</span>
            </button>

            {#if supertagsExpanded}
                <div class="section-content">
                    {#if loadingTags && supertags.length === 0}
                        <div class="empty-state"><span>⏳ 加载标签中...</span></div>
                    {:else if filteredSupertags.length === 0}
                        <div class="empty-state"><span>🏷️ 没有匹配的 Supertag</span></div>
                    {:else}
                        <div class="scope-sections">
                            {#each groupedSupertags as group, gIdx (group.scope)}
                                <div
                                    class="scope-group"
                                    class:has-divider={gIdx > 0}
                                    class:drag-over-group={dragOverScope === group.scope && Boolean(draggedTag)}
                                    on:dragover|preventDefault={() => {
                                        if (draggedTag) dragOverScope = group.scope;
                                    }}
                                    on:dragleave={(e) => handleGroupDragLeave(e, group.scope)}
                                    on:drop|preventDefault={() => handleDropOnGroup(group.scope)}
                                >
                                    <div class="scope-group-header">
                                        <span class="scope-group-title">{group.label}</span>
                                        <span class="scope-group-count">{group.items.length}</span>
                                    </div>

                                    {#if group.items.length === 0}
                                        <div class="scope-empty-drop" class:is-active={draggedTag && dragOverScope === group.scope}>
                                            {draggedTag ? "松手移入" : "空（可拖入）"}
                                        </div>
                                    {:else}
                                        <div class="scope-card-grid">
                                            {#each group.items as tag (tag.typeName)}
                                                {@const count = tagCounts.get(tag.typeName.toLowerCase()) || 0}
                                                {@const subs = subtagsByRoot.get(tag.typeName.toLowerCase()) || []}
                                                <div
                                                    class="workbench-card"
                                                    class:behavior-card={tag.hasBehavior}
                                                    class:disabled-card={!tag.enabled}
                                                    class:dragging-card={draggedTag === tag.typeName}
                                                    class:drag-over-top={dragOverTag === tag.typeName && draggedTag !== tag.typeName && dragOverAxis === "vertical" && dragOverPos === "before"}
                                                    class:drag-over-bottom={dragOverTag === tag.typeName && draggedTag !== tag.typeName && dragOverAxis === "vertical" && dragOverPos === "after"}
                                                    class:drag-over-left={dragOverTag === tag.typeName && draggedTag !== tag.typeName && dragOverAxis === "horizontal" && dragOverPos === "before"}
                                                    class:drag-over-right={dragOverTag === tag.typeName && draggedTag !== tag.typeName && dragOverAxis === "horizontal" && dragOverPos === "after"}
                                                    draggable="true"
                                                    on:dragstart={(e) => handleTagDragStart(e, tag.typeName)}
                                                    on:dragend={handleTagDragEnd}
                                                    on:dragover|preventDefault={(e) => handleCardDragOver(e, tag.typeName, group.scope)}
                                                    on:dragleave={() => {
                                                        if (dragOverTag === tag.typeName) dragOverTag = null;
                                                    }}
                                                    on:drop|preventDefault|stopPropagation={() => handleDropOnTag(tag.typeName, group.scope)}
                                                >
                                                    <div class="card-top">
                                                        <span class="supertag-pill">#{tag.typeName}</span>
                                                        <span class="count-pill">{count}</span>
                                                    </div>
                                                    <div class="card-actions">
                                                        <div
                                                            class="copy-btn-wrap"
                                                            on:mouseenter={() => {
                                                                if (subs.length > 0) showCopySubtagMenu(tag.typeName);
                                                            }}
                                                            on:mouseleave={() => {
                                                                if (subs.length > 0) scheduleCloseCopySubtagMenu(tag.typeName);
                                                            }}
                                                        >
                                                            <button
                                                                class="card-btn primary"
                                                                style="width: 100%;"
                                                                on:click|stopPropagation={() => {
                                                                    openCopyMenuTag = null;
                                                                    void handleCopySupertagLink(tag.typeName);
                                                                }}
                                                            >
                                                                <svg style="width: 11px; height: 11px; fill: currentColor; flex-shrink: 0;"><use xlink:href="#iconLink"></use></svg>
                                                                <span>复制{subs.length > 0 ? " ▾" : ""}</span>
                                                            </button>
                                                            {#if subs.length > 0 && openCopyMenuTag === tag.typeName}
                                                                <div
                                                                    class="copy-subtag-popover"
                                                                    on:mouseenter={() => showCopySubtagMenu(tag.typeName)}
                                                                    on:mouseleave={() => scheduleCloseCopySubtagMenu(tag.typeName)}
                                                                >
                                                                    <button
                                                                        type="button"
                                                                        class="copy-subtag-item"
                                                                        on:click|stopPropagation={() => {
                                                                            openCopyMenuTag = null;
                                                                            void handleCopySupertagLink(tag.typeName);
                                                                        }}
                                                                    >
                                                                        <span>📋 #{tag.typeName}</span>
                                                                    </button>
                                                                    {#each subs as sub}
                                                                        <button
                                                                            type="button"
                                                                            class="copy-subtag-item"
                                                                            on:click|stopPropagation={() => {
                                                                                openCopyMenuTag = null;
                                                                                void handleCopySupertagLink(sub);
                                                                            }}
                                                                        >
                                                                            <span>📋 #{sub}</span>
                                                                        </button>
                                                                    {/each}
                                                                </div>
                                                            {/if}
                                                        </div>
                                                        <button
                                                            class="card-btn"
                                                            on:click|stopPropagation={() => handleOpenSupertagDb(tag)}
                                                        >
                                                            <svg style="width: 11px; height: 11px; fill: currentColor; flex-shrink: 0;"><use xlink:href="#iconDatabase"></use></svg>
                                                            <span>数据</span>
                                                        </button>
                                                    </div>
                                                </div>
                                            {/each}
                                        </div>
                                    {/if}
                                </div>
                            {/each}
                        </div>
                    {/if}
                </div>
            {/if}
        </div>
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
        padding: 8px 8px 7px;
        background: var(--indexos-bg-base, var(--b3-theme-surface));
        border-bottom: 1px solid var(--indexos-border-light, var(--b3-border-color));
        display: flex;
        flex-direction: column;
        gap: 6px;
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

    .count-pill {
        font-family: ui-monospace, monospace;
        font-size: 10px;
        font-weight: 700;
        padding: 0 5px;
        border-radius: 999px;
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-badge-text);
        flex-shrink: 0;
    }

    .search-box {
        display: flex;
        align-items: center;
        gap: 5px;
        padding: 3px 7px;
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
        font-size: 11px;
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
        padding: 2px 7px;
        border-radius: 4px;
        border: 1px solid var(--indexos-border-subtle);
        background: transparent;
        color: var(--indexos-text-muted);
        font-size: 10px;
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
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .workbench-section {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }

    .section-header {
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 4px 6px;
        border-radius: 5px;
        border: 1px solid var(--indexos-border-light);
        background: var(--indexos-bg-base);
        color: var(--indexos-text-main);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.15s;
    }

    .section-header:hover {
        background: var(--indexos-bg-highlight);
    }

    .section-title {
        display: inline-flex;
        align-items: center;
        gap: 5px;
    }

    .section-arrow {
        font-size: 11px;
        color: var(--indexos-text-muted);
    }

    .section-content {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }

    .card-list {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
        gap: 5px;
    }

    .workbench-card {
        background: var(--indexos-bg-card);
        border: 1px solid var(--indexos-border-light);
        border-top: 2px solid var(--indexos-index-blue, #A1C4E6);
        border-radius: 5px;
        padding: 5px 6px;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 5px;
        min-width: 0;
        transition: background 0.15s, border-color 0.15s;
    }

    .workbench-card:hover {
        background: var(--indexos-bg-card-hover);
        border-color: var(--indexos-index-blue, #A1C4E6);
    }

    .workbench-card.composite-card {
        border-top-color: var(--indexos-detached-gold, #D9A74A);
    }

    .workbench-card.behavior-card {
        border-color: var(--indexos-detached-gold-border, rgba(217, 167, 74, 0.60));
        border-top: 2px solid var(--indexos-detached-gold, #D9A74A);
    }

    .workbench-card.behavior-card:hover {
        border-color: var(--indexos-detached-gold, #D9A74A);
    }

    .workbench-card.disabled-card {
        opacity: 0.55;
    }

    .card-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 3px;
        min-width: 0;
    }

    .card-name {
        font-size: 11px;
        font-weight: 600;
        color: var(--indexos-text-main);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex: 1;
        min-width: 0;
    }

    .type-tag {
        font-size: 9px;
        font-weight: 600;
        padding: 0 4px;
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
        font-size: 10.5px;
        font-weight: 600;
        color: var(--indexos-accent-badge-text);
        background: var(--indexos-accent-badge-bg);
        padding: 1px 5px;
        border-radius: 4px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        min-width: 0;
    }

    .card-actions {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 3px;
    }

    .card-actions.single-action {
        grid-template-columns: 1fr;
    }

    .card-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 2px;
        padding: 2px 3px;
        border-radius: 4px;
        border: 1px solid var(--indexos-border-light);
        background: var(--indexos-bg-surface);
        color: var(--indexos-text-main);
        font-size: 10.5px;
        line-height: 1.3;
        cursor: pointer;
        transition: all 0.15s;
        white-space: nowrap;
        min-width: 0;
        overflow: hidden;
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

    .hover-tooltip {
        position: fixed;
        z-index: 9999;
        width: 225px;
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

    .scope-sections {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        align-items: stretch;
    }

    .scope-group {
        display: flex;
        flex-direction: column;
        gap: 6px;
        min-width: 0;
        border-radius: 5px;
        padding: 2px;
        transition: background 0.12s ease, box-shadow 0.12s ease;
    }

    .scope-group.has-divider {
        margin-left: 5px;
        padding-left: 6px;
        border-left: 1px dashed var(--indexos-border-light, rgba(161, 196, 230, 0.65));
        border-top-left-radius: 0;
        border-bottom-left-radius: 0;
    }

    .scope-group.drag-over-group {
        background: var(--indexos-bg-highlight, rgba(161, 196, 230, 0.14));
        box-shadow: inset 0 0 0 1px var(--indexos-index-blue, #A1C4E6);
    }

    .scope-card-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
        gap: 6px;
        min-width: 0;
    }

    .scope-group-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 2px 3px;
        border-bottom: 1px solid var(--indexos-border-divider, rgba(161, 196, 230, 0.25));
    }

    .scope-group-title {
        font-size: 10.5px;
        font-weight: 700;
        color: var(--indexos-text-muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .scope-group-count {
        font-family: ui-monospace, monospace;
        font-size: 9.5px;
        color: var(--indexos-text-muted);
        opacity: 0.8;
    }

    .scope-empty-drop {
        font-size: 10px;
        color: var(--indexos-text-muted);
        text-align: center;
        padding: 14px 4px;
        border: 1px dashed var(--indexos-border-subtle);
        border-radius: 5px;
        opacity: 0.75;
    }

    .scope-empty-drop.is-active {
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
        background: var(--indexos-accent-badge-bg);
        opacity: 1;
    }

    .workbench-card {
        position: relative;
    }

    .workbench-card[draggable="true"] {
        cursor: grab;
    }

    .workbench-card.dragging-card {
        opacity: 0.38;
        cursor: grabbing;
    }

    /* 仿思源块拖拽插入指示线（支持单列上下 / 多列左右） */
    .workbench-card.drag-over-top::before,
    .workbench-card.drag-over-bottom::after {
        content: "";
        position: absolute;
        left: 2px;
        right: 2px;
        height: 2px;
        border-radius: 999px;
        background: var(--indexos-accent-primary, #28517F);
        box-shadow: 0 0 0 1px rgba(40, 81, 127, 0.12);
        z-index: 15;
        pointer-events: none;
    }

    .workbench-card.drag-over-top::before {
        top: -4px;
    }

    .workbench-card.drag-over-bottom::after {
        bottom: -4px;
    }

    .workbench-card.drag-over-left::before,
    .workbench-card.drag-over-right::after {
        content: "";
        position: absolute;
        top: 2px;
        bottom: 2px;
        width: 2px;
        border-radius: 999px;
        background: var(--indexos-accent-primary, #28517F);
        box-shadow: 0 0 0 1px rgba(40, 81, 127, 0.12);
        z-index: 15;
        pointer-events: none;
    }

    .workbench-card.drag-over-left::before {
        left: -4px;
    }

    .workbench-card.drag-over-right::after {
        right: -4px;
    }

    .copy-btn-wrap {
        position: relative;
        min-width: 0;
        display: flex;
    }

    .copy-subtag-popover {
        position: absolute;
        top: calc(100% + 5px);
        left: 0;
        min-width: 118px;
        max-width: 180px;
        padding: 4px;
        border-radius: 7px;
        background: var(--indexos-bg-container, #fff);
        border: 1px solid var(--indexos-border-light, rgba(161, 196, 230, 0.55));
        box-shadow: 0 8px 24px rgba(15, 36, 59, 0.14), 0 1px 3px rgba(15, 36, 59, 0.06);
        display: flex;
        flex-direction: column;
        gap: 2px;
        z-index: 40;
    }

    .copy-subtag-item {
        display: flex;
        align-items: center;
        width: 100%;
        padding: 5px 7px;
        border: none;
        border-radius: 5px;
        background: transparent;
        color: var(--indexos-text-main);
        font-family: ui-monospace, monospace;
        font-size: 11px;
        font-weight: 600;
        text-align: left;
        cursor: pointer;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        transition: background 0.12s ease, color 0.12s ease;
    }

    .copy-subtag-item:hover {
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-badge-text);
    }
</style>
