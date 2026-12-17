/**
 * composite/engine.ts
 * 统一规则脚本执行器（RuleEngine）
 *
 * Conditional 列 / 全局后台任务 / 复合命令 (Composite) 共用同一脚本工件与同一沙箱环境：
 *   env = { dispatch, state: { vars }, delay, context, eventName }
 *
 * - dispatch()：调用任意已注册命令；成功后把出参（规范 key + 用户别名）写入参数池 state.vars；
 * - state.vars：平坦参数池（用户别名为键），模板 {{name}} / {{block_id}} 等环境变量照常解析；
 * - 优先级：#1 脚本内联参数（manual）> #3 Command-DB paramMapping > 变量解析内嵌。
 */

import { dispatchCommand, type CommandContext, type DispatchResult } from "../command-dispatcher";
import { post } from "../../../shared/api-client/request";
import { TransactionBatcher } from "../dispatcher/tx-batcher";
import { getBlockId } from "../utils/context-extractor";
import { commandStore } from "../store/command-store";

/** 按 commandRef 在 CommandStore 中读取默认入参 */
export function findCommandDbInputMapping(commandRef: string): string {
    const entity = commandStore.get(commandRef);
    if (!entity?.defaultInput || Object.keys(entity.defaultInput).length === 0) return "";
    return JSON.stringify(entity.defaultInput);
}

/** 读取 CommandStore 中的出参别名映射（{ 规范key: 别名 }） */
function parseOutputMapping(commandRef: string): Record<string, string> {
    const entity = commandStore.get(commandRef);
    return entity?.defaultOutput ? { ...entity.defaultOutput } : {};
}

/** dispatch 成功后把出参写入参数池（规范 key + var.用户别名） */
function exportToPool(vars: Record<string, any>, commandId: string, res: DispatchResult) {
    if (res.id) {
        vars.id = res.id;
        vars["var.id"] = res.id;
    }
    if (res.value !== undefined) {
        if (typeof res.value === "object" && res.value !== null) {
            for (const [k, v] of Object.entries(res.value)) {
                vars[k] = v;
                vars[`var.${k}`] = v;
            }
        } else {
            vars.value = res.value;
            vars["var.value"] = res.value;
        }
    }
    const mapping = parseOutputMapping(commandId);
    for (const [canonical, alias] of Object.entries(mapping)) {
        if (alias && vars[canonical] !== undefined) {
            vars[`var.${alias}`] = vars[canonical];
        }
    }
}

export interface RuleRunResult {
    success: boolean;
    vars: Record<string, any>;
    returnValue?: unknown;
    detail?: string;
}

/**
 * 执行统一规则脚本。
 * @param script    脚本正文（编辑器生成的 DSL 或手写 TS）
 * @param context   命令上下文（blockEl / protyleEl / vars）
 * @param eventName 触发事件名（Conditional 使用，如 tag_created）
 * @param params    已解析的命令入参（供 user.* 脚本通过 params.xxx 读取）
 */
export async function runRuleScript(
    script: string,
    context: CommandContext,
    eventName = "",
    params: Record<string, unknown> = {}
): Promise<RuleRunResult> {
    const ownedBatcher = context.txBatcher ? null : new TransactionBatcher({ suppressEcho: true });
    const txBatcher = context.txBatcher || ownedBatcher!;
    try {
        const vars: Record<string, any> = { ...(context.vars || {}) };
        const initialBlockId = context.blockId || getBlockId(context);
        if (initialBlockId && !vars.block_id) {
            vars.block_id = initialBlockId;
        }

        const dispatch = async (commandId: string, params?: any): Promise<DispatchResult> => {
            if (params && params.delayMs) {
                const ms = Number(params.delayMs);
                if (!isNaN(ms) && ms > 0) {
                    console.log(`[RuleEngine] Step ${commandId} 预设延时 ${ms} ms...`);
                    await delay(ms);
                }
            }
            if ((commandId === "index.visualEffect" || commandId === "index.openTarget") && txBatcher.hasPending()) {
                await txBatcher.flush();
            }
            const commandDb = findCommandDbInputMapping(commandId);
            const res = await dispatchCommand(commandId, null, { ...context, vars, txBatcher }, {
                manual: params || {},
                commandDb
            });
            if (!res.success) {
                throw new Error(res.detail || `Command ${commandId} failed`);
            }
            exportToPool(vars, commandId, res);
            return res;
        };

        const delay = (ms: number | string) => {
            let numMs = typeof ms === "number" ? ms : 0;
            if (typeof ms === "string") {
                if (ms.endsWith("s")) numMs = parseFloat(ms) * 1000;
                else if (ms.endsWith("m")) numMs = parseFloat(ms) * 60 * 1000;
                else numMs = parseFloat(ms);
            }
            return new Promise(resolve => setTimeout(resolve, numMs));
        };

        let body = script.trim();
        // 剥离首部可能存在的单行或多行注释（如 // 名称: xxx 或 /* ... */）
        const strippedBody = body.replace(/^\s*(\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*/, "").trim();

        if (
            strippedBody.startsWith("async ({") ||
            strippedBody.startsWith("async (") ||
            strippedBody.startsWith("({") ||
            strippedBody.startsWith("async function") ||
            strippedBody.startsWith("function")
        ) {
            body = `return (${strippedBody})(arguments[0]);`;
        } else {
            body = `return (async ({ dispatch, post, params, state, delay, context, eventName }) => {\n${body}\n})(arguments[0]);`;
        }

        const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
        const fn = new AsyncFunction("env", body);
        const env = {
            dispatch,
            post,
            params,
            state: { vars },
            delay,
            context,
            eventName
        };
        console.log("[RuleEngine] 🚀 开始执行规则脚本, 携带 context:", { blockId: context.blockId, geometry: context.geometry });
        const returnValue = await fn(env);
        if (ownedBatcher) {
            await ownedBatcher.flush();
        }

        if (returnValue && typeof returnValue === "object" && !Array.isArray(returnValue)) {
            for (const [k, v] of Object.entries(returnValue as Record<string, unknown>)) {
                vars[k] = v;
                vars[`var.${k}`] = v;
            }
        }

        context.vars = { ...context.vars, ...vars };
        return { success: true, vars, returnValue };
    } catch (err) {
        console.error("[RuleEngine] script error:", err);
        return { success: false, vars: context.vars || {}, detail: String(err) };
    }
}
