<script lang="ts">
    import { onMount } from "svelte";
    import { openDbConfigDialog } from "../../av/av-setting/db-config";
    import { i18n, plugin } from "../../../shared/utils";
    import { supertagBinder } from "../core/supertag-binder";
    import { supertagAVProjector } from "../projection/supertag-av-projector";
    import { getSqliteEngine } from "../../sqlite/sqlite-manager";
    import { showMessage, openTab, confirm } from "siyuan";
    import { getUnifiedSupertagList, type UnifiedSupertagDefinition } from "../core/supertag-entity";
    import { post } from "../../../shared/api-client/request";
    import { openSupertagUnifiedConfigByTag, openPresetSupertagImportDialog } from "../../command/av-interaction/type-db-handler";
    import { openGlobalAutomationDialog } from "../../command/av-interaction/command-db-handler";
    import { openEntryConfigDialog } from "../../command/entry-config-ui";
    import { applySupertagSeedUpdate } from "../../command/indexos/command-sqlite";
    import CommandsPanel from "../../sqlite/commands-db/CommandsPanel.svelte";

    export let dialog: any;
    export let activeTab: "commands" | "supertags" = "commands";
    let loading = true;
    let searchQuery = "";
    let commandSearchQuery = "";
    let supertagList: UnifiedSupertagDefinition[] = [];

    let showCreateInput = false;
    let newTagName = "";

    let locateIndices: Record<string, number> = {};

    async function openOrCreateDatabaseSettings(group: UnifiedSupertagDefinition) {
        if (!group) return;
        const tagName = group.typeName;
        let avId = group.selectedAvId;
        let avBlockId = group.matchedAvBlocks?.find(b => b.id === avId)?.blockId || group.matchedAvBlocks?.[0]?.blockId || "";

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
            const { createHostedAvForTag } = await import("../projection/av-vault");
            const created = await createHostedAvForTag(tagName);
            if (!created?.avId) {
                showMessage(`无法为 #${tagName} 创建数据库`, 3000, "error");
                return;
            }
            avId = created.avId;
            avBlockId = created.blockId || created.avId;
            await loadData();
        }

        openDbConfigDialog(avId, avBlockId);
    }

    async function handleApplySeedUpdate(group: UnifiedSupertagDefinition) {
        confirm(
            "确认更新内置定义",
            `确定要将 #${group.typeName} 更新为最新内置定义吗？这会覆盖当前的脚本与字段配置（保留已绑定的数据库）。`,
            async () => {
                const ok = await applySupertagSeedUpdate(group.typeName);
                if (ok) {
                    showMessage(`✓ 已将 #${group.typeName} 更新为最新内置定义`);
                    await loadData();
                } else {
                    showMessage(`未找到 #${group.typeName} 的内置更新`, 3000, "info");
                }
            }
        );
    }

    async function openOrCreateDatabase(group: UnifiedSupertagDefinition) {
        if (!group) return;

        if (group.selectedAvId) {
            const { openHostedAvSubdoc } = await import("../projection/av-vault");
            const opened = await openHostedAvSubdoc(group.selectedAvId, group.typeName);
            if (opened) {
                showMessage(`📂 已打开 #${group.typeName} 数据库`);
                return;
            }
        }

        // 若尚未关联真实 AV，则直接在隐藏托管库创建并打开
        try {
            const tagName = group.typeName;
            showMessage(`正在为 #${tagName} 准备数据库...`, 1500, "info");
            const { createHostedAvForTag, openHostedAvSubdoc } = await import("../projection/av-vault");
            const created = await createHostedAvForTag(tagName);
            const avId = created?.avId;
            if (avId) {
                await supertagBinder.setPref(tagName, avId);
                const { SupertagAVProjector } = await import("../projection/supertag-av-projector");
                await SupertagAVProjector.getInstance().projectSupertagToAV(tagName, avId);
                group.selectedAvId = avId;
                group.selectedAvName = tagName;
                group.hasDataSchema = true;
                group.isReady = true;
                supertagList = [...supertagList];
                await loadData();
                await openHostedAvSubdoc(avId, tagName);
                showMessage(`✓ 已创建并打开 #${tagName} 数据库`, 2500);
                return;
            }
        } catch (e: any) {
            console.error("Failed to create/open database for supertag:", e);
            showMessage(`打开数据库失败: ${e.message || e}`, 5000, "error");
            return;
        }

        showMessage("未能创建或打开托管数据库，请确认至少有一个已打开的笔记本", 4000, "warn");
    }

    async function loadData() {
        loading = true;
        const list = await getUnifiedSupertagList();
        supertagList = list.sort((a, b) => Number(b.enabled) - Number(a.enabled));
        loading = false;
    }

    onMount(() => {
        loadData();
        const handleRefresh = () => {
            loadData();
        };
        window.addEventListener("index-plugin-refresh-supertags", handleRefresh);

        return () => {
            window.removeEventListener("index-plugin-refresh-supertags", handleRefresh);
        };
    });

    async function deleteCustomSupertag(group: UnifiedSupertagDefinition) {
        const clean = group.typeName.toLowerCase().trim();
        const { initSystemTables, saveMetaToStorage } = await import("../../command/indexos/command-sqlite");
        await initSystemTables();
        const { db } = await getSqliteEngine();
        db.run(`DELETE FROM "supertag-db" WHERE lower("主键") = ?;`, [clean]);

        await supertagBinder.setPref(clean, "");
        if (group.selectedAvId) {
            if (supertagAVProjector.isVirtualProjection(group.selectedAvId)) {
                await supertagAVProjector.unbindTagFromAV(group.selectedAvId);
            }
            const { deleteHostedAvSubdoc } = await import("../projection/av-vault");
            await deleteHostedAvSubdoc(group.selectedAvId);
        }

        await saveMetaToStorage();
        const { refreshSupertagRegistry } = await import("../../command/utils/sync-service");
        await refreshSupertagRegistry();
        await loadData();
        showMessage(`✓ 已删除超级标签 #${group.typeName}`);
    }

    async function handleToggleEnable(group: UnifiedSupertagDefinition, checked: boolean) {
        try {
            await supertagBinder.setPref(group.typeName, checked ? "enabled" : "disabled");
            group.enabled = checked;
            supertagList = [...supertagList];

            if (checked) {
                showMessage(`✓ 超级标签 #${group.typeName} 推荐已启用`);
                return;
            }

            showMessage(`✗ 超级标签 #${group.typeName} 已关闭并隐藏至底部`);

            if (!group.isBuiltin) {
                const { hasExternalAvBlock } = await import("../projection/av-vault");
                const hasExternal = group.selectedAvId ? await hasExternalAvBlock(group.selectedAvId) : false;
                if (!hasExternal) {
                    confirm(
                        "是否删除该超级标签",
                        `#${group.typeName} 在普通笔记中没有关联的外部数据库，是否直接彻底删除？（取消则仅关闭并保留在列表底部）`,
                        async () => {
                            try {
                                await deleteCustomSupertag(group);
                            } catch (e: any) {
                                console.error("Failed to delete supertag:", e);
                                showMessage(`删除失败: ${e.message || e}`, 4000, "error");
                            }
                        }
                    );
                }
            }
        } catch (e: any) {
            console.error("Failed to toggle supertag state:", e);
            showMessage(`保存配置失败: ${e.message || e}`, 5000, "error");
        }
    }

    /** 开启与关闭合一：一键开关 */
    async function handleToggleAllSmart() {
        try {
            const allEnabled = filteredList.every((group) => group.enabled);
            const targetState = !allEnabled;

            for (const group of filteredList) {
                await supertagBinder.setPref(group.typeName, targetState ? "enabled" : "disabled");
                group.enabled = targetState;
            }

            supertagList = [...supertagList];

            const msg = targetState
                ? (i18n.supertagManager?.allEnabledMsg || "✓ 已一键开启所有 Supertag 推荐")
                : (i18n.supertagManager?.allDisabledMsg || "✗ 已一键关闭所有 Supertag 推荐");
            showMessage(msg);
        } catch (e: any) {
            console.error("Failed to smart toggle all supertags:", e);
            showMessage(`一键开关切换失败: ${e.message || e}`, 5000, "error");
        }
    }

    async function handleCreateNewTag() {
        const clean = newTagName.replace(/^#+/, "").trim().toLowerCase();
        if (!clean) {
            showMessage("请输入有效的超级标签名称", 3000, "error");
            return;
        }
        const exists = supertagList.some(item => item.typeName.toLowerCase() === clean);
        if (exists) {
            showMessage(`超级标签 #${clean} 已存在`, 3000, "info");
            searchQuery = clean;
            showCreateInput = false;
            newTagName = "";
            return;
        }

        try {
            showMessage(`正在创建超级标签 #${clean}...`, 1500, "info");
            await supertagBinder.setPref(clean, "enabled");

            const { insertOrUpdateSupertagDbRecord } = await import("../../command/av-interaction/type-db-handler");
            await insertOrUpdateSupertagDbRecord(clean);

            const { createHostedAvForTag } = await import("../projection/av-vault");
            await createHostedAvForTag(clean);

            const { refreshSupertagRegistry } = await import("../../command/utils/sync-service");
            await refreshSupertagRegistry();

            showMessage(`✓ 成功创建超级标签 #${clean}！`, 3000);
            showCreateInput = false;
            newTagName = "";
            searchQuery = "";

            await loadData();
        } catch (e: any) {
            console.error("Failed to create supertag:", e);
            showMessage(`创建超级标签失败: ${e.message || e}`, 5000, "error");
        }
    }

    function handleOpenPresetImport() {
        openPresetSupertagImportDialog(async () => {
            await loadData();
        });
    }

    async function openTriggerConfig(group: UnifiedSupertagDefinition) {
        try {
            const initialTab = (group.rulesCount > 0 && !group.hasVirtualButton) ? "auto" : "manual";
            await openSupertagUnifiedConfigByTag(group.typeName, initialTab);
        } catch (e: any) {
            console.error("Open Command Dialog error:", e);
            showMessage(`打开命令设置失败: ${e.message || e}`, 3000, "error");
        }
    }

    $: filteredList = supertagList.filter(item => {
        if (!searchQuery.trim()) return true;
        const q = searchQuery.toLowerCase().trim();
        return item.typeName.toLowerCase().includes(q);
    });

    $: totalDataCount = supertagList.filter(s => s.hasDataSchema).length;
    $: totalCommandCount = supertagList.filter(s => s.hasBehavior).length;
</script>

<div
    class="fn__flex-1 fn__flex-column indexos-management-panel"
    style="height: 100%; display: flex; flex-direction: column;"
>
    <!-- 统一顶栏：Tab 导航 + 操作区 -->
    <div
        class="indexos-tab-bar layout-tab-bar fn__flex"
        style="flex-shrink: 0; padding: 8px 16px; border-bottom: 1px solid var(--indexos-border-subtle); align-items: center; justify-content: space-between; background: var(--indexos-bg-base) !important; gap: 12px;"
    >
        <!-- 左侧：双 Tab 切换 -->
        <div class="fn__flex" style="align-items: center; gap: 6px;">
            <button
                class="indexos-tab-btn {activeTab === 'commands' ? 'active' : ''}"
                on:click={() => activeTab = 'commands'}
            >
                <svg style="width: 14px; height: 14px;"><use xlink:href="#iconCode"></use></svg>
                <span>命令管理</span>
            </button>

            <button
                class="indexos-tab-btn {activeTab === 'supertags' ? 'active' : ''}"
                on:click={() => activeTab = 'supertags'}
            >
                <svg style="width: 14px; height: 14px;"><use xlink:href="#iconTags"></use></svg>
                <span>超级标签</span>
                <span class="tab-count-badge">{supertagList.length}</span>
            </button>
        </div>

        <!-- 右侧：Tab 对应操作按钮 -->
        {#if activeTab === 'supertags'}
            <div class="fn__flex" style="align-items: center; gap: 8px;">
                <!-- 搜索框 -->
                <div style="position: relative; display: flex; align-items: center; width: 170px;">
                    <input
                        class="b3-text-field b3-text-field--small fn__flex-1"
                        style="width: 100%; box-sizing: border-box; padding-left: 10px; padding-right: 28px; height: 28px; font-size: 12px; border-radius: var(--indexos-radius-sm, 6px);"
                        placeholder="搜索超级标签..."
                        bind:value={searchQuery}
                    />
                    <svg style="position: absolute; right: 8px; width: 13px; height: 13px; color: var(--indexos-text-muted); pointer-events: none;"><use xlink:href="#iconSearch"></use></svg>
                </div>
            </div>
        {:else if activeTab === 'commands'}
            <div class="fn__flex" style="align-items: center; gap: 8px;">
                <button
                    class="indexos-btn-bordered"
                    style="font-size: 11px; padding: 4px 10px; display: inline-flex; align-items: center; gap: 4px;"
                    title="配置顶栏、底栏、侧栏与右键快捷菜单入口"
                    on:click={openEntryConfigDialog}
                >
                    <span>🧭 UI 入口</span>
                </button>

                <button
                    class="indexos-btn-bordered"
                    style="font-size: 11px; padding: 4px 10px; display: inline-flex; align-items: center; gap: 4px;"
                    title="后台自动化定时与事件触发引擎"
                    on:click={openGlobalAutomationDialog}
                >
                    <span>⏰ 后台执行</span>
                </button>

                <!-- 搜索框 -->
                <div style="position: relative; display: flex; align-items: center; width: 170px;">
                    <input
                        class="b3-text-field b3-text-field--small fn__flex-1"
                        style="width: 100%; box-sizing: border-box; padding-left: 10px; padding-right: 28px; height: 28px; font-size: 12px; border-radius: var(--indexos-radius-sm, 6px);"
                        placeholder="搜索指令..."
                        bind:value={commandSearchQuery}
                    />
                    <svg style="position: absolute; right: 8px; width: 13px; height: 13px; color: var(--indexos-text-muted); pointer-events: none;"><use xlink:href="#iconSearch"></use></svg>
                </div>
            </div>
        {/if}
    </div>

    <!-- 新建标签输入行 (Inline Create) -->
    {#if activeTab === 'supertags' && showCreateInput}
        <div class="inline-create-box" style="padding: 8px 16px; background: var(--b3-theme-surface-lighter); border-bottom: 1px dashed var(--indexos-border-subtle); display: flex; align-items: center; gap: 8px;">
            <span style="font-weight: bold; font-family: monospace; font-size: 14px; color: var(--indexos-accent-primary);">#</span>
            <!-- svelte-ignore a11y-autofocus -->
            <input
                class="b3-text-field b3-text-field--small fn__flex-1"
                style="height: 28px; font-size: 12px;"
                placeholder="输入标签名称 (如 book, review, todo...)"
                bind:value={newTagName}
                on:keydown={(e) => { if (e.key === 'Enter') handleCreateNewTag(); if (e.key === 'Escape') showCreateInput = false; }}
                autofocus
            />
            <button class="b3-button b3-button--small b3-button--primary" on:click={handleCreateNewTag}>
                创建并关联数据库
            </button>
            <button class="b3-button b3-button--small b3-button--cancel" on:click={() => { showCreateInput = false; newTagName = ''; }}>
                取消
            </button>
        </div>
    {/if}

    <!-- Tab 1: 超级标签管理主面板 -->
    {#if activeTab === 'supertags'}
        <div
            class="b3-dialog__content fn__flex-1"
            style="padding: 16px; overflow-y: auto; min-height: 0; flex: 1 1 0%;"
        >
            {#if loading}
                <div class="fn__flex-center" style="height: 100px;">
                    <span class="loading fn__flex-center">
                        <svg class="fn__rotate" style="width: 24px; height: 24px;"
                            ><use xlink:href="#iconRefresh"></use></svg
                        >
                    </span>
                </div>
            {:else}
                <div class="tag-grid-subbar">
                    <span class="tag-grid-count">共 {filteredList.length} 个超级标签</span>
                    <button
                        class="indexos-btn-bordered"
                        style="font-size: 11px; padding: 2px 8px; display: inline-flex; align-items: center; gap: 4px;"
                        title="批量切换所有 Supertag 的推荐状态"
                        on:click={handleToggleAllSmart}
                    >
                        <svg style="width: 11px; height: 11px; fill: currentColor;"><use xlink:href="#iconRefresh"></use></svg>
                        <span>批量切换开关</span>
                    </button>
                </div>

                <div class="tag-cards-grid">
                    <!-- 左上角第一张卡片：操作卡片 (Action Card) -->
                    <div class="tag-card tag-action-card--gold">
                        <div class="tag-card-header">
                            <div class="tag-card-title-group">
                                <span class="tag-card-icon tag-card-icon--gold" title="标签管理控制台">
                                    <svg style="width: 13px; height: 13px; fill: currentColor;"><use xlink:href="#iconTags"></use></svg>
                                </span>
                                <span class="tag-card-name" style="font-family: inherit;">标签管理</span>
                            </div>
                        </div>
                        <div class="tag-action-desc">
                            从特色预设模板一键导入 Supertag，或新建自定义超级标签。
                        </div>
                        <div class="tag-card-actions tag-action-card-footer">
                            <button
                                class="indexos-btn-bordered tag-action-btn tag-action-btn--gold"
                                title="从特色预设模板一键导入 Supertag"
                                on:click={handleOpenPresetImport}
                            >
                                <svg style="width: 11px; height: 11px; fill: currentColor;"><use xlink:href="#iconInbox"></use></svg>
                                <span>导入预设</span>
                            </button>
                            <button
                                class="indexos-btn-bordered tag-action-btn tag-action-btn--gold"
                                title="新建自定义超级标签"
                                on:click={() => { showCreateInput = !showCreateInput; newTagName = ''; }}
                            >
                                <svg style="width: 11px; height: 11px; fill: currentColor;"><use xlink:href="#iconAdd"></use></svg>
                                <span>新建标签</span>
                            </button>
                        </div>
                    </div>

                    {#if filteredList.length === 0}
                        <div
                            class="fn__flex-column fn__flex-center"
                            style="grid-column: 1 / -1; height: 140px; color: var(--b3-theme-on-surface-light);"
                        >
                            <p style="font-size: 13px; margin: 0 0 4px;">未找到匹配的超级标签</p>
                            <p style="font-size: 12px; opacity: 0.65; margin: 0;">可通过左上角【导入预设】、【新建标签】或在正文中输入 @ 快速创建</p>
                        </div>
                    {/if}

                    {#each filteredList as group (group.typeName)}
                        <div
                            class="tag-card {group.hasDataSchema || group.hasBehavior ? 'tag-card--ready' : 'tag-card--pending'}"
                            class:tag-card--disabled={!group.enabled}
                        >
                            <!-- Card Header: Icon + Tag Name + Enable Switch -->
                            <div class="tag-card-header">
                                <div class="tag-card-title-group">
                                    <span
                                        class="tag-card-icon"
                                        class:tag-card-icon--active={group.hasDataSchema || group.hasBehavior}
                                    >
                                        <svg style="width: 14px; height: 14px;"><use xlink:href="#iconTags"></use></svg>
                                    </span>
                                    <span class="tag-card-name" title="#{group.typeName}">
                                        #{group.typeName}
                                    </span>
                                </div>
                                <input
                                    class="b3-switch"
                                    type="checkbox"
                                    checked={group.enabled}
                                    title={group.enabled ? "已启用" : "已禁用"}
                                    on:change={(e) => handleToggleEnable(group, e.currentTarget.checked)}
                                />
                            </div>

                            <!-- 仅在存在重名冲突时展示告警徽标 -->
                            {#if group.isDuplicateName}
                                <div class="tag-card-badges">
                                    <span
                                        class="indexos-tag-badge tag-badge--danger"
                                        title="工作区内存在多个同名数据库，请在思源中重命名以消除歧义"
                                    >
                                        <span class="badge-dot" style="background-color: var(--indexos-danger, #EF4444) !important;"></span>重名 ({group.matchedCount})
                                    </span>
                                </div>
                            {/if}

                            <!-- Card Actions -->
                            <div class="tag-card-actions">
                                <button
                                    class="indexos-btn-bordered tag-action-btn"
                                    title="打开 #{group.typeName} 专属数据库视图（未创建时将自动在托管库建立）"
                                    on:click={() => openOrCreateDatabase(group)}
                                >
                                    <svg style="width: 12px; height: 12px; fill: currentColor;"><use xlink:href="#iconDatabase"></use></svg>
                                    <span>数据库</span>
                                </button>

                                <button
                                    class="indexos-btn-bordered tag-action-btn"
                                    title="配置字段默认值、子标签规则与数据库映射（若数据库缺失将自动补建）"
                                    on:click={() => openOrCreateDatabaseSettings(group)}
                                >
                                    <svg style="width: 11px; height: 11px; fill: currentColor;"><use xlink:href="#iconSettings"></use></svg>
                                    <span>字段</span>
                                </button>

                                <button
                                    class="indexos-btn-bordered tag-action-btn {group.hasBehavior ? 'tag-action-btn--gold' : 'tag-action-btn--blue'}"
                                    title="配置该标签的手动命令与自动触发规则"
                                    on:click={() => openTriggerConfig(group)}
                                >
                                    <svg style="width: 11px; height: 11px; fill: currentColor;"><use xlink:href="#iconSettings"></use></svg>
                                    <span>命令</span>
                                </button>

                                {#if group.hasSeedUpdate}
                                    <button
                                        class="indexos-btn-bordered tag-action-btn tag-action-btn--gold"
                                        title="检测到插件内置脚本与字段有新版本，点击覆盖更新为最新内置定义（保留绑定数据库）"
                                        on:click={() => handleApplySeedUpdate(group)}
                                    >
                                        🔄 更新内置
                                    </button>
                                {/if}
                            </div>
                        </div>
                    {/each}
                </div>
            {/if}
        </div>
    {:else}
        <!-- Tab 2: 命令管理主面板 -->
        <div
            class="b3-dialog__content fn__flex-1"
            style="padding: 16px; overflow-y: auto; min-height: 0; flex: 1 1 0%;"
        >
            <CommandsPanel bind:searchQuery={commandSearchQuery} />
        </div>
    {/if}

    <div class="b3-dialog__action">
        <button
            class="b3-button b3-button--primary btn-primary"
            on:click={() => dialog.destroy()}>{i18n.confirm}</button
        >
    </div>
</div>

<style>
    .indexos-tab-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 5px 12px;
        font-size: 13px;
        font-weight: 600;
        color: var(--indexos-text-muted, #5A6D82);
        background: transparent;
        border: none;
        border-radius: var(--indexos-radius-sm, 6px);
        cursor: pointer;
        transition: all 0.15s ease;
    }
    .indexos-tab-btn:hover {
        background: var(--indexos-bg-hover, rgba(0, 0, 0, 0.04));
        color: var(--indexos-text-main, #0F243B);
    }
    .indexos-tab-btn.active {
        background: var(--indexos-accent-light, rgba(59, 130, 246, 0.12));
        color: var(--indexos-accent-primary, #3B82F6);
    }
    .tab-count-badge {
        font-size: 11px;
        font-weight: 500;
        padding: 1px 6px;
        border-radius: 10px;
        background: var(--indexos-bg-container, rgba(0, 0, 0, 0.06));
        color: inherit;
    }
    .tag-grid-subbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 4px 4px 8px;
        flex-shrink: 0;
    }
    .tag-grid-count {
        font-size: 12px;
        color: var(--indexos-text-muted);
    }
    .tag-cards-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
        gap: 12px;
        align-content: start;
        padding: 2px;
        flex: 1 1 0%;
        min-height: 0;
        overflow-y: auto;
    }
    .tag-card {
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        padding: 12px;
        background: var(--indexos-bg-base, var(--b3-theme-surface));
        border: 1px solid var(--indexos-border-subtle, var(--b3-border-color));
        border-radius: var(--indexos-radius-md, 8px);
        transition: all 0.2s ease;
        gap: 10px;
        min-height: 116px;
        box-sizing: border-box;
    }
    .tag-card:hover {
        border-color: var(--indexos-accent-primary, #3B82F6);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
        transform: translateY(-1px);
    }
    .tag-action-card--gold {
        border: 1.5px solid var(--indexos-detached-gold-border, rgba(217, 167, 74, 0.60)) !important;
        background: var(--indexos-detached-gold-bg, rgba(217, 167, 74, 0.09)) !important;
        box-shadow: 0 2px 10px var(--indexos-detached-gold-glow, rgba(217, 167, 74, 0.15));
    }
    .tag-action-card--gold:hover {
        border-color: var(--indexos-detached-gold, #D9A74A) !important;
        box-shadow: 0 4px 14px var(--indexos-detached-gold-glow, rgba(217, 167, 74, 0.28));
    }
    .tag-card-icon--gold {
        background: rgba(217, 167, 74, 0.16);
        color: var(--indexos-detached-gold, #D9A74A);
    }
    .tag-action-desc {
        font-size: 12px;
        color: var(--indexos-text-muted);
        line-height: 1.45;
    }
    .tag-action-card-footer {
        border-top-color: rgba(217, 167, 74, 0.3);
    }
    .tag-card--pending {
        opacity: 0.85;
    }
    .tag-card--disabled {
        opacity: 0.55;
    }
    .tag-card-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }
    .tag-card-title-group {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
    }
    .tag-card-icon {
        width: 24px;
        height: 24px;
        border-radius: 6px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        background: var(--indexos-bg-container, rgba(0, 0, 0, 0.05));
        color: var(--indexos-text-muted);
    }
    .tag-card-icon--active {
        background: var(--indexos-accent-light, rgba(59, 130, 246, 0.12));
        color: var(--indexos-accent-primary, #3B82F6);
    }
    .tag-card-name {
        font-weight: 600;
        font-family: ui-monospace, monospace;
        font-size: 13px;
        color: var(--indexos-text-main);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .tag-card-badges {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
    }
    .tag-badge--muted {
        color: var(--indexos-text-muted) !important;
    }
    .tag-badge--gold {
        background: rgba(217, 167, 74, 0.14);
        color: var(--indexos-detached-gold, #D9A74A) !important;
        border: 1px solid rgba(217, 167, 74, 0.4);
    }
    .tag-badge--danger {
        color: var(--indexos-danger, #EF4444) !important;
    }
    .tag-card-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding-top: 6px;
        border-top: 1px dashed var(--indexos-border-subtle);
    }
    .tag-action-btn {
        font-size: 11px;
        padding: 3px 8px;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
    }
    .tag-action-btn--blue {
        color: var(--indexos-accent-primary) !important;
        border-color: var(--indexos-index-blue, #A1C4E6) !important;
    }
    .tag-action-btn--gold {
        color: var(--indexos-detached-gold, #D9A74A) !important;
        border-color: var(--indexos-detached-gold, #D9A74A) !important;
        background: var(--indexos-detached-gold-bg, rgba(217, 167, 74, 0.08)) !important;
        font-weight: 600;
    }
    :global(.indexos-tab-bar) {
        background: var(--indexos-bg-base) !important;
        border-bottom: 1px solid var(--indexos-border-subtle) !important;
    }
    .b3-dialog__action {
        padding: 8px 16px;
        border-top: 1px solid var(--indexos-border-subtle);
        background: var(--indexos-bg-base);
        display: flex;
        justify-content: flex-end;
    }
    .tag-delete-btn {
        appearance: none;
        border: 1px solid transparent;
        background: transparent;
        color: var(--indexos-text-muted);
        width: 20px;
        height: 20px;
        border-radius: 4px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 11px;
        opacity: 0.65;
        transition: all 0.15s ease;
    }
    .tag-delete-btn:hover {
        opacity: 1;
        color: var(--indexos-status-error, #DC2626);
        background: rgba(220, 38, 38, 0.1);
        border-color: rgba(220, 38, 38, 0.25);
    }
</style>
