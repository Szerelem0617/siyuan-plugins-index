<script lang="ts">
    import { showMessage } from "siyuan";
    import { commandRegistry } from "../../registry/command-registry";

    export let dialog: any;
    export let onCreated: (newCmdId: string) => void;

    let rawId = "";
    let name = "";
    let description = "";
    let codeContent = `// 自定义脚本代码体\nawait dispatch("index.showToast", { message: "自定义命令已执行" });`;

    $: fullId = rawId.trim() ? (rawId.trim().startsWith("user.") ? rawId.trim() : `user.${rawId.trim()}`) : "user.";

    const AI_PROMPT_TEMPLATE = `你是一个思源笔记 IndexOS 插件的自动化脚本高级专家。
请帮我编写一段符合 IndexOS 规范的 JavaScript/TypeScript 执行代码。

【需求】：[在此输入你的具体需求，例如：把当前文档的内容格式化，或弹窗提示字数统计]

【规范与限制】：
1. 代码必须是异步 JavaScript (支持 await/async)；
2. 调用系统命令请统一使用: await dispatch("命令ID", { 参数对象 });
3. 严禁编写无休止的 while(true) 死循环，避免卡死思源主界面；
4. 如果使用思源 API，请通过 post("/api/...", { ... }) 进行异步调用；
5. 只需输出标准的 JS 代码体，无需包装层。`;

    function copyAiPromptTemplate() {
        navigator.clipboard.writeText(AI_PROMPT_TEMPLATE);
        showMessage("✓ 已将标准 AI Prompt 提示词模板复制到剪贴板！可直接粘贴发送给 AI。");
    }

    async function handleCreate() {
        if (!rawId.trim()) {
            showMessage("请输入命令 ID（以 user. 开头）", 3000, "error");
            return;
        }
        if (!name.trim()) {
            showMessage("请输入自定义命令名称", 3000, "error");
            return;
        }

        try {
            commandRegistry.registerUserCommand({
                id: fullId,
                name: name.trim(),
                description: description.trim(),
                prompt: codeContent.trim()
            });

            showMessage(`✓ 成功注册自定义 user. 命令: ${name.trim()} (${fullId})`);
            onCreated(fullId);
            if (dialog) dialog.destroy();
        } catch (e: any) {
            console.error("[UserCommand-Debug] Failed to register user command:", e);
            showMessage(`注册命令失败: ${e.message}`, 3000, "error");
        }
    }
</script>

<div class="b3-dialog__content" style="display: flex; flex-direction: column; gap: 12px; padding: 16px; min-width: 440px; background: var(--indexos-bg-base); color: var(--indexos-text-main); box-sizing: border-box;">
    <div style="font-size: 14px; font-weight: 600; color: var(--indexos-text-main); display: flex; align-items: center; justify-content: space-between;">
        <span>🤖 新建自定义 user. 命令 <span style="font-family: monospace; font-size: 11px; color: var(--indexos-text-muted); font-weight: 500;">(Layer 1)</span></span>
        <button
            class="b3-button b3-button--outline"
            style="font-size: 11px; padding: 3px 10px;"
            on:click={copyAiPromptTemplate}
        >📋 复制 AI Prompt 模板</button>
    </div>

    <div style="font-size: 11px; color: var(--indexos-text-muted); line-height: 1.45; background: var(--indexos-bg-surface); padding: 8px 10px; border-radius: 4px; border: 1px solid var(--indexos-border-light); border-left: 3px solid var(--indexos-index-blue);">
        💡 提示：点击右上角复制 Prompt 模板问 AI，将拿到的零报错 JS 代码粘贴到下方代码框中即可。
    </div>

    <div style="display: flex; gap: 10px; background: var(--indexos-bg-container); padding: 12px; border-radius: 4px; border: 1px solid var(--indexos-border-light);">
        <div style="flex: 1; display: flex; flex-direction: column; gap: 4px;">
            <span style="font-size: 11px; font-weight: 600; color: var(--indexos-text-muted);">命令 ID (必须以 user. 开头)</span>
            <input type="text" class="b3-text-field" style="font-family: monospace; font-size: 12px; background: var(--indexos-bg-surface); border: 1px solid var(--indexos-border-light); color: var(--indexos-text-main);" bind:value={rawId} placeholder="如 my_custom_action" />
            <div style="font-size: 10px; color: var(--indexos-accent-primary); font-family: monospace;">预览: {fullId}</div>
        </div>

        <div style="flex: 1; display: flex; flex-direction: column; gap: 4px;">
            <span style="font-size: 11px; font-weight: 600; color: var(--indexos-text-muted);">命令名称</span>
            <input type="text" class="b3-text-field" style="font-size: 12px; background: var(--indexos-bg-surface); border: 1px solid var(--indexos-border-light); color: var(--indexos-text-main);" bind:value={name} placeholder="例如: 🤖 AI 智能摘要提炼" />
        </div>
    </div>

    <div style="display: flex; flex-direction: column; gap: 6px; background: var(--indexos-bg-container); padding: 12px; border-radius: 4px; border: 1px solid var(--indexos-border-light);">
        <span style="font-size: 11px; font-weight: 600; color: var(--indexos-text-muted);">逻辑代码 (JavaScript / TS 执行脚本)</span>
        <textarea
            class="b3-text-field"
            style="height: 110px; font-family: var(--b3-font-family-code, monospace); font-size: 11px; padding: 8px; white-space: pre; background: var(--indexos-bg-surface); border: 1px solid var(--indexos-border-light); color: var(--indexos-text-main);"
            bind:value={codeContent}
            placeholder="// 在此粘贴从 AI 获取的零报错执行代码"
        ></textarea>

        <span style="font-size: 11px; font-weight: 600; color: var(--indexos-text-muted); margin-top: 4px;">描述/备注 (可选)</span>
        <input type="text" class="b3-text-field" style="font-size: 11px; background: var(--indexos-bg-surface); border: 1px solid var(--indexos-border-light); color: var(--indexos-text-main);" bind:value={description} placeholder="描述该命令的作用" />
    </div>

    <div style="padding-top: 8px; border-top: 1px solid var(--indexos-border-divider); display: flex; justify-content: flex-end; gap: 8px;">
        <button class="b3-button b3-button--outline" on:click={() => dialog.destroy()}>取消</button>
        <button class="b3-button b3-button--primary" on:click={handleCreate}>注册并添加入 Command-DB</button>
    </div>
</div>
