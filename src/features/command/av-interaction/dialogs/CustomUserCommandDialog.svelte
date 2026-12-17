<script lang="ts">
    import { showMessage } from "siyuan";
    import { commandRegistry, type ParamSchema } from "../../registry/command-registry";
    import { openIndexDropdown } from "../../../../ui/components/index-dropdown";

    interface EditableParam {
        key: string;
        label: string;
        type: "string" | "blockid" | "number" | "boolean";
        defaultVal: string;
    }

    interface EditableOutput {
        key: string;
        label: string;
    }

    export let dialog: any;
    export let initialCommand: {
        id: string;
        name: string;
        description?: string;
        prompt?: string;
        params?: ParamSchema[];
        outputs?: ParamSchema[];
    } | undefined = undefined;
    export let onCreated: (newCmdId: string) => void;

    const isEditMode = Boolean(initialCommand?.id);

    const PARAM_TYPE_OPTIONS: Array<{ value: EditableParam["type"]; label: string }> = [
        { value: "string", label: "文本" },
        { value: "blockid", label: "块 ID" },
        { value: "number", label: "数字" },
        { value: "boolean", label: "开关" }
    ];

    let activeTab: "script" | "io" = "script";
    let rawId = initialCommand?.id ? initialCommand.id.replace(/^user\./, "") : "";
    let name = initialCommand?.name || "";
    let description = initialCommand?.description || "";
    let codeContent = initialCommand?.prompt || [
        `// 通过 params 读取已声明入参，通过 return { ... } 暴露出参给复合命令后续步骤`,
        `const targetId = params.id;`,
        `await dispatch("index.showToast", { message: \`已对目标块执行命令: \${targetId}\` });`,
        `return { id: targetId };`
    ].join("\n");

    let paramsList: EditableParam[] = initialCommand
        ? (initialCommand.params || []).map(p => ({
            key: p.key || "",
            label: p.label || p.key || "",
            type: (["string", "blockid", "number", "boolean"].includes(p.type) ? p.type : "string") as EditableParam["type"],
            defaultVal: p.default !== undefined ? String(p.default) : ""
        }))
        : [{ key: "id", label: "目标块", type: "blockid", defaultVal: "{{self.id}}" }];

    let outputsList: EditableOutput[] = initialCommand
        ? (initialCommand.outputs || []).map(o => ({
            key: o.key || "",
            label: o.label || o.key || ""
        }))
        : [{ key: "id", label: "目标块 ID" }];

    $: cleanRawId = rawId.trim().replace(/^user\./, "");
    $: fullId = cleanRawId ? `user.${cleanRawId}` : "user.";
    $: validParams = paramsList.filter(p => p.key.trim());
    $: validOutputs = outputsList.filter(o => o.key.trim());
    $: ioCount = validParams.length + validOutputs.length;

    function getParamTypeLabel(t: EditableParam["type"]): string {
        return PARAM_TYPE_OPTIONS.find(o => o.value === t)?.label || t;
    }

    function selectParamType(idx: number, val: string) {
        const nextType = (["string", "blockid", "number", "boolean"].includes(val) ? val : "string") as EditableParam["type"];
        paramsList = paramsList.map((p, i) => i === idx ? { ...p, type: nextType } : p);
    }

    function addParam() {
        paramsList = [...paramsList, { key: "", label: "", type: "string", defaultVal: "" }];
    }

    function addBlockIdParam() {
        if (paramsList.some(p => p.key.trim() === "id")) {
            showMessage("已存在 id 入参", 2000);
            return;
        }
        paramsList = [{ key: "id", label: "目标块", type: "blockid", defaultVal: "{{self.id}}" }, ...paramsList];
    }

    function removeParam(idx: number) {
        paramsList = paramsList.filter((_, i) => i !== idx);
    }

    function addOutput() {
        outputsList = [...outputsList, { key: "", label: "" }];
    }

    function removeOutput(idx: number) {
        outputsList = outputsList.filter((_, i) => i !== idx);
    }

    function buildAiPromptTemplate(): string {
        const paramLines = validParams.length > 0
            ? validParams.map(p => `  - params.${p.key.trim()} (${p.type}, ${p.label || p.key}, 默认: ${p.defaultVal || "无"})`).join("\n")
            : "  - （当前未声明入参）";
        const outputLines = validOutputs.length > 0
            ? validOutputs.map(o => `  - ${o.key.trim()} (${o.label || o.key})`).join("\n")
            : "  - （当前未声明出参）";

        return `你是一个思源笔记 IndexOS 插件的自动化脚本专家。
请帮我编写一段在 IndexOS 沙箱中执行的异步 JavaScript 脚本。

【需求】：[在此描述你的需求]

【已声明的入参（通过 params.xxx 直接读取，模板变量已由调度器解析）】：
${paramLines}

【已声明的出参（脚本末尾请 return 包含以下键的对象）】：
${outputLines}

【可用能力与规范】：
1. 支持顶层 await，内置函数：
   - await dispatch("命令ID", { 参数 })  // 例如 "index.updateBlockAttribute"、"index.insertContentBelow"、"index.showToast"
   - await post("/api/...", { ... })     // 直接调用思源内核 API
   - await delay(500)                    // 延迟毫秒
2. 直接输出脚本正文，不需要函数包装层，禁止死循环。`;
    }

    function copyAiPromptTemplate() {
        navigator.clipboard.writeText(buildAiPromptTemplate());
        showMessage("✓ 已复制含当前 I/O 定义的 AI Prompt 模板");
    }

    function insertSnippet(snippet: string) {
        codeContent = codeContent.trimEnd() ? `${codeContent.trimEnd()}\n${snippet}` : snippet;
    }

    async function handleSubmit() {
        if (!cleanRawId) {
            showMessage("请输入命令 ID", 3000, "error");
            return;
        }
        if (!name.trim()) {
            showMessage("请输入自定义命令名称", 3000, "error");
            return;
        }
        if (!codeContent.trim()) {
            showMessage("请输入执行脚本代码", 3000, "error");
            return;
        }

        const schemaParams: ParamSchema[] = validParams.map(p => ({
            key: p.key.trim(),
            label: (p.label || p.key).trim(),
            type: p.type,
            paramMode: "template",
            ...(p.defaultVal.trim() !== "" ? { default: p.type === "boolean" ? p.defaultVal === "true" : p.defaultVal.trim() } : {})
        }));

        const schemaOutputs: ParamSchema[] = validOutputs.map(o => {
            const k = o.key.trim();
            return {
                key: k,
                label: (o.label || k).trim(),
                type: "string",
                paramMode: "static",
                default: `var.${k}`
            };
        });

        try {
            commandRegistry.registerUserCommand({
                id: fullId,
                name: name.trim(),
                description: description.trim(),
                prompt: codeContent.trim(),
                params: schemaParams,
                outputs: schemaOutputs
            });

            showMessage(isEditMode ? `✓ 已更新自定义命令: ${name.trim()}` : `✓ 已创建自定义命令: ${name.trim()} (${fullId})`);
            onCreated(fullId);
            if (dialog) dialog.destroy();
        } catch (e: any) {
            console.error("[UserCommand] 保存自定义命令失败:", e);
            showMessage(`保存命令失败: ${e.message}`, 3000, "error");
        }
    }
</script>

<div class="user-cmd-dialog">
    <!-- 顶部标题栏 -->
    <div class="dialog-header">
        <div class="header-left">
            <span class="header-badge">USER.*</span>
            <span class="header-title">{isEditMode ? "编辑自定义命令" : "创建自定义命令"}</span>
        </div>
        <button type="button" class="close-btn" title="关闭" on:click={() => dialog?.destroy()}>✕</button>
    </div>

    <!-- 顶部双 Tab 导航 -->
    <div class="tabbar-wrap">
        <div class="indexos-tabbar">
            <button
                type="button"
                class="indexos-tab-item"
                class:active={activeTab === "script"}
                on:click={() => { activeTab = "script"; }}
            >
                <span>📜 脚本与信息</span>
            </button>
            <button
                type="button"
                class="indexos-tab-item"
                class:active={activeTab === "io"}
                on:click={() => { activeTab = "io"; }}
            >
                <span>🔌 入参 / 出参 (I/O)</span>
                {#if ioCount > 0}
                    <span class="indexos-tab-badge">{validParams.length}/{validOutputs.length}</span>
                {/if}
            </button>
        </div>
    </div>

    <!-- 主体内容区 -->
    <div class="dialog-body">
        {#if activeTab === "script"}
            <!-- 基础信息卡片 -->
            <div class="section-card">
                <div class="grid-two">
                    <div class="field-col">
                        <div class="field-label-row">
                            <span class="field-label">命令 ID <span class="req">*</span></span>
                            <span class="id-preview" title={fullId}>{fullId}</span>
                        </div>
                        <input
                            type="text"
                            class="indexos-input mono"
                            class:is-disabled={isEditMode}
                            disabled={isEditMode}
                            bind:value={rawId}
                            placeholder="如 my_custom_action"
                        />
                    </div>

                    <div class="field-col">
                        <div class="field-label-row">
                            <span class="field-label">命令名称 <span class="req">*</span></span>
                        </div>
                        <input
                            type="text"
                            class="indexos-input"
                            bind:value={name}
                            placeholder="例如：🤖 AI 智能摘要"
                        />
                    </div>
                </div>

                <div class="field-col">
                    <span class="field-label">备注说明（可选）</span>
                    <input
                        type="text"
                        class="indexos-input"
                        bind:value={description}
                        placeholder="简述命令用途，便于工作台检索"
                    />
                </div>
            </div>

            <!-- 脚本编辑卡片（自适应撑满剩余空间） -->
            <div class="section-card script-card">
                <div class="script-toolbar">
                    <div class="script-title-wrap">
                        <span class="field-label">执行脚本（JS / IndexOS DSL）</span>
                        <div class="snippet-pills">
                            {#each validParams as p}
                                <button type="button" class="mini-pill param-pill" title={`插入入参 params.${p.key}`} on:click={() => insertSnippet(`const ${p.key.trim()} = params.${p.key.trim()};`)}>
                                    params.{p.key.trim()}
                                </button>
                            {/each}
                            <button type="button" class="mini-pill" on:click={() => insertSnippet(`await dispatch("index.showToast", { message: "完成" });`)}>+ Toast</button>
                            <button type="button" class="mini-pill" on:click={() => insertSnippet(`await post("/api/notification/pushMsg", { msg: "Hello", timeout: 3000 });`)}>+ API</button>
                        </div>
                    </div>
                    <button type="button" class="prompt-btn" on:click={copyAiPromptTemplate}>
                        📋 复制 AI Prompt
                    </button>
                </div>

                <textarea
                    class="code-editor"
                    spellcheck="false"
                    bind:value={codeContent}
                    placeholder={"// 通过 params.xxx 读取入参，通过 return { ... } 暴露出参"}
                ></textarea>

                <div class="script-hint">
                    支持 <code>params.xxx</code>、<code>await dispatch(cmdId, params)</code>、<code>await post(api, body)</code> 与 <code>return {"{ key: val }"}</code> 出参。
                </div>
            </div>
        {:else}
            <!-- 入参配置卡片 -->
            <div class="section-card">
                <div class="io-header">
                    <div class="io-title-group">
                        <span class="io-title">📥 输入参数 (Input Params)</span>
                        <span class="io-sub">声明后可在复合命令步骤与金色按钮中可视化配置，脚本内通过 <code>params.变量名</code> 读取</span>
                    </div>
                    <div class="io-actions">
                        <button type="button" class="mini-pill" on:click={addBlockIdParam}>+ 目标块 ID</button>
                        <button type="button" class="mini-pill accent" on:click={addParam}>+ 添加入参</button>
                    </div>
                </div>

                {#if paramsList.length === 0}
                    <div class="io-empty">暂无入参（无参命令）</div>
                {:else}
                    <div class="io-table">
                        <div class="io-row io-row-head param-grid">
                            <span>变量名 (key)</span>
                            <span>显示名</span>
                            <span>类型</span>
                            <span>默认值</span>
                            <span></span>
                        </div>
                        {#each paramsList as param, idx}
                            <div class="io-row param-grid">
                                <input type="text" class="indexos-input mono compact" bind:value={param.key} placeholder="id" />
                                <input type="text" class="indexos-input compact" bind:value={param.label} placeholder="目标块" />
                                <button
                                    type="button"
                                    class="indexos-select-btn compact"
                                    on:click={(e) => openIndexDropdown({
                                        event: e,
                                        options: PARAM_TYPE_OPTIONS,
                                        selectedValue: param.type,
                                        onSelect: (val) => selectParamType(idx, val)
                                    })}
                                >
                                    <span>{getParamTypeLabel(param.type)}</span>
                                    <svg class="dropdown-arrow"><use xlink:href="#iconDown"></use></svg>
                                </button>
                                <input type="text" class="indexos-input mono compact" bind:value={param.defaultVal} placeholder="&#123;&#123;self.id&#125;&#125;" />
                                <button type="button" class="del-btn" title="删除入参" on:click={() => removeParam(idx)}>✕</button>
                            </div>
                        {/each}
                    </div>
                {/if}
            </div>

            <!-- 出参配置卡片 -->
            <div class="section-card">
                <div class="io-header">
                    <div class="io-title-group">
                        <span class="io-title">📤 输出变量 (Output Vars)</span>
                        <span class="io-sub">脚本末尾 <code>return {"{ key: value }"}</code> 返回对应键，复合命令后续步骤可用 <code>{"{{var.key}}"}</code> 引用</span>
                    </div>
                    <div class="io-actions">
                        <button type="button" class="mini-pill accent" on:click={addOutput}>+ 添加出参</button>
                    </div>
                </div>

                {#if outputsList.length === 0}
                    <div class="io-empty">暂无出参</div>
                {:else}
                    <div class="io-table">
                        <div class="io-row io-row-head output-grid">
                            <span>出参名 (key)</span>
                            <span>说明</span>
                            <span>下游引用令牌</span>
                            <span></span>
                        </div>
                        {#each outputsList as out, idx}
                            <div class="io-row output-grid">
                                <input type="text" class="indexos-input mono compact" bind:value={out.key} placeholder="result" />
                                <input type="text" class="indexos-input compact" bind:value={out.label} placeholder="处理结果" />
                                <span class="token-preview">{out.key.trim() ? `{{var.${out.key.trim()}}}` : "—"}</span>
                                <button type="button" class="del-btn" title="删除出参" on:click={() => removeOutput(idx)}>✕</button>
                            </div>
                        {/each}
                    </div>
                {/if}
            </div>
        {/if}
    </div>

    <!-- 底部操作区 -->
    <div class="dialog-footer">
        <button type="button" class="b3-button b3-button--outline" on:click={() => dialog?.destroy()}>取消</button>
        <button type="button" class="b3-button b3-button--primary" on:click={handleSubmit}>
            {isEditMode ? "保存修改" : "创建并启用"}
        </button>
    </div>
</div>

<style>
    .user-cmd-dialog {
        display: flex;
        flex-direction: column;
        height: 100%;
        background: var(--indexos-bg-base);
        color: var(--indexos-text-main);
        box-sizing: border-box;
        overflow: hidden;
    }

    .dialog-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 11px 16px;
        background: var(--indexos-bg-container);
        border-bottom: 1px solid var(--indexos-border-light);
        flex-shrink: 0;
    }

    .header-left {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .header-badge {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 10px;
        font-weight: 700;
        padding: 2px 7px;
        border-radius: 3px;
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-badge-text);
        letter-spacing: 0.04em;
    }

    .header-title {
        font-size: 14px;
        font-weight: 700;
        color: var(--indexos-text-main);
    }

    .close-btn {
        background: transparent;
        border: none;
        color: var(--indexos-text-muted);
        font-size: 14px;
        cursor: pointer;
        padding: 2px 6px;
        border-radius: 4px;
        line-height: 1;
    }

    .close-btn:hover {
        background: var(--indexos-bg-highlight);
        color: var(--indexos-text-main);
    }

    .tabbar-wrap {
        padding: 10px 16px 0 16px;
        flex-shrink: 0;
    }

    .dialog-body {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        padding: 12px 16px;
        display: flex;
        flex-direction: column;
        gap: 12px;
    }

    .section-card {
        background: var(--indexos-bg-container);
        border: 1px solid var(--indexos-border-light);
        border-radius: 4px;
        padding: 12px 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
    }

    .script-card {
        flex: 1;
        min-height: 190px;
    }

    .grid-two {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 12px;
    }

    .field-col {
        display: flex;
        flex-direction: column;
        gap: 5px;
        min-width: 0;
    }

    .field-label-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
    }

    .field-label {
        font-size: 11px;
        font-weight: 600;
        color: var(--indexos-text-muted);
    }

    .req {
        color: var(--indexos-status-error);
    }

    .id-preview {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 10px;
        color: var(--indexos-accent-primary);
        background: var(--indexos-accent-badge-bg);
        padding: 1px 6px;
        border-radius: 3px;
        max-width: 150px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .indexos-input,
    .indexos-select-btn {
        width: 100%;
        height: 30px;
        padding: 0 9px;
        font-size: 12px;
        background: var(--indexos-bg-surface);
        color: var(--indexos-text-main);
        border: 1px solid var(--indexos-border-light);
        border-radius: 4px;
        box-sizing: border-box;
        outline: none;
        transition: border-color 0.15s, box-shadow 0.15s;
    }

    .indexos-input.compact,
    .indexos-select-btn.compact {
        height: 27px;
        padding: 0 7px;
        font-size: 11.5px;
    }

    .indexos-input.mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }

    .indexos-input.is-disabled {
        opacity: 0.65;
        cursor: not-allowed;
    }

    .indexos-input:focus {
        border-color: var(--indexos-accent-primary);
        box-shadow: 0 0 0 2px var(--indexos-accent-glow);
    }

    .indexos-select-btn {
        display: flex;
        align-items: center;
        justify-content: space-between;
        cursor: pointer;
        text-align: left;
    }

    .indexos-select-btn:hover {
        border-color: var(--indexos-accent-primary);
    }

    .dropdown-arrow {
        width: 10px;
        height: 10px;
        opacity: 0.55;
        flex-shrink: 0;
    }

    .script-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
    }

    .script-title-wrap {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
    }

    .snippet-pills {
        display: flex;
        gap: 4px;
        flex-wrap: wrap;
    }

    .mini-pill {
        font-size: 10px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        padding: 2px 7px;
        border-radius: 3px;
        background: var(--indexos-bg-surface);
        color: var(--indexos-text-muted);
        border: 1px solid var(--indexos-border-light);
        cursor: pointer;
        transition: all 0.12s;
    }

    .mini-pill:hover {
        color: var(--indexos-accent-primary);
        border-color: var(--indexos-accent-primary);
        background: var(--indexos-bg-highlight);
    }

    .mini-pill.param-pill,
    .mini-pill.accent {
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-badge-text);
        border-color: var(--indexos-border-light);
        font-weight: 600;
    }

    .prompt-btn {
        font-size: 11px;
        font-weight: 600;
        padding: 3px 9px;
        border-radius: 4px;
        background: var(--indexos-accent-badge-bg);
        color: var(--indexos-accent-badge-text);
        border: 1px solid var(--indexos-border-light);
        cursor: pointer;
        transition: all 0.15s;
    }

    .prompt-btn:hover {
        border-color: var(--indexos-accent-primary);
        box-shadow: 0 1px 4px var(--indexos-accent-glow);
    }

    .code-editor {
        flex: 1;
        min-height: 135px;
        width: 100%;
        padding: 10px;
        box-sizing: border-box;
        font-family: var(--b3-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size: 12px;
        line-height: 1.5;
        background: var(--indexos-bg-surface);
        color: var(--indexos-text-main);
        border: 1px solid var(--indexos-border-light);
        border-radius: 4px;
        resize: none;
        outline: none;
        white-space: pre;
        overflow: auto;
    }

    .code-editor:focus {
        border-color: var(--indexos-accent-primary);
        box-shadow: 0 0 0 2px var(--indexos-accent-glow);
    }

    .script-hint {
        font-size: 11px;
        color: var(--indexos-text-muted);
        line-height: 1.4;
    }

    .script-hint code,
    .io-sub code {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 10.5px;
        background: var(--indexos-bg-surface);
        padding: 1px 4px;
        border-radius: 3px;
        border: 1px solid var(--indexos-border-divider);
    }

    .io-header {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
    }

    .io-title-group {
        display: flex;
        flex-direction: column;
        gap: 3px;
        flex: 1;
        min-width: 240px;
    }

    .io-title {
        font-size: 12.5px;
        font-weight: 700;
        color: var(--indexos-text-main);
    }

    .io-sub {
        font-size: 11px;
        color: var(--indexos-text-muted);
        line-height: 1.4;
    }

    .io-actions {
        display: flex;
        gap: 6px;
        flex-shrink: 0;
    }

    .io-empty {
        text-align: center;
        font-size: 11.5px;
        color: var(--indexos-text-muted);
        padding: 14px 0;
        background: var(--indexos-bg-surface);
        border: 1px dashed var(--indexos-border-light);
        border-radius: 4px;
    }

    .io-table {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }

    .io-row {
        display: grid;
        gap: 6px;
        align-items: center;
    }

    .param-grid {
        grid-template-columns: 1.1fr 1.1fr 0.85fr 1.25fr 24px;
    }

    .output-grid {
        grid-template-columns: 1.1fr 1.3fr 1.1fr 24px;
    }

    .io-row-head {
        font-size: 10.5px;
        font-weight: 600;
        color: var(--indexos-text-muted);
        padding: 0 2px;
    }

    .token-preview {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        color: var(--indexos-accent-primary);
        background: var(--indexos-bg-surface);
        padding: 4px 7px;
        border-radius: 4px;
        border: 1px solid var(--indexos-border-divider);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .del-btn {
        width: 24px;
        height: 24px;
        border: none;
        background: transparent;
        color: var(--indexos-text-muted);
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
    }

    .del-btn:hover {
        color: var(--indexos-status-error);
        background: rgba(239, 68, 68, 0.12);
    }

    .dialog-footer {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 8px;
        padding: 10px 16px;
        background: var(--indexos-bg-container);
        border-top: 1px solid var(--indexos-border-light);
        flex-shrink: 0;
    }
</style>
