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

        // 1. 检索可能作为宿主 (Host) 的所有候选块 (自身、同文档块、祖先文档块)
        const hostCandidates: HostCandidate[] = [];

        // 优先利用内存高速缓存 globalSupertagsCache 查找当前目标关联的宿主候选 (零网络往返)
        if (targetInfo.id && globalSupertagsCache.has(targetInfo.id)) {
            hostCandidates.push({
                id: targetInfo.id,
                root_id: targetInfo.root_id,
                parent_id: targetInfo.parent_id,
                path: targetInfo.path,
                tags: globalSupertagsCache.get(targetInfo.id) || []
            });
        }
        if (targetInfo.parent_id && globalSupertagsCache.has(targetInfo.parent_id) && !hostCandidates.some(h => h.id === targetInfo.parent_id)) {
            hostCandidates.push({
                id: targetInfo.parent_id,
                root_id: targetInfo.root_id,
                parent_id: "",
                path: targetInfo.path,
                tags: globalSupertagsCache.get(targetInfo.parent_id) || []
            });
        }
        if (targetInfo.root_id && !hostCandidates.some(h => h.id === targetInfo.root_id)) {
            // 优先检查全局缓存
            if (globalSupertagsCache.has(targetInfo.root_id)) {
                hostCandidates.push({
                    id: targetInfo.root_id,
                    root_id: targetInfo.root_id,
                    parent_id: "",
                    path: targetInfo.path,
                    tags: globalSupertagsCache.get(targetInfo.root_id) || []
                });
            } else {
                // 尝试从 DOM 标题节点提取 (零网络请求)
                const titleEl = targetInfo.domEl?.closest(".protyle")?.querySelector(".protyle-title") || document.querySelector(".protyle-title");
                const rawDocTags = titleEl?.getAttribute("custom-supertags");
                const domDocTags = rawDocTags ? parseSupertags(rawDocTags) : [];
                if (domDocTags.length > 0) {
                    hostCandidates.push({
                        id: targetInfo.root_id,
                        root_id: targetInfo.root_id,
                        parent_id: "",
                        path: targetInfo.path,
                        tags: domDocTags
                    });
                    globalSupertagsCache.set(targetInfo.root_id, domDocTags);
                } else {
                    // 后台/API 异步校验当前文档 root_id
                    try {
                        const docAttrsRes = await post("/api/attr/getBlockAttrs", { id: targetInfo.root_id });
                        const docTags = parseSupertags(docAttrsRes?.["custom-supertags"] || "");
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
                    } catch (_) {}
                }
            }
        }

        // 仅在离屏 (后台任务) 且内存缓存未命中时，才向思源 attributes 数据库发起查询补充
        if (!targetInfo.domEl && hostCandidates.length === 0) {
            try {
                // A. 从思源 attributes 持久化属性表中查询宿主
                const attrSql = `
                    SELECT a.block_id, a.value, b.root_id, b.parent_id, b.path 
                    FROM attributes a 
                    LEFT JOIN blocks b ON a.block_id = b.id 
                    WHERE a.name = 'custom-supertags' 
                      AND (a.block_id = '${targetInfo.id}' 
                           OR b.root_id = '${targetInfo.root_id}' 
                           OR a.block_id = '${targetInfo.root_id}' 
                           OR '${targetInfo.path}' LIKE '%' || a.block_id || '%')
                `;
                const attrSqlRes = await post("/api/query/sql", { stmt: attrSql });
                const attrRows = Array.isArray(attrSqlRes) ? attrSqlRes : (attrSqlRes?.data || []);
                if (attrRows.length > 0) {
                    for (const r of attrRows) {
                        const hostId = String(r.block_id || r.id);
                        const hostRootId = String(r.root_id || "");
                        const hostParentId = String(r.parent_id || "");
                        const hostPath = String(r.path || "");
                        const hostTags = parseSupertags(String(r.value || ""));
                        if (hostTags.length > 0 && !hostCandidates.some(h => h.id === hostId)) {
                            hostCandidates.push({ id: hostId, root_id: hostRootId, parent_id: hostParentId, path: hostPath, tags: hostTags });
                        }
                    }
                }
            } catch (e) {
                console.warn("[Supertag-Scope] Query attributes table failed:", e);
            }
        }

        // C. 补充内存全局缓存 globalSupertagsCache
        globalSupertagsCache.forEach((tags, id) => {
            if (!hostCandidates.some(h => h.id === id) && tags && tags.length > 0) {
                hostCandidates.push({
                    id,
                    root_id: targetInfo?.root_id || "",
                    parent_id: "",
                    path: targetInfo?.path || "",
                    tags
                });
            }
        });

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

                const cfg = parsed.eventConfigsMap?.[eventName] || { scope: "self", filter: "all" };
                const scope = cfg.scope || "self";
                const filter = cfg.filter || "all";
                const filterMatched = matchesFilter(filter);

                // 作用域匹配检查
                let scopeMatched = false;
                if (scope === "self") {
                    scopeMatched = (host.id === targetInfo.id);
                } else {
                    // 非 self 作用域下，目标绝不能是宿主块自身或提权至宿主自身
                    if (host.id === targetInfo.id || host.id === targetInfo.actualTargetId) {
                        scopeMatched = false;
                    } else if (scope === "current_doc") {
                        scopeMatched = (host.root_id === targetInfo.root_id || host.id === targetInfo.root_id);
                    } else if (scope === "inner_blocks") {
                        scopeMatched = (targetInfo.parent_id === host.id || (host.id === targetInfo.root_id));
                    }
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
                        if (!triggeredKeys.has(triggerKey)) {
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
