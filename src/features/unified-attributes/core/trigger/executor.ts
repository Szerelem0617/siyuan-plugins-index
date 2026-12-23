/**
 * trigger/executor.ts
 *
 * 超级标签条件触发执行器 (双实体上下文装配、条件断言与统一规则脚本执行)
 */

import { post } from "../../../../shared/api-client/request";
import type { CommandContext } from "../../../command/command-dispatcher";
import { runRuleScript } from "../../../command/composite/engine";
import type { TransactionBatcher } from "../../../command/dispatcher/tx-batcher";
import { resolveTargetElement } from "../../../command/utils/command-helpers";
import { expandAttrsToVars } from "../attr-key-resolver";
import { evaluateCondition } from "../condition-evaluator";
import { doesRuleMatchTags } from "../../../command/utils/supertag-rules";
import { querySupertagRules } from "./rule-query";
import { TriggerEventName } from "./types";

export async function triggerConditionalCommands(
    blockId: string,
    cleanTag: string,
    eventName: TriggerEventName,
    extraContext?: {
        targetBlockId?: string;
        hostBlockId?: string;
        txBatcher?: TransactionBatcher;
        ruleId?: string;
        relativeDepth?: number;
        docDepth?: number;
        /** 同族切换时被替换掉的旧标签：tag_created 仅触发增量命中的规则（跳过旧标签已命中过的规则） */
        replacedTags?: string[];
    }
): Promise<void> {
    try {
        const allRules = await querySupertagRules(cleanTag);
        const replacedTags = extraContext?.replacedTags || [];
        const matchedRules = allRules.filter(r => {
            if (!r.triggers.includes(eventName)) return false;
            if (extraContext?.ruleId && r.id !== extraContext.ruleId) return false;
            if (eventName === "tag_created" && replacedTags.length > 0 && doesRuleMatchTags(r, replacedTags)) {
                return false;
            }
            return true;
        });
        if (matchedRules.length === 0) return;

        const hostId = extraContext?.hostBlockId || blockId;
        const targetId = extraContext?.targetBlockId || blockId;

        const targetEl = resolveTargetElement(targetId);
        const hostEl = hostId !== targetId ? resolveTargetElement(hostId) : targetEl;
        const blockEl = targetEl || hostEl || document.createElement("div");
        if (blockEl && !blockEl.getAttribute("data-node-id")) {
            blockEl.setAttribute("data-node-id", targetId);
        }

        const protyle = (window as any).siyuan?.ws?.protyle || null;
        const pipelineVars: Record<string, any> = {};
        let attrs: Record<string, string> = {};

        try {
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

            pipelineVars["target_id"] = targetId;
            pipelineVars["block_id"] = targetId;
            pipelineVars["id"] = targetId;
            pipelineVars["host_id"] = hostId;
            pipelineVars["project_id"] = hostId;
            if (extraContext?.relativeDepth !== undefined) {
                pipelineVars["relative_depth"] = String(extraContext.relativeDepth);
            }
            if (extraContext?.docDepth !== undefined) {
                pipelineVars["doc_depth"] = String(extraContext.docDepth);
            }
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

        for (const rule of matchedRules) {
            if (!rule.script || !rule.script.trim()) continue;
            if (rule.condition && rule.condition.trim()) {
                const ok = evaluateCondition(rule.condition, {
                    id: targetId,
                    attrs,
                    content: targetEl?.textContent || "",
                    tags: [cleanTag],
                    relativeDepth: extraContext?.relativeDepth,
                    docDepth: extraContext?.docDepth
                });
                if (!ok) continue;
            }
            await runRuleScript(rule.script, context, eventName);
        }
    } catch (e) {
        console.error(`[Supertag-Trigger] Error triggering ${eventName} commands:`, e);
    }
}
