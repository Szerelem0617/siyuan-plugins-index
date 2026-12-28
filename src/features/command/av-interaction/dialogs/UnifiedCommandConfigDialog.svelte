<script lang="ts">
    import { onMount } from "svelte";
    import CommandParamInputs from "../../components/CommandParamInputs.svelte";

    export let dialog: any;
    export let commandName: string;
    export let commandId: string;
    export let initialTab: "input" | "output" = "input";
    export let paramsSchema: any[] = [];
    export let outputsSchema: any[] = [];
    export let currentInputParams: Record<string, any> = {};
    export let currentOutputMapping: Record<string, string> = {};
    export let inputOnly: boolean = false;
    export let onSave: (updatedInput: Record<string, any>, updatedOutput: Record<string, string>) => Promise<void>;

    let activeTab: "input" | "output" = initialTab;
    let inputValues: Record<string, any> = {};
    let outputAliasMap: Record<string, string> = {};
    let showHidden = false;
    let saving = false;

    $: hasHiddenParams = paramsSchema.some(p => p.hidden);
    $: visibleParams = showHidden ? paramsSchema : paramsSchema.filter(p => !p.hidden);

    onMount(() => {
        // 1. 初始化 Input 数据
        paramsSchema.forEach(param => {
            if (currentInputParams && currentInputParams[param.key] !== undefined) {
                if (param.type === "boolean") {
                    inputValues[param.key] = currentInputParams[param.key] === true || currentInputParams[param.key] === 1 || currentInputParams[param.key] === "1" || String(currentInputParams[param.key]).toLowerCase() === "true";
                } else {
                    inputValues[param.key] = currentInputParams[param.key];
                }
            } else {
                if (param.type === "boolean") {
                    inputValues[param.key] = param.default === true || param.default === 1 || String(param.default).toLowerCase() === "true";
                } else {
                    inputValues[param.key] = param.default !== undefined ? String(param.default) : "";
                }
            }
        });

        // 2. 初始化 Output 数据
        outputsSchema.forEach(out => {
            let val = currentOutputMapping[out.key] || String(out.default || out.key || "");
            if (val && !val.includes("{{")) {
                const clean = val.startsWith("var.") ? val : `var.${val}`;
                val = `{{${clean}}}`;
            }
            outputAliasMap[out.key] = val;
        });
    });

    async function handleSave() {
        saving = true;
        try {
            // 组装 Input
            const inputResult: Record<string, any> = {};
            paramsSchema.forEach(param => {
                if (inputValues[param.key] !== undefined && inputValues[param.key] !== "") {
                    inputResult[param.key] = inputValues[param.key];
                }
            });

            // 组装 Output
            const outputResult: Record<string, string> = {};
            outputsSchema.forEach(out => {
                const rawVal = (outputAliasMap[out.key] || "").trim();
                if (rawVal) {
                    outputResult[out.key] = rawVal;
                }
            });

            await onSave(inputResult, outputResult);
            dialog.destroy();
        } finally {
            saving = false;
        }
    }
</script>

<div class="index-console-dialog index-unified-config">
    <!-- 头部信息 -->
    <div class="index-console-header">
        <div class="index-console-title">
            <span>⚙️</span>
            <span>配置命令：<span style="color: var(--index-accent-primary);">{commandName}</span></span>
        </div>
        <span style="font-family: monospace; font-size: 11px; color: var(--index-text-muted);">{commandId}</span>
    </div>

    {#if !inputOnly}
        <!-- 顶部 Tab 导航 (规范级 Segmented TabBar) -->
        <div class="index-tabbar">
            <button
                type="button"
                class="index-tab-item"
                class:active={activeTab === 'input'}
                on:click={() => activeTab = "input"}
            >
                <span>📥 输入参数 (Input)</span>
                {#if paramsSchema.length > 0}
                    <span class="index-tab-badge">{paramsSchema.length}</span>
                {/if}
            </button>
            <button
                type="button"
                class="index-tab-item"
                class:active={activeTab === 'output'}
                on:click={() => activeTab = "output"}
            >
                <span>📤 输出变量 (Output)</span>
                {#if outputsSchema.length > 0}
                    <span class="index-tab-badge">{outputsSchema.length}</span>
                {/if}
            </button>
        </div>
    {/if}

    <!-- 内容区域 -->
    <div class="index-console-body">
        {#if activeTab === "input"}
            {#if paramsSchema.length === 0}
                <div class="index-empty-state">🌱 此命令没有需要配置的输入参数（无参命令）。</div>
            {:else}
                <CommandParamInputs
                    params={visibleParams}
                    values={inputValues}
                    mode="card"
                    showBuiltInTokens={true}
                    onChange={(k, v) => { inputValues = { ...inputValues, [k]: v }; }}
                />

                {#if hasHiddenParams}
                    <div style="padding-top: 4px;">
                        <button
                            class="b3-button b3-button--text"
                            style="font-size: 11px; color: var(--index-accent-primary); padding: 2px 0;"
                            on:click={() => showHidden = !showHidden}
                        >
                            {showHidden ? "▴ 折叠高级参数" : "▾ 显示高级参数"}
                        </button>
                    </div>
                {/if}
            {/if}
        {:else}
            {#if outputsSchema.length === 0}
                <div class="index-empty-state">🌿 此命令无可导出的出参变量。</div>
            {:else}
                {#each outputsSchema as outParam}
                    <div class="index-section-card">
                        <div style="display: flex; align-items: center; justify-content: space-between;">
                            <span style="font-weight: 600; font-size: 13px; color: var(--index-text-main);">
                                {outParam.label || outParam.key}
                            </span>
                            <span style="font-family: monospace; font-size: 11px; color: var(--index-text-muted);">
                                {outParam.key}
                            </span>
                        </div>
                        <input
                            type="text"
                            class="index-input mono"
                            placeholder="如: &#123;&#123;var.{outParam.key}&#125;&#125;"
                            bind:value={outputAliasMap[outParam.key]}
                        />
                        {#if outParam.description}
                            <div style="font-size: 11px; color: var(--index-text-muted); line-height: 1.4;">
                                💡 {outParam.description}
                            </div>
                        {/if}
                    </div>
                {/each}
            {/if}
        {/if}
    </div>

    <!-- 底部操作区 -->
    <div class="index-console-footer">
        <button class="b3-button b3-button--outline" on:click={() => dialog.destroy()}>取消</button>
        <button class="b3-button b3-button--primary" on:click={handleSave} disabled={saving}>
            {saving ? "保存中..." : "保存全部配置"}
        </button>
    </div>
</div>
