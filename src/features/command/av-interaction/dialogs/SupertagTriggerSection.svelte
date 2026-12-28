<script lang="ts">
    import {
        AUTO_TRIGGER_OPTIONS,
        CREATED_SCOPE_OPTIONS,
        FILTER_OPTIONS,
        deriveShortTagButtonLabel,
        type SupertagRule,
        type SupertagRuleTrigger
    } from "../../utils/supertag-rules";
    import { PRESET_CONDITIONS } from "../../../unified-attributes/core/condition-evaluator";

    export let supertag = "";
    export let editingRule: SupertagRule;
    export let showTriggerSection = false;
    export let triggerSummaryText = "手动(;; / 菜单)";
    export let otherPinnedRule: SupertagRule | null = null;
    export let onEnableTrigger: (t: SupertagRuleTrigger) => void;
    export let onRemoveTrigger: (t: SupertagRuleTrigger) => void;

    $: hasManualTrigger = editingRule.triggers.includes("manual");
    $: hasBlockCreatedTrigger = editingRule.triggers.includes("block_created");
</script>

<div class="index-section-card">
    <button type="button" class="trigger-collapse-header" on:click={() => { showTriggerSection = !showTriggerSection; }}>
        <span class="trigger-collapse-title">
            <span>{showTriggerSection ? "▾" : "▸"}</span>
            <span>触发方式</span>
        </span>
        <span class="trigger-collapse-summary">{triggerSummaryText}</span>
    </button>

    {#if showTriggerSection}
        <div class="trigger-body">
            <div class="sub-hint">点击启用触发方式（可多选），已选中的需点击右侧 × 移除；全不选则默认「;; 面板 + 块菜单」。</div>

            <div class="trigger-chips">
                <span class="trigger-chip" class:selected={hasManualTrigger}>
                    <button type="button" class="trigger-chip-main" on:click={() => onEnableTrigger("manual")}>🔘 手动触发</button>
                    {#if hasManualTrigger}
                        <button type="button" class="trigger-chip-close" title="移除手动触发" on:click={() => onRemoveTrigger("manual")}>×</button>
                    {/if}
                </span>
                {#each AUTO_TRIGGER_OPTIONS as opt}
                    {@const isSelected = editingRule.triggers.includes(opt.id)}
                    <span class="trigger-chip" class:selected={isSelected}>
                        <button type="button" class="trigger-chip-main" on:click={() => onEnableTrigger(opt.id)}>{opt.icon} {opt.label}</button>
                        {#if isSelected}
                            <button type="button" class="trigger-chip-close" title={`移除「${opt.label}」`} on:click={() => onRemoveTrigger(opt.id)}>×</button>
                        {/if}
                    </span>
                {/each}
            </div>

            {#if hasManualTrigger}
                <div class="sub-panel">
                    <div class="sub-panel-title">手动入口</div>
                    <div class="inline-options-row">
                        <label class="check-item"><input type="checkbox" bind:checked={editingRule.showInSlash} /><span>;; 命令面板</span></label>
                        <label class="check-item"><input type="checkbox" bind:checked={editingRule.showInMenu} /><span>块/标签菜单</span></label>
                        <label class="check-item"><input type="checkbox" bind:checked={editingRule.pinToTag} /><span>📌 绑定到超级标签</span></label>
                        <label class="check-item"><input type="checkbox" bind:checked={editingRule.showInButton} /><span>🧱 块下方按钮</span></label>
                    </div>

                    {#if editingRule.pinToTag}
                        <div class="pin-config-row">
                            <label class="index-field-label" for="tag-btn-label">标签极短词</label>
                            <input
                                id="tag-btn-label"
                                type="text"
                                class="index-input"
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
                            <label class="index-field-label" for="auto-scope-select">监听范围</label>
                            <select id="auto-scope-select" class="index-input" bind:value={editingRule.scope}>
                                {#each CREATED_SCOPE_OPTIONS as s}<option value={s.id}>{s.label}</option>{/each}
                            </select>
                        </div>
                        <div class="field-row">
                            <label class="index-field-label" for="auto-filter-select">内容类型</label>
                            <select id="auto-filter-select" class="index-input" bind:value={editingRule.filter}>
                                {#each FILTER_OPTIONS as f}<option value={f.id}>{f.icon} {f.label}</option>{/each}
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
                            <div class="preset-chips">
                                <span class="index-field-label" style="align-self: center;">快捷限定层级：</span>
                                {#each [1, 2, 3, 4] as lvl}
                                    <button
                                        type="button"
                                        class="index-chip"
                                        class:is-active={editingRule.condition === `relative_depth == ${lvl}`}
                                        on:click={() => { editingRule.condition = `relative_depth == ${lvl}`; }}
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
                    class="index-input"
                    placeholder="如：status == 'Done'（控制自动触发条件或标签按钮显隐）"
                    bind:value={editingRule.condition}
                />
                <div class="preset-chips">
                    {#each PRESET_CONDITIONS.slice(0, 4) as preset}
                        <button type="button" class="index-chip" on:click={() => { editingRule.condition = preset.filter; }}>
                            {preset.label}
                        </button>
                    {/each}
                </div>
            </div>
        </div>
    {/if}
</div>

<style>
    .trigger-collapse-header { width: 100%; border: none; background: transparent; padding: 0; display: flex; align-items: center; justify-content: space-between; gap: 10px; cursor: pointer; color: var(--index-text-main); }
    .trigger-collapse-title { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 700; color: var(--index-text-accent); }
    .trigger-collapse-summary { font-size: 11px; color: var(--index-text-accent); background: var(--index-accent-badge-bg); padding: 2px 8px; border-radius: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 70%; }
    .trigger-body { display: flex; flex-direction: column; gap: 10px; padding-top: 8px; border-top: 1px solid var(--index-border-divider); }
    .sub-hint { font-size: 11px; color: var(--index-text-muted); }
    .trigger-chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .trigger-chip { display: inline-flex; align-items: center; border: 1px solid var(--index-border-light); background: var(--index-bg-surface); color: var(--index-text-muted); border-radius: 6px; overflow: hidden; transition: all 0.15s ease; }
    .trigger-chip:hover { border-color: var(--index-accent-primary); color: var(--index-text-main); }
    .trigger-chip.selected { border-color: var(--index-accent-primary); background: var(--index-accent-badge-bg); color: var(--index-accent-primary); }
    .trigger-chip-main { border: none; background: transparent; color: inherit; font-size: 12px; font-weight: inherit; padding: 4px 9px; cursor: pointer; }
    .trigger-chip.selected .trigger-chip-main { font-weight: 600; padding-right: 4px; }
    .trigger-chip-close { border: none; background: transparent; color: inherit; font-size: 13px; line-height: 1; padding: 4px 7px 4px 2px; cursor: pointer; opacity: 0.65; }
    .trigger-chip-close:hover { opacity: 1; color: var(--index-status-error, #dc2626); }
    .sub-panel { padding: 10px; border-radius: 6px; border: 1px solid var(--index-border-divider); background: var(--index-bg-surface); display: flex; flex-direction: column; gap: 8px; }
    .sub-panel-title { font-size: 11px; font-weight: 700; color: var(--index-text-accent); }
    .inline-options-row { display: flex; align-items: center; flex-wrap: wrap; gap: 14px; font-size: 12px; }
    .check-item { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; font-size: 12px; }
    .pin-config-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
    .pin-preview { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; padding: 2px 7px; border-radius: 4px; background: var(--index-accent-badge-bg); color: var(--index-accent-badge-text); border: 1px solid var(--index-border-light); }
    .pin-preview-btn {
        display: inline-flex; align-items: center; padding: 0 6px; height: 15px; border-radius: 3px;
        border: 1px solid var(--index-blue, #A1C4E6);
        background: linear-gradient(125deg, color-mix(in srgb, var(--index-ice-base, #DCEEFA) 80%, #fff 20%) 0%, color-mix(in srgb, var(--index-blue, #A1C4E6) 70%, #fff 30%) 50%, color-mix(in srgb, var(--index-blue, #A1C4E6) 85%, var(--index-accent-primary, #007ACC) 15%) 100%);
        color: var(--index-text-main); font-size: 10px; font-weight: 600;
    }
    .pin-note { font-size: 11px; color: var(--index-detached-gold, #b45309); }
    .two-col-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .field-row { display: flex; align-items: center; gap: 8px; }
    .preset-chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px; }
</style>
