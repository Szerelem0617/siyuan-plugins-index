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

export interface SeedSupertagRow {
    rowID: string;
    supertag: string;
    /** 手动交互命令 JSON 数组字符串 */
    manual?: string;
    /** 自动条件触发脚本（TypeScript DSL） */
    auto?: string;
    /** 命令侧核心字段模式（JSON 数组） */
    schema?: string;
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

    // 临时测试用复合命令 1（暴露 1 个带默认值的外部入参 + 仅导出 1 个出参 createdblock）
    rows.push({
        rowID: "20261202000001-compotest",
        label: "🧪 复合命令全链路测试",
        commandID: "composite.20261202000001-compotest",
        inputMapping: JSON.stringify({
            data: "- 测试新建任务条目 ({{time}})"
        }, null, 2),
        outputMapping: JSON.stringify({
            createdblock: "{{var.createdblock}}"
        }, null, 2),
        composite: `// 名称: 🧪 复合命令全链路测试
async ({ dispatch }) => {
    await dispatch("index.insertContentBelow", { "data": "{{data}}" });
    await dispatch("index.addSupertag", { "id": "{{var.createdblock}}", "tag": "task" });
    await dispatch("index.setBlockAttribute", { "id": "{{var.createdblock}}", "attrs": "优先级: P1", "supertag": "task" });
}`
    });

    // 临时测试用复合命令 2（嵌套调用测试命令 1，验证复合命令出参自动匹配到后续步骤）
    rows.push({
        rowID: "20261202000002-compotest2",
        label: "🧪 复合命令嵌套出参测试",
        commandID: "composite.20261202000002-compotest2",
        inputMapping: "{}",
        outputMapping: "{}",
        composite: `// 名称: 🧪 复合命令嵌套出参测试
async ({ dispatch }) => {
    await dispatch("composite.20261202000001-compotest", { "data": "- 嵌套复合命令创建的任务 ({{time}})" });
    await dispatch("index.openTarget", { "target": "{{var.createdblock}}", "highlight": true });
    await dispatch("index.visualEffect", { "type": "fireworks" });
}`
    });

    return rows;
}

const defaultTaskConditional = `// [打上标签时] -> ☑ 转换为任务
// [移除标签时] -> ☑ 清空任务状态
// [任务完成时] -> 🎆 视觉特效 (烟花)

async ({ dispatch, state, eventName }) => {
    if (eventName === "tag_created") {
        await dispatch("index.setBlockAttribute", { attrs: "global.task: pending\\n状态: Todo" });
    }
    if (eventName === "tag_removed") {
        await dispatch("index.setBlockAttribute", { attrs: "global.task: " });
    }
    if (eventName === "task_completed") {
        await dispatch("index.visualEffect", { type: "fireworks" });
        await dispatch("index.setBlockAttribute", { attrs: "状态: Done\\n完成时间: {{date}} {{time}}" });
    }
}`;

const defaultProjectConditional = `// 名称: #project 级联任务标记与复盘子文档
// 事件: tag_created, block_created

async ({ dispatch, state, eventName, context }) => {
    if (eventName === "tag_created") {
        await dispatch("index.setBlockAttribute", { attrs: "状态: Active" });
        const isPage = Boolean(
            context?.blockEl?.classList?.contains("protyle-title") ||
            window.activeProtyleInstance?.block?.rootID === state.vars?.target_id
        );
        if (isPage) {
            await dispatch("index.insertContentBelow", {
                pageInsertMode: "child_doc",
                data: "📊 项目复盘与资料"
            });
        }
        await dispatch("index.showToast", { message: "📁 项目已激活：大纲内新建列表项将自动转为 #task" });
    }
    if (eventName === "block_created") {
        // [Scope: descendants, Filter: list]
        await dispatch("index.addSupertag", {
            id: "{{id}}",
            tag: "task"
        });
    }
}`;

const defaultMeetingConditional = `// 名称: #meeting 会议纪要模板与行动项联动
// 事件: tag_created

async ({ dispatch, state, eventName }) => {
    if (eventName === "tag_created") {
        await dispatch("index.setBlockAttribute", { attrs: "会议日期: {{date}}" });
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
                await dispatch("index.addSupertag", { id: actionId, tag: "task" });
            }
        }
        await dispatch("index.showToast", { message: "📅 会议纪要与行动项已就绪" });
    }
}`;

const defaultSourceConditional = `// 名称: #source 外部资料输入初始化
// 事件: tag_created

async ({ dispatch, state, eventName }) => {
    if (eventName === "tag_created") {
        await dispatch("index.setBlockAttribute", { attrs: "状态: 在看\\n收录日期: {{date}}" });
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
        await dispatch("index.setBlockAttribute", { attrs: "成熟度: Seedling\\n创建日期: {{date}}" });
        await dispatch("index.toggleFlashcard", { action: "add" });
        await dispatch("index.visualEffect", { type: "neon_scan" });
    }
    if (eventName === "tag_removed") {
        await dispatch("index.toggleFlashcard", { action: "remove" });
    }
}`;

/** Layer 3 种子行：内置 Supertag 及其绑定 */
export function getSeedSupertagRows(): SeedSupertagRow[] {
    return [
        {
            rowID: "20260526204605-v11e2ta",
            supertag: "task",
            manual: JSON.stringify([
                { id: "index.setBlockAttribute", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false },
                { id: "index.visualEffect", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            auto: defaultTaskConditional,
            schema: JSON.stringify([
                { name: "状态", type: "select", options: [{ id: "opt_todo", name: "Todo", color: "1" }, { id: "opt_doing", name: "Doing", color: "4" }, { id: "opt_done", name: "Done", color: "8" }] },
                { name: "优先级", type: "select", options: [{ id: "opt_p0", name: "P0", color: "2" }, { id: "opt_p1", name: "P1", color: "3" }, { id: "opt_p2", name: "P2", color: "4" }, { id: "opt_p3", name: "P3", color: "7" }] },
                { name: "截止时间", type: "date" },
                { name: "完成时间", type: "text" }
            ])
        },
        {
            rowID: "20260821113000-project",
            supertag: "project",
            manual: JSON.stringify([
                { id: "index.openTarget", buttonLabel: "📂 打开项目复盘页", params: { id: "{{var.createdblock}}" }, showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false },
                { id: "index.setBlockAttribute", buttonLabel: "🎉 标记项目完成", params: { attrs: "状态: Completed" }, showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            auto: defaultProjectConditional,
            schema: JSON.stringify([
                { name: "状态", type: "select", options: [{ id: "opt_plan", name: "Planning", color: "7" }, { id: "opt_prog", name: "Active", color: "4" }, { id: "opt_pause", name: "Paused", color: "3" }, { id: "opt_comp", name: "Completed", color: "8" }] },
                { name: "进度", type: "number" },
                { name: "负责人", type: "text" }
            ])
        },
        {
            rowID: "20261130000001-meeting",
            supertag: "meeting",
            manual: JSON.stringify([
                { id: "index.insertContentBelow", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false },
                { id: "index.setBlockAttribute", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            auto: defaultMeetingConditional,
            schema: JSON.stringify([
                { name: "会议日期", type: "date" },
                { name: "与会人", type: "text" },
                { name: "会议类型", type: "select", options: [{ id: "opt_reg", name: "例会", color: "4" }, { id: "opt_rev", name: "评审", color: "2" }, { id: "opt_1on1", name: "1on1", color: "5" }, { id: "opt_adhoc", name: "临时", color: "7" }] }
            ])
        },
        {
            rowID: "20261130000002-source",
            supertag: "source",
            manual: JSON.stringify([
                { id: "index.setBlockAttribute", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false },
                { id: "index.visualEffect", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            auto: defaultSourceConditional,
            schema: JSON.stringify([
                { name: "类型", type: "select", options: [{ id: "opt_web", name: "网页文章", color: "4" }, { id: "opt_book", name: "书籍", color: "5" }, { id: "opt_video", name: "视频", color: "2" }, { id: "opt_paper", name: "论文", color: "6" }, { id: "opt_pod", name: "播客", color: "3" }] },
                { name: "状态", type: "select", options: [{ id: "opt_toread", name: "待看", color: "7" }, { id: "opt_reading", name: "在看", color: "4" }, { id: "opt_done", name: "已看", color: "8" }] },
                { name: "评分", type: "select", options: [{ id: "opt_r1", name: "⭐", color: "7" }, { id: "opt_r2", name: "⭐⭐", color: "7" }, { id: "opt_r3", name: "⭐⭐⭐", color: "3" }, { id: "opt_r4", name: "⭐⭐⭐⭐", color: "4" }, { id: "opt_r5", name: "⭐⭐⭐⭐⭐", color: "8" }] },
                { name: "作者/UP主", type: "text" },
                { name: "链接", type: "text" },
                { name: "收录日期", type: "date" }
            ])
        },
        {
            rowID: "20261130000003-card",
            supertag: "card",
            manual: JSON.stringify([
                { id: "index.toggleFlashcard", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false },
                { id: "index.setBlockAttribute", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false },
                { id: "index.visualEffect", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            auto: defaultCardConditional,
            schema: JSON.stringify([
                { name: "成熟度", type: "select", options: [{ id: "opt_seed", name: "Seedling", color: "3" }, { id: "opt_bud", name: "Budding", color: "4" }, { id: "opt_ever", name: "Evergreen", color: "8" }] },
                { name: "所属领域", type: "text" },
                { name: "创建日期", type: "date" }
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

export const BUILTIN_SUPERTAGS = new Set(["task", "project", "meeting", "source", "card"]);
