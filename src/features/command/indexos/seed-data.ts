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

    rows.push({
        rowID: "20261208123800-blk2pag",
        label: "📄 块页面化并原位嵌入",
        commandID: "index.composite.blockToPageEmbed",
        inputMapping: "{}",
        outputMapping: "{}",
        composite: defaultBlockToPageEmbedComposite
    });

    return rows;
}

const defaultBlockToPageEmbedComposite = `// 名称: 块页面化并原位嵌入
async ({ dispatch, state }) => {
    const pageStep = await dispatch("index.insertContentBelow", {
        "id": "{{doc.id}}",
        "data": "{{self.content}}",
        "pageInsertMode": "child_doc"
    });
    const targetDocId = pageStep?.id || state.vars?.id;
    if (!targetDocId) return;
    await dispatch("index.insertContentBelow", {
        "id": "{{block_id}}",
        "data": "{{select * from blocks where id='{{block_id}}'}}"
    });
    await dispatch("index.moveContent", {
        "id": "{{block_id}}",
        "target": targetDocId,
        "position": "top",
        "includeHeadingChildren": true
    });
}`;

const defaultTaskConditional = `// [打上标签时] -> ☑ 转换为任务
// [移除标签时] -> ☑ 清空任务状态
// [任务完成时] -> 🎆 视觉特效 (烟花)

async ({ dispatch, state, eventName }) => {
    if (eventName === "tag_created") {
        await dispatch("index.updateBlockAttribute", { attrs: "global.task: pending" });
    }
    if (eventName === "tag_removed") {
        await dispatch("index.updateBlockAttribute", { attrs: "global.task: " });
    }
    if (eventName === "task_completed") {
        await dispatch("index.visualEffect", { type: "fireworks" });
        await dispatch("index.updateBlockAttribute", { attrs: "completed-at: {{date}} {{time}}" });
    }
}`;

const defaultProjectConditional = `// 名称: #project 级联任务标记与复盘子文档
// 事件: tag_created, block_created

async ({ dispatch, state, eventName, context }) => {
    if (eventName === "tag_created") {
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

/** Layer 3 种子行：内置 Supertag 及其绑定 */
export function getSeedSupertagRows(): SeedSupertagRow[] {
    return [
        {
            rowID: "20260526204605-v11e2ta",
            supertag: "task",
            scope: "both",
            sortOrder: 50,
            manual: JSON.stringify([
                { id: "index.updateBlockAttribute", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false },
                { id: "index.visualEffect", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            auto: defaultTaskConditional,
            schema: JSON.stringify([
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
            manual: JSON.stringify([
                { id: "index.openTarget", buttonLabel: "📂 打开项目复盘页", params: { id: "{{var.createdblock}}" }, showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false },
                { id: "index.updateBlockAttribute", buttonLabel: "🎉 标记项目完成", params: { attrs: "status: Completed" }, showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            auto: defaultProjectConditional,
            schema: JSON.stringify([
                { name: "status", type: "select", options: [{ id: "opt_plan", name: "Planning", color: "7" }, { id: "opt_prog", name: "Active", color: "4" }, { id: "opt_pause", name: "Paused", color: "3" }, { id: "opt_comp", name: "Completed", color: "8" }] },
                { name: "progress", type: "number" },
                { name: "owner", type: "text" }
            ]),
            defaults: JSON.stringify([
                { tagPattern: "", defaults: { status: "Active" } }
            ])
        },
        {
            rowID: "20261130000001-meeting",
            supertag: "meeting",
            scope: "entity",
            sortOrder: 30,
            manual: JSON.stringify([
                { id: "index.insertContentBelow", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false },
                { id: "index.updateBlockAttribute", showInSlash: true, showInMenu: true, showInButton: false, showInVirtualButton: false }
            ]),
            auto: defaultMeetingConditional,
            schema: JSON.stringify([
                { name: "date", type: "date" },
                { name: "attendees", type: "text" },
                { name: "type", type: "select", options: [{ id: "opt_reg", name: "Regular", color: "4" }, { id: "opt_rev", name: "Review", color: "2" }, { id: "opt_1on1", name: "1on1", color: "5" }, { id: "opt_adhoc", name: "Adhoc", color: "7" }] }
            ]),
            defaults: JSON.stringify([
                { tagPattern: "", defaults: { date: "{{date}}" } }
            ])
        },
        {
            rowID: "20261130000002-source",
            supertag: "source",
            scope: "entity",
            sortOrder: 20,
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
            scope: "entity",
            sortOrder: 40,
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
