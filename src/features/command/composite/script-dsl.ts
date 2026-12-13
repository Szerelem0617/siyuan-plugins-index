/**
 * composite/script-dsl.ts
 * 统一规则脚本 DSL：单序列命令脚本的生成与 dispatch 调用提取
 */

export interface RuleCommand {
    commandRef: string;
    params: Record<string, string>;
}

export interface RuleScript {
    name: string;
    commands: RuleCommand[];
    events?: string[];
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

/** 生成单序列复合命令脚本 */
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
        }
        return `    await dispatch(${JSON.stringify(cmd.commandRef)});`;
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

/** 解析单序列复合命令脚本 */
export function parseRuleScript(text: string): RuleScript | null {
    if (!text || typeof text !== "string" || !text.includes("dispatch")) return null;
    const nameMatch = text.match(/\/\/\s*名称\s*:\s*(.+)/);
    return {
        name: nameMatch ? nameMatch[1].trim() : "",
        commands: parseDispatchCallsFromText(text),
        events: []
    };
}
