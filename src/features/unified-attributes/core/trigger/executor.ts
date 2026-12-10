/**
 * trigger/executor.ts
 *
 * 超级标签条件触发执行器 (双实体上下文装配、TS 动态沙箱执行与命令调度)
 */

import { post } from "../../../../shared/api-client/request";
import { COMMAND_BINDINGS } from "../../../command/registration";
import { dispatchCommand, type CommandContext } from "../../../command/command-dispatcher";
import type { TransactionBatcher } from "../../../command/dispatcher/tx-batcher";
import { resolveTargetElement } from "../../../command/utils/command-helpers";
import { executeTsScript } from "../supertag-sandbox";
import { expandAttrsToVars } from "../attr-key-resolver";
import { parseConditionalString } from "./parser";
import { querySupertagRuleScript } from "./rule-query";
import { TriggerEventName } from "./types";

export async function triggerConditionalCommands(
    blockId: string, 
    cleanTag: string, 
    eventName: TriggerEventName,
    extraContext?: { targetBlockId?: string; hostBlockId?: string; txBatcher?: TransactionBatcher }
): Promise<void> {
    try {
        const conditionalVal = await querySupertagRuleScript(cleanTag);
        if (!conditionalVal) return;

        const hostId = extraContext?.hostBlockId || blockId;
        const targetId = extraContext?.targetBlockId || blockId;

        const doc = document;
        const targetEl = resolveTargetElement(targetId);
        const hostEl = hostId !== targetId ? resolveTargetElement(hostId) : targetEl;
        const blockEl = targetEl || hostEl || doc.createElement("div");
        if (blockEl && !blockEl.getAttribute("data-node-id")) {
            blockEl.setAttribute("data-node-id", targetId);
        }

        const protyle = (window as any).siyuan?.ws?.protyle || null;
        const pipelineVars: Record<string, any> = {};

        // 1. 自动预加载属性到 pipelineVars 中（活体 DOM 直接读取，避免为每个新建块额外发一次 getBlockAttrs 往返）
        try {
            let attrs: Record<string, string> = {};
            if (targetEl && targetEl.isConnected && !targetEl.classList.contains("protyle-title")) {
                for (const attr of Array.from(targetEl.attributes)) {
                    if (attr.name.startsWith("custom-") || attr.name === "name" || attr.name === "alias" || attr.name === "memo") {
                        attrs[attr.name] = attr.value;
                    }
                }
            } else {
                const attrRes = await post("/api/attr/getBlockAttrs", { id: targetId });
                attrs = attrRes?.data || attrRes || {};
            }
            if (attrs && typeof attrs === "object") {
                expandAttrsToVars(attrs, pipelineVars, [cleanTag]);
            }
            const taskVal = pipelineVars["task.status"] || pipelineVars["status"] || (eventName === "task_completed" ? "true" : "false");
            pipelineVars["status"] = pipelineVars["status"] ?? taskVal;
            pipelineVars["task_status"] = taskVal;
            pipelineVars["completed"] = taskVal;

            // 注入双实体标准化上下文参数
            pipelineVars["target_id"] = targetId;
            pipelineVars["block_id"] = targetId;
            pipelineVars["id"] = targetId;
            pipelineVars["host_id"] = hostId;
            pipelineVars["project_id"] = hostId;
        } catch (e) {
            console.warn(`[Supertag-Trigger] Failed to pre-load block attributes for ${targetId}:`, e);
        }

        const context: CommandContext = {
            blockEl,
            protyleEl: protyle?.element || null,
            supertag: cleanTag,
            vars: pipelineVars,
            executionMode: "background",
            txBatcher: extraContext?.txBatcher
        };

        // 2. 判定是否为原生 TS/JS 动态脚本模式
        const isTsScript = conditionalVal.includes("async") || conditionalVal.includes("dispatch(") || (conditionalVal.includes("=>") && !conditionalVal.includes("->"));
        if (isTsScript) {
            await executeTsScript(conditionalVal, context, eventName);
            return;
        }

        // 3. 结构化命令管道解析
        const rules = parseConditionalString(conditionalVal);
        const targetRule = rules.find(r => r.event === eventName);

        if (targetRule && targetRule.commands.length > 0) {
            for (const cmdObj of targetRule.commands) {
                const cmdLabel = cmdObj.labelOrId;
                const cmdInfo = COMMAND_BINDINGS[cmdLabel];
                const commandRef = cmdInfo?.commandRef || cmdLabel;

                try {
                    const dispatchRes = await dispatchCommand(commandRef, null, context, {
                        manual: cmdObj.args || {},
                        commandDb: cmdInfo?.inputMapping || ""
                    });
                    if (!dispatchRes.success || dispatchRes.continue === false || dispatchRes.value === false || dispatchRes.status === "break") {
                        break;
                    }
                } catch (cmdErr) {
                    console.error(`[Supertag-Trigger] Failed to dispatch command: ${cmdLabel}`, cmdErr);
                    break;
                }
            }
        }
    } catch (e) {
        console.error(`[Supertag-Trigger] Error triggering ${eventName} commands:`, e);
    }
}
