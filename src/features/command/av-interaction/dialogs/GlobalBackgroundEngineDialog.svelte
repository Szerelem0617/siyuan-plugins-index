<script lang="ts">
    import { onMount } from "svelte";
    import { showMessage, confirm, Dialog } from "siyuan";
    import {
        backgroundScheduler,
        calculateNextCronTimestamp,
        type ScheduledTask,
        type BackgroundEventType
    } from "../../background/background-scheduler";
    import { commandRegistry } from "../../registry/command-registry";
    import { getActiveLayer2CommandDefs } from "../../registration";
    import { getSqliteEngine } from "../../../sqlite/sqlite-manager";
    import RegistryCommandSelectorDialog from "./RegistryCommandSelectorDialog.svelte";

    export let dialog: any;

    interface AvailableCmd { id: string; name: string; description: string; isComposite: boolean; }

    let loading = true;
    let tasks: ScheduledTask[] = [];
    let selectedTaskId: string | null = null;
    let availableCommands: AvailableCmd[] = [];
    let runningNow = false;
    let isDirty = false;

    let presetMode: "daily" | "weekly" | "monthly" | "hourly" | "interval" = "daily";
    let selectedTimeHour = "09";
    let selectedTimeMin = "00";
    let selectedDayOfWeek = "1";
    let selectedDayOfMonth = "1";
    let selectedIntervalMins = "15";

    const EVENT_OPTIONS: Array<{ id: Exclude<BackgroundEventType, "cron">; label: string }> = [
        { id: "app_startup", label: "🚀 软件/插件启动就绪时 (app_startup)" },
        { id: "doc_opened", label: "📄 打开/切换文档时 (doc_opened)" },
        { id: "doc_created", label: "📝 新建文档/日记时 (doc_created)" },
        { id: "window_focus", label: "🪟 窗口切回前台聚焦时 (window_focus)" }
    ];

    $: activeTask = tasks.find(t => t.id === selectedTaskId) || null;

    let prevSelectedId: string | null = null;
    $: if (selectedTaskId !== prevSelectedId) {
        prevSelectedId = selectedTaskId;
        if (activeTask && activeTask.triggerType === "cron") parseCronToPresetUI(activeTask.cronExpr);
    }

    $: nextExecutionTimeStr =
        activeTask && activeTask.triggerType === "cron" && activeTask.cronExpr
            ? new Date(calculateNextCronTimestamp(activeTask.cronExpr)).toLocaleString("zh-CN", {
                month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short"
            })
            : "";

    onMount(() => {
        void Promise.all([loadAvailableCommands(), loadTasks()]);
        const onKeydown = (e: KeyboardEvent) => {
            if (e.key === "Escape" && isDirty) { e.preventDefault(); e.stopPropagation(); handleCloseAttempt(); }
        };
        const scrimEl = dialog?.element?.querySelector(".b3-dialog__scrim") as HTMLElement | null;
        const onScrimClick = (e: MouseEvent) => {
            if (isDirty) { e.preventDefault(); e.stopPropagation(); handleCloseAttempt(); }
        };
        window.addEventListener("keydown", onKeydown, true);
        scrimEl?.addEventListener("click", onScrimClick, true);
        return () => {
            window.removeEventListener("keydown", onKeydown, true);
            scrimEl?.removeEventListener("click", onScrimClick, true);
        };
    });

    function handleCloseAttempt() {
        if (!dialog) return;
        if (!isDirty || !activeTask) { dialog.destroy(); return; }
        confirm(
            "保存配置提示",
            `任务「${activeTask.name}」的修改尚未保存，是否在关闭前保存？`,
            async () => { await handleSaveActiveTask(); dialog.destroy(); },
            () => { isDirty = false; dialog.destroy(); }
        );
    }

    async function loadAvailableCommands() {
        const map = new Map<string, AvailableCmd>();
        try {
            const { db } = await getSqliteEngine();
            const res = db.exec(`SELECT "主键", "Command ID" FROM "command-db";`);
            for (const r of res[0]?.values || []) {
                const id = String(r[1] || "").trim();
                if (!id) continue;
                const def = commandRegistry.getCommand(id);
                map.set(id, { id, name: String(r[0] || id).trim(), description: def?.description || "", isComposite: id.startsWith("composite.") || id.startsWith("pipeline.") });
            }
        } catch (_) {}

        for (const c of getActiveLayer2CommandDefs()) {
            if (!map.has(c.id)) {
                map.set(c.id, { id: c.id, name: c.name || c.id, description: c.description || "", isComposite: c.id.startsWith("composite.") || c.id.startsWith("pipeline.") });
            }
        }

        availableCommands = Array.from(map.values()).sort((a, b) =>
            a.isComposite !== b.isComposite ? (a.isComposite ? -1 : 1) : a.name.localeCompare(b.name, "zh")
        );
    }

    async function loadTasks() {
        loading = true;
        try {
            tasks = await backgroundScheduler.reloadTasks();
            if (tasks.length > 0 && (!selectedTaskId || !tasks.some(t => t.id === selectedTaskId))) {
                selectedTaskId = tasks[0].id;
            } else if (tasks.length === 0) {
                selectedTaskId = null;
            }
        } finally {
            loading = false;
        }
    }

    function parseCronToPresetUI(cron: string) {
        const parts = (cron || "").trim().split(/\s+/);
        if (parts.length >= 5) {
            const [min, hour, day, , week] = parts;
            if (min.startsWith("*/")) { presetMode = "interval"; selectedIntervalMins = min.replace("*/", ""); return; }
            if (min === "0" && hour === "*") { presetMode = "hourly"; return; }
            if (week !== "*" && week !== "?") { presetMode = "weekly"; selectedDayOfWeek = week; selectedTimeHour = hour.padStart(2, "0"); selectedTimeMin = min.padStart(2, "0"); return; }
            if (day !== "*" && day !== "?") { presetMode = "monthly"; selectedDayOfMonth = day; selectedTimeHour = hour.padStart(2, "0"); selectedTimeMin = min.padStart(2, "0"); return; }
        }
        presetMode = "daily";
        if (parts.length >= 2) { selectedTimeMin = (parts[0] || "0").padStart(2, "0"); selectedTimeHour = (parts[1] || "9").padStart(2, "0"); }
    }

    function applyPresetToCron() {
        if (!activeTask || activeTask.triggerType !== "cron") return;
        const m = parseInt(selectedTimeMin, 10) || 0;
        const h = parseInt(selectedTimeHour, 10) || 0;
        if (presetMode === "daily") activeTask.cronExpr = `${m} ${h} * * *`;
        else if (presetMode === "weekly") activeTask.cronExpr = `${m} ${h} * * ${selectedDayOfWeek}`;
        else if (presetMode === "monthly") activeTask.cronExpr = `${m} ${h} ${selectedDayOfMonth} * *`;
        else if (presetMode === "hourly") activeTask.cronExpr = `0 * * * *`;
        else if (presetMode === "interval") activeTask.cronExpr = `*/${Math.max(1, parseInt(selectedIntervalMins, 10) || 15)} * * * *`;
        tasks = [...tasks];
        isDirty = true;
    }

    async function handleCreateTask(triggerType: "cron" | "event") {
        const newTask: ScheduledTask = {
            id: `bg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: `${triggerType === "cron" ? "定时任务" : "条件任务"} ${tasks.length + 1}`,
            enabled: true, triggerType, cronExpr: "0 9 * * *", eventType: "doc_opened",
            boundCommands: [], commandParams: {}, lastRunTime: 0, status: "idle", lastError: ""
        };
        await backgroundScheduler.upsertTask(newTask);
        await loadTasks();
        selectedTaskId = newTask.id;
        isDirty = false;
    }

    async function handleSaveActiveTask() {
        if (!activeTask) return;
        if (activeTask.boundCommands.length === 0) { showMessage("请至少绑定一个要执行的命令", 3000, "error"); return; }
        await backgroundScheduler.upsertTask(activeTask);
        await loadTasks();
        isDirty = false;
        showMessage(`✓ 已保存后台任务「${activeTask.name}」`);
    }

    async function handleToggleTask(task: ScheduledTask) {
        task.enabled = !task.enabled;
        await backgroundScheduler.upsertTask(task);
        await loadTasks();
        showMessage(task.enabled ? `✓ 已启用「${task.name}」` : `已禁用「${task.name}」`);
    }

    function handleDeleteTask(task: ScheduledTask) {
        confirm("确认删除后台任务", `确定要删除「${task.name}」吗？`, async () => {
            await backgroundScheduler.deleteTask(task.id);
            await loadTasks();
            showMessage(`✓ 已删除任务「${task.name}」`);
        });
    }

    async function handleRunNow() {
        if (!activeTask || runningNow) return;
        if (activeTask.boundCommands.length === 0) { showMessage("请先绑定至少一个命令", 3000, "error"); return; }
        runningNow = true;
        try {
            await backgroundScheduler.upsertTask(activeTask);
            const result = await backgroundScheduler.runTaskNow(activeTask.id);
            await loadTasks();
            isDirty = false;
            showMessage(result?.status === "error" ? `执行失败: ${result.lastError}` : `✓ 任务「${activeTask.name}」试跑成功`, result?.status === "error" ? 4000 : 3000, result?.status === "error" ? "error" : "info");
        } finally {
            runningNow = false;
        }
    }

    function openCommandPicker() {
        if (!activeTask) return;
        const pickerDialog = new Dialog({
            title: "选择要执行的命令",
            content: `<div id="bg-cmd-picker-container" style="height: 100%;"></div>`,
            width: "540px", height: "580px"
        });
        pickerDialog.element.classList.add("indexos-dialog");
        pickerDialog.element.querySelector(".b3-dialog__header")?.remove();
        new RegistryCommandSelectorDialog({
            target: pickerDialog.element.querySelector("#bg-cmd-picker-container")!,
            props: {
                commands: availableCommands,
                onClose: () => pickerDialog.destroy(),
                onSelect: (cmd: any) => {
                    pickerDialog.destroy();
                    if (activeTask && cmd?.id) {
                        activeTask.boundCommands = [...activeTask.boundCommands, cmd.id];
                        tasks = [...tasks];
                        isDirty = true;
                    }
                }
            }
        });
    }

    function removeBoundCommand(idx: number) {
        if (!activeTask) return;
        activeTask.boundCommands = activeTask.boundCommands.filter((_, i) => i !== idx);
        tasks = [...tasks];
        isDirty = true;
    }

    const getCommandDisplayName = (cmdId: string) => availableCommands.find(c => c.id === cmdId)?.name || cmdId;
    const formatTime = (ts: number) => ts ? new Date(ts).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "尚未执行";
</script>

<div class="indexos-modal-shell">
    <div class="indexos-modal-header">
        <div class="fn__flex" style="align-items: center; gap: 10px;">
            <span class="indexos-modal-badge">⏱️</span>
            <div>
                <div class="indexos-modal-title">后台任务调度中心</div>
                <div class="indexos-modal-subtitle">直接复用原子命令与复合命令，支持定时计划与全局事件触发</div>
            </div>
        </div>
        <div class="fn__flex" style="align-items: center; gap: 10px;">
            <span class="indexos-modal-pill">{tasks.filter(t => t.enabled).length} / {tasks.length} 运行中</span>
            {#if dialog}
                <button type="button" class="indexos-modal-close" title="关闭" on:click={handleCloseAttempt}>✕</button>
            {/if}
        </div>
    </div>

    <div class="bg-engine-body">
        <div class="bg-sidebar">
            <div class="bg-create-group">
                <button type="button" class="indexos-btn-bordered bg-create-btn" on:click={() => handleCreateTask("cron")}>+ 定时任务</button>
                <button type="button" class="indexos-btn-bordered bg-create-btn" on:click={() => handleCreateTask("event")}>+ 条件任务</button>
            </div>

            <div class="bg-task-list">
                {#if loading}
                    <div class="bg-empty-hint">加载中...</div>
                {:else if tasks.length === 0}
                    <div class="bg-empty-hint">暂无后台任务<br />点击上方按钮创建</div>
                {:else}
                    {#each tasks as task}
                        <div
                            role="button" tabindex="0"
                            class="bg-task-item {selectedTaskId === task.id ? 'active' : ''}"
                            on:click={() => selectedTaskId = task.id}
                            on:keydown={(e) => e.key === 'Enter' && (selectedTaskId = task.id)}
                        >
                            <div class="bg-task-item-top">
                                <span class="bg-status-dot status-{task.status}" title={`状态: ${task.status}`}></span>
                                <span class="bg-task-name" title={task.name}>{task.name}</span>
                                <input type="checkbox" class="b3-switch" checked={task.enabled} title={task.enabled ? "点击禁用" : "点击启用"} on:click|stopPropagation={() => handleToggleTask(task)} />
                            </div>
                            <div class="bg-task-item-meta">
                                <span class="bg-trigger-chip">{task.triggerType === "cron" ? `⏱️ ${task.cronExpr}` : `⚡ ${task.eventType}`}</span>
                                <button type="button" class="bg-del-btn" title="删除任务" on:click|stopPropagation={() => handleDeleteTask(task)}>✕</button>
                            </div>
                        </div>
                    {/each}
                {/if}
            </div>
        </div>

        <div class="bg-editor">
            {#if activeTask}
                <div class="bg-editor-scroll">
                    <div class="bg-section">
                        <div class="bg-section-row">
                            <div style="flex: 1;">
                                <label class="bg-label" for="bg-task-name-input">任务名称</label>
                                <input id="bg-task-name-input" type="text" class="b3-text-field" style="width: 100%; box-sizing: border-box;" bind:value={activeTask.name} on:input={() => isDirty = true} />
                            </div>
                            <button type="button" class="indexos-btn-bordered" style="height: 30px; padding: 0 12px; color: var(--indexos-accent-primary);" disabled={runningNow} on:click={handleRunNow}>
                                {runningNow ? "⏳ 执行中..." : "▶ 立即试跑"}
                            </button>
                        </div>
                    </div>

                    <div class="bg-section">
                        <div class="bg-section-title">{activeTask.triggerType === "cron" ? "1. 定时计划 (Cron)" : "1. 触发条件 (全局事件)"}</div>
                        {#if activeTask.triggerType === "cron"}
                            <div class="bg-cron-row">
                                <select class="b3-select" bind:value={presetMode} on:change={applyPresetToCron}>
                                    <option value="daily">每天定时</option><option value="weekly">每周定时</option>
                                    <option value="monthly">每月定时</option><option value="hourly">每小时整点</option>
                                    <option value="interval">每隔 N 分钟</option>
                                </select>
                                {#if presetMode === "weekly"}
                                    <select class="b3-select" bind:value={selectedDayOfWeek} on:change={applyPresetToCron}>
                                        <option value="1">周一</option><option value="2">周二</option><option value="3">周三</option>
                                        <option value="4">周四</option><option value="5">周五</option><option value="6">周六</option><option value="0">周日</option>
                                    </select>
                                {:else if presetMode === "monthly"}
                                    <select class="b3-select" bind:value={selectedDayOfMonth} on:change={applyPresetToCron}>
                                        {#each Array.from({ length: 28 }, (_, i) => String(i + 1)) as d}<option value={d}>{d} 号</option>{/each}
                                    </select>
                                {/if}
                                {#if presetMode === "daily" || presetMode === "weekly" || presetMode === "monthly"}
                                    <div class="fn__flex" style="align-items: center; gap: 4px;">
                                        <input type="number" min="0" max="23" class="b3-text-field" style="width: 56px;" bind:value={selectedTimeHour} on:input={applyPresetToCron} />
                                        <span>:</span>
                                        <input type="number" min="0" max="59" class="b3-text-field" style="width: 56px;" bind:value={selectedTimeMin} on:input={applyPresetToCron} />
                                    </div>
                                {:else if presetMode === "interval"}
                                    <div class="fn__flex" style="align-items: center; gap: 6px;">
                                        <span>每</span><input type="number" min="1" max="1440" class="b3-text-field" style="width: 64px;" bind:value={selectedIntervalMins} on:input={applyPresetToCron} /><span>分钟</span>
                                    </div>
                                {/if}
                                <input type="text" class="b3-text-field" style="width: 120px; font-family: monospace; font-size: 11px;" title="标准 5 位 Cron 表达式" bind:value={activeTask.cronExpr} on:input={() => isDirty = true} />
                            </div>
                            {#if nextExecutionTimeStr}<div class="bg-cron-preview">下次唤醒时间：{nextExecutionTimeStr}</div>{/if}
                        {:else}
                            <label class="bg-label" for="bg-event-select">选择监听的思源全局事件</label>
                            <select id="bg-event-select" class="b3-select" style="width: 100%;" bind:value={activeTask.eventType} on:change={() => isDirty = true}>
                                {#each EVENT_OPTIONS as opt}<option value={opt.id}>{opt.label}</option>{/each}
                            </select>
                        {/if}
                    </div>

                    <div class="bg-section">
                        <div class="fn__flex" style="align-items: center; justify-content: space-between;">
                            <div class="bg-section-title">2. 执行命令 (Do)</div>
                            <button type="button" class="indexos-btn-bordered" style="font-size: 11.5px; padding: 4px 10px; color: var(--indexos-accent-primary);" on:click={openCommandPicker}>+ 添加命令</button>
                        </div>
                        <div class="bg-bound-list">
                            {#if activeTask.boundCommands.length === 0}
                                <div class="bg-empty-hint" style="padding: 14px;">尚未绑定命令，点击右上角「+ 添加命令」选择</div>
                            {:else}
                                {#each activeTask.boundCommands as cmdId, idx}
                                    <div class="bg-bound-item">
                                        <span class="bg-bound-index">{idx + 1}</span>
                                        <div style="flex: 1; min-width: 0;">
                                            <div class="bg-bound-name">{getCommandDisplayName(cmdId)}</div>
                                            <div class="bg-bound-id">{cmdId}</div>
                                        </div>
                                        <button type="button" class="bg-del-btn" title="移除" on:click={() => removeBoundCommand(idx)}>✕</button>
                                    </div>
                                {/each}
                            {/if}
                        </div>
                    </div>

                    <div class="bg-section bg-status-panel">
                        <div class="fn__flex" style="justify-content: space-between; font-size: 11.5px;">
                            <span>上次运行时间：<strong>{formatTime(activeTask.lastRunTime)}</strong></span>
                            <span>状态：<strong class="status-text-{activeTask.status}">
                                {activeTask.status === "success" ? "✓ 成功" : activeTask.status === "error" ? "✗ 失败" : activeTask.status === "running" ? "⏳ 运行中" : "○ 待命"}
                            </strong></span>
                        </div>
                        {#if activeTask.lastError}<div class="bg-error-box">{activeTask.lastError}</div>{/if}
                    </div>
                </div>

                <div class="bg-editor-footer">
                    <span style="font-size: 11px; color: {isDirty ? 'var(--indexos-status-warning, #D97706)' : 'transparent'}; font-weight: 600;">● 有未保存的更改</span>
                    <button type="button" class="b3-button b3-button--text" style="background: var(--indexos-accent-primary); color: var(--indexos-btn-primary-text); padding: 6px 18px;" on:click={handleSaveActiveTask}>保存任务配置</button>
                </div>
            {:else}
                <div class="bg-empty-state"><div style="font-size: 28px; opacity: 0.45;">⏱️</div><div>在左侧选择或新建一个后台自动化任务</div></div>
            {/if}
        </div>
    </div>
</div>

<style>
    .bg-engine-body { display: flex; flex: 1; min-height: 0; overflow: hidden; }
    .bg-sidebar { width: 250px; flex-shrink: 0; display: flex; flex-direction: column; gap: 10px; padding: 12px; background: var(--indexos-bg-surface); border-right: 1px solid var(--indexos-border-subtle); }
    .bg-create-group { display: flex; gap: 6px; width: 100%; }
    .bg-create-btn { flex: 1; padding: 7px 6px; font-size: 11.5px; font-weight: 600; color: var(--indexos-accent-primary); white-space: nowrap; }
    .bg-task-list, .bg-bound-list { display: flex; flex-direction: column; gap: 6px; }
    .bg-task-list { flex: 1; overflow-y: auto; }
    .bg-task-item { padding: 9px 10px; border-radius: 7px; background: var(--indexos-bg-card); border: 1px solid var(--indexos-border-subtle); cursor: pointer; display: flex; flex-direction: column; gap: 6px; transition: all 0.15s ease; }
    .bg-task-item:hover, .bg-task-item.active { border-color: var(--indexos-accent-primary); background: var(--indexos-bg-card-hover); }
    .bg-task-item-top, .bg-task-item-meta, .bg-section-row, .bg-cron-row { display: flex; align-items: center; gap: 6px; }
    .bg-task-item-meta { justify-content: space-between; }
    .bg-section-row { gap: 12px; align-items: flex-end; }
    .bg-cron-row { flex-wrap: wrap; gap: 8px; }
    .bg-status-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; background: var(--indexos-text-muted); }
    .bg-status-dot.status-success { background: var(--indexos-status-success); }
    .bg-status-dot.status-error { background: var(--indexos-status-error); }
    .bg-status-dot.status-running { background: var(--indexos-status-warning); }
    .bg-task-name { flex: 1; font-size: 12.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .bg-trigger-chip { font-size: 10.5px; font-family: ui-monospace, monospace; color: var(--indexos-text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .bg-del-btn { appearance: none; border: none; background: transparent; color: var(--indexos-text-muted); cursor: pointer; font-size: 11px; padding: 2px 5px; border-radius: 4px; }
    .bg-del-btn:hover { color: var(--indexos-status-error); background: rgba(220, 38, 38, 0.1); }
    .bg-editor { flex: 1; display: flex; flex-direction: column; min-width: 0; overflow: hidden; }
    .bg-editor-scroll { flex: 1; overflow-y: auto; padding: 16px 20px; display: flex; flex-direction: column; gap: 16px; }
    .bg-section { background: var(--indexos-bg-card); border: 1px solid var(--indexos-border-subtle); border-radius: 8px; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
    .bg-section-title { font-size: 12.5px; font-weight: 700; color: var(--indexos-text-main); }
    .bg-label { display: block; font-size: 11px; font-weight: 600; color: var(--indexos-text-muted); margin-bottom: 4px; }
    .bg-cron-preview { font-size: 11px; color: var(--indexos-status-success); }
    .bg-bound-item { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 6px; background: var(--indexos-bg-surface); border: 1px solid var(--indexos-border-divider); }
    .bg-bound-index { width: 20px; height: 20px; border-radius: 50%; background: var(--indexos-accent-badge-bg); color: var(--indexos-accent-primary); font-size: 11px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
    .bg-bound-name { font-size: 12.5px; font-weight: 600; }
    .bg-bound-id { font-size: 10.5px; font-family: ui-monospace, monospace; color: var(--indexos-text-muted); }
    .bg-status-panel { background: var(--indexos-bg-surface); }
    .status-text-success { color: var(--indexos-status-success); }
    .status-text-error { color: var(--indexos-status-error); }
    .status-text-running { color: var(--indexos-status-warning); }
    .bg-error-box { font-size: 11px; font-family: ui-monospace, monospace; color: var(--indexos-status-error); background: rgba(220, 38, 38, 0.08); padding: 8px; border-radius: 6px; }
    .bg-editor-footer { display: flex; align-items: center; justify-content: space-between; padding: 10px 20px; background: var(--indexos-bg-surface); border-top: 1px solid var(--indexos-border-subtle); flex-shrink: 0; }
    .bg-empty-hint, .bg-empty-state { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; text-align: center; color: var(--indexos-text-muted); font-size: 12px; }
</style>
