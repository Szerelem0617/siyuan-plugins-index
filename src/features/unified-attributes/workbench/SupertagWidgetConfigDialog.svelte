<script lang="ts">
    import { onMount } from "svelte";
    import { showMessage } from "siyuan";
    import { openIndexDropdown } from "../../../ui/components/index-dropdown";
    import { getSupertagSchema, type SupertagFieldSchema } from "../core/supertag-schema";
    import {
        getSupertagWidgetSync,
        saveSupertagWidget,
        type SupertagWidgetSpec
    } from "../../command/indexos/command-sqlite";

    export let dialog: any;
    export let tagName: string;
    export let onSaved: (() => Promise<void> | void) | undefined = undefined;

    type WidgetModeOption = "none" | "attr_pill" | "checkbox" | "progress_checklist";

    let mode: WidgetModeOption = "none";
    let attr = "";
    let doneValue = "completed";
    let undoneValue = "pending";
    let schemaFields: SupertagFieldSchema[] = [];
    let saving = false;

    const MODE_OPTIONS: Array<{ value: WidgetModeOption; label: string }> = [
        { value: "none", label: "不启用展示组件" },
        { value: "attr_pill", label: "属性胶囊（按字段类型自动渲染）" },
        { value: "checkbox", label: "状态复选框" },
        { value: "progress_checklist", label: "进度条 + 关联清单" }
    ];

    $: currentModeLabel = MODE_OPTIONS.find(o => o.value === mode)?.label || "";
    $: fieldDropdownOptions = schemaFields.map(f => ({
        value: f.slug,
        label: `${f.label || f.slug} (${f.type})`
    }));

    function handleSelectMode(val: string) {
        mode = (val === "attr_pill" || val === "checkbox" || val === "progress_checklist")
            ? val
            : "none";
    }

    onMount(async () => {
        const existing = getSupertagWidgetSync(tagName);
        if (existing) {
            mode = existing.type;
            attr = existing.attr;
            doneValue = existing.doneValue ?? "completed";
            undoneValue = existing.undoneValue ?? "pending";
        }
        schemaFields = await getSupertagSchema(tagName);
    });

    async function handleSave() {
        const cleanAttr = attr.trim();
        if (mode !== "none" && !cleanAttr) {
            showMessage("请先选择或填写绑定的属性名", 2500, "error");
            return;
        }
        saving = true;
        try {
            const spec: SupertagWidgetSpec | null = mode === "none"
                ? null
                : {
                    type: mode,
                    attr: cleanAttr,
                    ...(mode === "checkbox" || mode === "progress_checklist"
                        ? { doneValue: doneValue.trim() || "completed", undoneValue: undoneValue.trim() }
                        : {})
                };
            await saveSupertagWidget(tagName, spec);
            if (typeof window !== "undefined") {
                window.dispatchEvent(new CustomEvent("index-widget-refresh", { detail: { tagName } }));
            }
            await onSaved?.();
            dialog.destroy();
        } finally {
            saving = false;
        }
    }
</script>

<div class="fn__flex-column" style="height: 100%; box-sizing: border-box; padding: 16px; gap: 12px;">
    <div style="font-size: 13.5px; font-weight: 700; color: var(--indexos-text-main); display: flex; align-items: center; justify-content: space-between;">
        <span>🧩 配置 <span style="color: var(--indexos-accent-primary);">#{tagName}</span> 的展示组件</span>
        <span style="font-size: 11px; color: var(--indexos-text-muted); font-weight: 400;">[ #{tagName} &lt;组件&gt; × ]</span>
    </div>

    <div style="flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 12px;">
        <div style="display: flex; flex-direction: column; gap: 5px;">
            <span style="font-size: 12px; font-weight: 600; color: var(--indexos-text-main);">组件形态</span>
            <button
                type="button"
                class="b3-select fn__block fn__flex"
                style="align-items: center; justify-content: space-between; width: 100%; height: 30px; padding: 4px 8px; border: 1px solid var(--indexos-border-light); background: var(--indexos-bg-container); border-radius: 4px; cursor: pointer;"
                on:click={(e) => openIndexDropdown({
                    event: e,
                    options: MODE_OPTIONS,
                    selectedValue: mode,
                    minWidth: 260,
                    onSelect: handleSelectMode
                })}
            >
                <span>{currentModeLabel}</span>
                <svg style="width: 10px; height: 10px; opacity: 0.5;"><use xlink:href="#iconDown"></use></svg>
            </button>
        </div>

        {#if mode !== "none"}
            <div style="display: flex; flex-direction: column; gap: 5px;">
                <span style="font-size: 12px; font-weight: 600; color: var(--indexos-text-main);">
                    {mode === "progress_checklist" ? "关联条目的状态属性" : "绑定的当前标签属性"}
                </span>
                <div style="display: flex; gap: 6px; align-items: center;">
                    <input
                        type="text"
                        class="b3-input fn__block"
                        style="flex: 1; min-width: 0;"
                        placeholder={mode === "progress_checklist" ? "如 task.status 或 status" : "选择或输入字段名（如 rating、status）"}
                        bind:value={attr}
                    />
                    {#if mode !== "progress_checklist" && fieldDropdownOptions.length > 0}
                        <button
                            type="button"
                            style="flex-shrink: 0; height: 28px; padding: 0 8px; font-size: 11px; border-radius: 4px; cursor: pointer; border: 1px solid var(--indexos-border-light); background: var(--indexos-accent-badge-bg); color: var(--indexos-accent-badge-text); font-weight: 600;"
                            on:click={(e) => openIndexDropdown({
                                event: e,
                                options: fieldDropdownOptions,
                                selectedValue: attr,
                                minWidth: 220,
                                onSelect: (val) => {
                                    attr = val;
                                }
                            })}
                        >
                            选字段 ▾
                        </button>
                    {/if}
                </div>
                <div style="font-size: 11px; color: var(--indexos-text-muted); line-height: 1.4;">
                    {#if mode === "progress_checklist"}
                        统计通过属性关联指向当前节点的条目（如 <code>task.status</code>）。点击进度条或标签打开属性面板时，下方将展示任务清单。
                    {:else if mode === "attr_pill"}
                        根据 #{tagName} 字段类型自动渲染：单选/多选胶囊、日期倒计时、数值或 1~5 打星。
                    {:else}
                        在 #{tagName} 胶囊内嵌复选框，点击即可在完成值与未完成值之间切换。
                    {/if}
                </div>
            </div>

            {#if mode === "checkbox" || mode === "progress_checklist"}
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
                    <div style="display: flex; flex-direction: column; gap: 4px;">
                        <span style="font-size: 12px; font-weight: 600; color: var(--indexos-text-main);">勾选 / 完成值</span>
                        <input type="text" class="b3-input fn__block" placeholder="completed" bind:value={doneValue} />
                    </div>
                    <div style="display: flex; flex-direction: column; gap: 4px;">
                        <span style="font-size: 12px; font-weight: 600; color: var(--indexos-text-main);">取消勾选写入值</span>
                        <input type="text" class="b3-input fn__block" placeholder="pending（留空则清空）" bind:value={undoneValue} />
                    </div>
                </div>
            {/if}
        {/if}
    </div>

    <div style="display: flex; justify-content: flex-end; gap: 8px; padding-top: 8px; border-top: 1px solid var(--indexos-border-divider);">
        <button type="button" class="b3-button b3-button--cancel" on:click={() => dialog.destroy()}>取消</button>
        <button type="button" class="b3-button b3-button--text" disabled={saving} on:click={handleSave}>
            {saving ? "保存中..." : "保存组件"}
        </button>
    </div>
</div>
