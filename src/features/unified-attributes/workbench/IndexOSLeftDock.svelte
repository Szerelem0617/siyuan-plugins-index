<script lang="ts">
    import { onMount, onDestroy } from "svelte";
    import { showMessage, confirm, getActiveEditor } from "siyuan";
    import { commandRegistry, type CommandDef, type CommandCategory } from "../../command/registry/command-registry";
    import { getLayer2CommandDisplayName } from "../../command/registration";
    import { encodeBtnHref } from "../../command/global-registration/inline-button";
    import { dispatchCommand } from "../../command/command-dispatcher";
    import { getUnifiedSupertagList, type UnifiedSupertagDefinition } from "../core/supertag-entity";
    import {
        updateSupertagLayout,
        getCommandLayoutMap,
        updateCommandLayout,
        normalizeCommandCategory,
        initSystemTables,
        saveMetaToStorage,
        applySupertagSeedUpdate
    } from "../../command/indexos/command-sqlite";
    import { getSeedCommandRows, type SupertagScope } from "../../command/indexos/seed-data";
    import { parseSupertags } from "../core/supertag-diff";
    import { openHostedAvSubdoc, ensureHostedDatabaseForTag, createHostedAvForTag, deleteHostedAvSubdoc, hasExternalAvBlock } from "../projection/av-vault";
    import { post } from "../../../shared/api-client/request";
    import { supertagBinder } from "../core/supertag-binder";
    import { supertagAVProjector } from "../projection/supertag-av-projector";
    import { getSqliteEngine } from "../../sqlite/sqlite-manager";
    import { refreshSupertagRegistry } from "../../command/utils/sync-service";
    import { openDbConfigDialog } from "../../av/av-setting/db-config";
    import { openSupertagUnifiedConfigByTag, openPresetSupertagImportDialog, insertOrUpdateSupertagDbRecord } from "../../command/av-interaction/type-db-handler";
    import { openGlobalAutomationDialog, openConfigForCommand, openRegistryCommandSelectorDialog, openCustomUserCommandDialog } from "../../command/av-interaction/command-db-handler";
    import { openEntryConfigDialog } from "../../command/entry-config-ui";
    import { openCompositeEditor, openCompositeEditorForRow } from "../../command/composite/manager";
    import { activeBlockTracker } from "../inspector/active-block-tracker";

    let isManageMode = false;
    let commandsExpanded = true;
    let supertagsExpanded = true;
    let searchQuery = "";
    let supertags: UnifiedSupertagDefinition[] = [];
    let tagCounts = new Map<string, number>();
    let loadingTags = false;

    let showCreateTagInput = false;
    let newTagName = "";

    let editingCmdId: string | null = null;
    let editingCmdName = "";
    let editingCmdDescId: string | null = null;
    let editingCmdDesc = "";
    let editingTagDescName: string | null = null;
    let editingTagDesc = "";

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

    let unsubscribeTracker: (() => void) | null = null;

    onMount(async () => {
        activeBlockTracker.init();
        // 订阅当前块/页面追踪器：快捷面板打开时同样框选被选中的块或页面（与属性面板共用同一套逻辑）
        unsubscribeTracker = activeBlockTracker.subscribe(() => {});
        window.addEventListener("index-plugin-refresh-supertags", handleExternalRefresh);
        window.addEventListener("index-plugin-refresh-commands", handleCommandsRefresh);
        await reloadAll();
    });

    onDestroy(() => {
        unsubscribeTracker?.();
        window.removeEventListener("index-plugin-refresh-supertags", handleExternalRefresh);
        window.removeEventListener("index-plugin-refresh-commands", handleCommandsRefresh);
    });

    type WorkbenchCommandItem = {
        cmd: CommandDef;
        displayName: string;
        description: string;
        category: CommandCategory;
        sortOrder: number;
        isDefault: boolean;
        rowId?: string;
        script?: string;
    };

    let commands: WorkbenchCommandItem[] = [];

    async function reloadCommands() {
        const rawCmds = commandRegistry.getAllCommands();
        const layoutMap = await getCommandLayoutMap().catch(() => new Map());
        const seedIds = new Set(getSeedCommandRows().map(s => s.commandID));
        const dbMeta = new Map<string, { rowId: string; label: string; script: string; description: string }>();
        try {
            await initSystemTables();
            const { db } = await getSqliteEngine();
            const pragma = db.exec(`PRAGMA table_info("command-db");`);
            const cols = (pragma[0]?.values || []).map((v: any) => String(v[1]));
            const hasComposite = cols.includes("Composite");
            const hasDesc = cols.includes("Description");
            const sql = `SELECT rowID, "主键", "Command ID", ${hasComposite ? '"Composite"' : "''"}, ${hasDesc ? '"Description"' : "''"} FROM "command-db";`;
            const res = db.exec(sql);
            for (const r of (res[0]?.values || [])) {
                const cmdId = String(r[2] || "").toLowerCase();
                if (!cmdId) continue;
                dbMeta.set(cmdId, {
                    rowId: String(r[0] || ""),
                    label: String(r[1] || ""),
                    script: String(r[3] || ""),
                    description: String(r[4] || "")
                });
            }
        } catch {
            // 忽略 sqlite 尚未就绪时的读取异常
        }

        commands = rawCmds
            .map((cmd, idx) => {
                const key = cmd.id.toLowerCase();
                const saved = layoutMap.get(key);
                const meta = dbMeta.get(key);
                const category = saved?.category
                    ? normalizeCommandCategory(saved.category)
                    : normalizeCommandCategory(cmd.meta?.category);
                const sortOrder = saved?.sortOrder ?? (idx + 1) * 10;
                const displayName = meta?.label || getLayer2CommandDisplayName(cmd.id, cmd.name);
                const description = meta?.description || cmd.description || (category === "interactive" ? "交互命令" : "系统命令");
                return {
                    cmd,
                    displayName,
                    description,
                    category,
                    sortOrder,
                    isDefault: seedIds.has(cmd.id),
                    rowId: meta?.rowId,
                    script: meta?.script || undefined
                };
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

    /**
     * 解析当前操作目标：
     * 1. 若焦点在文档树 (.file-tree / .b3-list--files)，返回文档树中选中的文档节点（支持多选）
     * 2. 否则解析当前激活编辑器的光标所在块/标题上下文（配合 mousedown|preventDefault 保持光标不丢失）
     */
    function resolveExecutionTargets(): Array<{
        protyleEl: HTMLElement | null;
        blockEl: HTMLElement | null;
        blockId: string;
        docId: string;
        source: "filetree" | "editor";
    }> {
        const activeEl = document.activeElement as HTMLElement | null;
        const fileTreeContainer = activeEl?.closest(".file-tree, .b3-list--files") as HTMLElement | null;
        if (fileTreeContainer) {
            const selectedFiles = Array.from(
                fileTreeContainer.querySelectorAll('.b3-list-item--focus[data-type="navigation-file"][data-node-id]')
            ) as HTMLElement[];
            if (selectedFiles.length > 0) {
                return selectedFiles
                    .map(el => ({
                        protyleEl: null,
                        blockEl: el,
                        blockId: el.getAttribute("data-node-id") || "",
                        docId: el.getAttribute("data-node-id") || "",
                        source: "filetree" as const
                    }))
                    .filter(t => Boolean(t.blockId));
            }
        }

        const editor = getActiveEditor();
        const protyleEl = (editor?.protyle?.element as HTMLElement | undefined) || null;
        const docId = editor?.protyle?.block?.rootID || "";
        let blockEl: HTMLElement | null = null;

        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && protyleEl) {
            const anchor = sel.anchorNode;
            const anchorEl = anchor instanceof Element ? anchor : anchor?.parentElement;
            if (anchorEl && protyleEl.contains(anchorEl)) {
                blockEl = anchorEl.closest("[data-node-id]") as HTMLElement | null;
            }
        }
        if (!blockEl && protyleEl) {
            blockEl = protyleEl.querySelector(".protyle-wysiwyg [data-node-id].protyle-wysiwyg--select") as HTMLElement | null;
        }
        const blockId = blockEl?.getAttribute("data-node-id") || docId;
        if (!protyleEl && !blockId) return [];
        return [{ protyleEl, blockEl, blockId, docId, source: "editor" }];
    }

    async function handleExecuteCommand(item: WorkbenchCommandItem) {
        const targets = resolveExecutionTargets();
        if (targets.length === 0) {
            showMessage("请先将光标置于笔记正文，或在文档树中选择页面", 2500, "info");
            return;
        }
        try {
            for (const ctx of targets) {
                await dispatchCommand(item.cmd.id, {}, {
                    blockEl: ctx.blockEl || ctx.protyleEl,
                    protyleEl: ctx.protyleEl,
                    blockId: ctx.blockId || undefined,
                    docId: ctx.docId || undefined
                });
            }
        } catch (err: any) {
            console.error("[IndexOSLeftDock] 执行命令失败:", err);
            showMessage(`执行失败: ${err?.message || err}`, 3500, "error");
        }
    }

    async function handleApplySupertagToCursor(tagName: string) {
        const cleanTag = tagName.replace(/^#+/, "").trim();
        const targets = resolveExecutionTargets();
        if (targets.length === 0) {
            showMessage("请先将光标置于笔记块/标题，或在文档树中选择页面", 2500, "info");
            return;
        }
        try {
            for (const ctx of targets) {
                const targetId = ctx.blockId || ctx.docId;
                if (!targetId) continue;
                await dispatchCommand("index.addSupertag", { tag: cleanTag, id: targetId }, {
                    blockEl: ctx.blockEl || ctx.protyleEl,
                    protyleEl: ctx.protyleEl,
                    blockId: targetId,
                    docId: ctx.docId || undefined
                });
            }
            const suffix = targets.length > 1 ? `（共 ${targets.length} 项）` : "";
            showMessage(`🏷️ 已添加 #${cleanTag}${suffix}`);
            void refreshTagCounts();
        } catch (err: any) {
            console.error("[IndexOSLeftDock] 打标失败:", err);
            showMessage(`打标失败: ${err?.message || err}`, 3500, "error");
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

    // ==================== 管理模式：命令操作 ====================
    function autoResizeTextarea(node: HTMLTextAreaElement) {
        const resize = () => {
            node.style.height = "auto";
            node.style.height = `${node.scrollHeight}px`;
        };
        resize();
        node.addEventListener("input", resize);
        return {
            destroy() {
                node.removeEventListener("input", resize);
            }
        };
    }

    function startCmdRename(item: WorkbenchCommandItem) {
        editingCmdId = item.cmd.id;
        editingCmdName = item.displayName;
    }

    function cancelCmdRename() {
        editingCmdId = null;
        editingCmdName = "";
    }

    function startCmdDescEdit(item: WorkbenchCommandItem) {
        editingCmdDescId = item.cmd.id;
        editingCmdDesc = item.description;
    }

    function cancelCmdDescEdit() {
        editingCmdDescId = null;
        editingCmdDesc = "";
    }

    async function persistCommandField(item: WorkbenchCommandItem, column: "主键" | "Description", value: string) {
        await initSystemTables();
        const { db } = await getSqliteEngine();
        if (item.rowId) {
            db.run(`UPDATE "command-db" SET "${column}" = ?, _updated = ? WHERE rowID = ?;`, [value, Date.now(), item.rowId]);
        } else {
            db.run(`UPDATE "command-db" SET "${column}" = ?, _updated = ? WHERE "Command ID" = ?;`, [value, Date.now(), item.cmd.id]);
        }
        const def = commandRegistry.getCommand(item.cmd.id);
        if (def) {
            if (column === "主键") def.name = value;
            else def.description = value;
        }
        await saveMetaToStorage();
        await refreshSupertagRegistry();
        await reloadCommands();
    }

    async function commitCmdRename(item: WorkbenchCommandItem) {
        if (editingCmdId !== item.cmd.id) return;
        const trimmed = editingCmdName.trim();
        editingCmdId = null;
        if (!trimmed || trimmed === item.displayName) return;
        try {
            await persistCommandField(item, "主键", trimmed);
            showMessage(`✓ 已重命名为: ${trimmed}`);
        } catch (e: any) {
            showMessage(`重命名失败: ${e?.message || e}`, 3500, "error");
        }
    }

    async function commitCmdDesc(item: WorkbenchCommandItem) {
        if (editingCmdDescId !== item.cmd.id) return;
        const trimmed = editingCmdDesc.trim();
        editingCmdDescId = null;
        if (trimmed === item.description) return;
        try {
            await persistCommandField(item, "Description", trimmed);
            showMessage("✓ 已更新命令描述");
        } catch (e: any) {
            showMessage(`更新描述失败: ${e?.message || e}`, 3500, "error");
        }
    }

    function handleConfigureCommand(item: WorkbenchCommandItem) {
        const isComposite = item.cmd.id.startsWith("composite.") || item.cmd.id.startsWith("pipeline.") || Boolean(item.script);
        if (isComposite) {
            if (item.rowId) {
                openCompositeEditorForRow(item.rowId, item.script || "", "steps", () => void reloadCommands());
            } else {
                openCompositeEditor("steps", () => void reloadCommands());
            }
        } else {
            openConfigForCommand(item.cmd, item.displayName);
        }
    }

    function handleDeleteCommand(item: WorkbenchCommandItem) {
        if (item.isDefault) return;
        confirm(
            "确认删除命令",
            `确定要删除「${item.displayName}」(${item.cmd.id}) 吗？删除后将从命令管理与快捷入口中移除。`,
            async () => {
                try {
                    const { db } = await getSqliteEngine();
                    if (item.rowId) {
                        db.run(`DELETE FROM "command-db" WHERE rowID = ?;`, [item.rowId]);
                    }
                    db.run(`DELETE FROM "command-db" WHERE "Command ID" = ?;`, [item.cmd.id]);
                    if (item.cmd.id.startsWith("composite.") || item.cmd.id.startsWith("pipeline.") || item.cmd.id.startsWith("user.")) {
                        commandRegistry.unregisterCommand(item.cmd.id);
                    }
                    await saveMetaToStorage();
                    await refreshSupertagRegistry();
                    await reloadCommands();
                    showMessage(`✓ 已删除命令: ${item.displayName}`);
                } catch (e: any) {
                    showMessage(`删除失败: ${e?.message || e}`, 3500, "error");
                }
            }
        );
    }

    // ==================== 管理模式：Supertag 操作 ====================
    async function openOrCreateDatabaseSettings(tag: UnifiedSupertagDefinition) {
        const tagName = tag.typeName;
        let avId = tag.selectedAvId;
        let avBlockId = tag.matchedAvBlocks?.find(b => b.id === avId)?.blockId || tag.matchedAvBlocks?.[0]?.blockId || "";

        if (avId && !avBlockId) {
            try {
                const checkRes = await post("/api/query/sql", {
                    stmt: `SELECT id FROM blocks WHERE type = 'av' AND (id = '${avId}' OR markdown LIKE '%data-av-id="${avId}"%') LIMIT 1`
                });
                const rows = Array.isArray(checkRes) ? checkRes : (checkRes?.data || []);
                if (rows.length > 0 && rows[0]?.id) {
                    avBlockId = rows[0].id;
                } else {
                    avId = "";
                }
            } catch {
                avId = "";
            }
        }

        if (!avId || !avBlockId) {
            const created = await createHostedAvForTag(tagName);
            if (!created?.avId) {
                showMessage(`无法为 #${tagName} 创建数据库`, 3000, "error");
                return;
            }
            avId = created.avId;
            avBlockId = created.blockId || created.avId;
            await supertagBinder.setPref(tagName, avId);
            const { SupertagAVProjector } = await import("../projection/supertag-av-projector");
            await SupertagAVProjector.getInstance().projectSupertagToAV(tagName, avId);
            await reloadSupertags();
        }
        openDbConfigDialog(avId, avBlockId);
    }

    async function openSupertagWidgetConfig(tag: UnifiedSupertagDefinition) {
        const dialog = new Dialog({
            title: `配置 #${tag.typeName} 标签徽章`,
            content: `<div class="b3-dialog__content" id="indexos-widget-cfg-mount" style="height: 100%; display: flex; flex-direction: column;"></div>`,
            width: "440px",
            height: "360px"
        });
        dialog.element.classList.add("indexos-dialog");
        dialog.element.querySelector(".b3-dialog__header")?.remove();

        const { default: SupertagWidgetConfigDialog } = await import("./SupertagWidgetConfigDialog.svelte");
        new SupertagWidgetConfigDialog({
            target: dialog.element.querySelector("#indexos-widget-cfg-mount")!,
            props: {
                dialog,
                tagName: tag.typeName,
                onSaved: async () => {
                    await reloadSupertags();
                }
            }
        });
    }

    async function handleApplySeedUpdate(tag: UnifiedSupertagDefinition) {
        confirm(
            "确认更新内置定义",
            `确定要将 #${tag.typeName} 更新为最新内置定义吗？这会覆盖当前的脚本与字段配置（保留已绑定的数据库）。`,
            async () => {
                const ok = await applySupertagSeedUpdate(tag.typeName);
                if (ok) {
                    showMessage(`✓ 已将 #${tag.typeName} 更新为最新内置定义`);
                    await reloadSupertags();
                } else {
                    showMessage(`未找到 #${tag.typeName} 的内置更新`, 3000, "info");
                }
            }
        );
    }

    async function deleteCustomSupertag(tag: UnifiedSupertagDefinition) {
        const clean = tag.typeName.toLowerCase().trim();
        await initSystemTables();
        const { db } = await getSqliteEngine();
        db.run(`DELETE FROM "supertag-db" WHERE lower("主键") = ?;`, [clean]);
        await supertagBinder.setPref(clean, "");
        if (tag.selectedAvId) {
            if (supertagAVProjector.isVirtualProjection(tag.selectedAvId)) {
                await supertagAVProjector.unbindTagFromAV(tag.selectedAvId);
            }
            await deleteHostedAvSubdoc(tag.selectedAvId);
        }
        await saveMetaToStorage();
        await refreshSupertagRegistry();
        await reloadSupertags();
        showMessage(`✓ 已删除超级标签 #${tag.typeName}`);
    }

    async function handleToggleEnable(tag: UnifiedSupertagDefinition, checked: boolean) {
        try {
            await supertagBinder.setPref(tag.typeName, checked ? "enabled" : "disabled");
            tag.enabled = checked;
            supertags = [...supertags];
            if (checked) {
                showMessage(`✓ 超级标签 #${tag.typeName} 推荐已启用`);
                return;
            }
            showMessage(`✗ 超级标签 #${tag.typeName} 已关闭`);
            if (!tag.isBuiltin) {
                const hasExternal = tag.selectedAvId ? await hasExternalAvBlock(tag.selectedAvId) : false;
                if (!hasExternal) {
                    confirm(
                        "是否删除该超级标签",
                        `#${tag.typeName} 在普通笔记中没有关联的外部数据库，是否直接彻底删除？（取消则仅关闭）`,
                        async () => {
                            await deleteCustomSupertag(tag);
                        }
                    );
                }
            }
        } catch (e: any) {
            showMessage(`保存配置失败: ${e?.message || e}`, 4000, "error");
        }
    }

    function startTagDescEdit(tag: UnifiedSupertagDefinition) {
        editingTagDescName = tag.typeName;
        editingTagDesc = tag.description || "";
    }

    function cancelTagDescEdit() {
        editingTagDescName = null;
        editingTagDesc = "";
    }

    async function commitTagDesc(tag: UnifiedSupertagDefinition) {
        if (editingTagDescName !== tag.typeName) return;
        const trimmed = editingTagDesc.trim();
        editingTagDescName = null;
        if (trimmed === (tag.description || "")) return;

        try {
            const clean = tag.typeName.replace(/^#+/, "").trim().toLowerCase();
            await initSystemTables();
            const { db } = await getSqliteEngine();
            const exists = db.exec(`SELECT rowID FROM "supertag-db" WHERE lower("主键") = ? LIMIT 1;`, [clean]);
            if (!exists.length || !exists[0].values.length) {
                await insertOrUpdateSupertagDbRecord(clean);
            }
            db.run(`UPDATE "supertag-db" SET "Description" = ?, _updated = ? WHERE lower("主键") = ?;`, [trimmed, Date.now(), clean]);
            await saveMetaToStorage();
            await reloadSupertags();
            showMessage("✓ 已更新标签描述");
        } catch (e: any) {
            showMessage(`更新描述失败: ${e?.message || e}`, 3500, "error");
        }
    }

    async function handleCreateNewTag() {
        const clean = newTagName.replace(/^#+/, "").trim().toLowerCase();
        if (!clean) {
            showMessage("请输入有效的超级标签名称", 3000, "error");
            return;
        }
        if (supertags.some(item => item.typeName.toLowerCase() === clean)) {
            showMessage(`超级标签 #${clean} 已存在`, 3000, "info");
            searchQuery = clean;
            showCreateTagInput = false;
            newTagName = "";
            return;
        }
        try {
            showMessage(`正在创建超级标签 #${clean}...`, 1500, "info");
            await supertagBinder.setPref(clean, "enabled");
            await insertOrUpdateSupertagDbRecord(clean);
            await createHostedAvForTag(clean);
            await refreshSupertagRegistry();
            showMessage(`✓ 成功创建超级标签 #${clean}！`, 3000);
            showCreateTagInput = false;
            newTagName = "";
            await reloadSupertags();
        } catch (e: any) {
            showMessage(`创建失败: ${e?.message || e}`, 4000, "error");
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
        if (!isManageMode && !tag.enabled) return false;
        if (!normalizedQuery) return true;
        return (
            tag.typeName.toLowerCase().includes(normalizedQuery) ||
            (tag.description || "").toLowerCase().includes(normalizedQuery)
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

    function handleTagDragStart(e: DragEvent, tagName: string) {
        draggedTag = tagName;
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

<div class="indexos-left-workbench" class:is-manage-mode={isManageMode}>
    <!-- 顶部品牌标题与快捷管理入口 -->
    <div class="workbench-header">
        <div class="header-top">
            <div class="brand-title">
                <span class="brand-badge">INDEXOS</span>
                <span class="brand-text">{isManageMode ? "管理模式" : "快捷面板"}</span>
            </div>
            <div class="header-actions">
                <button
                    class="icon-btn"
                    class:is-active={isManageMode}
                    title={isManageMode ? "退出管理模式" : "切换到管理模式"}
                    on:click={() => {
                        isManageMode = !isManageMode;
                        showCreateTagInput = false;
                        editingCmdId = null;
                        editingCmdDescId = null;
                    }}
                >
                    {#if isManageMode}
                        <span class="manage-exit-label">完成</span>
                    {:else}
                        <svg style="width: 14px; height: 14px; fill: currentColor; display: block;"><use xlink:href="#iconSettings"></use></svg>
                    {/if}
                </button>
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
                    {#if isManageMode}
                        <div class="manage-subbar">
                            <button
                                type="button"
                                class="manage-pill-btn"
                                title="从系统内置注册表导入命令"
                                on:click={() => openRegistryCommandSelectorDialog(() => void reloadCommands())}
                            >
                                <span>+ 导入</span>
                            </button>
                            <button
                                type="button"
                                class="manage-pill-btn"
                                title="创建新的原子命令"
                                on:click={() => openCustomUserCommandDialog(() => void reloadCommands())}
                            >
                                <span>+ 创建</span>
                            </button>
                            <button
                                type="button"
                                class="manage-pill-btn"
                                title="创建多步骤流式复合命令管道"
                                on:click={() => openCompositeEditor("steps", () => void reloadCommands())}
                            >
                                <span>+ 复合</span>
                            </button>
                            <button
                                type="button"
                                class="manage-pill-btn"
                                title="配置顶栏、底栏、侧栏与右键快捷菜单入口"
                                on:click={openEntryConfigDialog}
                            >
                                <span>🧭 UI 入口</span>
                            </button>
                            <button
                                type="button"
                                class="manage-pill-btn"
                                title="后台自动化定时与事件触发引擎"
                                on:click={openGlobalAutomationDialog}
                            >
                                <span>⏰ 后台执行</span>
                            </button>
                        </div>
                    {/if}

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
                                                {@const isComposite = item.cmd.id.startsWith("composite.") || item.cmd.id.startsWith("pipeline.") || Boolean(item.script)}
                                                {@const hasConfig = (item.cmd.params && item.cmd.params.length > 0) || isComposite}
                                                <div
                                                    class="workbench-card"
                                                    class:dragging-card={draggedCmdId === item.cmd.id}
                                                    class:drag-over-top={dragOverCmdId === item.cmd.id && draggedCmdId !== item.cmd.id && cmdDragOverAxis === "vertical" && cmdDragOverPos === "before"}
                                                    class:drag-over-bottom={dragOverCmdId === item.cmd.id && draggedCmdId !== item.cmd.id && cmdDragOverAxis === "vertical" && cmdDragOverPos === "after"}
                                                    class:drag-over-left={dragOverCmdId === item.cmd.id && draggedCmdId !== item.cmd.id && cmdDragOverAxis === "horizontal" && cmdDragOverPos === "before"}
                                                    class:drag-over-right={dragOverCmdId === item.cmd.id && draggedCmdId !== item.cmd.id && cmdDragOverAxis === "horizontal" && cmdDragOverPos === "after"}
                                                    draggable={editingCmdId !== item.cmd.id && editingCmdDescId !== item.cmd.id}
                                                    on:dragstart={(e) => handleCmdDragStart(e, item.cmd.id)}
                                                    on:dragend={handleCmdDragEnd}
                                                    on:dragover|preventDefault={(e) => handleCmdCardDragOver(e, item.cmd.id, group.category)}
                                                    on:dragleave={() => {
                                                        if (dragOverCmdId === item.cmd.id) dragOverCmdId = null;
                                                    }}
                                                    on:drop|preventDefault|stopPropagation={() => handleDropOnCmd(item.cmd.id, group.category)}
                                                    on:mouseenter={(e) => {
                                                        if (!isManageMode) showCardTooltip(e, item.displayName, item.description || "暂无描述", item.cmd.id);
                                                    }}
                                                    on:mouseleave={hideCardTooltip}
                                                >
                                                    <div class="card-top">
                                                        {#if isManageMode && editingCmdId === item.cmd.id}
                                                            <!-- svelte-ignore a11y-autofocus -->
                                                            <input
                                                                type="text"
                                                                class="inline-edit-input"
                                                                bind:value={editingCmdName}
                                                                autofocus
                                                                on:keydown={(e) => {
                                                                    if (e.key === "Enter") commitCmdRename(item);
                                                                    else if (e.key === "Escape") cancelCmdRename();
                                                                }}
                                                                on:blur={() => commitCmdRename(item)}
                                                            />
                                                        {:else}
                                                            <span
                                                                class="card-name"
                                                                title={isManageMode ? `${item.displayName}（双击可重命名）` : item.displayName}
                                                                on:dblclick={() => { if (isManageMode) startCmdRename(item); }}
                                                            >{item.displayName}</span>
                                                            {#if isManageMode}
                                                                <div class="inline-card-tools">
                                                                    <button
                                                                        type="button"
                                                                        class="mini-icon-btn"
                                                                        title="重命名命令"
                                                                        on:click|stopPropagation={() => startCmdRename(item)}
                                                                    >
                                                                        <svg style="width: 10px; height: 10px; fill: currentColor;"><use xlink:href="#iconEdit"></use></svg>
                                                                    </button>
                                                                    {#if !item.isDefault}
                                                                        <button
                                                                            type="button"
                                                                            class="mini-icon-btn danger"
                                                                            title="删除命令"
                                                                            on:click|stopPropagation={() => handleDeleteCommand(item)}
                                                                        >✕</button>
                                                                    {/if}
                                                                </div>
                                                            {/if}
                                                        {/if}
                                                    </div>

                                                    {#if isManageMode}
                                                        <div class="manage-desc-box">
                                                            {#if editingCmdDescId === item.cmd.id}
                                                                <!-- svelte-ignore a11y-autofocus -->
                                                                <textarea
                                                                    class="inline-edit-textarea"
                                                                    rows="1"
                                                                    use:autoResizeTextarea
                                                                    bind:value={editingCmdDesc}
                                                                    autofocus
                                                                    on:keydown={(e) => {
                                                                        if (e.key === "Enter" && !e.shiftKey) {
                                                                            e.preventDefault();
                                                                            commitCmdDesc(item);
                                                                        } else if (e.key === "Escape") {
                                                                            cancelCmdDescEdit();
                                                                        }
                                                                    }}
                                                                    on:blur={() => commitCmdDesc(item)}
                                                                />
                                                            {:else}
                                                                <div class="manage-desc-row" on:dblclick={() => startCmdDescEdit(item)}>
                                                                    <div
                                                                        class="manage-desc-text"
                                                                        title={`${item.description}（双击可编辑描述）`}
                                                                    >
                                                                        {item.description}
                                                                    </div>
                                                                    <button
                                                                        type="button"
                                                                        class="mini-icon-btn"
                                                                        title="编辑命令描述"
                                                                        on:click|stopPropagation={() => startCmdDescEdit(item)}
                                                                    >
                                                                        <svg style="width: 10px; height: 10px; fill: currentColor;"><use xlink:href="#iconEdit"></use></svg>
                                                                    </button>
                                                                </div>
                                                            {/if}
                                                        </div>
                                                        {#if hasConfig}
                                                            <div class="card-actions single-action">
                                                                <button
                                                                    type="button"
                                                                    class="card-btn"
                                                                    on:click|stopPropagation={() => handleConfigureCommand(item)}
                                                                >
                                                                    <svg style="width: 11px; height: 11px; fill: currentColor; flex-shrink: 0;"><use xlink:href="#iconSettings"></use></svg>
                                                                    <span>配置</span>
                                                                </button>
                                                            </div>
                                                        {/if}
                                                    {:else}
                                                        <div class="card-actions">
                                                            <button
                                                                type="button"
                                                                class="card-btn primary"
                                                                title="直接对当前光标位置执行"
                                                                on:mousedown|preventDefault
                                                                on:click|stopPropagation={() => handleExecuteCommand(item)}
                                                            >
                                                                <span>⚡ 执行</span>
                                                            </button>
                                                            <button
                                                                type="button"
                                                                class="card-btn"
                                                                title="复制命令链接"
                                                                on:mousedown|preventDefault
                                                                on:click|stopPropagation={() => handleCopyCommandLink(item)}
                                                            >
                                                                <svg style="width: 11px; height: 11px; fill: currentColor; flex-shrink: 0;"><use xlink:href="#iconLink"></use></svg>
                                                                <span>复制</span>
                                                            </button>
                                                        </div>
                                                    {/if}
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
                    {#if isManageMode}
                        <div class="manage-subbar">
                            <button
                                type="button"
                                class="manage-pill-btn"
                                title="从特色预设模板一键导入 Supertag"
                                on:click={() => openPresetSupertagImportDialog(() => void reloadSupertags())}
                            >
                                <span>+ 导入</span>
                            </button>
                            <button
                                type="button"
                                class="manage-pill-btn"
                                title="新建自定义超级标签"
                                on:click={() => { showCreateTagInput = !showCreateTagInput; newTagName = ""; }}
                            >
                                <span>+ 创建</span>
                            </button>
                        </div>

                        {#if showCreateTagInput}
                            <div class="inline-create-tag-box">
                                <span style="font-weight: 700; color: var(--indexos-accent-primary);">#</span>
                                <!-- svelte-ignore a11y-autofocus -->
                                <input
                                    type="text"
                                    class="inline-edit-input"
                                    placeholder="输入标签名 (如 book, todo)..."
                                    bind:value={newTagName}
                                    autofocus
                                    on:keydown={(e) => {
                                        if (e.key === "Enter") handleCreateNewTag();
                                        if (e.key === "Escape") showCreateTagInput = false;
                                    }}
                                />
                                <button type="button" class="manage-pill-btn gold" on:click={handleCreateNewTag}>创建</button>
                            </div>
                        {/if}
                    {/if}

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
                                                <div
                                                    class="workbench-card"
                                                    class:behavior-card={tag.hasBehavior}
                                                    class:disabled-card={!tag.enabled}
                                                    class:dragging-card={draggedTag === tag.typeName}
                                                    class:drag-over-top={dragOverTag === tag.typeName && draggedTag !== tag.typeName && dragOverAxis === "vertical" && dragOverPos === "before"}
                                                    class:drag-over-bottom={dragOverTag === tag.typeName && draggedTag !== tag.typeName && dragOverAxis === "vertical" && dragOverPos === "after"}
                                                    class:drag-over-left={dragOverTag === tag.typeName && draggedTag !== tag.typeName && dragOverAxis === "horizontal" && dragOverPos === "before"}
                                                    class:drag-over-right={dragOverTag === tag.typeName && draggedTag !== tag.typeName && dragOverAxis === "horizontal" && dragOverPos === "after"}
                                                    draggable={editingTagDescName !== tag.typeName}
                                                    on:dragstart={(e) => handleTagDragStart(e, tag.typeName)}
                                                    on:dragend={handleTagDragEnd}
                                                    on:dragover|preventDefault={(e) => handleCardDragOver(e, tag.typeName, group.scope)}
                                                    on:dragleave={() => {
                                                        if (dragOverTag === tag.typeName) dragOverTag = null;
                                                    }}
                                                    on:drop|preventDefault|stopPropagation={() => handleDropOnTag(tag.typeName, group.scope)}
                                                    on:mouseenter={(e) => {
                                                        if (!isManageMode) showCardTooltip(e, `#${tag.typeName}`, tag.description || (tag.hasDataSchema ? "已绑定数据库" : "点击打标或查看文档"), tag.hasBehavior ? "含自动规则" : "");
                                                    }}
                                                    on:mouseleave={hideCardTooltip}
                                                >
                                                    <div class="card-top">
                                                        <span class="supertag-pill">#{tag.typeName}</span>
                                                        {#if isManageMode}
                                                            <input
                                                                class="b3-switch"
                                                                style="transform: scale(0.82);"
                                                                type="checkbox"
                                                                checked={tag.enabled}
                                                                title={tag.enabled ? "已启用" : "已禁用"}
                                                                on:click|stopPropagation
                                                                on:change={(e) => handleToggleEnable(tag, e.currentTarget.checked)}
                                                            />
                                                        {:else}
                                                            <span class="count-pill">{count}</span>
                                                        {/if}
                                                    </div>

                                                    {#if isManageMode}
                                                        {#if tag.isDuplicateName}
                                                            <div class="dup-warn-line" title="工作区内存在多个同名数据库">
                                                                ⚠ 重名 ({tag.matchedCount})
                                                            </div>
                                                        {/if}
                                                        <div class="manage-desc-box">
                                                            {#if editingTagDescName === tag.typeName}
                                                                <!-- svelte-ignore a11y-autofocus -->
                                                                <textarea
                                                                    class="inline-edit-textarea"
                                                                    rows="1"
                                                                    placeholder="输入标签用途说明..."
                                                                    use:autoResizeTextarea
                                                                    bind:value={editingTagDesc}
                                                                    autofocus
                                                                    on:keydown={(e) => {
                                                                        if (e.key === "Enter" && !e.shiftKey) {
                                                                            e.preventDefault();
                                                                            commitTagDesc(tag);
                                                                        } else if (e.key === "Escape") {
                                                                            cancelTagDescEdit();
                                                                        }
                                                                    }}
                                                                    on:blur={() => commitTagDesc(tag)}
                                                                />
                                                            {:else}
                                                                <div class="manage-desc-row" on:dblclick={() => startTagDescEdit(tag)}>
                                                                    <div
                                                                        class="manage-desc-text"
                                                                        class:is-placeholder={!tag.description}
                                                                        title={tag.description ? `${tag.description}（双击可编辑描述）` : "点击添加标签描述"}
                                                                    >
                                                                        {tag.description || "添加描述..."}
                                                                    </div>
                                                                    <button
                                                                        type="button"
                                                                        class="mini-icon-btn"
                                                                        title="编辑标签描述"
                                                                        on:click|stopPropagation={() => startTagDescEdit(tag)}
                                                                    >
                                                                        <svg style="width: 10px; height: 10px; fill: currentColor;"><use xlink:href="#iconEdit"></use></svg>
                                                                    </button>
                                                                </div>
                                                            {/if}
                                                        </div>
                                                        <div class="card-actions manage-wrap-actions">
                                                            <button
                                                                type="button"
                                                                class="card-btn"
                                                                title="配置字段与子标签"
                                                                on:click|stopPropagation={() => openOrCreateDatabaseSettings(tag)}
                                                            >
                                                                <svg style="width: 11px; height: 11px; fill: currentColor; flex-shrink: 0;"><use xlink:href="#iconSettings"></use></svg>
                                                                <span>字段</span>
                                                            </button>
                                                            <button
                                                                type="button"
                                                                class="card-btn"
                                                                class:gold={Boolean(tag.widgetConfig)}
                                                                title="配置标签内嵌徽章"
                                                                on:click|stopPropagation={() => openSupertagWidgetConfig(tag)}
                                                            >
                                                                <svg style="width: 11px; height: 11px; fill: currentColor; flex-shrink: 0;"><use xlink:href="#iconSparkles"></use></svg>
                                                                <span>徽章</span>
                                                            </button>
                                                            <button
                                                                type="button"
                                                                class="card-btn"
                                                                class:gold={tag.hasBehavior}
                                                                title="配置触发命令"
                                                                on:click|stopPropagation={() => openSupertagUnifiedConfigByTag(tag.typeName)}
                                                            >
                                                                <svg style="width: 11px; height: 11px; fill: currentColor; flex-shrink: 0;"><use xlink:href="#iconSettings"></use></svg>
                                                                <span>命令</span>
                                                            </button>
                                                            {#if tag.hasSeedUpdate}
                                                                <button
                                                                    type="button"
                                                                    class="card-btn gold"
                                                                    title="更新内置定义"
                                                                    on:click|stopPropagation={() => handleApplySeedUpdate(tag)}
                                                                >
                                                                    <span>🔄 更新</span>
                                                                </button>
                                                            {/if}
                                                        </div>
                                                    {:else}
                                                        <div class="card-actions">
                                                            <button
                                                                type="button"
                                                                class="card-btn primary"
                                                                title="直接为当前光标块/页面打标"
                                                                on:mousedown|preventDefault
                                                                on:click|stopPropagation={() => handleApplySupertagToCursor(tag.typeName)}
                                                            >
                                                                <span>🏷️ 打标</span>
                                                            </button>
                                                            <button
                                                                type="button"
                                                                class="card-btn"
                                                                on:click|stopPropagation={() => handleOpenSupertagDb(tag)}
                                                            >
                                                                <svg style="width: 11px; height: 11px; fill: currentColor; flex-shrink: 0;"><use xlink:href="#iconDatabase"></use></svg>
                                                                <span>数据</span>
                                                            </button>
                                                        </div>
                                                    {/if}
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

    .indexos-left-workbench.is-manage-mode {
        background: #E4EDF7;
    }

    :global(html[data-theme-mode="dark"]) .indexos-left-workbench.is-manage-mode,
    :global(.theme-dark) .indexos-left-workbench.is-manage-mode {
        background: #0B1526;
    }

    .indexos-left-workbench.is-manage-mode .workbench-header {
        background: #1E3A5F;
        border-bottom-color: #162C49;
    }

    :global(html[data-theme-mode="dark"]) .indexos-left-workbench.is-manage-mode .workbench-header,
    :global(.theme-dark) .indexos-left-workbench.is-manage-mode .workbench-header {
        background: #0F2744;
        border-bottom-color: rgba(56, 189, 248, 0.25);
    }

    .indexos-left-workbench.is-manage-mode .brand-badge {
        background: rgba(255, 255, 255, 0.16);
        color: #FFFFFF;
        border-color: rgba(255, 255, 255, 0.28);
    }

    .indexos-left-workbench.is-manage-mode .brand-text {
        color: #FFFFFF;
    }

    .indexos-left-workbench.is-manage-mode .search-box {
        background: var(--indexos-bg-card, #FFFFFF);
        border-color: rgba(255, 255, 255, 0.22);
    }

    .indexos-left-workbench.is-manage-mode .section-header {
        border-color: rgba(40, 81, 127, 0.18);
        border-left: 3px solid #28517F;
        background: #D6E3F1;
    }

    :global(html[data-theme-mode="dark"]) .indexos-left-workbench.is-manage-mode .section-header,
    :global(.theme-dark) .indexos-left-workbench.is-manage-mode .section-header {
        border-color: rgba(56, 189, 248, 0.22);
        border-left: 3px solid #38BDF8;
        background: #15253B;
    }

    .icon-btn {
        background: transparent;
        border: none;
        cursor: pointer;
        padding: 4px 6px;
        border-radius: 5px;
        font-size: 12px;
        color: var(--indexos-text-muted);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transition: all 0.15s;
    }

    .icon-btn:hover {
        color: var(--indexos-text-main);
        background: var(--indexos-bg-highlight);
    }

    .icon-btn.is-active {
        background: rgba(255, 255, 255, 0.18);
        color: #FFFFFF;
        border: 1px solid rgba(255, 255, 255, 0.32);
        padding: 2px 8px;
    }

    .icon-btn.is-active:hover {
        background: rgba(255, 255, 255, 0.28);
        color: #FFFFFF;
    }

    .manage-exit-label {
        font-size: 11px;
        font-weight: 600;
        line-height: 1.4;
    }

    .manage-console-bar,
    .manage-subbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 5px;
    }

    .manage-subbar {
        padding-bottom: 6px;
        border-bottom: 1px dashed var(--indexos-border-light);
    }

    .manage-pill-btn {
        appearance: none;
        border: 1px solid var(--indexos-border-light);
        background: var(--indexos-bg-card);
        color: var(--indexos-text-main);
        border-radius: 5px;
        padding: 3px 7px;
        font-size: 11px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        transition: all 0.15s;
    }

    .manage-pill-btn:hover {
        border-color: var(--indexos-accent-primary, #3B82F6);
        background: var(--indexos-bg-highlight);
    }

    .manage-pill-btn.gold {
        color: var(--indexos-detached-gold, #D9A74A);
        border-color: rgba(217, 167, 74, 0.55);
        background: rgba(217, 167, 74, 0.08);
        font-weight: 600;
    }

    .inline-create-tag-box {
        display: flex;
        align-items: center;
        gap: 5px;
        padding: 5px 6px;
        border-radius: 6px;
        background: var(--indexos-bg-base);
        border: 1px dashed var(--indexos-border-light);
    }

    .inline-edit-input,
    .inline-edit-textarea {
        flex: 1;
        min-width: 0;
        width: 100%;
        box-sizing: border-box;
        font-size: 11px;
        padding: 2px 5px;
        border-radius: 4px;
        border: 1px solid var(--indexos-accent-primary, #3B82F6);
        background: var(--indexos-bg-card);
        color: var(--indexos-text-main);
        outline: none;
        font-family: inherit;
    }

    .inline-edit-textarea {
        resize: none;
        overflow: hidden;
        line-height: 1.4;
    }

    .inline-card-tools {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        flex-shrink: 0;
    }

    .mini-icon-btn {
        appearance: none;
        border: none;
        background: transparent;
        color: var(--indexos-text-muted);
        padding: 2px 4px;
        border-radius: 4px;
        font-size: 10px;
        cursor: pointer;
        opacity: 0.65;
        display: inline-flex;
        align-items: center;
        justify-content: center;
    }

    .mini-icon-btn:hover {
        opacity: 1;
        background: var(--indexos-bg-highlight);
        color: var(--indexos-accent-primary);
    }

    .mini-icon-btn.danger:hover {
        color: #EF4444;
        background: rgba(239, 68, 68, 0.12);
    }

    .manage-desc-box {
        width: 100%;
    }

    .manage-desc-row {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 4px;
    }

    .manage-desc-text {
        font-size: 10.5px;
        color: var(--indexos-text-muted);
        line-height: 1.35;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        cursor: text;
    }

    .manage-desc-text.is-placeholder {
        opacity: 0.55;
        font-style: italic;
    }

    .dup-warn-line {
        font-size: 10px;
        color: #EF4444;
        font-weight: 600;
    }

    .card-actions.manage-wrap-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
    }

    .card-actions.manage-wrap-actions .card-btn {
        flex: 1 1 auto;
        padding: 2px 5px;
    }

    .card-btn.gold {
        color: var(--indexos-detached-gold, #D9A74A);
        border-color: rgba(217, 167, 74, 0.55);
        background: rgba(217, 167, 74, 0.08);
        font-weight: 600;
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
        padding: 6px 8px;
        border-radius: 6px;
        border: 1px solid var(--indexos-border-light);
        border-left: 3px solid var(--indexos-accent-primary, #3B82F6);
        background: var(--indexos-accent-badge-bg, rgba(59, 130, 246, 0.1));
        color: var(--indexos-text-main);
        font-size: 11.5px;
        font-weight: 700;
        cursor: pointer;
        transition: background 0.15s, border-color 0.15s;
    }

    .section-header:hover {
        background: var(--indexos-bg-highlight, rgba(59, 130, 246, 0.18));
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
</style>
