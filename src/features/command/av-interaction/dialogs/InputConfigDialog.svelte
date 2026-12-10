<script lang="ts">
    import { onMount } from "svelte";
    import { openIndexDropdown } from "../../../../ui/components/index-dropdown";
    import { getCommandDbTokens, getCommandDbPlaceholder } from "../command-db-auto-context";
    import {
        isDisplayWidgetParamVisible,
        getDisplayWidgetParamPlaceholder,
        loadDisplayWidgetSchemaCatalog,
        detectDefaultScopeTag,
        getFieldPickerOptions,
        type DisplayWidgetSchemaCatalog
    } from "./display-widget-form-helper";

    export let dialog: any;
    export let commandName: string;
    export let commandId: string;
    export let paramsSchema: any[]; // list of ParamSchema
    export let currentInputParams: Record<string, any> = {};
    export let onSave: (updatedInput: Record<string, any>) => Promise<void>;

    let values: Record<string, any> = {};
    let showHidden = false;
    let widgetCatalog: DisplayWidgetSchemaCatalog | null = null;
    let selectedScopeTag = "";

    $: hasHiddenParams = paramsSchema.some(p => p.hidden);
    $: visibleParams = (showHidden ? paramsSchema : paramsSchema.filter(p => !p.hidden))
        .filter(p => isDisplayWidgetParamVisible(commandId, p.key, values));

    onMount(async () => {
        paramsSchema.forEach(param => {
            if (currentInputParams && currentInputParams[param.key] !== undefined) {
                if (param.type === "boolean") {
                    values[param.key] = currentInputParams[param.key] === true || currentInputParams[param.key] === 1 || currentInputParams[param.key] === "1" || String(currentInputParams[param.key]).toLowerCase() === "true";
                } else {
                    values[param.key] = currentInputParams[param.key];
                }
            } else {
                if (param.type === "boolean") {
                    values[param.key] = param.default === true || param.default === 1 || String(param.default).toLowerCase() === "true";
                } else {
                    values[param.key] = param.default !== undefined ? String(param.default) : "";
                }
            }
        });
        if (commandId === "index.enableDisplayWidget") {
            widgetCatalog = await loadDisplayWidgetSchemaCatalog();
            selectedScopeTag = detectDefaultScopeTag(widgetCatalog, values);
        }
    });

    function normalizeSelectOptions(param: any): Array<{ value: string; label: string }> {
        const raw = param?.options || param?.values || [];
        return raw.map((item: any) =>
            item && typeof item === "object"
                ? { value: String(item.value ?? item.label ?? ""), label: String(item.label ?? item.value ?? "") }
                : { value: String(item), label: String(item) }
        );
    }

    function getSelectDisplayLabel(param: any, val: unknown): string {
        const strVal = String(val ?? "");
        const matched = normalizeSelectOptions(param).find(o => o.value === strVal);
        return matched ? matched.label : strVal;
    }

    async function handleSave() {
        const inputResult: Record<string, any> = {};
        paramsSchema.forEach(param => {
            if (!isDisplayWidgetParamVisible(commandId, param.key, values)) return;
            if (values[param.key] !== undefined && values[param.key] !== "") {
                inputResult[param.key] = values[param.key];
            }
        });
        await onSave(inputResult);
        dialog.destroy();
    }
</script>

<div class="fn__flex-column" style="height: 100%; box-sizing: border-box; padding: 16px; gap: 12px;">
    <!-- 头部标题 -->
    <div style="font-size: 13px; font-weight: 600; color: var(--indexos-text-main); display: flex; align-items: center; justify-content: space-between; flex-shrink: 0;">
        <div style="display: flex; align-items: center; gap: 6px;">
            <span>⚙️</span>
            <span>配置命令入参 <span style="color: var(--indexos-accent-primary);">({commandName})</span></span>
        </div>
        <span style="font-family: monospace; font-size: 11px; opacity: 0.6;">{commandId}</span>
    </div>

    <!-- 表单列表区域 -->
    <div style="flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 14px; padding-right: 4px;">
        {#if paramsSchema.length === 0}
            <div style="text-align: center; color: var(--b3-theme-on-surface-light); padding: 40px 0;">
                此命令没有需要配置的输入参数。
            </div>
        {:else}
            {#each visibleParams as param}
                <div style="display: flex; flex-direction: column; gap: 6px; flex-shrink: 0;">
                    <div style="display: flex; align-items: center; justify-content: space-between;">
                        <span style="font-weight: bold; font-size: 13px; color: var(--b3-theme-on-surface);">
                            {param.label || param.key}
                            {#if param.required}
                                <span style="color: var(--b3-theme-error); margin-left: 2px;">*</span>
                            {/if}
                        </span>
                        <span style="font-family: monospace; font-size: 11px; color: var(--b3-theme-on-surface-light);">
                            {param.key} ({param.type})
                        </span>
                    </div>

                    {#if param.type === "enum" || param.type === "select"}
                        {@const selectOpts = normalizeSelectOptions(param)}
                        <div class="b3-form__icon fn__block">
                            <button
                                class="b3-select fn__block fn__flex"
                                style="align-items: center; justify-content: space-between; width: 100%; height: 28px; padding: 4px 8px; border: 1px solid var(--indexos-border-light); background: var(--indexos-bg-container); border-radius: 3px; cursor: pointer; transition: all 0.15s ease;"
                                on:click={(e) => openIndexDropdown({
                                    event: e,
                                    options: selectOpts,
                                    selectedValue: String(values[param.key] ?? ""),
                                    onSelect: (val) => {
                                        values[param.key] = val;
                                    }
                                })}
                            >
                                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                                    {getSelectDisplayLabel(param, values[param.key])}
                                </span>
                                <svg class="dropdown-arrow" style="width: 10px; height: 10px; opacity: 0.5; flex-shrink: 0; margin-left: 4px;"><use xlink:href="#iconDown"></use></svg>
                            </button>
                        </div>
                    {:else if param.type === "attributes" || param.type === "textarea"}
                        <textarea 
                            class="b3-text-field fn__block" 
                            style="box-sizing: border-box; width: 100%; max-width: 100%; font-family: monospace; font-size: 12px; resize: vertical;"
                            rows="3"
                            placeholder={getCommandDbPlaceholder(param.key, param.type, param.default, param.description) || "status: pending\npriority: high"}
                            bind:value={values[param.key]} 
                        ></textarea>
                        <!-- ⚡ Command-DB 专属快捷 Token 胶囊栏 -->
                        {@const tokens = getCommandDbTokens(param.key, param.type)}
                        {#if tokens.length > 0}
                            <div style="display: flex; gap: 4px; flex-wrap: wrap; margin-top: 2px;">
                                {#each tokens as tok}
                                    <button
                                        type="button"
                                        class="indexos-btn-bordered"
                                        style="font-size: 10px; padding: 1px 6px; border-radius: 3px; cursor: pointer; color: var(--indexos-accent-primary); border-color: var(--indexos-border-light);"
                                        title={tok.description}
                                        on:click={() => {
                                            const cur = values[param.key] || "";
                                            values[param.key] = cur ? `${cur}\n${tok.token}` : tok.token;
                                        }}
                                    >{tok.label}</button>
                                {/each}
                            </div>
                        {/if}
                    {:else}
                        <div style="display: flex; gap: 6px; align-items: center;">
                            <input 
                                type="text" 
                                class="b3-input fn__block" 
                                style="box-sizing: border-box; flex: 1; min-width: 0;"
                                placeholder={getDisplayWidgetParamPlaceholder(commandId, param.key, values, getCommandDbPlaceholder(param.key, param.type, param.default, param.description))}
                                bind:value={values[param.key]} 
                            />
                            {#if commandId === "index.enableDisplayWidget" && widgetCatalog && (param.key === "targetTag" || param.key === "attr")}
                                {#if param.key === "attr" && values.widgetType !== "progress_checklist" && widgetCatalog.tagOptions.length > 0}
                                    <button
                                        type="button"
                                        style="flex-shrink: 0; height: 28px; padding: 0 8px; font-size: 11px; border-radius: 4px; cursor: pointer; border: 1px solid var(--indexos-border-light); background: var(--indexos-bg-container); color: var(--indexos-text-main);"
                                        title="切换要选取字段的所属 Supertag"
                                        on:click={(e) => openIndexDropdown({
                                            event: e,
                                            options: widgetCatalog?.tagOptions || [],
                                            selectedValue: selectedScopeTag,
                                            minWidth: 160,
                                            onSelect: (val) => {
                                                selectedScopeTag = val;
                                            }
                                        })}
                                    >
                                        {selectedScopeTag ? `#${selectedScopeTag} ▾` : "所属标签 ▾"}
                                    </button>
                                {/if}
                                {@const pickerOpts = param.key === "targetTag" ? widgetCatalog.tagOptions : getFieldPickerOptions(widgetCatalog, values, selectedScopeTag)}
                                {#if pickerOpts.length > 0}
                                    <button
                                        type="button"
                                        style="flex-shrink: 0; height: 28px; padding: 0 8px; font-size: 11px; border-radius: 4px; cursor: pointer; border: 1px solid var(--indexos-border-light); background: var(--indexos-accent-badge-bg); color: var(--indexos-accent-badge-text); font-weight: 600;"
                                        on:click={(e) => openIndexDropdown({
                                            event: e,
                                            options: pickerOpts,
                                            selectedValue: String(values[param.key] ?? ""),
                                            minWidth: param.key === "targetTag" ? 180 : 240,
                                            onSelect: (val) => {
                                                if (param.key === "attr" && values.widgetType === "quick_attrs") {
                                                    const list = String(values.attr || "").split(/[,，]/).map(s => s.trim()).filter(Boolean);
                                                    if (!list.includes(val)) list.push(val);
                                                    values.attr = list.join(", ");
                                                } else {
                                                    values[param.key] = val;
                                                }
                                            }
                                        })}
                                    >
                                        {param.key === "targetTag" ? "选标签 ▾" : "选字段 ▾"}
                                    </button>
                                {/if}
                            {/if}
                        </div>
                        <!-- ⚡ Command-DB 专属快捷 Token 胶囊栏 -->
                        {@const tokens = getCommandDbTokens(param.key, param.type)}
                        {#if tokens.length > 0}
                            <div style="display: flex; gap: 4px; flex-wrap: wrap; margin-top: 2px;">
                                {#each tokens as tok}
                                    <button
                                        type="button"
                                        class="indexos-btn-bordered"
                                        style="font-size: 10px; padding: 1px 6px; border-radius: 3px; cursor: pointer; color: var(--indexos-accent-primary); border-color: var(--indexos-border-light);"
                                        title={tok.description}
                                        on:click={() => {
                                            const cur = values[param.key] || "";
                                            values[param.key] = cur ? `${cur} ${tok.token}` : tok.token;
                                        }}
                                    >{tok.label}</button>
                                {/each}
                            </div>
                        {/if}
                    {/if}

                    {#if param.description}
                        <div style="font-size: 12px; color: var(--b3-theme-on-surface-light); line-height: 1.4; padding-left: 2px;">
                            💡 {param.description}
                        </div>
                    {/if}
                </div>
            {/each}

            {#if hasHiddenParams}
                <div style="display: flex; justify-content: center; margin-top: 4px; margin-bottom: 4px;">
                    <button 
                        class="b3-button b3-button--text" 
                        on:click={() => showHidden = !showHidden}
                        style="font-size: 12px; display: flex; align-items: center; gap: 4px; padding: 4px 8px;"
                    >
                        <svg class="b3-list-item__graphic" style="height: 12px; width: 12px; margin: 0; color: var(--b3-theme-primary);"><use xlink:href={showHidden ? "#iconUp" : "#iconDown"}></use></svg>
                        <span>{showHidden ? "隐藏高级参数" : "显示高级参数"}</span>
                    </button>
                </div>
            {/if}
        {/if}
    </div>

    <!-- 底部按钮 -->
    <div style="display: flex; justify-content: flex-end; gap: 8px; flex-shrink: 0; padding-top: 8px; border-top: 1px solid var(--indexos-border-divider);">
        <button class="b3-button b3-button--cancel" on:click={() => dialog.destroy()}>取消</button>
        <button class="b3-button b3-button--text" on:click={handleSave}>保存配置</button>
    </div>
</div>
