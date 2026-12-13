/**
 * supertag-rules.ts
 * Supertag 统一规则模型（合并 Manual 手动动作与 Auto 自动触发）
 *
 * 每条规则只描述两件事：
 * 1. When（怎么触发）：manual（手动入口）或 6 种自动事件 + 可选范围/过滤/条件
 * 2. Do（做什么）：统一的 script（1 步或多步 dispatch 序列，由 runRuleScript 执行）
 */

import { dispatchCommand, type CommandContext, type DispatchResult } from "../command-dispatcher";
import { runRuleScript } from "../composite/engine";
import { parseDispatchCallsFromText } from "../composite/script-dsl";
import { commandRegistry } from "../registry/command-registry";

export type AutoTriggerType =
    | "tag_created"
    | "tag_removed"
    | "block_created"
    | "block_content_changed"
    | "block_attribute_changed"
    | "task_completed";

export type SupertagRuleTrigger = "manual" | AutoTriggerType;

export interface SupertagRule {
    id: string;
    trigger: SupertagRuleTrigger;
    /** 手动动作显示名称（如 "🚀 立项为项目"） */
    name?: string;
    /** 手动触发入口 */
    showInSlash?: boolean;
    showInMenu?: boolean;
    showInButton?: boolean;
    showInVirtualButton?: boolean;
    /** 自动触发范围（仅 block_created 使用） */
    scope?: "self" | "children" | "descendants";
    /** 自动触发内容类型过滤（仅 block_created 使用） */
    filter?: string;
    /** 条件表达式（manual 控制显示条件，auto 控制触发条件） */
    condition?: string;
    /** 执行脚本（由 dispatch(...) 语句组成，交由 runRuleScript 执行） */
    script: string;
}

export const AUTO_TRIGGER_OPTIONS: { id: AutoTriggerType; label: string; icon: string }[] = [
    { id: "tag_created", label: "添加标签时", icon: "⚡" },
    { id: "tag_removed", label: "移除标签时", icon: "🗑️" },
    { id: "block_created", label: "新内容创建时", icon: "➕" },
    { id: "block_content_changed", label: "内容变动时", icon: "✍️" },
    { id: "block_attribute_changed", label: "属性变动时", icon: "🏷️" },
    { id: "task_completed", label: "任务完成时", icon: "☑" }
];

export const CREATED_SCOPE_OPTIONS: { id: "children" | "descendants"; label: string; shortLabel: string; desc: string }[] = [
    { id: "children", label: "直接子级", shortLabel: "直接子级", desc: "仅同维度直接下属（标题一级子块 / 容器一级子块 / 页面直属子文档）" },
    { id: "descendants", label: "本页全部后代", shortLabel: "后代内", desc: "包含所有层级后代（页面正文全部内容 / 标题大纲下全部子孙块）" }
];

export const FILTER_OPTIONS: { id: string; label: string; icon: string }[] = [
    { id: "all", label: "任意内容", icon: "🌐" },
    { id: "list", label: "列表项", icon: "📝" },
    { id: "todo", label: "待办任务", icon: "☑" },
    { id: "heading", label: "各级标题", icon: "📑" },
    { id: "paragraph", label: "文本段落", icon: "✍️" },
    { id: "doc", label: "子文档/页面", icon: "📄" },
    { id: "av", label: "属性视图", icon: "📊" }
];

export function createRuleId(): string {
    return `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function createManualRule(name = "新建动作", script = ""): SupertagRule {
    return {
        id: createRuleId(),
        trigger: "manual",
        name,
        showInSlash: true,
        showInMenu: true,
        showInButton: false,
        showInVirtualButton: false,
        condition: "",
        script
    };
}

export function createAutoRule(trigger: AutoTriggerType, script = ""): SupertagRule {
    return {
        id: createRuleId(),
        trigger,
        scope: trigger === "block_created" ? "children" : "self",
        filter: "all",
        condition: "",
        script
    };
}

export function parseSupertagRules(raw: string): SupertagRule[] {
    const text = String(raw || "").trim();
    if (!text) return [];
    try {
        const parsed = JSON.parse(text);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .filter((item: any) => item && typeof item === "object" && typeof item.trigger === "string")
            .map((item: any) => ({
                id: String(item.id || createRuleId()),
                trigger: item.trigger as SupertagRuleTrigger,
                name: item.name ? String(item.name) : undefined,
                showInSlash: item.trigger === "manual" ? (item.showInSlash !== false) : undefined,
                showInMenu: item.trigger === "manual" ? (item.showInMenu !== false) : undefined,
                showInButton: item.trigger === "manual" ? Boolean(item.showInButton) : undefined,
                showInVirtualButton: item.trigger === "manual" ? Boolean(item.showInVirtualButton) : undefined,
                scope: item.scope ? String(item.scope) as any : (item.trigger === "block_created" ? "children" : undefined),
                filter: item.filter ? String(item.filter) : undefined,
                condition: item.condition ? String(item.condition).trim() : "",
                script: String(item.script || "")
            }));
    } catch {
        return [];
    }
}

export function serializeSupertagRules(rules: SupertagRule[]): string {
    return JSON.stringify(rules || []);
}

/** 人类可读的触发摘要（用于规则列表卡片） */
export function summarizeRuleTrigger(rule: SupertagRule): { icon: string; title: string; meta: string } {
    if (rule.trigger === "manual") {
        const entries: string[] = [];
        if (rule.showInSlash) entries.push(";;");
        if (rule.showInMenu) entries.push("菜单");
        if (rule.showInButton) entries.push("块按钮");
        if (rule.showInVirtualButton) entries.push("悬浮按钮");
        const metaParts = [entries.length > 0 ? entries.join(" / ") : "未开启入口"];
        if (rule.condition) metaParts.push(`条件: ${rule.condition}`);
        return {
            icon: "🔘",
            title: `手动：${rule.name || "未命名动作"}`,
            meta: metaParts.join(" · ")
        };
    }

    const opt = AUTO_TRIGGER_OPTIONS.find(o => o.id === rule.trigger);
    const icon = opt?.icon || "⚡";
    let title = `当：${opt?.label || rule.trigger}`;
    if (rule.trigger === "block_created") {
        const scopeLabel = CREATED_SCOPE_OPTIONS.find(s => s.id === rule.scope)?.shortLabel || "直接子级";
        const filterLabel = FILTER_OPTIONS.find(f => f.id === (rule.filter || "all"))?.label || "任意内容";
        title = `当：${scopeLabel}新建「${filterLabel}」时`;
    }
    const meta = rule.condition ? `仅当 ${rule.condition}` : "";
    return { icon, title, meta };
}

/** 人类可读的执行步骤摘要（用于规则列表卡片） */
export function summarizeRuleSteps(script: string): string {
    const calls = parseDispatchCallsFromText(script || "");
    if (calls.length === 0) return "尚未添加步骤";
    return calls.map(c => {
        const def = commandRegistry.getCommand(c.commandRef);
        const label = def?.name || c.commandRef;
        const firstParam = Object.entries(c.params || {}).find(([k, v]) => k !== "id" && String(v || "").trim());
        if (firstParam) {
            const val = String(firstParam[1]).trim();
            const shortVal = val.length > 22 ? val.slice(0, 22) + "…" : val;
            return `${label}（${shortVal}）`;
        }
        return label;
    }).join("  →  ");
}

/** 统一手动命令执行器：支持内联 script（规则动作）与传统 commandRef */
export async function executeSupertagCommand(
    entry: { commandRef?: string; inputMapping?: string; script?: string },
    context: CommandContext
): Promise<DispatchResult> {
    if (entry.script && entry.script.trim()) {
        const res = await runRuleScript(entry.script, context, "manual");
        return {
            success: res.success,
            detail: res.detail
        };
    }
    if (entry.commandRef) {
        return dispatchCommand(entry.commandRef, entry.inputMapping || "", context);
    }
    return { success: false, detail: "No command or script configured" };
}
