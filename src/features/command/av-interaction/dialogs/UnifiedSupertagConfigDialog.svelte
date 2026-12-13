<script lang="ts">
    import { Dialog, showMessage } from "siyuan";
    import {
        parseSupertagRules,
        serializeSupertagRules,
        createManualRule,
        createAutoRule,
        summarizeRuleTrigger,
        summarizeRuleSteps,
        AUTO_TRIGGER_OPTIONS,
        CREATED_SCOPE_OPTIONS,
        FILTER_OPTIONS,
        type SupertagRule,
        type AutoTriggerType
    } from "../../utils/supertag-rules";
    import { parseDispatchCallsFromText } from "../../composite/script-dsl";
    import { outputsOf, getCompositeOutputToken } from "../../composite/composite-auto-context";
    import { createCompositeRow, registerCompositeCommand, compositeCommandId } from "../../composite/manager";
    import { commandRegistry, type CommandDef } from "../../registry/command-registry";
    import { PRESET_CONDITIONS } from "../../../unified-attributes/core/condition-evaluator";
    import { refreshSupertagRegistry } from "../../utils/sync-service";

    export let dialog: Dialog;
    export let supertag: string = "";
    export let currentRulesVal: string = "[]";
    export let onSave: (rulesJson: string) => Promise<void>;

    let rules: SupertagRule[] = parseSupertagRules(currentRulesVal || "[]");
    let saving = false;
    let error = "";

    // 视图切换：规则总览列表 vs 单条规则编辑（When → Do）
    let viewMode: "list" | "edit" = "list";
    let editingIndex: number = -1;
    let editingRule: SupertagRule | null = null;
    let editingSteps: { uid: string; commandRef: string; params: Record<string, string> }[] = [];
    let expandedStepUid: string | null = null;

    // 渐进式披露开关
    let showMoreManual = false;
    let showAutoCondition = false;
    let showStepPicker = false;
    let stepSearchQuery = "";

    const allCommands: CommandDef[] = commandRegistry.getAllCommands();
    $: filteredCommands = allCommands.filter(cmd => {
        if (!stepSearchQuery.trim()) return true;
        const q = stepSearchQuery.toLowerCase();
        return (cmd.name || "").toLowerCase().includes(q)
            || cmd.id.toLowerCase().includes(q)
            || (cmd.description || "").toLowerCase().includes(q);
    });

    function buildStepsScript(steps: { commandRef: string; params: Record<string, string> }[]): string {
        return steps.map(s => {
            const cleanParams: Record<string, string> = {};
            for (const [k, v] of Object.entries(s.params || {})) {
                if (v !== undefined && v !== null && String(v).trim() !== "") {
                    cleanParams[k] = String(v);
                }
            }
            if (Object.keys(cleanParams).length > 0) {
                return `await dispatch(${JSON.stringify(s.commandRef)}, ${JSON.stringify(cleanParams)});`;
            }
            return `await dispatch(${JSON.stringify(s.commandRef)});`;
        }).join("\n");
    }

    function openRuleEditor(index: number) {
        const target = rules[index];
        if (!target) return;
        editingIndex = index;
        editingRule = { ...target };
        const parsedCalls = parseDispatchCallsFromText(target.script || "");
        editingSteps = parsedCalls.map((c, idx) => ({
            uid: `step_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
            commandRef: c.commandRef,
            params: { ...(c.params || {}) }
        }));
        expandedStepUid = editingSteps.length === 1 ? editingSteps[0].uid : null;
        showMoreManual = Boolean(target.showInButton || target.showInVirtualButton || (target.condition && target.condition.trim()));
        showAutoCondition = Boolean(target.condition && target.condition.trim());
        showStepPicker = false;
        stepSearchQuery = "";
        viewMode = "edit";
    }

    function addNewRule(mode: "manual" | "auto") {
        const next = mode === "manual" ? createManualRule("") : createAutoRule("tag_created");
        rules = [...rules, next];
        openRuleEditor(rules.length - 1);
    }

    function deleteRule(index: number) {
        rules = rules.filter((_, i) => i !== index);
    }

    function commitEditingRule() {
        if (!editingRule || editingIndex < 0) return;
        const script = buildStepsScript(editingSteps);
        const updated: SupertagRule = {
            ...editingRule,
            name: editingRule.trigger === "manual" ? (editingRule.name || "").trim() || "未命名动作" : undefined,
            condition: (editingRule.condition || "").trim(),
            script
        };
        rules = rules.map((r, i) => (i === editingIndex ? updated : r));
    }

    function backToList() {
        commitEditingRule();
        viewMode = "list";
        editingIndex = -1;
        editingRule = null;
        showStepPicker = false;
    }

    function switchTriggerMode(mode: "manual" | "auto") {
        if (!editingRule) return;
        if (mode === "manual") {
            editingRule = {
                ...editingRule,
                trigger: "manual",
                name: editingRule.name || "",
                showInSlash: editingRule.showInSlash ?? true,
                showInMenu: editingRule.showInMenu ?? true,
                showInButton: editingRule.showInButton ?? false,
                showInVirtualButton: editingRule.showInVirtualButton ?? false
            };
        } else {
            const nextTrigger: AutoTriggerType = editingRule.trigger === "manual" ? "tag_created" : editingRule.trigger;
            editingRule = {
                ...editingRule,
                trigger: nextTrigger,
                scope: nextTrigger === "block_created" ? (editingRule.scope === "descendants" ? "descendants" : "children") : "self",
                filter: editingRule.filter || "all"
            };
        }
    }

    function selectAutoTrigger(rawTriggerId: string) {
        if (!editingRule) return;
        const triggerId = rawTriggerId as AutoTriggerType;
        editingRule = {
            ...editingRule,
            trigger: triggerId,
            scope: triggerId === "block_created" ? (editingRule.scope === "descendants" ? "descendants" : "children") : "self",
            filter: triggerId === "block_created" ? (editingRule.filter || "all") : "all"
        };
    }

    function addStep(cmd: CommandDef) {
        const defaultParams: Record<string, string> = {};
        if (Array.isArray(cmd.params)) {
            for (const p of cmd.params) {
                if (p.default !== undefined && p.default !== null && String(p.default) !== "") {
                    defaultParams[p.name] = String(p.default);
                }
            }
        }
        const uid = `step_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        editingSteps = [...editingSteps, { uid, commandRef: cmd.id, params: defaultParams }];
        expandedStepUid = uid;
        showStepPicker = false;
        stepSearchQuery = "";
    }

    function removeStep(uid: string) {
        editingSteps = editingSteps.filter(s => s.uid !== uid);
        if (expandedStepUid === uid) expandedStepUid = null;
    }

    function moveStep(index: number, delta: -1 | 1) {
        const targetIdx = index + delta;
        if (targetIdx < 0 || targetIdx >= editingSteps.length) return;
        const copy = [...editingSteps];
        const [item] = copy.splice(index, 1);
        copy.splice(targetIdx, 0, item);
        editingSteps = copy;
    }

    function updateStepParam(uid: string, paramName: string, value: string) {
        editingSteps = editingSteps.map(s => {
            if (s.uid !== uid) return s;
            const nextParams = { ...s.params };
            if (value === "") delete nextParams[paramName];
            else nextParams[paramName] = value;
            return { ...s, params: nextParams };
        });
    }

    function summarizeStepParams(step: { commandRef: string; params: Record<string, string> }): string {
        const entries = Object.entries(step.params || {}).filter(([, v]) => String(v || "").trim() !== "");
        if (entries.length === 0) return "使用默认参数";
        return entries
            .slice(0, 2)
            .map(([k, v]) => {
                const text = String(v).replace(/\n/g, " ");
                return `${k}: ${text.length > 20 ? text.slice(0, 20) + "…" : text}`;
            })
            .join(" · ");
    }

    function getStepUpstreamTokens(stepIndex: number): { token: string; label: string }[] {
        const tokens: { token: string; label: string }[] = [];
        const seen = new Set<string>();
        for (let i = 0; i < stepIndex; i++) {
            const prev = editingSteps[i];
            const outs = outputsOf(prev.commandRef);
            for (const o of outs) {
                const tok = getCompositeOutputToken(o.key);
                if (!seen.has(tok)) {
                    seen.add(tok);
                    tokens.push({ token: tok, label: `步骤${i + 1} · ${o.label || o.key}` });
                }
            }
        }
        tokens.push(
            { token: "{{self.id}}", label: "当前块 ID" },
            { token: "{{self.content}}", label: "当前块文本" },
            { token: "{{doc.id}}", label: "当前文档 ID" }
        );
        if (editingRule?.trigger === "block_created") {
            tokens.push(
                { token: "{{id}}", label: "新建块 ID" },
                { token: "{{host_id}}", label: "宿主块 ID" }
            );
        }
        return tokens;
    }

    async function handleSaveAsGlobalComposite() {
        if (!editingRule) return;
        const scriptBody = buildStepsScript(editingSteps);
        if (!scriptBody.trim()) {
            showMessage("请先添加至少一个执行步骤", 2500, "info");
            return;
        }
        const label = editingRule.name?.trim() || `#${supertag} 动作`;
        const fullScript = `// 名称: ${label}\n${scriptBody}`;
        try {
            const rowId = await createCompositeRow(label, fullScript);
            registerCompositeCommand(compositeCommandId(rowId), label, fullScript);
            await refreshSupertagRegistry();
            showMessage(`✓ 已另存为全局复合命令：${label}`);
        } catch (e: any) {
            showMessage(`另存失败: ${e?.message || e}`, 4000, "error");
        }
    }

    async function handleSave() {
        error = "";
        if (viewMode === "edit") {
            commitEditingRule();
        }
        const serialized = serializeSupertagRules(rules);
        if (serialized.trim() === (currentRulesVal || "[]").trim()) {
            showMessage("无任何更新", 2000, "info");
            dialog.destroy();
            return;
        }

        saving = true;
        try {
            await onSave(serialized);
            await refreshSupertagRegistry();
            window.dispatchEvent(new CustomEvent("index-plugin-refresh-supertags"));
            showMessage(`✓ 已保存 #${supertag} 规则配置`);
            dialog.destroy();
        } catch (e: any) {
            error = `保存失败: ${e?.message || e}`;
            showMessage(error, 5000, "error");
        } finally {
            saving = false;
        }
    }
</script>

<div class="rules-dialog">
    {#if viewMode === "list"}
        <!-- ═══════════════ 视图 1：规则总览清单 ═══════════════ -->
        <div class="dialog-header">
            <div class="header-title">
                <span>🏷️</span>
                <span class="tag-name">#{supertag}</span>
                <span class="header-sub">动作与自动规则</span>
                {#if rules.length > 0}
                    <span class="count-pill">{rules.length}</span>
                {/if}
            </div>
            <button type="button" class="primary-btn" on:click={() => addNewRule("manual")}>
                + 添加规则
            </button>
        </div>

        <div class="list-body">
            {#if rules.length === 0}
                <div class="empty-state">
                    <div class="empty-icon">✨</div>
                    <div class="empty-title">还没有为 #{supertag} 配置任何规则</div>
                    <div class="empty-desc">你可以配置「手动动作」（出现在 ;; 或菜单中）或「自动触发」（如打标签/新建列表项时自动执行）。</div>
                    <div class="empty-actions">
                        <button type="button" class="secondary-btn" on:click={() => addNewRule("manual")}>🔘 添加手动动作</button>
                        <button type="button" class="secondary-btn" on:click={() => addNewRule("auto")}>⚡ 添加自动触发</button>
                    </div>
                </div>
            {:else}
                {#each rules as rule, idx (rule.id)}
                    {@const trig = summarizeRuleTrigger(rule)}
                    {@const doText = summarizeRuleSteps(rule.script)}
                    <div class="rule-card" on:click={() => openRuleEditor(idx)} role="button" tabindex="0" on:keydown={(e) => e.key === "Enter" && openRuleEditor(idx)}>
                        <div class="rule-card-top">
                            <div class="rule-when">
                                <span class="rule-icon">{trig.icon}</span>
                                <span class="rule-title">{trig.title}</span>
                                {#if trig.meta}
                                    <span class="rule-meta">{trig.meta}</span>
                                {/if}
                            </div>
                            <div class="rule-actions" role="presentation" on:click|stopPropagation>
                                <button type="button" class="ghost-btn" on:click={() => openRuleEditor(idx)}>编辑</button>
                                <button type="button" class="ghost-btn danger" on:click={() => deleteRule(idx)} title="删除规则">×</button>
                            </div>
                        </div>
                        <div class="rule-do">
                            <span class="do-arrow">➜</span>
                            <span class="do-text">{doText}</span>
                        </div>
                    </div>
                {/each}
            {/if}
        </div>
    {:else if editingRule}
        <!-- ═══════════════ 视图 2：单条规则两段式编辑 (When → Do) ═══════════════ -->
        <div class="dialog-header">
            <button type="button" class="back-btn" on:click={backToList}>
                ← 返回规则列表
            </button>
            <div class="header-sub">编辑 #{supertag} 规则</div>
        </div>

        <div class="editor-body">
            <!-- 区块 ①：怎么触发 (When) -->
            <div class="section-card">
                <div class="section-label">① 怎么触发</div>

                <div class="segmented-switch">
                    <button
                        type="button"
                        class="seg-btn"
                        class:active={editingRule.trigger === "manual"}
                        on:click={() => switchTriggerMode("manual")}
                    >
                        🔘 手动触发
                    </button>
                    <button
                        type="button"
                        class="seg-btn"
                        class:active={editingRule.trigger !== "manual"}
                        on:click={() => switchTriggerMode("auto")}
                    >
                        ⚡ 自动触发
                    </button>
                </div>

                {#if editingRule.trigger === "manual"}
                    <div class="field-row">
                        <label class="field-label" for="rule-action-name">动作名称</label>
                        <input
                            id="rule-action-name"
                            type="text"
                            class="text-input"
                            placeholder="如：🚀 立项为项目"
                            bind:value={editingRule.name}
                        />
                    </div>

                    <div class="inline-options-row">
                        <label class="check-item">
                            <input type="checkbox" bind:checked={editingRule.showInSlash} />
                            <span>;; 快捷面板</span>
                        </label>
                        <label class="check-item">
                            <input type="checkbox" bind:checked={editingRule.showInMenu} />
                            <span>标签菜单</span>
                        </label>
                        <button type="button" class="disclosure-btn" on:click={() => showMoreManual = !showMoreManual}>
                            {showMoreManual ? "▾" : "▸"} 更多入口与条件
                        </button>
                    </div>

                    {#if showMoreManual}
                        <div class="disclosure-box">
                            <div class="inline-options-row">
                                <label class="check-item">
                                    <input type="checkbox" bind:checked={editingRule.showInButton} />
                                    <span>🧱 块下方按钮</span>
                                </label>
                                <label class="check-item">
                                    <input type="checkbox" bind:checked={editingRule.showInVirtualButton} />
                                    <span>👻 悬浮按钮</span>
                                </label>
                            </div>
                            <div class="field-row" style="margin-top: 8px;">
                                <label class="field-label" for="manual-cond">显示条件</label>
                                <input
                                    id="manual-cond"
                                    type="text"
                                    class="text-input"
                                    placeholder="可选，如 status != 'Done'"
                                    bind:value={editingRule.condition}
                                />
                            </div>
                        </div>
                    {/if}
                {:else}
                    <div class="field-row">
                        <label class="field-label" for="auto-trigger-select">触发时机</label>
                        <select
                            id="auto-trigger-select"
                            class="select-input"
                            value={editingRule.trigger}
                            on:change={(e) => selectAutoTrigger(e.currentTarget.value)}
                        >
                            {#each AUTO_TRIGGER_OPTIONS as opt}
                                <option value={opt.id}>{opt.icon} {opt.label}</option>
                            {/each}
                        </select>
                    </div>

                    {#if editingRule.trigger === "block_created"}
                        <div class="two-col-row">
                            <div class="field-row">
                                <label class="field-label" for="auto-scope-select">监听范围</label>
                                <select id="auto-scope-select" class="select-input" bind:value={editingRule.scope}>
                                    {#each CREATED_SCOPE_OPTIONS as s}
                                        <option value={s.id}>{s.label}</option>
                                    {/each}
                                </select>
                            </div>
                            <div class="field-row">
                                <label class="field-label" for="auto-filter-select">内容类型</label>
                                <select id="auto-filter-select" class="select-input" bind:value={editingRule.filter}>
                                    {#each FILTER_OPTIONS as f}
                                        <option value={f.id}>{f.icon} {f.label}</option>
                                    {/each}
                                </select>
                            </div>
                        </div>
                    {/if}

                    <div>
                        <button type="button" class="disclosure-btn" on:click={() => showAutoCondition = !showAutoCondition}>
                            {showAutoCondition ? "▾" : "▸"} 仅在满足条件时触发（可选）
                        </button>
                        {#if showAutoCondition}
                            <div class="disclosure-box">
                                <input
                                    type="text"
                                    class="text-input"
                                    placeholder="如：status == 'Done' 或 priority == 'P0'"
                                    bind:value={editingRule.condition}
                                />
                                <div class="preset-chips">
                                    {#each PRESET_CONDITIONS.slice(0, 4) as preset}
                                        <button
                                            type="button"
                                            class="mini-chip"
                                            on:click={() => { if (editingRule) editingRule.condition = preset.expr; }}
                                        >
                                            {preset.label}
                                        </button>
                                    {/each}
                                </div>
                            </div>
                        {/if}
                    </div>
                {/if}
            </div>

            <!-- 区块 ②：做什么 (Do) -->
            <div class="section-card">
                <div class="section-label">② 做什么（按顺序执行）</div>

                {#if editingSteps.length === 0}
                    <div class="steps-empty">尚未添加执行步骤，点击下方「+ 添加一步」选择命令。</div>
                {:else}
                    <div class="steps-list">
                        {#each editingSteps as step, sIdx (step.uid)}
                            {@const cmdDef = commandRegistry.getCommand(step.commandRef)}
                            {@const isExpanded = expandedStepUid === step.uid}
                            <div class="step-card" class:expanded={isExpanded}>
                                <div
                                    class="step-header"
                                    on:click={() => expandedStepUid = isExpanded ? null : step.uid}
                                    role="button"
                                    tabindex="0"
                                    on:keydown={(e) => e.key === "Enter" && (expandedStepUid = isExpanded ? null : step.uid)}
                                >
                                    <span class="step-num">{sIdx + 1}</span>
                                    <span class="step-name">{cmdDef?.name || step.commandRef}</span>
                                    {#if !isExpanded}
                                        <span class="step-summary">{summarizeStepParams(step)}</span>
                                    {/if}
                                    <div class="step-tools" role="presentation" on:click|stopPropagation>
                                        <button type="button" class="icon-btn" disabled={sIdx === 0} on:click={() => moveStep(sIdx, -1)} title="上移">↑</button>
                                        <button type="button" class="icon-btn" disabled={sIdx === editingSteps.length - 1} on:click={() => moveStep(sIdx, 1)} title="下移">↓</button>
                                        <button type="button" class="icon-btn danger" on:click={() => removeStep(step.uid)} title="删除步骤">×</button>
                                    </div>
                                </div>

                                {#if isExpanded}
                                    <div class="step-params">
                                        {#if cmdDef?.params && cmdDef.params.length > 0}
                                            {@const upstreamTokens = getStepUpstreamTokens(sIdx)}
                                            {#each cmdDef.params as p}
                                                <div class="param-item">
                                                    <div class="param-head">
                                                        <span class="param-label">{p.label || p.name}</span>
                                                        {#if p.description}
                                                            <span class="param-desc">{p.description}</span>
                                                        {/if}
                                                    </div>
                                                    {#if p.type === "select" && Array.isArray(p.options)}
                                                        <select
                                                            class="select-input"
                                                            value={step.params[p.name] ?? p.default ?? ""}
                                                            on:change={(e) => updateStepParam(step.uid, p.name, e.currentTarget.value)}
                                                        >
                                                            <option value="">-- 默认 --</option>
                                                            {#each p.options as opt}
                                                                <option value={opt.value}>{opt.label}</option>
                                                            {/each}
                                                        </select>
                                                    {:else if p.name === "data" || p.name === "content"}
                                                        <textarea
                                                            class="textarea-input"
                                                            rows="2"
                                                            placeholder={p.placeholder || `输入 ${p.label || p.name}`}
                                                            value={step.params[p.name] ?? ""}
                                                            on:input={(e) => updateStepParam(step.uid, p.name, e.currentTarget.value)}
                                                        ></textarea>
                                                    {:else}
                                                        <input
                                                            type="text"
                                                            class="text-input"
                                                            placeholder={p.placeholder || `输入 ${p.label || p.name}`}
                                                            value={step.params[p.name] ?? ""}
                                                            on:input={(e) => updateStepParam(step.uid, p.name, e.currentTarget.value)}
                                                        />
                                                    {/if}

                                                    {#if p.type !== "select" && upstreamTokens.length > 0 && (p.name === "id" || p.name === "parent" || p.name === "title" || p.name === "data" || p.name === "attrs")}
                                                        <div class="token-chips">
                                                            {#each upstreamTokens as tok}
                                                                <button
                                                                    type="button"
                                                                    class="mini-chip"
                                                                    on:click={() => {
                                                                        const cur = step.params[p.name] || "";
                                                                        const nextVal = (p.name === "id" || p.name === "parent") ? tok.token : (cur ? `${cur}${tok.token}` : tok.token);
                                                                        updateStepParam(step.uid, p.name, nextVal);
                                                                    }}
                                                                >
                                                                    {tok.label}
                                                                </button>
                                                            {/each}
                                                        </div>
                                                    {/if}
                                                </div>
                                            {/each}
                                        {:else}
                                            <div class="no-params">此命令无需额外参数。</div>
                                        {/if}
                                    </div>
                                {/if}
                            </div>
                        {/each}
                    </div>
                {/if}

                <!-- 按需展开的命令选择器 -->
                <div class="add-step-wrap">
                    <button type="button" class="add-step-btn" on:click={() => { showStepPicker = !showStepPicker; stepSearchQuery = ""; }}>
                        {showStepPicker ? "收起命令列表" : "+ 添加一步"}
                    </button>

                    {#if showStepPicker}
                        <div class="step-picker">
                            <input
                                type="text"
                                class="text-input"
                                placeholder="搜索命令名称或 ID..."
                                bind:value={stepSearchQuery}
                            />
                            <div class="picker-list">
                                {#each filteredCommands as cmd (cmd.id)}
                                    <button type="button" class="picker-item" on:click={() => addStep(cmd)}>
                                        <span class="picker-name">{cmd.name || cmd.id}</span>
                                        <span class="picker-desc">{cmd.description || cmd.id}</span>
                                    </button>
                                {/each}
                                {#if filteredCommands.length === 0}
                                    <div class="picker-empty">没有找到匹配的命令</div>
                                {/if}
                            </div>
                        </div>
                    {/if}
                </div>
            </div>
        </div>
    {/if}

    {#if error}
        <div class="error-bar">{error}</div>
    {/if}

    <div class="dialog-footer">
        {#if viewMode === "edit" && editingRule}
            <button type="button" class="ghost-btn" on:click={handleSaveAsGlobalComposite} disabled={saving}>
                另存为全局命令
            </button>
        {/if}
        <div style="flex: 1;"></div>
        <button type="button" class="b3-button b3-button--cancel" on:click={() => dialog.destroy()}>取消</button>
        <button type="button" class="b3-button b3-button--text" on:click={handleSave} disabled={saving}>
            {saving ? "保存中..." : "保存配置"}
        </button>
    </div>
</div>

<style>
    .rules-dialog {
        height: 100%;
        min-height: 0;
        display: flex;
        flex-direction: column;
        padding: 16px;
        gap: 12px;
        box-sizing: border-box;
        color: var(--indexos-text-main);
        background: var(--indexos-bg-panel);
        overflow: hidden;
    }

    .dialog-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-shrink: 0;
    }

    .header-title {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 14px;
        font-weight: 600;
    }

    .tag-name {
        color: var(--indexos-accent-primary);
    }

    .header-sub {
        font-size: 12px;
        font-weight: 500;
        color: var(--indexos-text-muted);
    }

    .count-pill {
        font-size: 11px;
        font-weight: 600;
        padding: 1px 7px;
        border-radius: 999px;
        background: var(--indexos-bg-hover);
        color: var(--indexos-text-secondary);
    }

    .primary-btn {
        border: none;
        border-radius: 6px;
        padding: 6px 12px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        background: var(--indexos-accent-primary);
        color: var(--indexos-btn-primary-text, #fff);
    }

    .secondary-btn {
        border: 1px solid var(--indexos-border-default);
        border-radius: 6px;
        padding: 6px 12px;
        font-size: 12px;
        cursor: pointer;
        background: var(--indexos-bg-card);
        color: var(--indexos-text-main);
    }

    .secondary-btn:hover {
        border-color: var(--indexos-accent-primary);
    }

    .back-btn {
        border: none;
        background: transparent;
        color: var(--indexos-accent-primary);
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        padding: 4px 2px;
    }

    .list-body,
    .editor-body {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding-right: 2px;
    }

    .empty-state {
        flex: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
        gap: 8px;
        padding: 36px 20px;
        border: 1px dashed var(--indexos-border-default);
        border-radius: 10px;
    }

    .empty-icon {
        font-size: 24px;
    }

    .empty-title {
        font-size: 14px;
        font-weight: 600;
    }

    .empty-desc {
        font-size: 12px;
        color: var(--indexos-text-muted);
        max-width: 380px;
        line-height: 1.5;
    }

    .empty-actions {
        display: flex;
        gap: 8px;
        margin-top: 8px;
    }

    .rule-card {
        border: 1px solid var(--indexos-border-default);
        border-radius: 8px;
        padding: 10px 12px;
        background: var(--indexos-bg-card);
        display: flex;
        flex-direction: column;
        gap: 6px;
        cursor: pointer;
        transition: border-color 0.15s ease;
    }

    .rule-card:hover {
        border-color: var(--indexos-accent-primary);
    }

    .rule-card-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }

    .rule-when {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        min-width: 0;
    }

    .rule-icon {
        font-size: 13px;
    }

    .rule-title {
        font-size: 13px;
        font-weight: 600;
    }

    .rule-meta {
        font-size: 11px;
        color: var(--indexos-text-muted);
        background: var(--indexos-bg-hover);
        padding: 1px 6px;
        border-radius: 4px;
    }

    .rule-actions {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
    }

    .rule-do {
        display: flex;
        align-items: baseline;
        gap: 6px;
        font-size: 12px;
        color: var(--indexos-text-secondary);
        padding-left: 2px;
    }

    .do-arrow {
        color: var(--indexos-accent-primary);
        font-weight: 600;
    }

    .do-text {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .ghost-btn {
        border: none;
        background: transparent;
        color: var(--indexos-text-secondary);
        font-size: 12px;
        padding: 3px 7px;
        border-radius: 4px;
        cursor: pointer;
    }

    .ghost-btn:hover {
        background: var(--indexos-bg-hover);
        color: var(--indexos-text-main);
    }

    .ghost-btn.danger:hover,
    .icon-btn.danger:hover {
        color: var(--indexos-status-error, #dc2626);
    }

    .section-card {
        border: 1px solid var(--indexos-border-default);
        border-radius: 8px;
        padding: 12px;
        background: var(--indexos-bg-card);
        display: flex;
        flex-direction: column;
        gap: 10px;
    }

    .section-label {
        font-size: 12px;
        font-weight: 700;
        color: var(--indexos-text-secondary);
    }

    .segmented-switch {
        display: inline-flex;
        padding: 3px;
        border-radius: 7px;
        background: var(--indexos-bg-hover);
        align-self: flex-start;
        gap: 4px;
    }

    .seg-btn {
        border: none;
        background: transparent;
        color: var(--indexos-text-secondary);
        font-size: 12px;
        font-weight: 600;
        padding: 5px 12px;
        border-radius: 5px;
        cursor: pointer;
    }

    .seg-btn.active {
        background: var(--indexos-bg-panel);
        color: var(--indexos-accent-primary);
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
    }

    .field-row {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .field-label {
        font-size: 12px;
        color: var(--indexos-text-secondary);
        white-space: nowrap;
        min-width: 56px;
    }

    .two-col-row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
    }

    .text-input,
    .select-input,
    .textarea-input {
        flex: 1;
        width: 100%;
        box-sizing: border-box;
        font-size: 12px;
        padding: 6px 8px;
        border-radius: 5px;
        border: 1px solid var(--indexos-border-default);
        background: var(--indexos-bg-panel);
        color: var(--indexos-text-main);
        font-family: inherit;
    }

    .inline-options-row {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 14px;
        font-size: 12px;
    }

    .check-item {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        cursor: pointer;
    }

    .disclosure-btn {
        border: none;
        background: transparent;
        color: var(--indexos-text-muted);
        font-size: 12px;
        cursor: pointer;
        padding: 2px 0;
    }

    .disclosure-btn:hover {
        color: var(--indexos-accent-primary);
    }

    .disclosure-box {
        margin-top: 6px;
        padding: 10px;
        border-radius: 6px;
        background: var(--indexos-bg-hover);
        display: flex;
        flex-direction: column;
        gap: 6px;
    }

    .preset-chips,
    .token-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        margin-top: 4px;
    }

    .mini-chip {
        border: 1px solid var(--indexos-border-default);
        background: var(--indexos-bg-panel);
        color: var(--indexos-text-secondary);
        font-size: 11px;
        padding: 2px 7px;
        border-radius: 4px;
        cursor: pointer;
    }

    .mini-chip:hover {
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-accent-primary);
    }

    .steps-empty {
        font-size: 12px;
        color: var(--indexos-text-muted);
        padding: 10px;
        text-align: center;
        border: 1px dashed var(--indexos-border-default);
        border-radius: 6px;
    }

    .steps-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }

    .step-card {
        border: 1px solid var(--indexos-border-default);
        border-radius: 6px;
        background: var(--indexos-bg-panel);
        overflow: hidden;
    }

    .step-card.expanded {
        border-color: var(--indexos-accent-primary);
    }

    .step-header {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 10px;
        cursor: pointer;
    }

    .step-num {
        width: 18px;
        height: 18px;
        border-radius: 999px;
        background: var(--indexos-accent-primary);
        color: var(--indexos-btn-primary-text, #fff);
        font-size: 11px;
        font-weight: 700;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
    }

    .step-name {
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
    }

    .step-summary {
        flex: 1;
        min-width: 0;
        font-size: 11px;
        color: var(--indexos-text-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .step-tools {
        margin-left: auto;
        display: flex;
        gap: 2px;
        flex-shrink: 0;
    }

    .icon-btn {
        border: none;
        background: transparent;
        color: var(--indexos-text-muted);
        font-size: 12px;
        padding: 2px 5px;
        border-radius: 4px;
        cursor: pointer;
    }

    .icon-btn:disabled {
        opacity: 0.3;
        cursor: default;
    }

    .icon-btn:not(:disabled):hover {
        background: var(--indexos-bg-hover);
        color: var(--indexos-text-main);
    }

    .step-params {
        padding: 10px;
        border-top: 1px solid var(--indexos-border-divider);
        display: flex;
        flex-direction: column;
        gap: 10px;
        background: var(--indexos-bg-card);
    }

    .param-item {
        display: flex;
        flex-direction: column;
        gap: 4px;
    }

    .param-head {
        display: flex;
        align-items: baseline;
        gap: 6px;
    }

    .param-label {
        font-size: 12px;
        font-weight: 600;
    }

    .param-desc {
        font-size: 11px;
        color: var(--indexos-text-muted);
    }

    .no-params {
        font-size: 12px;
        color: var(--indexos-text-muted);
    }

    .add-step-wrap {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .add-step-btn {
        align-self: flex-start;
        border: 1px dashed var(--indexos-accent-primary);
        background: transparent;
        color: var(--indexos-accent-primary);
        font-size: 12px;
        font-weight: 600;
        padding: 5px 12px;
        border-radius: 6px;
        cursor: pointer;
    }

    .add-step-btn:hover {
        background: var(--indexos-bg-hover);
    }

    .step-picker {
        border: 1px solid var(--indexos-border-default);
        border-radius: 6px;
        padding: 8px;
        background: var(--indexos-bg-panel);
        display: flex;
        flex-direction: column;
        gap: 6px;
    }

    .picker-list {
        max-height: 180px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    .picker-item {
        border: none;
        background: transparent;
        text-align: left;
        padding: 6px 8px;
        border-radius: 5px;
        cursor: pointer;
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 10px;
    }

    .picker-item:hover {
        background: var(--indexos-bg-hover);
    }

    .picker-name {
        font-size: 12px;
        font-weight: 600;
        color: var(--indexos-text-main);
        white-space: nowrap;
    }

    .picker-desc {
        font-size: 11px;
        color: var(--indexos-text-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .picker-empty {
        font-size: 12px;
        color: var(--indexos-text-muted);
        text-align: center;
        padding: 12px;
    }

    .error-bar {
        font-size: 11px;
        color: var(--indexos-status-error, #dc2626);
        background: rgba(220, 38, 38, 0.08);
        padding: 6px 10px;
        border-radius: 4px;
        flex-shrink: 0;
    }

    .dialog-footer {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
        padding-top: 8px;
        border-top: 1px solid var(--indexos-border-divider);
    }
</style>
