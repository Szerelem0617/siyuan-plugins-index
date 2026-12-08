<script lang="ts">
    import { showMessage } from "siyuan";

    export let dialog: any;
    export let onImported: () => void;

    interface PresetSupertag {
        title: string;
        icon: string;
        tag: string;
        desc: string;
        defaultCommands?: string;
        defaultConditional?: string;
        schema?: Array<{ name: string; type: string; options?: Array<{ id: string; name: string; color: string }> }>;
        defaults?: Array<{ tagPattern: string; defaults: Record<string, string> }>;
    }

    const PRESET_SUPERTAGS: PresetSupertag[] = [
        {
            title: "名言摘录",
            icon: "💬",
            tag: "quote",
            desc: "块级金句与书摘聚合：记录 author、topic、source 与收录日期，自动汇聚至 #quote 数据库",
            defaultCommands: JSON.stringify([
                { id: "index.updateBlockAttribute", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            schema: [
                { name: "author", type: "text" },
                {
                    name: "topic",
                    type: "mSelect",
                    options: [
                        { id: "opt_q_cog", name: "认知", color: "5" },
                        { id: "opt_q_eng", name: "工程", color: "4" },
                        { id: "opt_q_edu", name: "教学", color: "3" },
                        { id: "opt_q_life", name: "生活", color: "8" },
                        { id: "opt_q_aes", name: "审美", color: "6" }
                    ]
                },
                { name: "source", type: "text" },
                { name: "collected-at", type: "date" }
            ],
            defaults: [
                { tagPattern: "", defaults: { "collected-at": "{{date}}" } }
            ]
        }
    ];

    async function importPreset(preset: PresetSupertag) {
        try {
            const cleanTag = preset.tag.replace(/^#/, "").trim().toLowerCase();
            const iconMenuCmd = preset.defaultCommands || "";
            const conditionalScript = preset.defaultConditional || "";

            // 1. 启用并自动在 data-dbs 创建同名数据库
            const { supertagBinder } = await import("../../../unified-attributes/core/supertag-binder");
            const { supertagAVProjector } = await import("../../../unified-attributes/projection/supertag-av-projector");
            const { ensureSupertagDatabase } = await import("../../../unified-attributes/core/supertag-schema");

            await supertagBinder.setPref(cleanTag, "enabled");
            const subAvId = await ensureSupertagDatabase(cleanTag);
            if (subAvId) {
                await supertagBinder.setPref(cleanTag, subAvId);
                supertagAVProjector.bindTagToAV(cleanTag, subAvId);
            }

            // 2. 写入 supertag-db (Manual / Auto / Related av / Schema / Defaults)
            const { insertOrUpdateSupertagDbRecord } = await import("../type-db-handler");
            await insertOrUpdateSupertagDbRecord(cleanTag, {
                manual: iconMenuCmd,
                auto: conditionalScript,
                relatedAv: subAvId || ""
            });

            if (Array.isArray(preset.schema) && preset.schema.length > 0) {
                const { replaceSupertagCommandSchema } = await import("../../../unified-attributes/core/supertag-schema");
                await replaceSupertagCommandSchema(cleanTag, preset.schema);
            }

            if (Array.isArray(preset.defaults) && preset.defaults.length > 0) {
                const { saveSupertagDefaults } = await import("../../indexos/command-sqlite");
                await saveSupertagDefaults(cleanTag, preset.defaults, subAvId || undefined);
            }

            // 3. 全局刷新注册表与超级标签管理界面
            const { refreshSupertagRegistry } = await import("../../utils/sync-service");
            await refreshSupertagRegistry();
            const { refreshSupertagManager } = await import("../../../unified-attributes/manager/supertag-manager");
            await refreshSupertagManager();
            window.dispatchEvent(new CustomEvent("index-plugin-refresh-supertags"));

            showMessage(`✓ 成功导入超级标签: #${cleanTag}`);
            onImported();
            if (dialog) dialog.destroy();
        } catch (e: any) {
            console.error("[PresetSupertag] Failed to import preset:", e);
            showMessage(`导入预设 Supertag 失败: ${e.message || e}`, 3000, "error");
        }
    }
</script>

<div class="b3-dialog__content" style="display: flex; flex-direction: column; gap: 12px; padding: 16px; min-width: 400px;">
    <div style="font-size: 13px; font-weight: bold; color: var(--b3-theme-on-background); display: flex; align-items: center; justify-content: space-between;">
        <span>✨ 快捷导入预定义 Supertag</span>
    </div>
    <div style="font-size: 11px; color: var(--b3-theme-on-surface-light);">
        选择要导入的特色超级标签预设模板（后续将陆续支持更多优质 Supertag）：
    </div>

    {#if PRESET_SUPERTAGS.length === 0}
        <div style="padding: 28px 16px; border-radius: 6px; border: 1px dashed var(--b3-border-color); text-align: center; color: var(--b3-theme-on-surface-light); font-size: 12px; line-height: 1.6;">
            暂无可导入的预设模板，后续会支持更多优质 Supertag 供一键导入。
        </div>
    {:else}
        <div style="display: flex; flex-direction: column; gap: 8px; max-height: 300px; overflow-y: auto;">
            {#each PRESET_SUPERTAGS as item}
                <!-- svelte-ignore a11y-click-events-have-key-events -->
                <!-- svelte-ignore a11y-no-static-element-interactions -->
                <div
                    class="b3-list-item"
                    style="padding: 10px 12px; border-radius: 6px; border: 1px solid var(--b3-border-color); cursor: pointer; display: flex; align-items: center; justify-content: space-between; transition: all 0.15s ease;"
                    on:click={() => importPreset(item)}
                >
                    <div style="display: flex; flex-direction: column; gap: 2px;">
                        <div style="font-size: 13px; font-weight: bold; color: var(--b3-theme-on-background); display: flex; align-items: center; gap: 6px;">
                            <span>{item.icon}</span>
                            <span>{item.title}</span>
                            <code style="font-size: 10px; padding: 2px 4px; background: var(--b3-theme-surface); border-radius: 3px; color: var(--b3-theme-primary);">#{item.tag}</code>
                        </div>
                        <div style="font-size: 11px; color: var(--b3-theme-on-surface-light); opacity: 0.8;">
                            {item.desc}
                        </div>
                    </div>

                    <button class="b3-button b3-button--outline" style="font-size: 11px; padding: 4px 8px; flex-shrink: 0;">一键导入</button>
                </div>
            {/each}
        </div>
    {/if}

    <div style="display: flex; justify-content: flex-end; margin-top: 6px;">
        <button class="b3-button b3-button--cancel" on:click={() => dialog.destroy()}>关闭</button>
    </div>
</div>
