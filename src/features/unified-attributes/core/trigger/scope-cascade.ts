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

        // 检索父级宿主 (如父文档/父块)
        if (targetInfo.parent_id) {
            if (globalSupertagsCache.has(targetInfo.parent_id)) {
                if (!hostCandidates.some(h => h.id === targetInfo.parent_id)) {
                    hostCandidates.push({
                        id: targetInfo.parent_id,
                        root_id: targetInfo.parent_id,
                        parent_id: "",
                        path: targetInfo.path,
                        tags: globalSupertagsCache.get(targetInfo.parent_id) || []
                    });
                }
            } else {
                // 尝试从当前打开的编辑器 DOM 中读取父文档标签
                const parentTitleEl = document.querySelector(`.protyle-title[data-node-id="${targetInfo.parent_id}"]`);
                const domParentTags = parentTitleEl ? parseSupertags(parentTitleEl.getAttribute("custom-supertags") || "") : [];
                if (domParentTags.length > 0) {
                    hostCandidates.push({
                        id: targetInfo.parent_id,
                        root_id: targetInfo.parent_id,
                        parent_id: "",
                        path: targetInfo.path,
                        tags: domParentTags
                    });
                    globalSupertagsCache.set(targetInfo.parent_id, domParentTags);
                } else {
                    // 通过 API 异步查询父文档的属性
                    try {
                        const parentAttrsRes = await post("/api/attr/getBlockAttrs", { id: targetInfo.parent_id });
                        const attrs = parentAttrsRes?.data || parentAttrsRes || {};
                        const parentTags = parseSupertags(attrs["custom-supertags"] || "");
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
                    } catch (_) {}
                }
            }
        }

        // 检索文档根宿主 (root_id)
        if (targetInfo.root_id && !hostCandidates.some(h => h.id === targetInfo.root_id)) {
            if (globalSupertagsCache.has(targetInfo.root_id)) {
                hostCandidates.push({
                    id: targetInfo.root_id,
                    root_id: targetInfo.root_id,
                    parent_id: "",
                    path: targetInfo.path,
                    tags: globalSupertagsCache.get(targetInfo.root_id) || []
                });
            } else {
                // 严禁写盲目 fallback：仅当标题元素的 data-node-id 与 root_id 完全一致时才采用
                const titleEl = document.querySelector(`.protyle-title[data-node-id="${targetInfo.root_id}"]`);
                const domDocTags = titleEl ? parseSupertags(titleEl.getAttribute("custom-supertags") || "") : [];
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
                        const attrs = docAttrsRes?.data || docAttrsRes || {};
                        const docTags = parseSupertags(attrs["custom-supertags"] || "");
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

        // 扫描当前编辑器 DOM 中所有带超级标签的同文档块 (零网络往返，支持块级 full_scope 升维感知)
        if (targetInfo.domEl) {
            const wysiwygEl = targetInfo.domEl.closest(".protyle-wysiwyg");
            if (wysiwygEl) {
                const taggedEls = wysiwygEl.querySelectorAll<HTMLElement>("[data-node-id][custom-supertags]");
                for (const el of Array.from(taggedEls)) {
                    const bId = el.getAttribute("data-node-id");
                    if (!bId || hostCandidates.some(h => h.id === bId)) continue;
                    const bTags = parseSupertags(el.getAttribute("custom-supertags") || "");
                    if (bTags.length > 0) {
                        hostCandidates.push({
                            id: bId,
                            root_id: targetInfo.root_id,
                            parent_id: "",
                            path: targetInfo.path,
                            tags: bTags
                        });
                        globalSupertagsCache.set(bId, bTags);
                    }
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

        // C. 补充内存全局缓存 globalSupertagsCache (仅限与目标有拓扑关联的候选，避免全库遍历消耗 CPU)
        globalSupertagsCache.forEach((tags, id) => {
            const isRelated = id === targetInfo.id
                || id === targetInfo.parent_id
                || id === targetInfo.root_id
                || (Boolean(targetInfo.path) && targetInfo.path.includes(id));
            if (isRelated && !hostCandidates.some(h => h.id === id) && tags && tags.length > 0) {
                hostCandidates.push({
                    id,
                    root_id: id,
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
                    // 排除宿主自身
                    if (host.id === targetInfo.id || host.id === targetInfo.actualTargetId) {
                        scopeMatched = false;
                    } else {
                        const hostIsDoc = (host.id === host.root_id) 
                            || (Boolean(host.id) && Boolean(targetInfo.root_id) && host.id === targetInfo.root_id)
                            || (targetInfo.isDoc && targetInfo.parent_id === host.id)
                            || Boolean(document.querySelector(`.protyle-title[data-node-id="${host.id}"]`));

                        if (scope === "children" || scope === "inner_blocks") {
                            // 🌱 同维子级 (Children): 严格保持在同一维度内的下级派生
                            if (hostIsDoc) {
                                // 宿主是页面 -> 同维子级只能是【子页面/子文档】(正文输入不触发)
                                scopeMatched = Boolean(targetInfo.isDoc) && (
                                    targetInfo.parent_id === host.id || 
                                    (Boolean(targetInfo.path) && targetInfo.path.includes(host.id))
                                );
                            } else {
                                // 宿主是块 -> 同维子级只能是【子块】(非文档)
                                scopeMatched = !targetInfo.isDoc && (targetInfo.parent_id === host.id);
                            }
                        } else if (scope === "full_scope" || scope === "current_doc") {
                            // 🌐 全域空间 (Full Scope): 广域联动生态
                            if (hostIsDoc) {
                                // 宿主是页面 -> 页面正文内容变动 + 下级子页面创建，统统触发
                                scopeMatched = (
                                    targetInfo.root_id === host.id ||
                                    targetInfo.parent_id === host.id ||
                                    (Boolean(targetInfo.path) && targetInfo.path.includes(host.id))
                                );
                            } else {
                                // 宿主是块 -> 块升维到所在整篇文档空间，同文档内任意内容变动即时感知
                                scopeMatched = (
                                    targetInfo.root_id === host.root_id ||
                                    (Boolean(host.root_id) && targetInfo.id === host.root_id)
                                );
                            }
                        }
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
