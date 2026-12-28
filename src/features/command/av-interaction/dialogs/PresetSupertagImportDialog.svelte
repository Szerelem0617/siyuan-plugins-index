<script lang="ts">
    import { showMessage } from "siyuan";

    export let dialog: any;
    export let onImported: () => void;

    interface PresetSupertag {
        title: string;
        icon: string;
        tag: string;
        desc: string;
        rules?: string;
        scope?: "entity" | "both" | "block";
        schema?: Array<{ name: string; type: string; options?: Array<{ id: string; name: string; color: string }> }>;
        defaults?: Array<{ tagPattern: string; defaults: Record<string, string> }>;
    }

    const defaultMeetingRules = JSON.stringify([
        {
            id: "preset_meeting_created",
            name: "生成会议纪要与行动项",
            triggers: ["tag_created"],
            scope: "self",
            filter: "all",
            condition: "",
            script: [
                `await dispatch("index.insertContentBelow", { data: "## 🎯 会议目标\\n- \\u200B\\n\\n## 💬 讨论要点\\n- \\u200B\\n\\n## ✅ 决策与行动项", id: "{{block_id}}" });`,
                `await dispatch("index.insertContentBelow", { id: "{{var.createdblock}}", data: "- 跟进本次会议行动项" });`,
                `await dispatch("index.toggleSupertag", { id: "{{var.createdblock}}", action: "add", tag: "task" });`,
                `await dispatch("index.showToast", { message: "📅 会议纪要与行动项已就绪" });`
            ].join("\n")
        }
    ]);

    const PRESET_SUPERTAGS: PresetSupertag[] = [
        {
            title: "会议纪要",
            icon: "📅",
            tag: "meeting",
            scope: "entity",
            desc: "自动生成会议目标、讨论要点与行动项结构，并联动新建 #task 待办",
            rules: defaultMeetingRules,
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
            rules: "[]",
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
            rules: "[]",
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
            const rulesJson = preset.rules || "[]";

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

            // 2. 写入 supertag-db (Rules / Related av / Schema / Defaults)
            const { insertOrUpdateSupertagDbRecord } = await import("../type-db-handler");
            await insertOrUpdateSupertagDbRecord(cleanTag, {
                rules: rulesJson,
                relatedAv: subAvId || "",
                scope: preset.scope
            });

            if (Array.isArray(preset.schema) && preset.schema.length > 0) {
                const { replaceSupertagCommandSchema } = await import("../../../unified-attributes/core/supertag-schema");
                await replaceSupertagCommandSchema(cleanTag, preset.schema);
            }

            if (Array.isArray(preset.defaults) && preset.defaults.length > 0) {
                const { supertagStore } = await import("../../../unified-attributes/store/supertag-store");
                await supertagStore.init();
                supertagStore.setDefaults(cleanTag, preset.defaults, subAvId || undefined);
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

<div class="index-modal-shell">
    <div class="index-modal-header">
        <div class="fn__flex" style="align-items: center; gap: 10px;">
            <span class="index-modal-badge">🏷️</span>
            <div>
                <div class="index-modal-title">导入预设超级标签</div>
                <div class="index-modal-subtitle">选择预设模板一键创建字段、命令与专属数据库</div>
            </div>
        </div>
        <div class="fn__flex" style="align-items: center; gap: 10px;">
            <span class="index-modal-pill">{filteredPresets.length} 项</span>
            <button type="button" class="index-modal-close" title="关闭" on:click={() => dialog.destroy()}>✕</button>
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
    .selector-card-scope { font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 4px; background: var(--index-bg-highlight); color: var(--index-text-muted); flex-shrink: 0; }
</style>
