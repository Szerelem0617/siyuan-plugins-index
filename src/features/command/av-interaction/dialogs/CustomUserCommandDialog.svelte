<script lang="ts">
    import { showMessage } from "siyuan";
    import { commandRegistry } from "../../registry/command-registry";
    import { openIndexDropdown } from "../../../../ui/components/index-dropdown";

    export let dialog: any;
    export let onCreated: (newCmdId: string) => void;

    let rawId = "";
    let name = "";
    let description = "";
    let targetScope: "any" | "block" | "doc" | "none" = "any";
    let codeContent = `// 自定义脚本代码体（支持 await dispatch(...) 与 {{self.id}} / {{doc.id}}）\nawait dispatch("index.showToast", { message: "自定义命令已执行" });`;

    const SCOPE_OPTIONS: Array<{ value: "any" | "block" | "doc" | "none"; label: string }> = [
        { value: "any", label: "通用（块 / 页面均可）" },
        { value: "block", label: "仅普通块（block）" },
        { value: "doc", label: "仅文档页面（doc）" },
        { value: "none", label: "无目标上下文（全局）" }
    ];

    $: cleanRawId = rawId.trim().replace(/^user\./, "");
    $: fullId = cleanRawId ? `user.${cleanRawId}` : "user.";
    $: scopeLabel = SCOPE_OPTIONS.find(o => o.value === targetScope)?.label || targetScope;

    const AI_PROMPT_TEMPLATE = `你是一个思源笔记 IndexOS 插件的自动化脚本专家。
请帮我编写一段在 IndexOS 沙箱中执行的异步 JavaScript 脚本。

【需求】：[在此描述你的需求，例如：给当前块打上已读标记并弹出提示]

【可用能力与规范】：
1. 支持顶层 await，内置函数：
   - await dispatch("命令ID", { 参数 })  // 例如 "index.updateBlockAttribute"、"index.insertContentBelow"、"index.showToast"
   - await post("/api/...", { ... })     // 直接调用思源内核 API
   - await delay(500)                    // 延迟毫秒
2. 字符串参数支持模板变量：{{self.id}}（当前块 ID）、{{doc.id}}（当前文档 ID）、{{selection}}、{{date}}、{{time}}。
3. 直接输出脚本正文，不需要函数包装层，禁止死循环。`;

    function copyAiPromptTemplate() {
        navigator.clipboard.writeText(AI_PROMPT_TEMPLATE);
        showMessage("✓ 已复制 AI Prompt 模板到剪贴板");
    }

    function handleScopeSelect(val: string) {
        targetScope = val as "any" | "block" | "doc" | "none";
    }

    function insertSnippet(snippet: string) {
        codeContent = codeContent.trimEnd() ? `${codeContent.trimEnd()}\n${snippet}` : snippet;
    }

    async function handleCreate() {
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

        try {
            commandRegistry.registerUserCommand({
                id: fullId,
                name: name.trim(),
                description: description.trim(),
                prompt: codeContent.trim(),
                targetScope
            });

            showMessage(`✓ 已创建自定义命令: ${name.trim()} (${fullId})`);
            onCreated(fullId);
            if (dialog) dialog.destroy();
        } catch (e: any) {
            console.error("[UserCommand] 创建自定义命令失败:", e);
            showMessage(`创建命令失败: ${e.message}`, 3000, "error");
        }
    }
</script>

<div class="user-cmd-dialog">
    <!-- 顶部标题栏 -->
    <div class="dialog-header">
        <div class="header-left">
            <span class="header-badge">USER.*</span>
            <span class="header-title">创建自定义命令</span>
        </div>
        <button type="button" class="close-btn" title="关闭" on:click={() => dialog?.destroy()}>✕</button>
    </div>

    <!-- 主体内容区 -->
    <div class="dialog-body">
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

            <div class="grid-two">
                <div class="field-col">
                    <span class="field-label">适用作用域</span>
                    <button
                        type="button"
                        class="indexos-select-btn"
                        on:click={(e) => openIndexDropdown({
                            event: e,
                            options: SCOPE_OPTIONS,
                            selectedValue: targetScope,
                            onSelect: handleScopeSelect
                        })}
                    >
                        <span>{scopeLabel}</span>
                        <svg class="dropdown-arrow"><use xlink:href="#iconDown"></use></svg>
                    </button>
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
        </div>

        <!-- 脚本编辑卡片（自适应撑满剩余空间） -->
        <div class="section-card script-card">
            <div class="script-toolbar">
                <div class="script-title-wrap">
                    <span class="field-label">执行脚本（JS / IndexOS DSL）</span>
                    <div class="snippet-pills">
                        <button type="button" class="mini-pill" on:click={() => insertSnippet(`await dispatch("index.showToast", { message: "完成" });`)}>+ Toast</button>
                        <button type="button" class="mini-pill" on:click={() => insertSnippet(`await dispatch("index.updateBlockAttribute", { id: "{{self.id}}", attrs: "status: done" });`)}>+ 改属性</button>
                        <button type="button" class="mini-pill" on:click={() => insertSnippet(`await post("/api/notification/pushMsg", { msg: "Hello", timeout: 3000 });`)}>+ API</button>
                    </div>
                </div>
                <button type="button" class="prompt-btn" on:click={copyAiPromptTemplate}>
                    📋 复制 AI Prompt 模板
                </button>
            </div>

            <textarea
                class="code-editor"
                spellcheck="false"
                bind:value={codeContent}
                placeholder="// 在此编写或粘贴 AI 生成的异步脚本代码"
            ></textarea>

            <div class="script-hint">
                支持 <code>await dispatch(cmdId, params)</code>、<code>await post(api, body)</code> 与模板变量 <code>{"{{self.id}}"}</code> / <code>{"{{doc.id}}"}</code>。
            </div>
        </div>
    </div>

    <!-- 底部操作区 -->
    <div class="dialog-footer">
        <button type="button" class="b3-button b3-button--outline" on:click={() => dialog?.destroy()}>取消</button>
        <button type="button" class="b3-button b3-button--primary" on:click={handleCreate}>创建并启用</button>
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
        padding: 12px 16px;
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

    .dialog-body {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        padding: 14px 16px;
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
        min-height: 200px;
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
        max-width: 145px;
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

    .indexos-input.mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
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
    }

    .mini-pill {
        font-size: 10px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        padding: 1px 6px;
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
        min-height: 140px;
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

    .script-hint code {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 10.5px;
        background: var(--indexos-bg-surface);
        padding: 1px 4px;
        border-radius: 3px;
        border: 1px solid var(--indexos-border-divider);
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
