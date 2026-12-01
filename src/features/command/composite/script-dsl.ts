/**
 * composite/script-dsl.ts
 * 统一规则脚本 DSL：编辑器生成 / 基于工业级 Acorn AST 的双向鲁棒解析与多事件 Tab 支持
 */

import * as acorn from "acorn";

export interface RuleCommand {
    commandRef: string;
    params: Record<string, string>;
}

export interface EventScopeFilter {
    scope?: "children" | "descendants" | "self";
    filter?: "all" | "todo" | "list" | "doc" | "heading" | "paragraph" | "av";
    condition?: string;
}

export interface RuleScript {
    name: string;
    commands: RuleCommand[];
    /** Conditional 用：触发事件列表（空 = 不限） */
    events?: string[];
    scope?: "children" | "descendants" | "self";
    filter?: "all" | "todo" | "list" | "doc" | "heading" | "paragraph" | "av";
    condition?: string;
}

export interface MultiEventRuleScript {
    name: string;
    events: string[];
    eventCommandsMap: Record<string, RuleCommand[]>;
    eventConfigsMap?: Record<string, EventScopeFilter>;
}

/** 辅助函数：从一段 JS 文本中精准提取出所有的 dispatch("cmdId", {...}) 或 dispatch("cmdId") 调用 */
export function parseDispatchCallsFromText(text: string): RuleCommand[] {
    if (!text || typeof text !== "string" || !text.includes("dispatch")) return [];
    const commands: RuleCommand[] = [];
    const dispatchHeadRegex = /dispatch\(\s*["']([^"']+)["']/g;
    let match: RegExpExecArray | null;

    while ((match = dispatchHeadRegex.exec(text)) !== null) {
        const commandRef = match[1];
        const afterMatchIndex = dispatchHeadRegex.lastIndex;
        let params: Record<string, string> = {};

        const nextCommaIndex = text.indexOf(",", afterMatchIndex);
        const nextClosingParen = text.indexOf(")", afterMatchIndex);

        // 如果在遇到右括号之前存在逗号，说明有第二个参数（params 对象）
        if (nextCommaIndex !== -1 && (nextClosingParen === -1 || nextCommaIndex < nextClosingParen)) {
            const braceStart = text.indexOf("{", nextCommaIndex);
            if (braceStart !== -1 && (nextClosingParen === -1 || braceStart < nextClosingParen)) {
                let depth = 0, inStr = false, quote = "", end = -1;
                for (let j = braceStart; j < text.length; j++) {
                    const ch = text[j];
                    if (inStr) {
                        if (ch === "\\") { j++; continue; }
                        if (ch === quote) inStr = false;
                        continue;
                    }
                    if (ch === '"' || ch === "'" || ch === "`") { inStr = true; quote = ch; continue; }
                    if (ch === "{") depth++;
                    else if (ch === "}") {
                        depth--;
                        if (depth === 0) { end = j; break; }
                    }
                }
                if (end !== -1) {
                    try {
                        const jsonStr = text.slice(braceStart, end + 1);
                        params = JSON.parse(jsonStr);
                    } catch (_) {}
                }
            }
        }
        commands.push({ commandRef, params });
    }
    return commands;
}

/** 生成多事件分支规则脚本 (每个事件 Tab 专属逻辑) */
export function generateMultiEventRuleScript(
    name: string,
    eventCommandsMap: Record<string, { commandRef: string; params: Record<string, unknown> }[]>,
    eventConfigsMap?: Record<string, EventScopeFilter>
): string {
    const events = Object.entries(eventCommandsMap)
        .filter(([_, cmds]) => cmds && cmds.length > 0)
        .map(([ev]) => ev);
    if (events.length === 0) return "";

    const head: string[] = [];
    if (name.trim()) head.push(`// 名称: ${name}`);
    head.push(`// 事件: ${events.join(", ")}`);

    const blocks: string[] = [];
    for (const [ev, cmds] of Object.entries(eventCommandsMap)) {
        if (!cmds || cmds.length === 0) continue;
        const cfg = eventConfigsMap?.[ev];
        const hasScope = cfg?.scope && cfg.scope !== "self";
        const hasFilter = cfg?.filter && cfg.filter !== "all";
        const hasCond = cfg?.condition && cfg.condition.trim().length > 0;
        let metaComment = "";
        if (hasScope || hasFilter || hasCond) {
            const parts = [
                `Scope: ${cfg?.scope || "self"}`,
                `Filter: ${cfg?.filter || "all"}`
            ];
            if (hasCond) {
                parts.push(`Condition: ${cfg?.condition?.trim()}`);
            }
            metaComment = `        // [${parts.join(", ")}]\n`;
        }

        const lines = cmds.map(cmd => {
            const hasParams = cmd.params && Object.keys(cmd.params).length > 0;
            if (hasParams) {
                const paramsText = JSON.stringify(cmd.params || {}, null, 2);
                return `        await dispatch(${JSON.stringify(cmd.commandRef)}, ${paramsText});`;
            } else {
                return `        await dispatch(${JSON.stringify(cmd.commandRef)});`;
            }
        });
        blocks.push(`    if (${JSON.stringify([ev])}.includes(eventName)) {\n${metaComment}${lines.join("\n")}\n    }`);
    }

    if (blocks.length === 0) {
        return generateRuleScript(name, [], events);
    }

    const body = [
        `async ({ dispatch, state, eventName }) => {`,
        blocks.join("\n\n"),
        `}`
    ];

    return [...head, ...body].join("\n");
}

/** 单序列生成规程（兼容原有逻辑） */
export function generateRuleScript(
    name: string,
    commands: { commandRef: string; params: Record<string, unknown> }[],
    events?: string[]
): string {
    const lines = commands.map(cmd => {
        const hasParams = cmd.params && Object.keys(cmd.params).length > 0;
        if (hasParams) {
            const paramsText = JSON.stringify(cmd.params || {}, null, 2);
            return `    await dispatch(${JSON.stringify(cmd.commandRef)}, ${paramsText});`;
        } else {
            return `    await dispatch(${JSON.stringify(cmd.commandRef)});`;
        }
    });

    const head: string[] = [];
    if (name.trim()) head.push(`// 名称: ${name}`);
    if (events && events.length > 0) head.push(`// 事件: ${events.join(", ")}`);

    const body = events && events.length > 0
        ? [
            `async ({ dispatch, state, eventName }) => {`,
            `    if (${JSON.stringify(events)}.includes(eventName)) {`,
            ...lines.map(l => `        ${l.trim()}`),
            `    }`,
            `}`
        ]
        : [
            `async ({ dispatch, state, eventName }) => {`,
            ...lines,
            `}`
        ];
    return [...head, ...body].join("\n");
}

/**
 * 反向解析规则脚本为多事件映射 (基于 Acorn AST 语法树，保证 100% 语法精确度，彻底杜绝串台)
 */
export function parseMultiEventRuleScript(text: string): MultiEventRuleScript | null {
    if (!text || typeof text !== "string" || !text.includes("dispatch")) return null;

    const comments: any[] = [];
    let ast: any;
    try {
        ast = acorn.parse(text, {
            ecmaVersion: "latest",
            sourceType: "module",
            locations: true,
            ranges: true,
            onComment: comments
        });
    } catch (e) {
        console.warn("[ScriptDSL] Acorn parse failed, using fallback:", e);
        return parseMultiEventRuleScriptFallback(text);
    }

    let name = "";
    const declaredEvents: string[] = [];
    for (const c of comments) {
        const cText = c.value.trim();
        const nameMatch = cText.match(/^名称\s*:\s*(.+)$/);
        if (nameMatch) name = nameMatch[1].trim();
        const evMatch = cText.match(/^事件\s*:\s*(.+)$/);
        if (evMatch) {
            evMatch[1].split(/[,，]/).map(s => s.trim()).filter(Boolean).forEach(e => declaredEvents.push(e));
        }
    }

    // 查找顶层闭包的 BlockStatement
    let stmts: any[] = [];
    if (ast.body && ast.body.length > 0) {
        const top = ast.body[0];
        if (top.type === "ExpressionStatement") {
            const expr = top.expression;
            if (expr.type === "ArrowFunctionExpression" || expr.type === "FunctionExpression") {
                if (expr.body.type === "BlockStatement") {
                    stmts = expr.body.body;
                }
            }
        }
        if (stmts.length === 0 && top.type === "BlockStatement") {
            stmts = top.body;
        }
    }
    if (stmts.length === 0) {
        stmts = ast.body || [];
    }

    const eventCommandsMap: Record<string, RuleCommand[]> = {};
    const eventConfigsMap: Record<string, EventScopeFilter> = {};

    function extractStringValues(node: any): string[] {
        if (!node) return [];
        if (node.type === "Literal" && typeof node.value === "string") return [node.value];
        if (node.type === "ArrayExpression") {
            return (node.elements || [])
                .map((el: any) => (el && el.type === "Literal" && typeof el.value === "string" ? el.value : ""))
                .filter(Boolean);
        }
        return [];
    }

    function extractEventsFromIfTest(testNode: any): string[] {
        const events: string[] = [];
        if (!testNode) return events;
        // ["block_created"].includes(eventName)
        if (testNode.type === "CallExpression") {
            if (testNode.callee.type === "MemberExpression" && testNode.callee.property.name === "includes") {
                events.push(...extractStringValues(testNode.callee.object));
            }
        }
        // eventName === "tag_created" 或 "tag_created" === eventName
        else if (testNode.type === "BinaryExpression" && (testNode.operator === "===" || testNode.operator === "==")) {
            if (testNode.left.type === "Identifier" && testNode.left.name === "eventName") {
                events.push(...extractStringValues(testNode.right));
            } else if (testNode.right.type === "Identifier" && testNode.right.name === "eventName") {
                events.push(...extractStringValues(testNode.left));
            }
        }
        // 递归解析复合逻辑分支 (&& 或 ||)
        else if (testNode.type === "LogicalExpression") {
            events.push(...extractEventsFromIfTest(testNode.left));
            events.push(...extractEventsFromIfTest(testNode.right));
        }
        return events;
    }

    function extractDispatchCalls(stmtList: any[]): RuleCommand[] {
        const commands: RuleCommand[] = [];
        for (const s of stmtList) {
            let expr: any = null;
            if (s.type === "ExpressionStatement") expr = s.expression;
            if (expr && expr.type === "AwaitExpression") expr = expr.argument;
            if (expr && expr.type === "CallExpression") {
                const callee = expr.callee;
                if (callee.type === "Identifier" && callee.name === "dispatch") {
                    const args = expr.arguments;
                    if (args && args.length > 0 && args[0].type === "Literal" && typeof args[0].value === "string") {
                        const cmdRef = args[0].value;
                        let params: Record<string, string> = {};
                        if (args.length > 1) {
                            try {
                                const rawParams = text.slice(args[1].range[0], args[1].range[1]);
                                params = new Function(`return (${rawParams});`)();
                            } catch (_) {}
                        }
                        commands.push({ commandRef: cmdRef, params });
                    }
                }
            }
        }
        return commands;
    }

    let hasIfBranches = false;
    for (const stmt of stmts) {
        if (stmt.type === "IfStatement") {
            hasIfBranches = true;
            const ifEvents = extractEventsFromIfTest(stmt.test);
            const blockStmts = stmt.consequent.type === "BlockStatement" ? stmt.consequent.body : [stmt.consequent];
            const cmds = extractDispatchCalls(blockStmts);

            // 提取该 if 语句范围内的局部注释元数据
            const ifRange = stmt.range;
            const localComments = comments.filter(c => c.range && c.range[0] >= ifRange[0] && c.range[1] <= ifRange[1]);
            let cfg: EventScopeFilter | null = null;
            for (const c of localComments) {
                const metaMatch = c.value.match(/\[Scope:\s*([a-zA-Z_]+)(?:,\s*Filter:\s*([a-zA-Z_]+))?(?:,\s*Condition:\s*([^\]]+))?\]/i);
                if (metaMatch) {
                    let rawScope = metaMatch[1] || "children";
                    if (rawScope === "subtree" || rawScope === "full_scope" || rawScope === "current_doc" || rawScope === "inner_blocks") {
                        rawScope = "descendants";
                    }
                    cfg = {
                        scope: rawScope as any,
                        filter: (metaMatch[2] as any) || "all",
                        condition: metaMatch[3] ? metaMatch[3].trim() : undefined
                    };
                }
            }

            for (const ev of ifEvents) {
                eventCommandsMap[ev] = cmds;
                if (cfg) eventConfigsMap[ev] = cfg;
            }
        }
    }

    // 若无 if 分支且属于单事件，直接把主函数体当成该事件代码
    if (!hasIfBranches) {
        const directCmds = extractDispatchCalls(stmts);
        const singleEvent = declaredEvents[0] || "block_created";
        eventCommandsMap[singleEvent] = directCmds;
        for (const c of comments) {
            const metaMatch = c.value.match(/\[Scope:\s*([a-zA-Z_]+)(?:,\s*Filter:\s*([a-zA-Z_]+))?(?:,\s*Condition:\s*([^\]]+))?\]/i);
            if (metaMatch) {
                let rawScope = metaMatch[1] || "children";
                if (rawScope === "subtree" || rawScope === "full_scope" || rawScope === "current_doc" || rawScope === "inner_blocks") {
                    rawScope = "descendants";
                }
                eventConfigsMap[singleEvent] = {
                    scope: rawScope as any,
                    filter: (metaMatch[2] as any) || "all",
                    condition: metaMatch[3] ? metaMatch[3].trim() : undefined
                };
            }
        }
        if (!declaredEvents.includes(singleEvent)) {
            declaredEvents.push(singleEvent);
        }
    }

    const allEvents = Array.from(new Set([...declaredEvents, ...Object.keys(eventCommandsMap)]));
    return {
        name,
        events: allEvents,
        eventCommandsMap,
        eventConfigsMap
    };
}

/** 容错兜底解析器（仅在 JS 语法严重畸变导致 AST 解析失败时代替） */
function parseMultiEventRuleScriptFallback(text: string): MultiEventRuleScript | null {
    if (!text || typeof text !== "string" || !text.includes("dispatch")) return null;
    const nameMatch = text.match(/\/\/\s*名称\s*:\s*(.+)/);
    const name = nameMatch ? nameMatch[1].trim() : "";
    const eventsSet = new Set<string>();
    const eventsMatch = text.match(/\/\/\s*事件\s*:\s*(.+)/);
    if (eventsMatch) {
        eventsMatch[1].split(/[,，]/).map(s => s.trim()).filter(Boolean).forEach(e => eventsSet.add(e));
    }
    const events = Array.from(eventsSet);
    const eventCommandsMap: Record<string, RuleCommand[]> = {};
    for (const ev of events) {
        eventCommandsMap[ev] = [];
    }
    return { name, events, eventCommandsMap, eventConfigsMap: {} };
}

export function parseRuleScript(text: string): RuleScript | null {
    if (!text || typeof text !== "string" || !text.includes("dispatch")) return null;

    const nameMatch = text.match(/\/\/\s*名称\s*:\s*(.+)/);
    const extractedName = nameMatch ? nameMatch[1].trim() : "";

    const multi = parseMultiEventRuleScript(text);
    if (multi && multi.events.length > 0) {
        const allCmds: RuleCommand[] = [];
        for (const cmds of Object.values(multi.eventCommandsMap)) {
            cmds.forEach(c => allCmds.push(c));
        }
        return {
            name: extractedName || multi.name,
            commands: allCmds,
            events: multi.events
        };
    }

    const directCmds = parseDispatchCallsFromText(text);
    return {
        name: extractedName || (multi ? multi.name : ""),
        commands: directCmds,
        events: []
    };
}
