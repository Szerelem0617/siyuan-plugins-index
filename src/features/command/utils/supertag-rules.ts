/**
 * supertag-rules.ts
 * Supertag 统一动作/规则模型（Do + Multi-Trigger When）
 *
 * 每条规则只描述两件事：
 * 1. Do（做什么）：统一的 script（1 步或多步 dispatch 序列，由 runRuleScript 执行）
 * 2. When（怎么触发）：支持多选触发方式（manual 手动入口 + 6 种自动事件）+ 可选范围/过滤/条件
 *    - 每个 Supertag 最多 1 条规则可开启 pinToTag（固定到标签胶囊内作为快捷按钮）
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
    /** 动作名称（如 "🚀 立项为项目"） */
    name?: string;
    /** 多选触发方式（默认 ["manual"]） */
    triggers: SupertagRuleTrigger[];
    /** 手动触发入口（仅 triggers 包含 "manual" 时生效） */
    showInSlash?: boolean;
    showInMenu?: boolean;
    showInButton?: boolean;
    /** 固定到 Supertag 胶囊内作为唯一快捷按钮（每个 Supertag 最多 1 个） */
    pinToTag?: boolean;
    /** 固定到标签胶囊时的极短文案/图标（如 "🚀" 或 "🚀立项"） */
    tagButtonLabel?: string;
    /** 自动触发范围（仅 triggers 包含 "block_created" 时生效） */
    scope?: "self" | "children" | "descendants";
    /** scope === "children" 时是否同时继承监听子孙后代文档（仅推荐用于 Root 根文档） */
    includeDescendantDocs?: boolean;
    /** 自动触发内容类型过滤（仅 triggers 包含 "block_created" 时生效） */
    filter?: string;
    /** 条件表达式（控制手动按钮显隐或自动事件触发前置门禁） */
    condition?: string;
    /** 适用标签列表（留空表示主 Tag 与全部 Subtag 均生效；配合 targetMode 使用） */
    targetTags?: string[];
    /** 适用标签匹配模式：include = 仅列表内生效（默认）；exclude = 排除列表内，其余含未来新增 Subtag 均自动继承 */
    targetMode?: "include" | "exclude";
    /** 执行脚本（由 dispatch(...) 语句组成，交由 runRuleScript 执行） */
    script: string;
}

/** 统一判断某条规则是否适用于给定标签列表（留空 targetTags = 全部继承） */
export function doesRuleMatchTags(
    rule: { targetTags?: string[]; targetMode?: "include" | "exclude" },
    tags: string[]
): boolean {
    const targets = (rule.targetTags || [])
        .map(t => String(t || "").replace(/^#+/, "").trim().toLowerCase())
        .filter(Boolean);
    if (targets.length === 0) return true;
    const normalizedBlockTags = tags
        .map(t => String(t || "").replace(/^#+/, "").trim().toLowerCase())
        .filter(Boolean);
    const hasHit = normalizedBlockTags.some(t => targets.includes(t));
    return rule.targetMode === "exclude" ? !hasHit : hasHit;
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

/** 创建默认规则：默认手动触发（;; 面板 + 标签菜单） */
export function createDefaultRule(name = "", script = ""): SupertagRule {
    return {
        id: createRuleId(),
        name,
        triggers: ["manual"],
        showInSlash: true,
        showInMenu: true,
        showInButton: false,
        pinToTag: false,
        tagButtonLabel: "",
        scope: "children",
        includeDescendantDocs: false,
        filter: "all",
        condition: "",
        script
    };
}

/** 从动作名推导极短的标签按钮默认文案（优先取图标+2字，最多4字符） */
export function deriveShortTagButtonLabel(name?: string, explicit?: string): string {
    const custom = String(explicit || "").trim();
    if (custom) return custom;
    const raw = String(name || "").replace(/\s+/g, "").trim();
    if (!raw) return "⚡";
    const chars = Array.from(raw);
    return chars.slice(0, 3).join("").trim() || "⚡";
}

export function parseSupertagRules(raw: string): SupertagRule[] {
    const text = String(raw || "").trim();
    if (!text) return [];
    try {
        const parsed = JSON.parse(text);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .filter((item: any) => item && typeof item === "object" && (Array.isArray(item.triggers) || typeof item.trigger === "string"))
            .map((item: any) => {
                const triggers: SupertagRuleTrigger[] = Array.isArray(item.triggers)
                    ? item.triggers.filter((t: any) => typeof t === "string" && t.trim())
                    : (typeof item.trigger === "string" ? [item.trigger as SupertagRuleTrigger] : ["manual"]);
                const hasManual = triggers.includes("manual");
                const hasBlockCreated = triggers.includes("block_created");
                return {
                    id: String(item.id || createRuleId()),
                    name: item.name ? String(item.name) : undefined,
                    triggers: triggers.length > 0 ? triggers : ["manual"],
                    showInSlash: hasManual ? (item.showInSlash !== false) : Boolean(item.showInSlash),
                    showInMenu: hasManual ? (item.showInMenu !== false) : Boolean(item.showInMenu),
                    showInButton: Boolean(item.showInButton),
                    pinToTag: Boolean(item.pinToTag),
                    tagButtonLabel: item.tagButtonLabel ? String(item.tagButtonLabel).trim() : "",
                    scope: item.scope ? String(item.scope) as any : (hasBlockCreated ? "children" : "self"),
                    includeDescendantDocs: item.scope === "children" || (!item.scope && hasBlockCreated)
                        ? Boolean(item.includeDescendantDocs)
                        : false,
                    filter: item.filter ? String(item.filter) : "all",
                    condition: item.condition ? String(item.condition).trim() : "",
                    ...(Array.isArray(item.targetTags) && item.targetTags.length > 0
                        ? {
                            targetTags: Array.from(new Set(
                                item.targetTags
                                    .map((t: any) => String(t || "").replace(/^#+/, "").trim().toLowerCase())
                                    .filter(Boolean)
                            )),
                            ...(item.targetMode === "exclude" ? { targetMode: "exclude" as const } : {})
                        }
                        : {}),
                    script: String(item.script || "")
                };
            });
    } catch {
        return [];
    }
}

export function serializeSupertagRules(rules: SupertagRule[]): string {
    return JSON.stringify(rules || []);
}

/** 人类可读的触发摘要（用于规则列表卡片与折叠条） */
export function summarizeRuleTrigger(rule: SupertagRule): { icon: string; title: string; meta: string } {
    const triggers = rule.triggers || [];
    const hasManual = triggers.includes("manual");
    const autoTriggers = triggers.filter(t => t !== "manual") as AutoTriggerType[];

    const parts: string[] = [];
    if (hasManual) {
        const entries: string[] = [];
        if (rule.showInSlash) entries.push(";;");
        if (rule.showInMenu) entries.push("菜单");
        if (rule.pinToTag) entries.push(`标签按钮「${deriveShortTagButtonLabel(rule.name, rule.tagButtonLabel)}」`);
        if (rule.showInButton) entries.push("块按钮");
        parts.push(`手动(${entries.length > 0 ? entries.join(" / ") : "无入口"})`);
    }

    for (const ev of autoTriggers) {
        if (ev === "block_created") {
            const scopeLabel = rule.scope === "children" && rule.includeDescendantDocs
                ? "子孙文档"
                : (CREATED_SCOPE_OPTIONS.find(s => s.id === rule.scope)?.shortLabel || "直接子级");
            const filterLabel = FILTER_OPTIONS.find(f => f.id === (rule.filter || "all"))?.label || "任意内容";
            parts.push(`${scopeLabel}新建「${filterLabel}」时`);
        } else {
            const opt = AUTO_TRIGGER_OPTIONS.find(o => o.id === ev);
            parts.push(opt?.label || ev);
        }
    }

    const icon = hasManual ? (rule.pinToTag ? "📌" : "🔘") : (AUTO_TRIGGER_OPTIONS.find(o => o.id === autoTriggers[0])?.icon || "⚡");
    const title = rule.name?.trim()
        || (autoTriggers.length > 0 ? parts.join(" + ") : "未命名动作");
    const metaParts: string[] = [];
    if (rule.targetTags && rule.targetTags.length > 0) {
        const shortNames = rule.targetTags.map(t => {
            const parts = t.split(/[\.\/]/);
            return parts.length > 1 ? parts.slice(1).join(".") : `#${t}`;
        });
        metaParts.push(`${rule.targetMode === "exclude" ? "排除" : "仅"} ${shortNames.join(", ")}`);
    }
    if (rule.name?.trim() && parts.length > 0) metaParts.push(parts.join(" + "));
    if (rule.condition) metaParts.push(`仅当 ${rule.condition}`);

    return {
        icon,
        title,
        meta: metaParts.join(" · ")
    };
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
