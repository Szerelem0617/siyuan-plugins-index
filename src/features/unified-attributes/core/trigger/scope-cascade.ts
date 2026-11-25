/**
 * trigger/scope-cascade.ts
 *
 * 全局范围级联触发分发器 (Scope Cascade Dispatcher)
 * 支持 self (自身)、current_doc (当前文档)、inner_blocks (内部子块) 毫秒级匹配
 */

import { post } from "../../../../shared/api-client/request";
import { globalSupertagsCache, SUPERTAG_REGISTRY } from "../../../command/registration";
import { parseMultiEventRuleScript } from "../../../command/composite/script-dsl";
import { parseSupertags, cleanTagString } from "../supertag-diff";
import { evaluateCondition } from "../condition-evaluator";
import { resolveTargetBlockInfo } from "./target-resolver";
import { querySupertagRuleScript } from "./rule-query";
import { triggerConditionalCommands } from "./executor";
import { HostCandidate, TriggerEventName, TargetBlockInfo } from "./types";

// 模块级 2000ms 防重锁：防止同一事务被 HTTP 拦截与 WebSocket 广播双重触达时重复执行
const TRIGGER_LOCK_TTL_MS = 2000;
const recentTriggerLocks = new Map<string, number>();

function acquireTriggerLock(triggerKey: string): boolean {
    const now = Date.now();
    const expireAt = recentTriggerLocks.get(triggerKey);
    if (expireAt && now < expireAt) {
        return false;
    }
    if (recentTriggerLocks.size > 200) {
        for (const [k, exp] of recentTriggerLocks.entries()) {
            if (now >= exp) recentTriggerLocks.delete(k);
        }
    }
    recentTriggerLocks.set(triggerKey, now + TRIGGER_LOCK_TTL_MS);
    return true;
}

export async function dispatchScopeEvents(
    targetBlockId: string, 
    eventName: "block_created" | "block_content_changed" | "block_attribute_changed" | "task_completed",
    predefinedTargetInfo?: TargetBlockInfo
) {
    if (!targetBlockId) return;

    // 意图哨兵：若当前系统根本未注册任何超级标签规则，直接短路避免无谓遍历
    if (SUPERTAG_REGISTRY.length === 0) return;

    try {
        const targetInfo = predefinedTargetInfo || await resolveTargetBlockInfo(targetBlockId);
        if (!targetInfo) return;

        const matchesFilter = (filter?: string): boolean => {
            if (!filter || filter === "all") return true;
            if (filter === "list") return targetInfo.isList;
            if (filter === "todo") return targetInfo.isTodo;
            if (filter === "heading") return targetInfo.isHeading;
            if (filter === "paragraph") return targetInfo.isParagraph;
            if (filter === "doc") return targetInfo.isDoc;
            if (filter === "av") return targetInfo.isAv;
            return false;
        };

        // 1. 检索可能作为宿主 (Host) 的合法候选
        // 核心原则：子页面只由其直接父文档管理；正文块只由当前页面文档根或其直系祖先块管理。
        // 彻底杜绝全页 querySelectorAll 扫描与祖先递归模糊匹配。
        const hostCandidates: HostCandidate[] = [];

        if (targetInfo.isDoc) {
            // A. 目标是子文档：唯一可能作为宿主的是它的直接父文档 (parent_id)
            if (targetInfo.parent_id) {
                let parentTags: string[] = globalSupertagsCache.get(targetInfo.parent_id) || [];
                if (parentTags.length === 0) {
                    const parentTitleEl = document.querySelector(`.protyle-title[data-node-id="${targetInfo.parent_id}"]`);
                    parentTags = parentTitleEl ? parseSupertags(parentTitleEl.getAttribute("custom-supertags") || "") : [];
                }
                if (parentTags.length === 0) {
                    try {
                        const parentAttrsRes = await post("/api/attr/getBlockAttrs", { id: targetInfo.parent_id });
                        const attrs = parentAttrsRes?.data || parentAttrsRes || {};
                        parentTags = parseSupertags(attrs["custom-supertags"] || "");
                    } catch (_) {}
                }
                if (parentTags.length > 0) {
                    hostCandidates.push({
                        id: targetInfo.parent_id,
                        root_id: targetInfo.parent_id,
                        parent_id: "",
                        path: targetInfo.path,
                        tags: parentTags
                    });
                    globalSupertagsCache.set(targetInfo.parent_id, parentTags);
                }
            }
        } else {
            // B. 目标是正文块：
            // 1) 检索直系祖先块 (从自身向上一级级回溯直至正文根，绝不跨出直系分支，耗时 < 0.05ms)
            if (targetInfo.domEl) {
                let currEl = targetInfo.domEl.parentElement;
                while (currEl && !currEl.classList.contains("protyle-wysiwyg")) {
                    const ancestorId = currEl.getAttribute("data-node-id");
                    if (ancestorId && ancestorId !== targetInfo.root_id) {
                        const ancestorTags = parseSupertags(currEl.getAttribute("custom-supertags") || "");
                        if (ancestorTags.length > 0 && !hostCandidates.some(h => h.id === ancestorId)) {
                            hostCandidates.push({
                                id: ancestorId,
                                root_id: targetInfo.root_id,
                                parent_id: "",
                                path: targetInfo.path,
                                tags: ancestorTags
                            });
                            globalSupertagsCache.set(ancestorId, ancestorTags);
                        }
                    }
                    currEl = currEl.parentElement;
                }
            } else if (targetInfo.parent_id && targetInfo.parent_id !== targetInfo.root_id) {
                // 后台无 DOM 场景：通过直接父块缓存提取
                const pTags = globalSupertagsCache.get(targetInfo.parent_id);
                if (pTags && pTags.length > 0) {
                    hostCandidates.push({
                        id: targetInfo.parent_id,
                        root_id: targetInfo.root_id,
                        parent_id: "",
                        path: targetInfo.path,
                        tags: pTags
                    });
                }
            }

            // 2) 检索当前页面的文档根宿主 (root_id)
            if (targetInfo.root_id && !hostCandidates.some(h => h.id === targetInfo.root_id)) {
                let docTags: string[] = globalSupertagsCache.get(targetInfo.root_id) || [];
                if (docTags.length === 0) {
                    const titleEl = document.querySelector(`.protyle-title[data-node-id="${targetInfo.root_id}"]`);
                    docTags = titleEl ? parseSupertags(titleEl.getAttribute("custom-supertags") || "") : [];
                }
                if (docTags.length === 0) {
                    try {
                        const docAttrsRes = await post("/api/attr/getBlockAttrs", { id: targetInfo.root_id });
                        const attrs = docAttrsRes?.data || docAttrsRes || {};
                        docTags = parseSupertags(attrs["custom-supertags"] || "");
                    } catch (_) {}
                }
                if (docTags.length > 0) {
                    hostCandidates.push({
                        id: targetInfo.root_id,
                        root_id: targetInfo.root_id,
                        parent_id: "",
                        path: targetInfo.path,
                        tags: docTags
                    });
                    globalSupertagsCache.set(targetInfo.root_id, docTags);
                }
            }
        }

        // 针对自身变动事件 (内容改变、打标签、属性变动、任务完成)，补充自身为宿主
        if (eventName !== "block_created" && targetInfo.id) {
            const selfTags = targetInfo.tags || globalSupertagsCache.get(targetInfo.id) || [];
            if (selfTags.length > 0 && !hostCandidates.some(h => h.id === targetInfo.id)) {
                hostCandidates.push({
                    id: targetInfo.id,
                    root_id: targetInfo.root_id,
                    parent_id: targetInfo.parent_id,
                    path: targetInfo.path,
                    tags: selfTags
                });
            }
        }

        // 2. 对每个宿主拥有的 Supertag 规则进行作用域与过滤器核验
        const triggeredKeys = new Set<string>();

        for (const host of hostCandidates) {
            for (const tag of host.tags) {
                const cleanTag = cleanTagString(tag);
                if (!cleanTag) continue;

                const script = await querySupertagRuleScript(cleanTag);
                if (!script) continue;

                const parsed = parseMultiEventRuleScript(script);
                if (!parsed || !parsed.events.includes(eventName)) continue;

                const cfg = parsed.eventConfigsMap?.[eventName] || { scope: "children", filter: "all" };
                const scope = cfg.scope || "children";
                const filter = cfg.filter || "all";
                const filterMatched = matchesFilter(filter);

                // 作用域匹配检查 (严格按照正交物理边界判定)
                let scopeMatched = false;
                if (eventName === "block_created") {
                    const hostIsDoc = (host.id === host.root_id) 
                        || (targetInfo.isDoc && targetInfo.parent_id === host.id)
                        || Boolean(document.querySelector(`.protyle-title[data-node-id="${host.id}"]`));

                    const isSubtree = (scope === "subtree" || scope === "full_scope" || scope === "current_doc");

                    if (hostIsDoc) {
                        if (!isSubtree) {
                            // 弱档 (children: 直接子级): 仅直属一级子文档 (正文敲字绝不触发)
                            scopeMatched = Boolean(targetInfo.isDoc) && (targetInfo.parent_id === host.id);
                        } else {
                            // 强档 (subtree: 内部全域): 仅本页正文内部的新增内容 (新建子文档绝不触发，彻底消除 Side Effect)
                            scopeMatched = !targetInfo.isDoc && (targetInfo.root_id === host.id);
                        }
                    } else {
                        // 宿主是普通块
                        if (!isSubtree) {
                            // 弱档 (children: 直接子级): 仅该块的直接一级子块
                            scopeMatched = !targetInfo.isDoc && (targetInfo.parent_id === host.id);
                        } else {
                            // 强档 (subtree: 内部全域): 仅该块内部嵌套的所有子孙块 (严禁越出该块)
                            const isInsideHost = targetInfo.domEl 
                                ? Boolean(targetInfo.domEl.closest(`[data-node-id="${host.id}"]`)) && targetInfo.id !== host.id
                                : (targetInfo.parent_id === host.id);
                            scopeMatched = !targetInfo.isDoc && isInsideHost;
                        }
                    }
                } else {
                    // 已有块的事件 (内容修改/属性改变/任务完成/打标签等): 严格限定在打标实体自身
                    scopeMatched = (host.id === targetInfo.id);
                }

                // 3. 前置断言检查 (Condition Predicate)
                let conditionMatched = true;
                if (cfg.condition && cfg.condition.trim()) {
                    let targetAttrs: Record<string, string> = {};
                    try {
                        const attrRes = await post("/api/attr/getBlockAttrs", { id: targetInfo.id });
                        targetAttrs = attrRes?.data || attrRes || {};
                    } catch (_) {}

                    conditionMatched = evaluateCondition(cfg.condition, {
                        id: targetInfo.id,
                        attrs: targetAttrs,
                        content: targetInfo.markdown || targetInfo.domEl?.textContent || "",
                        markdown: targetInfo.markdown || "",
                        tags: targetInfo.tags,
                        type: targetInfo.type,
                        subType: targetInfo.subType
                    });
                }

                if (filterMatched && scopeMatched && conditionMatched) {
                    const targetIds: string[] = [];

                    if (targetInfo.type === "l") {
                        // 🌟 目标是列表容器：回车或更新时，收集容器内所有直接子列表项
                        if (targetInfo.domEl) {
                            const childItems = Array.from(targetInfo.domEl.querySelectorAll(':scope > [data-type="NodeListItem"]'));
                            for (const li of childItems) {
                                const liId = li.getAttribute("data-node-id");
                                if (liId) targetIds.push(liId);
                            }
                        }
                        if (targetIds.length === 0) {
                            try {
                                const domRes = await post("/api/block/getBlockDOM", { id: targetInfo.id });
                                const domHtml = domRes?.data?.dom || domRes?.dom || "";
                                if (domHtml) {
                                    const tpl = document.createElement("template");
                                    tpl.innerHTML = domHtml;
                                    const directListItems = Array.from(tpl.content.firstElementChild?.querySelectorAll(':scope > [data-type="NodeListItem"]') || []);
                                    for (const li of directListItems) {
                                        const liId = li.getAttribute("data-node-id");
                                        if (liId) targetIds.push(liId);
                                    }
                                }
                            } catch (_) {}
                        }
                    }

                    if (targetIds.length === 0) {
                        targetIds.push(targetInfo.actualTargetId);
                    }

                    for (const actualTargetId of targetIds) {
                        // 严格守卫 1: 非 self 作用域下绝不能对宿主自身执行
                        if (scope !== "self" && (actualTargetId === host.id || targetInfo.id === host.id)) {
                            continue;
                        }

                        // 严格守卫 2: 若目标块自身已拥有该宿主标签 (如自身已是 #project)，则作为同级/独立实体，不被父级同类标签级联处理
                        const targetTags = globalSupertagsCache.get(actualTargetId) || (actualTargetId === targetInfo.id ? targetInfo.tags : []);
                        const cleanTargetTags = targetTags.map(t => cleanTagString(t));
                        if (scope !== "self" && cleanTargetTags.includes(cleanTag)) {
                            continue;
                        }

                        const triggerKey = `${host.id}:${cleanTag}:${eventName}:${actualTargetId}`;
                        if (!triggeredKeys.has(triggerKey) && acquireTriggerLock(triggerKey)) {
                            triggeredKeys.add(triggerKey);
                            await triggerConditionalCommands(host.id, cleanTag, eventName as TriggerEventName, {
                                targetBlockId: actualTargetId,
                                hostBlockId: host.id
                            });
                        }
                    }
                }
            }
        }
    } catch (e) {
        console.error("[Supertag-Scope] Failed to dispatch scope events:", e);
    }
}
