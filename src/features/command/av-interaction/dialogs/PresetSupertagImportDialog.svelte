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
        scope?: "entity" | "both" | "block";
        schema?: Array<{ name: string; type: string; options?: Array<{ id: string; name: string; color: string }> }>;
        defaults?: Array<{ tagPattern: string; defaults: Record<string, string> }>;
    }

    const defaultMeetingConditional = `// 名称: #meeting 会议纪要模板与行动项联动
// 事件: tag_created

async ({ dispatch, state, eventName }) => {
    if (eventName === "tag_created") {
        const step1 = await dispatch("index.insertContentBelow", {
            data: "## 🎯 会议目标\\n- \\u200B\\n\\n## 💬 讨论要点\\n- \\u200B\\n\\n## ✅ 决策与行动项",
            id: "{{block_id}}"
        });
        const outlineEndId = step1?.outputs?.lastCreatedBlock || step1?.id || state.vars?.createdblock;
        if (outlineEndId) {
            const step2 = await dispatch("index.insertContentBelow", {
                id: outlineEndId,
                data: "- 跟进本次会议行动项"
            });
            const actionId = step2?.id || state.vars?.createdblock;
            if (actionId) {
                await dispatch("index.toggleSupertag", { id: actionId, action: "add", tag: "task" });
            }
        }
        await dispatch("index.showToast", { message: "📅 会议纪要与行动项已就绪" });
    }
}`;

    const PRESET_SUPERTAGS: PresetSupertag[] = [
        {
            title: "会议纪要",
            icon: "📅",
            tag: "meeting",
            scope: "entity",
            desc: "自动生成会议目标、讨论要点与行动项结构，并联动新建 #task 待办",
            defaultCommands: JSON.stringify([
                { id: "index.insertContentBelow", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false },
                { id: "index.updateBlockAttribute", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            defaultConditional: defaultMeetingConditional,
            schema: [
                { name: "date", type: "date" },
                { name: "attendees", type: "text" },
                {
                    name: "type",
                    type: "select",
                    options: [
                        { id: "opt_reg", name: "Regular", color: "4" },
                        { id: "opt_rev", name: "Review", color: "2" },
                        { id: "opt_1on1", name: "1on1", color: "5" },
                        { id: "opt_adhoc", name: "Adhoc", color: "7" }
                    ]
                }
            ],
            defaults: [
                { tagPattern: "", defaults: { date: "{{date}}" } }
            ]
        },
        {
            title: "踩坑与错题",
            icon: "🩹",
            tag: "mistake",
            scope: "block",
            desc: "沉淀开发 Bug 教训与教学易错陷阱：记录 category、root-cause 与日期，构建排错手册",
            defaultCommands: JSON.stringify([
                { id: "index.updateBlockAttribute", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            schema: [
                {
                    name: "category",
                    type: "select",
                    options: [
                        { id: "opt_m_dev", name: "开发", color: "4" },
                        { id: "opt_m_edu", name: "教学", color: "5" },
                        { id: "opt_m_life", name: "生活", color: "8" }
                    ]
                },
                { name: "root-cause", type: "text" },
                { name: "occurred-at", type: "date" }
            ],
            defaults: [
                { tagPattern: "", defaults: { "occurred-at": "{{date}}" } }
            ]
        },
        {
            title: "关键决策",
            icon: "⚖️",
            tag: "decision",
            scope: "both",
            desc: "记录架构选型与重要拍板：追踪 project、impact、status 与决策日期，方便日后回溯",
            defaultCommands: JSON.stringify([
                { id: "index.updateBlockAttribute", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            schema: [
                { name: "project", type: "text" },
                {
                    name: "impact",
                    type: "select",
                    options: [
                        { id: "opt_d_high", name: "高", color: "2" },
                        { id: "opt_d_mid", name: "中", color: "3" },
                        { id: "opt_d_low", name: "低", color: "7" }
                    ]
                },
                {
                    name: "status",
                    type: "select",
                    options: [
                        { id: "opt_d_active", name: "生效中", color: "8" },
                        { id: "opt_d_over", name: "已推翻", color: "7" }
                    ]
                },
                { name: "decided-at", type: "date" }
            ],
            defaults: [
                { tagPattern: "", defaults: { status: "生效中", "decided-at": "{{date}}" } }
            ]
        }
    ];

    let searchQuery = "";

    const SCOPE_LABELS: Record<"entity" | "both" | "block", string> = {
        entity: "实体",
        both: "通用",
        block: "捕捉"
    };

    $: filteredPresets = PRESET_SUPERTAGS.filter(item => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return true;
        return (
            item.title.toLowerCase().includes(q) ||
            item.tag.toLowerCase().includes(q) ||
            item.desc.toLowerCase().includes(q)
        );
    });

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
                relatedAv: subAvId || "",
                scope: preset.scope
            });

            if (Array.isArray(preset.schema) && preset.schema.length > 0) {
                const { replaceSupertagCommandSchema } = await import("../../../unified-attributes/core/supertag-schema");
                await replaceSupertagCommandSchema(cleanTag, preset.schema);
            }

            if (Array.isArray(preset.defaults) && preset.defaults.length > 0) {
                const { saveSupertagDefaults } = await import("../../indexos/command-sqlite");
                await saveSupertagDefaults(cleanTag, preset.defaults, subAvId || undefined);
            }

            // 3. 全局刷新注册表与快捷面板
            const { refreshSupertagRegistry } = await import("../../utils/sync-service");
            await refreshSupertagRegistry();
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

<div class="indexos-modal-shell">
    <div class="indexos-modal-header">
        <div class="fn__flex" style="align-items: center; gap: 10px;">
            <span class="indexos-modal-badge">🏷️</span>
            <div>
                <div class="indexos-modal-title">导入预设超级标签</div>
                <div class="indexos-modal-subtitle">选择预设模板一键创建字段、命令与专属数据库</div>
            </div>
        </div>
        <div class="fn__flex" style="align-items: center; gap: 10px;">
            <span class="indexos-modal-pill">{filteredPresets.length} 项</span>
            <button type="button" class="indexos-modal-close" title="关闭" on:click={() => dialog.destroy()}>✕</button>
        </div>
    </div>

    <div class="selector-search-wrap">
        <div class="selector-search-box">
            <svg class="selector-search-icon"><use xlink:href="#iconSearch"></use></svg>
            <input
                type="text"
                class="selector-search-input"
                placeholder="搜索预设标签名称、#tag 或描述..."
                bind:value={searchQuery}
            />
            {#if searchQuery}
                <button type="button" class="selector-clear" title="清空搜索" on:click={() => searchQuery = ""}>✕</button>
            {/if}
        </div>
    </div>

    <div class="selector-list">
        {#each filteredPresets as item (item.tag)}
            <button type="button" class="selector-card" on:click={() => importPreset(item)}>
                <div class="selector-card-top">
                    <div class="fn__flex" style="align-items: center; gap: 8px; min-width: 0;">
                        <span class="selector-card-icon">{item.icon}</span>
                        <span class="selector-card-name">{item.title}</span>
                        <span class="selector-card-scope">{SCOPE_LABELS[item.scope || "entity"]}</span>
                    </div>
                    <code class="selector-card-id">#{item.tag}</code>
                </div>
                <div class="selector-card-desc">{item.desc}</div>
            </button>
        {/each}

        {#if filteredPresets.length === 0}
            <div class="selector-empty">
                <div style="font-size: 24px; opacity: 0.45;">🔍</div>
                <div>未找到匹配的预设超级标签</div>
            </div>
        {/if}
    </div>
</div>

<style>
    .selector-search-wrap { padding: 12px 18px 8px; flex-shrink: 0; }
    .selector-search-box {
        display: flex; align-items: center;
        background: var(--indexos-bg-card); border: 1px solid var(--indexos-border-light);
        border-radius: 8px; padding: 0 10px; transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }
    .selector-search-box:focus-within {
        border-color: var(--indexos-accent-primary);
        box-shadow: 0 0 0 3px var(--indexos-accent-glow);
    }
    .selector-search-icon { width: 14px; height: 14px; color: var(--indexos-text-muted); fill: currentColor; flex-shrink: 0; margin-right: 8px; }
    .selector-search-input { flex: 1; border: none; outline: none; background: transparent; color: var(--indexos-text-main); font-size: 12.5px; padding: 8px 0; min-width: 0; }
    .selector-clear { appearance: none; border: none; background: transparent; color: var(--indexos-text-muted); cursor: pointer; font-size: 11px; padding: 2px 4px; border-radius: 4px; }
    .selector-clear:hover { color: var(--indexos-text-main); background: var(--indexos-bg-highlight); }
    .selector-card-scope { font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 4px; background: var(--indexos-bg-highlight); color: var(--indexos-text-muted); flex-shrink: 0; }
    .selector-list { flex: 1; overflow-y: auto; padding: 6px 18px 14px; display: flex; flex-direction: column; gap: 8px; }
    .selector-card {
        appearance: none; text-align: left; width: 100%;
        display: flex; flex-direction: column; gap: 6px; padding: 11px 14px;
        background: var(--indexos-bg-card); border: 1px solid var(--indexos-border-subtle);
        border-radius: 8px; cursor: pointer; transition: all 0.16s ease; box-sizing: border-box;
    }
    .selector-card:hover {
        background: var(--indexos-bg-card-hover); border-color: var(--indexos-accent-primary);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.06); transform: translateY(-1px);
    }
    .selector-card-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; }
    .selector-card-icon { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 6px; font-size: 12px; background: var(--indexos-accent-badge-bg); flex-shrink: 0; }
    .selector-card-name { font-weight: 600; font-size: 13px; color: var(--indexos-text-main); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .selector-card-id { font-family: ui-monospace, monospace; font-size: 11px; padding: 2px 7px; border-radius: 5px; background: var(--indexos-bg-surface); border: 1px solid var(--indexos-border-divider); color: var(--indexos-text-accent); flex-shrink: 0; }
    .selector-card-desc { font-size: 11.5px; color: var(--indexos-text-muted); line-height: 1.45; padding-left: 30px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .selector-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; color: var(--indexos-text-muted); font-size: 12.5px; padding: 36px 0; }
</style>
