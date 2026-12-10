import commandsData from "../registry/builtin";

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
    /** 手动交互命令 JSON 数组字符串 */
    manual?: string;
    /** 自动条件触发脚本（TypeScript DSL） */
    auto?: string;
    /** 命令侧核心字段模式（JSON 数组） */
    schema?: string;
    /** 原标签与子标签默认属性值规则（JSON 数组） */
    defaults?: string;
    /** 推荐适用范围：entity(实体/页面) | both(通用) | block(捕捉/块级) */
    scope?: SupertagScope;
    /** 排序权重 */
    sortOrder?: number;
    /** 标签描述 */
    description?: string;
    /** 兼容旧字段 */
    iconMenu?: string;
    conditional?: string;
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

const defaultTaskConditional = `// [打上标签时] -> ☑ 初始化任务状态并启用复选框组件
// [移除标签时] -> ☑ 清空任务状态并关闭展示组件
// [任务完成时] -> 🎆 视觉特效 (烟花) 并记录完成时间

async ({ dispatch, state, eventName }) => {
    if (eventName === "tag_created") {
        await dispatch("index.updateBlockAttribute", { attrs: "task.status: pending" });
        await dispatch("index.enableDisplayWidget", {
            _force: "enable",
            widgetType: "checkbox",
            attr: "custom-tag--task--status",
            doneValue: "completed",
            undoneValue: "pending",
            title: "任务状态"
        });
    }
    if (eventName === "tag_removed") {
        await dispatch("index.updateBlockAttribute", { attrs: "task.status: " });
        await dispatch("index.enableDisplayWidget", { _force: "disable", widgetType: "checkbox", attr: "custom-tag--task--status" });
    }
    if (eventName === "task_completed") {
        await dispatch("index.visualEffect", { type: "fireworks" });
        await dispatch("index.updateBlockAttribute", { attrs: "task.completed-at: {{date}} {{time}}" });
    }
}`;

const defaultProjectConditional = `// 名称: #project 级联任务标记、进度展示组件与复盘子文档
// 事件: tag_created, tag_removed, block_created

async ({ dispatch, state, eventName, context }) => {
    if (eventName === "tag_created") {
        await dispatch("index.enableDisplayWidget", {
            _force: "enable",
            widgetType: "progress_checklist",
            attr: "task.status",
            doneValue: "completed",
            title: "项目任务汇总",
            syncProgressAttr: "custom-tag--project--progress"
        });
        await dispatch("index.showToast", { message: "📁 项目已激活：大纲内新建列表项将自动转为 #task" });
    }
    if (eventName === "tag_removed") {
        await dispatch("index.enableDisplayWidget", { _force: "disable", widgetType: "progress_checklist", targetTag: "task", attr: "custom-tag--task--status" });
    }
    if (eventName === "block_created") {
        // [Scope: descendants, Filter: list]
        await dispatch("index.addSupertag", {
            id: "{{id}}",
            tag: "task"
        });
        await dispatch("index.updateBlockAttribute", {
            id: "{{id}}",
            attrs: "task.project: " + (state.vars?.host_id || "{{doc.id}}")
        });
    }
}`;

const defaultSourceConditional = `// 名称: #source 外部资料输入初始化
// 事件: tag_created

async ({ dispatch, state, eventName }) => {
    if (eventName === "tag_created") {
        await dispatch("index.insertContentBelow", {
            data: "📌 **核心摘要**\\n- \\u200B\\n\\n💬 **精彩摘录 / 时间戳**\\n- \\u200B\\n\\n💡 **启发与思考**\\n- \\u200B",
            id: "{{block_id}}"
        });
        await dispatch("index.showToast", { message: "📚 已收录至外部资料库" });
    }
}`;

const defaultCardConditional = `// 名称: #card 常青知识卡片与思源闪卡联动
// 事件: tag_created, tag_removed

async ({ dispatch, state, eventName }) => {
    if (eventName === "tag_created") {
        await dispatch("index.toggleFlashcard", { action: "add" });
        await dispatch("index.visualEffect", { type: "neon_scan" });
    }
    if (eventName === "tag_removed") {
        await dispatch("index.toggleFlashcard", { action: "remove" });
    }
}`;

const defaultIdeaConditional = `// 名称: #idea 打标时自动启用星级评分胶囊
// 事件: tag_created, tag_removed

async ({ dispatch, eventName }) => {
    if (eventName === "tag_created") {
        await dispatch("index.enableDisplayWidget", {
            _force: "enable",
            widgetType: "attr_pill",
            attr: "rating"
        });
    }
    if (eventName === "tag_removed") {
        await dispatch("index.enableDisplayWidget", {
            _force: "disable",
            widgetType: "attr_pill",
            attr: "rating"
        });
    }
}`;

/** Layer 3 种子行：内置 Supertag 及其绑定 */
export function getSeedSupertagRows(): SeedSupertagRow[] {
    return [
        {
            rowID: "20260526204605-v11e2ta",
            supertag: "task",
            scope: "both",
            sortOrder: 40,
            description: "待办任务管理：支持优先级、截止日期与完成特效联动",
            manual: JSON.stringify([
                { id: "index.updateBlockAttribute", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false },
                { id: "index.visualEffect", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            auto: defaultTaskConditional,
            schema: JSON.stringify([
                { name: "status", type: "select", options: [{ id: "opt_pending", name: "pending", color: "7" }, { id: "opt_completed", name: "completed", color: "8" }] },
                { name: "priority", type: "select", options: [{ id: "opt_p0", name: "P0", color: "2" }, { id: "opt_p1", name: "P1", color: "3" }, { id: "opt_p2", name: "P2", color: "4" }, { id: "opt_p3", name: "P3", color: "7" }] },
                { name: "due", type: "date" },
                { name: "project", type: "text" },
                { name: "completed-at", type: "text" }
            ])
        },
        {
            rowID: "20260821113000-project",
            supertag: "project",
            scope: "entity",
            sortOrder: 10,
            description: "项目与目标管理：大纲列表自动转任务并汇总进度",
            manual: JSON.stringify([
                { id: "index.updateBlockAttribute", buttonLabel: "🎉 标记项目完成", params: { attrs: "status: Completed" }, showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            auto: defaultProjectConditional,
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
            manual: JSON.stringify([
                { id: "index.updateBlockAttribute", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false },
                { id: "index.visualEffect", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            auto: defaultSourceConditional,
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
            description: "常青知识卡片：联动思源闪卡制卡并追踪成熟度",
            manual: JSON.stringify([
                { id: "index.toggleFlashcard", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false },
                { id: "index.updateBlockAttribute", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false },
                { id: "index.visualEffect", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            auto: defaultCardConditional,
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
            manual: JSON.stringify([
                { id: "index.updateBlockAttribute", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            auto: "",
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
            manual: JSON.stringify([
                { id: "index.updateBlockAttribute", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            auto: defaultIdeaConditional,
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

/** 按 cleanTag 查找内置 Auto / Conditional 种子脚本 */
export function getSeedConditionalScript(cleanTag: string): string {
    const tag = cleanTag.replace(/^#/, "").trim().toLowerCase();
    const row = getSeedSupertagRows().find(r => r.supertag.toLowerCase() === tag);
    return row?.auto || row?.conditional || "";
}

export const BUILTIN_SUPERTAGS = new Set(["project", "source", "task", "card", "quote", "idea"]);
