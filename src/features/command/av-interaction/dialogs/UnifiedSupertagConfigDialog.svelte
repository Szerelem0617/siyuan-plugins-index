<script lang="ts">
    import { Dialog, showMessage } from "siyuan";
    import {
        parseSupertagRules,
        serializeSupertagRules,
        createDefaultRule,
        summarizeRuleTrigger,
        summarizeRuleSteps,
        deriveShortTagButtonLabel,
        AUTO_TRIGGER_OPTIONS,
        CREATED_SCOPE_OPTIONS,
        FILTER_OPTIONS,
        type SupertagRule,
        type SupertagRuleTrigger
    } from "../../utils/supertag-rules";
    import { parseDispatchCallsFromText } from "../../composite/script-dsl";
    import { outputsOf, getCompositeOutputToken } from "../../composite/composite-auto-context";
    import { createCompositeRow, registerCompositeCommand, compositeCommandId } from "../../composite/manager";
    import { commandRegistry, type CommandDef } from "../../registry/command-registry";
    import { getActiveLayer2CommandDefs } from "../../registration";
    import { supertagStore } from "../../../unified-attributes/store/supertag-store";
    import { PRESET_CONDITIONS } from "../../../unified-attributes/core/condition-evaluator";
    import { refreshSupertagRegistry } from "../../utils/sync-service";

    export let dialog: Dialog;
    export let supertag: string = "";
    export let currentRulesVal: string = "[]";
    export let onSave: (rulesJson: string) => Promise<void>;

    let rules: SupertagRule[] = parseSupertagRules(currentRulesVal || "[]");
    let saving = false;
    let error = "";

    // 视图切换：动作清单 vs 单条编辑（先配「做什么」，「触发方式」默认折叠）
    let viewMode: "list" | "edit" = "list";
    let editingIndex: number = -1;
    let editingRule: SupertagRule | null = null;
    let editingSteps: { uid: string; commandRef: string; params: Record<string, string> }[] = [];
    let expandedStepUid: string | null = null;

    // 「触发方式」默认折叠，不展开即默认手动（;; 面板 + 标签菜单）
    let showTriggerSection = false;
    let showStepPicker = false;
    let stepSearchQuery = "";

    const allCommands: CommandDef[] = getActiveLayer2CommandDefs();
    $: filteredCommands = allCommands.filter(cmd => {
        if (!stepSearchQuery.trim()) return true;
        const q = stepSearchQuery.toLowerCase();
        return (cmd.name || "").toLowerCase().includes(q)
            || cmd.id.toLowerCase().includes(q)
            || (cmd.description || "").toLowerCase().includes(q);
    });

    $: editingTriggerSummary = editingRule ? summarizeRuleTrigger(editingRule) : null;
    $: hasManualTrigger = Boolean(editingRule?.triggers?.includes("manual"));
    $: hasBlockCreatedTrigger = Boolean(editingRule?.triggers?.includes("block_created"));
    $: otherPinnedRule = editingRule
        ? rules.find((r, i) => i !== editingIndex && r.triggers.includes("manual") && r.pinToTag)
        : undefined;

    $: cleanRootTag = (supertag || "").replace(/^#+/, "").trim().toLowerCase().split(/[\.\/]/)[0];

    $: knownSubtags = (() => {
        if (!cleanRootTag) return [];
        const set = new Set<string>();
        const rootEntity = supertagStore.get(cleanRootTag);
        for (const rule of (rootEntity?.defaults || [])) {
            const rawPat = String(rule?.tagPattern || "").replace(/^#+/, "").trim().toLowerCase();
            if (!rawPat) continue;
            if (rawPat.startsWith(`${cleanRootTag}.`) || rawPat.startsWith(`${cleanRootTag}/`)) {
                set.add(rawPat);
            } else {
                set.add(`${cleanRootTag}.${rawPat}`);
            }
        }
        return Array.from(set).sort();
    })();

    function toggleTargetTag(tag: string) {
        if (!editingRule) return;
        const norm = tag.toLowerCase();
        const cur = new Set((editingRule.targetTags || []).map(t => t.toLowerCase()));
        if (cur.has(norm)) cur.delete(norm);
        else cur.add(norm);
        editingRule = {
            ...editingRule,
            targetTags: cur.size > 0 ? Array.from(cur) : undefined,
            targetMode: cur.size > 0 ? (editingRule.targetMode || "include") : undefined
        };
    }

    function setTargetMode(mode: "include" | "exclude") {
        if (!editingRule) return;
        editingRule = { ...editingRule, targetMode: mode };
    }

    function clearTargetTags() {
        if (!editingRule) return;
        editingRule = { ...editingRule, targetTags: undefined, targetMode: undefined };
    }

    function shortSubtagLabel(full: string): string {
        const parts = full.split(/[\.\/]/);
        return parts.length > 1 ? parts.slice(1).join(".") : full;
    }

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
        editingRule = { ...target, triggers: [...(target.triggers || ["manual"])] };
        const parsedCalls = parseDispatchCallsFromText(target.script || "");
        editingSteps = parsedCalls.map((c, idx) => ({
            uid: `step_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
            commandRef: c.commandRef,
            params: { ...(c.params || {}) }
        }));
        expandedStepUid = editingSteps.length === 1 ? editingSteps[0].uid : null;
        showTriggerSection = false;
        showStepPicker = false;
        stepSearchQuery = "";
        viewMode = "edit";
    }

    function addNewRule() {
        const next = createDefaultRule("");
        rules = [...rules, next];
        openRuleEditor(rules.length - 1);
    }

    function deleteRule(index: number) {
        rules = rules.filter((_, i) => i !== index);
    }

    function enableTrigger(triggerId: SupertagRuleTrigger) {
        if (!editingRule) return;
        const set = new Set<SupertagRuleTrigger>(editingRule.triggers || []);
        if (set.has(triggerId)) return;
        set.add(triggerId);
        editingRule = {
            ...editingRule,
            triggers: Array.from(set),
            showInSlash: triggerId === "manual" ? (editingRule.showInSlash ?? true) : editingRule.showInSlash,
            showInMenu: triggerId === "manual" ? (editingRule.showInMenu ?? true) : editingRule.showInMenu,
            scope: triggerId === "block_created"
                ? (editingRule.scope === "descendants" ? "descendants" : "children")
                : editingRule.scope
        };
    }

    function removeTrigger(triggerId: SupertagRuleTrigger) {
        if (!editingRule) return;
        editingRule = {
            ...editingRule,
            triggers: (editingRule.triggers || []).filter(t => t !== triggerId)
        };
    }

    function commitEditingRule() {
        if (!editingRule || editingIndex < 0) return;
        const script = buildStepsScript(editingSteps);

        // 若未勾选任何触发方式，默认回落为手动（;; 面板 + 标签菜单）
        let finalTriggers: SupertagRuleTrigger[] = (editingRule.triggers || []).filter(Boolean);
        let showInSlash = editingRule.showInSlash;
        let showInMenu = editingRule.showInMenu;
        if (finalTriggers.length === 0) {
            finalTriggers = ["manual"];
            showInSlash = true;
            showInMenu = true;
        } else if (finalTriggers.includes("manual") && !showInSlash && !showInMenu && !editingRule.pinToTag && !editingRule.showInButton) {
            showInSlash = true;
            showInMenu = true;
        }

        const isPinned = finalTriggers.includes("manual") && Boolean(editingRule.pinToTag);
        const cleanTargetTags = Array.isArray(editingRule.targetTags) && editingRule.targetTags.length > 0
            ? editingRule.targetTags
            : undefined;
        const updated: SupertagRule = {
            ...editingRule,
            name: (editingRule.name || "").trim() || undefined,
            triggers: finalTriggers,
            showInSlash,
            showInMenu,
            pinToTag: isPinned,
            tagButtonLabel: isPinned ? (editingRule.tagButtonLabel || "").trim() : "",
            includeDescendantDocs: finalTriggers.includes("block_created") && editingRule.scope === "children"
                ? Boolean(editingRule.includeDescendantDocs)
                : false,
            condition: (editingRule.condition || "").trim(),
            targetTags: cleanTargetTags,
            targetMode: cleanTargetTags && editingRule.targetMode === "exclude" ? "exclude" : undefined,
            script
        };

        // 严格保证每个 Supertag 最多 1 条规则固定到标签胶囊
        rules = rules.map((r, i) => {
            if (i === editingIndex) return updated;
            if (isPinned && r.pinToTag) {
                return { ...r, pinToTag: false };
            }
            return r;
        });
    }

    function backToList() {
        commitEditingRule();
        viewMode = "list";
        editingIndex = -1;
        editingRule = null;
        showStepPicker = false;
    }

    function addStep(cmd: CommandDef) {
        const defaultParams: Record<string, string> = {};
        if (Array.isArray(cmd.params)) {
            for (const p of cmd.params) {
                if (p.default !== undefined && p.default !== null && String(p.default) !== "") {
                    defaultParams[p.key] = String(p.default);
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
            { token: "{{selection}}", label: "选中文本" },
            { token: "{{self.id}}", label: "当前块 ID" },
            { token: "{{self.content}}", label: "当前块文本" },
            { token: "{{doc.id}}", label: "当前文档 ID" }
        );
        if (hasBlockCreatedTrigger) {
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
        <!-- ═══════════════ 视图 1：动作与规则清单 ═══════════════ -->
        <div class="dialog-header">
            <div class="header-title">
                <span>🏷️</span>
                <span class="tag-name">#{supertag}</span>
                <span class="header-sub">动作与触发规则</span>
                {#if rules.length > 0}
                    <span class="count-pill">{rules.length}</span>
                {/if}
            </div>
            <button type="button" class="primary-btn" on:click={addNewRule}>
                + 添加动作
            </button>
        </div>

        <div class="list-body">
            {#if rules.length === 0}
                <div class="empty-state">
                    <div class="empty-icon">✨</div>
                    <div class="empty-title">还没有为 #{supertag} 配置任何动作</div>
                    <div class="empty-desc">先添加想做的步骤，默认即可在 ;; 面板与块菜单中调用；也可随时多选自动触发时机或固定到标签胶囊。</div>
                    <button type="button" class="primary-btn" style="margin-top: 6px;" on:click={addNewRule}>
                        + 添加第一个动作
                    </button>
                </div>
            {:else}
                {#each rules as rule, idx (rule.id)}
                    {@const trig = summarizeRuleTrigger(rule)}
                    {@const doText = summarizeRuleSteps(rule.script)}
                    <div
                        class="rule-card"
                        on:click={() => openRuleEditor(idx)}
                        role="button"
                        tabindex="0"
                        on:keydown={(e) => e.key === "Enter" && openRuleEditor(idx)}
                    >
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
                                <button type="button" class="ghost-btn danger" on:click={() => deleteRule(idx)} title="删除动作">×</button>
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
        <!-- ═══════════════ 视图 2：单条编辑（先配「做什么」，「触发方式」默认折叠） ═══════════════ -->
        <div class="dialog-header">
            <button type="button" class="back-btn" on:click={backToList}>
                ← 返回动作列表
            </button>
            <div class="header-sub">#{supertag}</div>
        </div>

        <div class="editor-body">
            <!-- 区块 ①：做什么（默认直接展示） -->
            <div class="section-card">
                <div class="field-row">
                    <label class="field-label" for="rule-action-name">动作名称</label>
                    <input
                        id="rule-action-name"
                        type="text"
                        class="text-input"
                        placeholder="如：🚀 立项为项目（留空则按触发方式自动命名）"
                        bind:value={editingRule.name}
                    />
                </div>

                {#if knownSubtags.length > 0}
                    <div class="field-row">
                        <span class="field-label">适用标签</span>
                        <div class="token-chips" style="margin-top: 0;">
                            <button
                                type="button"
                                class="mini-chip"
                                class:is-active={!editingRule.targetTags || editingRule.targetTags.length === 0}
                                on:click={clearTargetTags}
                            >
                                全部
                            </button>
                            <button
                                type="button"
                                class="mini-chip"
                                class:is-active={Boolean(editingRule.targetTags?.length) && editingRule.targetMode !== "exclude"}
                                title="仅对勾选的标签生效"
                                on:click={() => setTargetMode("include")}
                            >
                                仅包含
                            </button>
                            <button
                                type="button"
                                class="mini-chip"
                                class:is-exclude={editingRule.targetMode === "exclude"}
                                title="排除勾选的标签，其余（含未来新增子标签）自动继承"
                                on:click={() => setTargetMode("exclude")}
                            >
                                排除
                            </button>
                            <span style="width: 1px; height: 14px; background: var(--indexos-border-light); align-self: center; margin: 0 2px;"></span>
                            <button
                                type="button"
                                class="mini-chip"
                                class:is-active={(editingRule.targetTags || []).includes(cleanRootTag) && editingRule.targetMode !== "exclude"}
                                class:is-exclude={(editingRule.targetTags || []).includes(cleanRootTag) && editingRule.targetMode === "exclude"}
                                title={`主标签 #${cleanRootTag}`}
                                on:click={() => toggleTargetTag(cleanRootTag)}
                            >
                                #{cleanRootTag} (主标签)
                            </button>
                            {#each knownSubtags as st}
                                <button
                                    type="button"
                                    class="mini-chip"
                                    class:is-active={(editingRule.targetTags || []).includes(st) && editingRule.targetMode !== "exclude"}
                                    class:is-exclude={(editingRule.targetTags || []).includes(st) && editingRule.targetMode === "exclude"}
                                    title={`#${st}`}
                                    on:click={() => toggleTargetTag(st)}
                                >
                                    {shortSubtagLabel(st)}
                                </button>
                            {/each}
                        </div>
                    </div>
                {/if}

                <div class="section-label">做什么（按顺序执行）</div>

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
                                                        <span class="param-label">{p.label || p.key}</span>
                                                        {#if p.description}
                                                            <span class="param-desc">{p.description}</span>
                                                        {/if}
                                                    </div>
                                                    {#if (p.type === "enum" || p.type === "select") && Array.isArray(p.values || p.options)}
                                                        <select
                                                            class="select-input"
                                                            value={step.params[p.key] ?? p.default ?? ""}
                                                            on:change={(e) => updateStepParam(step.uid, p.key, e.currentTarget.value)}
                                                        >
                                                            <option value="">-- 默认 --</option>
                                                            {#each (p.values || p.options) as opt}
                                                                <option value={typeof opt === "object" ? opt.value : opt}>{typeof opt === "object" ? opt.label : opt}</option>
                                                            {/each}
                                                        </select>
                                                    {:else if p.key === "data" || p.key === "content" || p.type === "text"}
                                                        <textarea
                                                            class="textarea-input"
                                                            rows="2"
                                                            placeholder={p.default !== undefined ? String(p.default) : `输入 ${p.label || p.key}`}
                                                            value={step.params[p.key] ?? ""}
                                                            on:input={(e) => updateStepParam(step.uid, p.key, e.currentTarget.value)}
                                                        ></textarea>
                                                    {:else}
                                                        <input
                                                            type="text"
                                                            class="text-input"
                                                            placeholder={p.default !== undefined ? String(p.default) : `输入 ${p.label || p.key}`}
                                                            value={step.params[p.key] ?? ""}
                                                            on:input={(e) => updateStepParam(step.uid, p.key, e.currentTarget.value)}
                                                        />
                                                    {/if}

                                                    {#if p.type !== "enum" && p.type !== "select" && upstreamTokens.length > 0 && (p.key === "id" || p.key === "parent" || p.key === "title" || p.key === "data" || p.key === "attrs")}
                                                        <div class="token-chips">
                                                            {#each upstreamTokens as tok}
                                                                <button
                                                                    type="button"
                                                                    class="mini-chip"
                                                                    on:click={() => {
                                                                        const cur = step.params[p.key] || "";
                                                                        const nextVal = (p.key === "id" || p.key === "parent") ? tok.token : (cur ? `${cur}${tok.token}` : tok.token);
                                                                        updateStepParam(step.uid, p.key, nextVal);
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

            <!-- 区块 ②：触发方式（默认折叠；不配置时默认 ;; 面板 + 标签菜单；支持多选触发） -->
            <div class="section-card">
                <button type="button" class="trigger-collapse-header" on:click={() => showTriggerSection = !showTriggerSection}>
                    <span class="trigger-collapse-title">
                        <span>{showTriggerSection ? "▾" : "▸"}</span>
                        <span>触发方式</span>
                    </span>
                    <span class="trigger-collapse-summary">
                        {editingTriggerSummary?.meta || editingTriggerSummary?.title || "手动(;; / 菜单)"}
                    </span>
                </button>

                {#if showTriggerSection}
                    <div class="trigger-body">
                        <div class="sub-hint">点击启用触发方式（可多选），已选中的需点击右侧 × 移除；全不选则默认「;; 面板 + 块菜单」。</div>

                        <div class="trigger-chips">
                            <span class="trigger-chip" class:selected={hasManualTrigger}>
                                <button type="button" class="trigger-chip-main" on:click={() => enableTrigger("manual")}>
                                    🔘 手动触发
                                </button>
                                {#if hasManualTrigger}
                                    <button type="button" class="trigger-chip-close" title="移除手动触发" on:click={() => removeTrigger("manual")}>×</button>
                                {/if}
                            </span>
                            {#each AUTO_TRIGGER_OPTIONS as opt}
                                {@const isSelected = editingRule.triggers.includes(opt.id)}
                                <span class="trigger-chip" class:selected={isSelected}>
                                    <button type="button" class="trigger-chip-main" on:click={() => enableTrigger(opt.id)}>
                                        {opt.icon} {opt.label}
                                    </button>
                                    {#if isSelected}
                                        <button type="button" class="trigger-chip-close" title={`移除「${opt.label}」`} on:click={() => removeTrigger(opt.id)}>×</button>
                                    {/if}
                                </span>
                            {/each}
                        </div>

                        {#if hasManualTrigger}
                            <div class="sub-panel">
                                <div class="sub-panel-title">手动入口</div>
                                <div class="inline-options-row">
                                    <label class="check-item">
                                        <input type="checkbox" bind:checked={editingRule.showInSlash} />
                                        <span>;; 命令面板</span>
                                    </label>
                                    <label class="check-item">
                                        <input type="checkbox" bind:checked={editingRule.showInMenu} />
                                        <span>块/标签菜单</span>
                                    </label>
                                    <label class="check-item">
                                        <input type="checkbox" bind:checked={editingRule.pinToTag} />
                                        <span>📌 绑定到超级标签</span>
                                    </label>
                                    <label class="check-item">
                                        <input type="checkbox" bind:checked={editingRule.showInButton} />
                                        <span>🧱 块下方按钮</span>
                                    </label>
                                </div>

                                {#if editingRule.pinToTag}
                                    <div class="pin-config-row">
                                        <label class="field-label" for="tag-btn-label">标签极短词</label>
                                        <input
                                            id="tag-btn-label"
                                            type="text"
                                            class="text-input"
                                            style="max-width: 160px;"
                                            placeholder={deriveShortTagButtonLabel(editingRule.name)}
                                            bind:value={editingRule.tagButtonLabel}
                                        />
                                        <span class="pin-preview">
                                            预览：#{supertag} │ <span class="pin-preview-btn">{deriveShortTagButtonLabel(editingRule.name, editingRule.tagButtonLabel)}</span> ×
                                        </span>
                                    </div>
                                    {#if otherPinnedRule}
                                        <div class="pin-note">
                                            每个超级标签仅保留 1 个标签快捷按钮，保存后将自动替换「{otherPinnedRule.name || "原动作"}」。
                                        </div>
                                    {/if}
                                {/if}
                            </div>
                        {/if}

                        {#if hasBlockCreatedTrigger}
                            <div class="sub-panel">
                                <div class="sub-panel-title">新内容创建监听范围</div>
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
                                {#if editingRule.scope === "children"}
                                    <label class="check-item">
                                        <input type="checkbox" bind:checked={editingRule.includeDescendantDocs} />
                                        <span>同时继承监听全部子孙后代文档（不推荐常规开启）</span>
                                    </label>
                                    {#if editingRule.includeDescendantDocs}
                                        <div class="pin-note">
                                            ⚠️ 仅建议用于根文档（Root）统一管理整棵文档树：禁止在祖先/后代文档重复挂载同类根标签；3 秒内连续跨 4 层级联触发将自动熔断防死循环。
                                        </div>
                                        <div class="preset-chips" style="margin-top: 2px;">
                                            <span class="field-label" style="align-self: center;">快捷限定层级：</span>
                                            {#each [1, 2, 3, 4] as lvl}
                                                <button
                                                    type="button"
                                                    class="mini-chip"
                                                    class:is-active={editingRule.condition === `relative_depth == ${lvl}`}
                                                    on:click={() => { if (editingRule) editingRule.condition = `relative_depth == ${lvl}`; }}
                                                >
                                                    第 {lvl} 层
                                                </button>
                                            {/each}
                                        </div>
                                    {/if}
                                {/if}
                            </div>
                        {/if}

                        <div class="sub-panel">
                            <div class="sub-panel-title">附加条件（可选）</div>
                            <input
                                type="text"
                                class="text-input"
                                placeholder="如：status == 'Done'（控制自动触发条件或标签按钮显隐）"
                                bind:value={editingRule.condition}
                            />
                            <div class="preset-chips">
                                {#each PRESET_CONDITIONS.slice(0, 4) as preset}
                                    <button
                                        type="button"
                                        class="mini-chip"
                                        on:click={() => { if (editingRule) editingRule.condition = preset.filter; }}
                                    >
                                        {preset.label}
                                    </button>
                                {/each}
                            </div>
                        </div>
                    </div>
                {/if}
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
        background: var(--indexos-bg-base);
        overflow: hidden;
    }

    .dialog-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-shrink: 0;
        padding-bottom: 8px;
        border-bottom: 1px solid var(--indexos-border-divider);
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
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-badge-text);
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
        transition: background-color 0.15s ease;
    }

    .primary-btn:hover {
        background: var(--indexos-accent-hover, #1E40AF);
    }

    .back-btn {
        border: none;
        background: transparent;
        color: var(--indexos-accent-primary);
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        padding: 4px 6px;
        border-radius: 5px;
    }

    .back-btn:hover {
        background: var(--indexos-bg-highlight);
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
        border: 1px dashed var(--indexos-border-light);
        border-radius: 10px;
        background: var(--indexos-bg-surface);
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
        max-width: 390px;
        line-height: 1.5;
    }

    .rule-card {
        border: 1px solid var(--indexos-border-light);
        border-radius: 8px;
        padding: 10px 12px;
        background: var(--indexos-bg-card);
        display: flex;
        flex-direction: column;
        gap: 6px;
        cursor: pointer;
        transition: border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease;
    }

    .rule-card:hover {
        border-color: var(--indexos-accent-primary);
        background: var(--indexos-bg-highlight);
        box-shadow: 0 2px 6px var(--indexos-accent-glow);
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
        color: var(--indexos-text-accent);
        background: var(--indexos-accent-badge-bg);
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
        color: var(--indexos-text-muted);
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
        color: var(--indexos-text-muted);
        font-size: 12px;
        padding: 3px 7px;
        border-radius: 4px;
        cursor: pointer;
    }

    .ghost-btn:hover {
        background: var(--indexos-bg-highlight);
        color: var(--indexos-text-main);
    }

    .ghost-btn.danger:hover,
    .icon-btn.danger:hover {
        color: var(--indexos-status-error, #dc2626);
    }

    .section-card {
        border: 1px solid var(--indexos-border-light);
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
        color: var(--indexos-text-accent);
    }

    .trigger-collapse-header {
        width: 100%;
        border: none;
        background: transparent;
        padding: 0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        cursor: pointer;
        color: var(--indexos-text-main);
    }

    .trigger-collapse-title {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        font-weight: 700;
        color: var(--indexos-text-accent);
    }

    .trigger-collapse-summary {
        font-size: 11px;
        color: var(--indexos-text-accent);
        background: var(--indexos-accent-badge-bg);
        padding: 2px 8px;
        border-radius: 4px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        max-width: 70%;
    }

    .trigger-body {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding-top: 8px;
        border-top: 1px solid var(--indexos-border-divider);
    }

    .sub-hint {
        font-size: 11px;
        color: var(--indexos-text-muted);
    }

    .trigger-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
    }

    .trigger-chip {
        display: inline-flex;
        align-items: center;
        border: 1px solid var(--indexos-border-light);
        background: var(--indexos-bg-surface);
        color: var(--indexos-text-muted);
        border-radius: 6px;
        overflow: hidden;
        transition: all 0.15s ease;
    }

    .trigger-chip:hover {
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-text-main);
    }

    .trigger-chip.selected {
        border-color: var(--indexos-accent-primary);
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-primary);
    }

    .trigger-chip-main {
        border: none;
        background: transparent;
        color: inherit;
        font-size: 12px;
        font-weight: inherit;
        padding: 4px 9px;
        cursor: pointer;
    }

    .trigger-chip.selected .trigger-chip-main {
        font-weight: 600;
        padding-right: 4px;
    }

    .trigger-chip-close {
        border: none;
        background: transparent;
        color: inherit;
        font-size: 13px;
        line-height: 1;
        padding: 4px 7px 4px 2px;
        cursor: pointer;
        opacity: 0.65;
    }

    .trigger-chip-close:hover {
        opacity: 1;
        color: var(--indexos-status-error, #dc2626);
    }

    .sub-panel {
        padding: 10px;
        border-radius: 6px;
        border: 1px solid var(--indexos-border-divider);
        background: var(--indexos-bg-surface);
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .sub-panel-title {
        font-size: 11px;
        font-weight: 700;
        color: var(--indexos-text-accent);
    }

    .pin-config-row {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
    }

    .pin-preview {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 11px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        padding: 2px 7px;
        border-radius: 4px;
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-badge-text);
        border: 1px solid var(--indexos-border-light);
    }

    .pin-preview-btn {
        display: inline-flex;
        align-items: center;
        padding: 0 6px;
        height: 15px;
        border-radius: 3px;
        border: 1px solid var(--indexos-index-blue, #A1C4E6);
        background: linear-gradient(
            125deg,
            color-mix(in srgb, var(--indexos-ice-base, #DCEEFA) 80%, #FFFFFF 20%) 0%,
            color-mix(in srgb, var(--indexos-index-blue, #A1C4E6) 70%, #FFFFFF 30%) 50%,
            color-mix(in srgb, var(--indexos-index-blue, #A1C4E6) 85%, var(--indexos-accent-primary, #007ACC) 15%) 100%
        );
        color: var(--indexos-text-main);
        font-size: 10px;
        font-weight: 600;
        box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.85), 0 1px 2px rgba(0, 122, 204, 0.12);
    }

    .pin-note {
        font-size: 11px;
        color: var(--indexos-detached-gold, #b45309);
    }

    .field-row {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .field-label {
        font-size: 12px;
        font-weight: 600;
        color: var(--indexos-text-accent);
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
        padding: 6px 10px;
        border-radius: 6px;
        border: 1px solid var(--indexos-index-blue, #A1C4E6);
        background: var(--indexos-bg-container);
        color: var(--indexos-text-main);
        font-family: inherit;
        box-shadow: inset 0 1px 2px rgba(15, 36, 59, 0.04);
        transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }

    .text-input:focus,
    .select-input:focus,
    .textarea-input:focus {
        outline: none;
        border-color: var(--indexos-accent-primary);
        box-shadow: 0 0 0 2px var(--indexos-accent-glow);
    }

    .text-input::placeholder,
    .textarea-input::placeholder {
        color: var(--indexos-text-muted);
        opacity: 0.75;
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

    .preset-chips,
    .token-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        margin-top: 4px;
    }

    .mini-chip {
        border: 1px solid var(--indexos-border-light);
        background: var(--indexos-bg-container);
        color: var(--indexos-text-accent);
        font-size: 11px;
        padding: 2px 7px;
        border-radius: 4px;
        cursor: pointer;
    }

    .mini-chip:hover {
        border-color: var(--indexos-accent-primary);
        background: var(--indexos-bg-highlight);
        color: var(--indexos-accent-primary);
    }

    .mini-chip.is-active {
        background: var(--indexos-accent-primary);
        border-color: var(--indexos-accent-primary);
        color: var(--indexos-btn-primary-text);
        font-weight: 600;
    }

    .mini-chip.is-exclude {
        background: var(--indexos-status-warning);
        border-color: var(--indexos-status-warning);
        color: var(--indexos-btn-primary-text);
        font-weight: 600;
    }

    .steps-empty {
        font-size: 12px;
        color: var(--indexos-text-muted);
        padding: 12px;
        text-align: center;
        border: 1px dashed var(--indexos-border-light);
        border-radius: 6px;
        background: var(--indexos-bg-surface);
    }

    .steps-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }

    .step-card {
        border: 1px solid var(--indexos-border-light);
        border-radius: 6px;
        background: var(--indexos-bg-surface);
        overflow: hidden;
    }

    .step-card.expanded {
        border-color: var(--indexos-accent-primary);
        box-shadow: 0 2px 6px var(--indexos-accent-glow);
    }

    .step-header {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 10px;
        cursor: pointer;
    }

    .step-header:hover {
        background: var(--indexos-bg-highlight);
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
        background: var(--indexos-bg-highlight);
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
        background: var(--indexos-bg-surface);
        color: var(--indexos-accent-primary);
        font-size: 12px;
        font-weight: 600;
        padding: 5px 12px;
        border-radius: 6px;
        cursor: pointer;
    }

    .add-step-btn:hover {
        background: var(--indexos-bg-highlight);
    }

    .step-picker {
        border: 1px solid var(--indexos-border-light);
        border-radius: 6px;
        padding: 8px;
        background: var(--indexos-bg-surface);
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
        background: var(--indexos-bg-highlight);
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
