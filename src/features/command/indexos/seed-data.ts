import commandsData from "../registry/builtin";
import type { SupertagRule } from "../utils/supertag-rules";

// ════════════════════════════════════════════════════════════════════
// 种子数据（唯一定义点）
// ════════════════════════════════════════════════════════════════════

export interface SeedCommandRow {
    rowID: string;
    label: string;
    commandID: string;
    inputMapping: string;
    outputMapping: string;
    composite?: string;
}

export type SupertagScope = "entity" | "both" | "block";

export interface SeedSupertagRow {
    rowID: string;
    supertag: string;
    /** 统一规则列表 JSON（SupertagRule[]，包含手动动作与自动触发规则） */
    rules?: string;
    /** 命令侧核心字段模式（JSON 数组） */
    schema?: string;
    /** 绑定的唯一行内展示组件 JSON */
    widget?: string;
    /** 原标签与子标签默认属性值规则（JSON 数组） */
    defaults?: string;
    /** 推荐适用范围：entity(实体/页面) | both(通用) | block(捕捉/块级) */
    scope?: SupertagScope;
    /** 排序权重 */
    sortOrder?: number;
    /** 标签描述 */
    description?: string;
}

/** Layer 2 种子行：仅从 tier === "core" 的核心内置命令派生 */
export function getSeedCommandRows(): SeedCommandRow[] {
    const rows: SeedCommandRow[] = [];
    for (const cmd of (commandsData as any).commands) {
        if (cmd?.meta?.tier !== "core") continue;
        const seeds = Array.isArray(cmd.seeds) ? cmd.seeds : (cmd.seed ? [cmd.seed] : []);
        if (seeds.length === 0) continue;
        const hasParams = cmd.params && Array.isArray(cmd.params) && cmd.params.length > 0;
        const hasOutputs = cmd.outputs && Array.isArray(cmd.outputs) && cmd.outputs.length > 0;

        for (let i = 0; i < seeds.length; i++) {
            const s = seeds[i];
            let inputMapping = (s.inputMapping || s.paramMapping || "").trim();
            if (!inputMapping && hasParams) {
                inputMapping = "{}";
            }

            let outputMapping = (s.outputMapping || "").trim();
            if (!outputMapping && hasOutputs) {
                outputMapping = "{}";
            }

            const commandID = (s.commandID || (i === 0 ? cmd.id : `${cmd.id}-${i}`)).trim();
            const rowID = (s.rowID || `20260821000000-${cmd.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 7)}${i}`).trim();
            const label = (s.label || cmd.name || cmd.id).trim();

            rows.push({
                rowID,
                label,
                commandID,
                inputMapping,
                outputMapping
            });
        }
    }
    return rows;
}

const defaultRootRules: SupertagRule[] = [
    {
        id: "seed_root_created",
        name: "激活核心空间并生成目录",
        triggers: ["tag_created"],
        scope: "self",
        filter: "all",
        condition: "",
        script: [
            `await dispatch("index.insertIndex", { id: "{{doc.id}}", position: "top" });`,
            `await dispatch("index.showToast", { message: "◈ 核心空间已激活：已在文档开头生成子文档目录" });`
        ].join("\n")
    },
    {
        id: "seed_root_child_doc_sync",
        name: "子文档新建时自动刷新目录",
        triggers: ["block_created"],
        scope: "children",
        includeDescendantDocs: true,
        filter: "doc",
        condition: "",
        script: `await dispatch("index.insertIndex", { id: "{{host_id}}", position: "top" });`
    },
    {
        id: "seed_root_refresh_index",
        name: "📑 刷新空间目录",
        triggers: ["manual"],
        showInSlash: true,
        showInMenu: true,
        showInButton: false,
        pinToTag: true,
        tagButtonLabel: "📑目录",
        condition: "",
        script: `await dispatch("index.insertIndex", { id: "{{doc.id}}", position: "top" });`
    },
    {
        id: "seed_root_new_subpage",
        name: "📄 新建子页面",
        triggers: ["manual"],
        showInSlash: true,
        showInMenu: true,
        showInButton: false,
        pinToTag: false,
        condition: "",
        script: [
            `await dispatch("index.createPage", { parent: "{{doc.id}}", title: "{{prompt:输入子页面名称}}" });`,
            `await dispatch("index.openTarget", { id: "{{var.createdblock}}" });`
        ].join("\n")
    }
];

const defaultTaskRules: SupertagRule[] = [
    {
        id: "seed_task_created",
        name: "初始化任务状态",
        triggers: ["tag_created"],
        scope: "self",
        filter: "all",
        condition: "",
        script: `await dispatch("index.updateBlockAttribute", { attrs: "task.status: false" });`
    },
    {
        id: "seed_task_removed",
        name: "清空任务状态",
        triggers: ["tag_removed"],
        scope: "self",
        filter: "all",
        condition: "",
        script: `await dispatch("index.updateBlockAttribute", { attrs: "task.status: " });`
    },
    {
        id: "seed_task_completed",
        name: "完成放烟花并记录时间",
        triggers: ["task_completed"],
        scope: "self",
        filter: "all",
        condition: "",
        script: `await dispatch("index.visualEffect", { type: "fireworks" });\nawait dispatch("index.updateBlockAttribute", { attrs: "task.completed-at: {{date}} {{time}}" });`
    }
];

const defaultProjectRules: SupertagRule[] = [
    {
        id: "seed_project_complete",
        name: "🎉 标记项目完成",
        triggers: ["manual"],
        showInSlash: true,
        showInMenu: true,
        showInButton: false,
        pinToTag: false,
        condition: "",
        script: `await dispatch("index.updateBlockAttribute", { attrs: "status: Completed" });`
    },
    {
        id: "seed_project_created",
        name: "激活项目提示",
        triggers: ["tag_created"],
        scope: "self",
        filter: "all",
        condition: "",
        script: `await dispatch("index.showToast", { message: "📁 项目已激活：大纲内新建列表项将自动转为 #task" });`
    },
    {
        id: "seed_project_list_to_task",
        name: "大纲列表自动转为任务",
        triggers: ["block_created"],
        scope: "descendants",
        filter: "list",
        condition: "",
        script: `await dispatch("index.toggleSupertag", { id: "{{id}}", action: "add", tag: "task" });\nawait dispatch("index.updateBlockAttribute", { id: "{{host_id}}", attrs: "custom-index-badgeitems: {{id}}" });`
    }
];

const defaultSourceRules: SupertagRule[] = [
    {
        id: "seed_source_created",
        name: "生成资料阅读模板",
        triggers: ["tag_created"],
        scope: "self",
        filter: "all",
        condition: "",
        script: `await dispatch("index.insertContentBelow", { data: "📌 **核心摘要**\\n- \\u200B\\n\\n💬 **精彩摘录 / 时间戳**\\n- \\u200B\\n\\n💡 **启发与思考**\\n- \\u200B", id: "{{block_id}}" });\nawait dispatch("index.showToast", { message: "📚 已收录至外部资料库" });`
    },
    {
        id: "seed_source_done",
        name: "完读微风特效",
        triggers: ["block_attribute_changed"],
        scope: "self",
        filter: "all",
        condition: "status == 'Done'",
        script: `await dispatch("index.visualEffect", { type: "breeze" });`
    }
];

const defaultCardRules: SupertagRule[] = [
    {
        id: "seed_card_flashcard",
        name: "🃏 制卡 / 切换闪卡",
        triggers: ["manual"],
        showInSlash: true,
        showInMenu: true,
        showInButton: false,
        pinToTag: false,
        condition: "",
        script: `await dispatch("index.toggleFlashcard", { tags: "{{attr:domain}}" });`
    },
    {
        id: "seed_card_evergreen_to_flashcard",
        name: "成熟后自动加入闪卡",
        triggers: ["block_attribute_changed"],
        scope: "self",
        filter: "all",
        condition: "maturity == 'Evergreen'",
        script: [
            `await dispatch("index.toggleFlashcard", { action: "add", tags: "{{attr:domain}}" });`,
            `await dispatch("index.visualEffect", { type: "neon_scan" });`,
            `await dispatch("index.showToast", { message: "🌿 卡片已成熟：已自动加入闪卡复习" });`
        ].join("\n")
    },
    {
        id: "seed_card_sync_domain_tag",
        name: "领域同步到闪卡标签",
        triggers: ["block_attribute_changed"],
        scope: "self",
        filter: "all",
        condition: "domain != ''",
        script: `await dispatch("index.toggleFlashcard", { action: "sync_tags", tags: "{{attr:domain}}" });`
    },
    {
        id: "seed_card_removed",
        name: "移除标签时取消闪卡",
        triggers: ["tag_removed"],
        scope: "self",
        filter: "all",
        condition: "",
        script: `await dispatch("index.toggleFlashcard", { action: "remove" });`
    }
];

const defaultIdeaRules: SupertagRule[] = [
    {
        id: "seed_idea_to_project",
        name: "🚀 立项为项目",
        triggers: ["manual"],
        showInSlash: true,
        showInMenu: true,
        showInButton: false,
        pinToTag: true,
        tagButtonLabel: "🚀立项",
        condition: "",
        script: [
            `await dispatch("index.createPage", { parent: "{{doc.id}}", title: "{{self.content}}" });`,
            `await dispatch("index.toggleSupertag", { id: "{{var.createdblock}}", action: "add", tag: "project" });`,
            `await dispatch("index.insertContentBelow", { id: "{{var.createdblock}}", data: "💡 **来源灵感**：(({{self.id}} \\"查看原灵感\\"))" });`,
            `await dispatch("index.updateBlockAttribute", { id: "{{self.id}}", attrs: "idea.maturity: 已立项" });`,
            `await dispatch("index.visualEffect", { type: "meteor" });`,
            `await dispatch("index.openTarget", { id: "{{var.createdblock}}" });`
        ].join("\n")
    }
];

/** Layer 3 种子行：内置 Supertag 及其绑定 */
export function getSeedSupertagRows(): SeedSupertagRow[] {
    return [
        {
            rowID: "20261227000000-rootspc",
            supertag: "root",
            scope: "entity",
            sortOrder: 0,
            description: "强结构空间根节点：自动在文档开头维护子文档目录、统管整棵子树规则并聚合至主页核心空间",
            rules: JSON.stringify(defaultRootRules),
            widget: JSON.stringify({ type: "attr_pill", attr: "status" }),
            schema: JSON.stringify([
                {
                    name: "status",
                    type: "select",
                    options: [
                        { id: "opt_root_active", name: "活跃", color: "8" },
                        { id: "opt_root_plan", name: "规划", color: "4" },
                        { id: "opt_root_arch", name: "归档", color: "7" }
                    ]
                },
                { name: "domain", type: "text" },
                { name: "desc", type: "text" }
            ]),
            defaults: JSON.stringify([
                { tagPattern: "", defaults: { status: "活跃" } }
            ])
        },
        {
            rowID: "20260526204605-v11e2ta",
            supertag: "task",
            scope: "both",
            sortOrder: 40,
            description: "待办任务管理：支持优先级、截止日期与完成特效联动",
            rules: JSON.stringify(defaultTaskRules),
            widget: JSON.stringify({ type: "checkbox", attr: "status" }),
            schema: JSON.stringify([
                { name: "status", type: "checkbox" },
                { name: "priority", type: "select", options: [{ id: "opt_p0", name: "P0", color: "2" }, { id: "opt_p1", name: "P1", color: "3" }, { id: "opt_p2", name: "P2", color: "4" }, { id: "opt_p3", name: "P3", color: "7" }] },
                { name: "due", type: "date" },
                { name: "completed-at", type: "text" }
            ])
        },
        {
            rowID: "20260821113000-project",
            supertag: "project",
            scope: "entity",
            sortOrder: 10,
            description: "项目与目标管理：大纲列表自动转任务并汇总进度",
            rules: JSON.stringify(defaultProjectRules),
            widget: JSON.stringify({ type: "progress_checklist", attr: "task.status" }),
            schema: JSON.stringify([
                { name: "status", type: "select", options: [{ id: "opt_plan", name: "Planning", color: "7" }, { id: "opt_prog", name: "Active", color: "4" }, { id: "opt_pause", name: "Paused", color: "3" }, { id: "opt_comp", name: "Completed", color: "8" }] },
                { name: "progress", type: "number" }
            ]),
            defaults: JSON.stringify([
                { tagPattern: "", defaults: { status: "Active" } }
            ])
        },
        {
            rowID: "20261130000002-source",
            supertag: "source",
            scope: "entity",
            sortOrder: 20,
            description: "外部资料与阅读输入：记录来源类型、评分、作者与核心摘要",
            rules: JSON.stringify(defaultSourceRules),
            widget: JSON.stringify({ type: "attr_pill", attr: "status" }),
            schema: JSON.stringify([
                { name: "type", type: "select", options: [{ id: "opt_web", name: "Article", color: "4" }, { id: "opt_book", name: "Book", color: "5" }, { id: "opt_video", name: "Video", color: "2" }, { id: "opt_paper", name: "Paper", color: "6" }, { id: "opt_pod", name: "Podcast", color: "3" }] },
                { name: "status", type: "select", options: [{ id: "opt_toread", name: "ToRead", color: "7" }, { id: "opt_reading", name: "Reading", color: "4" }, { id: "opt_done", name: "Done", color: "8" }] },
                { name: "rating", type: "select", options: [{ id: "opt_r1", name: "⭐", color: "7" }, { id: "opt_r2", name: "⭐⭐", color: "7" }, { id: "opt_r3", name: "⭐⭐⭐", color: "3" }, { id: "opt_r4", name: "⭐⭐⭐⭐", color: "4" }, { id: "opt_r5", name: "⭐⭐⭐⭐⭐", color: "8" }] },
                { name: "author", type: "text" },
                { name: "url", type: "text" },
                { name: "added-at", type: "date" }
            ]),
            defaults: JSON.stringify([
                { tagPattern: "", defaults: { status: "ToRead", "added-at": "{{date}}" } }
            ])
        },
        {
            rowID: "20261130000003-card",
            supertag: "card",
            scope: "both",
            sortOrder: 30,
            description: "常青知识卡片：成熟度晋升自动联动思源闪卡并同步领域标签",
            rules: JSON.stringify(defaultCardRules),
            widget: JSON.stringify({ type: "attr_pill", attr: "maturity" }),
            schema: JSON.stringify([
                { name: "maturity", type: "select", options: [{ id: "opt_seed", name: "Seedling", color: "3" }, { id: "opt_bud", name: "Budding", color: "4" }, { id: "opt_ever", name: "Evergreen", color: "8" }] },
                { name: "domain", type: "text" },
                { name: "created-at", type: "date" }
            ]),
            defaults: JSON.stringify([
                { tagPattern: "", defaults: { maturity: "Seedling", "created-at": "{{date}}" } }
            ])
        },
        {
            rowID: "20261210000001-quote",
            supertag: "quote",
            scope: "block",
            sortOrder: 50,
            description: "金句与书摘捕捉：记录作者、主题、出处与收录日期",
            rules: "[]",
            widget: JSON.stringify({ type: "attr_pill", attr: "topic" }),
            schema: JSON.stringify([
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
            ]),
            defaults: JSON.stringify([
                { tagPattern: "", defaults: { "collected-at": "{{date}}" } }
            ])
        },
        {
            rowID: "20261210000002-idea",
            supertag: "idea",
            scope: "block",
            sortOrder: 60,
            description: "灵感火花捕捉：随手记录未立项的想法并追踪孵化成熟度",
            rules: JSON.stringify(defaultIdeaRules),
            widget: JSON.stringify({ type: "attr_pill", attr: "rating" }),
            schema: JSON.stringify([
                { name: "domain", type: "text" },
                {
                    name: "maturity",
                    type: "select",
                    options: [
                        { id: "opt_idea_spark", name: "火花", color: "3" },
                        { id: "opt_idea_viable", name: "可行", color: "4" },
                        { id: "opt_idea_active", name: "已立项", color: "8" },
                        { id: "opt_idea_drop", name: "放弃", color: "7" }
                    ]
                },
                {
                    name: "rating",
                    type: "select",
                    options: [
                        { id: "opt_r1", name: "1", color: "7" },
                        { id: "opt_r2", name: "2", color: "7" },
                        { id: "opt_r3", name: "3", color: "3" },
                        { id: "opt_r4", name: "4", color: "4" },
                        { id: "opt_r5", name: "5", color: "8" }
                    ]
                },
                { name: "created-at", type: "date" }
            ]),
            defaults: JSON.stringify([
                { tagPattern: "", defaults: { maturity: "火花", "created-at": "{{date}}" } }
            ])
        }
    ];
}

/** 按 cleanTag 查找内置 Supertag 规则列表 */
export function getSeedSupertagRules(cleanTag: string): SupertagRule[] {
    const tag = cleanTag.replace(/^#/, "").trim().toLowerCase();
    const row = getSeedSupertagRows().find(r => r.supertag.toLowerCase() === tag);
    if (!row?.rules) return [];
    try {
        const parsed = JSON.parse(row.rules);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

export const BUILTIN_SUPERTAGS = new Set(["root", "project", "source", "task", "card", "quote", "idea"]);
