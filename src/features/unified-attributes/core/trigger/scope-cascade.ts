/**
 * trigger/scope-cascade.ts
 *
 * 全局范围级联触发分发器 (Scope Cascade Dispatcher)
 * 支持 self (自身)、current_doc (当前文档)、inner_blocks (内部子块) 毫秒级匹配
 */

import { showMessage } from "siyuan";
import { post } from "../../../../shared/api-client/request";
import { globalSupertagsCache, SUPERTAG_REGISTRY } from "../../../command/registration";
import { parseSupertags, cleanTagString } from "../supertag-diff";
import { evaluateCondition } from "../condition-evaluator";
import { resolveTargetBlockInfo } from "./target-resolver";
import { querySupertagRules } from "./rule-query";
import { triggerConditionalCommands } from "./executor";
import {
    checkDescendantDepthCircuitBreaker,
    extractAncestorDocIdsFromPath,
    hasAnyDescendantDocRule,
    tagHasDescendantDocRule
} from "./descendant-doc-guard";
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

function getHeadingLevelFromElement(el: Element): number {
    const subtype = el.getAttribute("data-subtype") || "";
    return /^h[1-6]$/.test(subtype) ? Number(subtype.substring(1)) : 0;
}

/**
 * 语义大纲祖先解析：向上检索并计算标题宿主候选及其层级从属关系
 * 依据思源 / Markdown 大纲层级规范：
 * - 紧随标题的同级正文内容、直属更高级子标题（如 H1 下的 H2）判定为直接一级从属 (isDirectHeadingChild = true)
 * - 嵌套在下级标题之后的内容（如 H2 后的正文对 H1 而言）判定为子孙间接从属 (isDirectHeadingChild = false)
 */
async function resolveHeadingAncestors(targetInfo: TargetBlockInfo): Promise<HostCandidate[]> {
    const candidates: HostCandidate[] = [];

    // 通道 1: DOM 极速通道 (耗时 < 0.05ms)
    if (targetInfo.domEl && targetInfo.domEl.isConnected) {
        const wysiwygEl = targetInfo.domEl.closest(".protyle-wysiwyg");
        const isDirectTopLevel = (!wysiwygEl || targetInfo.domEl.parentElement === wysiwygEl);
        const topBlockEl = (wysiwygEl && !isDirectTopLevel)
            ? (targetInfo.domEl.closest(".protyle-wysiwyg > [data-node-id]") as HTMLElement | null)
            : targetInfo.domEl;

        const targetLevel = (targetInfo.isHeading && isDirectTopLevel)
            ? getHeadingLevelFromElement(targetInfo.domEl)
            : 7;

        let currEl = topBlockEl?.previousElementSibling as HTMLElement | null;
        let currMaxLevel = targetLevel;
        let isFirstHeadingFound = false;

        while (currEl && !currEl.classList.contains("protyle-breadcrumb__bar")) {
            const hLevel = getHeadingLevelFromElement(currEl);
            if (hLevel > 0 && hLevel < currMaxLevel) {
                const isDirectChild = isDirectTopLevel && !isFirstHeadingFound;
                isFirstHeadingFound = true;

                const headingId = currEl.getAttribute("data-node-id");
                if (headingId) {
                    let headingTags = globalSupertagsCache.get(headingId) || [];
                    if (headingTags.length === 0) {
                        headingTags = parseSupertags(currEl.getAttribute("custom-supertags") || "");
                    }

                    if (headingTags.length > 0) {
                        candidates.push({
                            id: headingId,
                            root_id: targetInfo.root_id,
                            parent_id: targetInfo.parent_id,
                            path: targetInfo.path,
                            tags: headingTags,
                            isHeading: true,
                            headingLevel: hLevel,
                            isDirectHeadingChild: isDirectChild
                        });
                        globalSupertagsCache.set(headingId, headingTags);
                    }
                }
                currMaxLevel = hLevel;
                if (currMaxLevel <= 1) break;
            }
            currEl = currEl.previousElementSibling as HTMLElement | null;
        }
        return candidates;
    }

    // 通道 2: 离屏 SQL 通道 (DOM 不在视口时的兜底)
    if (targetInfo.root_id && targetInfo.id) {
        try {
            const sortRes = await post("/api/query/sql", {
                stmt: `SELECT sort FROM blocks WHERE id = '${targetInfo.id}' LIMIT 1`
            });
            const sortRows = Array.isArray(sortRes) ? sortRes : (sortRes?.data || []);
            const targetSort = sortRows[0]?.sort;
            if (targetSort !== undefined) {
                const hRes = await post("/api/query/sql", {
                    stmt: `SELECT id, subtype, ial, sort FROM blocks WHERE root_id = '${targetInfo.root_id}' AND parent_id = '${targetInfo.parent_id}' AND type = 'h' AND sort < ${targetSort} ORDER BY sort DESC`
                });
                const hRows = Array.isArray(hRes) ? hRes : (hRes?.data || []);
                const targetLevel = (targetInfo.isHeading && targetInfo.subType)
                    ? (Number(targetInfo.subType.replace("h", "")) || 7)
                    : 7;
                let currMaxLevel = targetLevel;
                let isFirstHeadingFound = false;

                for (const row of hRows) {
                    const hLevel = Number(String(row.subtype || "").replace("h", "")) || 0;
                    if (hLevel > 0 && hLevel < currMaxLevel) {
                        const isDirectChild = !isFirstHeadingFound;
                        isFirstHeadingFound = true;
                        const hId = String(row.id || "");
                        const tags = parseSupertags(String(row.ial || ""));
                        if (tags.length > 0 && hId) {
                            candidates.push({
                                id: hId,
                                root_id: targetInfo.root_id,
                                parent_id: targetInfo.parent_id,
                                path: targetInfo.path,
                                tags,
                                isHeading: true,
                                headingLevel: hLevel,
                                isDirectHeadingChild: isDirectChild
                            });
                            globalSupertagsCache.set(hId, tags);
                        }
                        currMaxLevel = hLevel;
                        if (currMaxLevel <= 1) break;
                    }
                }
            }
        } catch (e) {
            console.warn("[Supertag-Scope] SQL 查询大纲标题宿主失败:", e);
        }
    }

    return candidates;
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
        if (!targetInfo) {
            return;
        }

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
            // A. 目标是子文档：
            // 1) 始终检查直接父文档 (relativeDepth = 1)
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
                        tags: parentTags,
                        relativeDepth: 1
                    });
                    globalSupertagsCache.set(targetInfo.parent_id, parentTags);
                }
            }

            // 2) 若存在开启「子孙文档继承监听」的根标签，沿 path 收集祖先文档 (relativeDepth >= 2)
            if (eventName === "block_created" && hasAnyDescendantDocRule()) {
                const ancestorIds = extractAncestorDocIdsFromPath(targetInfo.path);
                for (let idx = 0; idx < ancestorIds.length; idx++) {
                    const ancestorId = ancestorIds[idx];
                    const relativeDepth = idx + 1;
                    if (ancestorId === targetInfo.parent_id) continue;

                    let ancestorTags: string[] = globalSupertagsCache.get(ancestorId) || [];
                    if (ancestorTags.length === 0) {
                        const titleEl = document.querySelector(`.protyle-title[data-node-id="${ancestorId}"]`);
                        ancestorTags = titleEl ? parseSupertags(titleEl.getAttribute("custom-supertags") || "") : [];
                    }
                    if (ancestorTags.length === 0) {
                        try {
                            const attrsRes = await post("/api/attr/getBlockAttrs", { id: ancestorId });
                            const attrs = attrsRes?.data || attrsRes || {};
                            ancestorTags = parseSupertags(attrs["custom-supertags"] || "");
                        } catch (_) {}
                    }
                    if (ancestorTags.length > 0) {
                        globalSupertagsCache.set(ancestorId, ancestorTags);
                        if (ancestorTags.some(t => tagHasDescendantDocRule(t))) {
                            hostCandidates.push({
                                id: ancestorId,
                                root_id: ancestorId,
                                parent_id: "",
                                path: targetInfo.path,
                                tags: ancestorTags,
                                relativeDepth
                            });
                        }
                    }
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

            // 2) 检索大纲语义祖先标题 (Heading Ancestors: 如 H1, H2)
            const headingAncestors = await resolveHeadingAncestors(targetInfo);
            for (const hCandidate of headingAncestors) {
                if (!hostCandidates.some(h => h.id === hCandidate.id)) {
                    hostCandidates.push(hCandidate);
                }
            }

            // 3) 检索当前页面的文档根宿主 (root_id)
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

                const allRules = await querySupertagRules(cleanTag);
                const eventRules = allRules.filter(r => r.triggers.includes(eventName as any));
                if (eventRules.length === 0) continue;

                for (const rule of eventRules) {
                    const scope = eventName === "block_created" ? (rule.scope || "children") : "self";
                    const filter = rule.filter || "all";
                    const filterMatched = matchesFilter(filter);

                    let scopeMatched = false;
                    if (eventName === "block_created") {
                        const hostIsDoc = (host.id === host.root_id)
                            || (targetInfo.isDoc && targetInfo.parent_id === host.id)
                            || Boolean(document.querySelector(`.protyle-title[data-node-id="${host.id}"]`));

                        const isDescendants = (scope === "descendants");

                        if (hostIsDoc) {
                            if (!isDescendants) {
                                const isDirectChildDoc = Boolean(targetInfo.isDoc) && (targetInfo.parent_id === host.id);
                                const isDescendantDoc = Boolean(targetInfo.isDoc) && Boolean(rule.includeDescendantDocs) && (host.relativeDepth ?? 0) > 1;
                                scopeMatched = isDirectChildDoc || isDescendantDoc;
                            } else {
                                scopeMatched = !targetInfo.isDoc && (targetInfo.root_id === host.id);
                            }
                        } else if (host.isHeading) {
                            if (!isDescendants) {
                                scopeMatched = !targetInfo.isDoc && Boolean(host.isDirectHeadingChild);
                            } else {
                                scopeMatched = !targetInfo.isDoc;
                            }
                        } else {
                            if (!isDescendants) {
                                scopeMatched = !targetInfo.isDoc && (targetInfo.parent_id === host.id);
                            } else {
                                const isInsideHost = targetInfo.domEl
                                    ? Boolean(targetInfo.domEl.closest(`[data-node-id="${host.id}"]`)) && targetInfo.id !== host.id
                                    : (targetInfo.parent_id === host.id);
                                scopeMatched = !targetInfo.isDoc && isInsideHost;
                            }
                        }
                    } else {
                        scopeMatched = (host.id === targetInfo.id);
                    }

                    const docDepth = targetInfo.isDoc && targetInfo.path
                        ? targetInfo.path.split("/").filter(Boolean).length
                        : undefined;
                    const relativeDepth = host.relativeDepth;

                    let conditionMatched = true;
                    if (rule.condition && rule.condition.trim()) {
                        let targetAttrs: Record<string, string> = {};
                        try {
                            const attrRes = await post("/api/attr/getBlockAttrs", { id: targetInfo.id });
                            targetAttrs = attrRes?.data || attrRes || {};
                        } catch (_) {}

                        conditionMatched = evaluateCondition(rule.condition, {
                            id: targetInfo.id,
                            attrs: targetAttrs,
                            content: targetInfo.markdown || targetInfo.domEl?.textContent || "",
                            markdown: targetInfo.markdown || "",
                            tags: targetInfo.tags,
                            type: targetInfo.type,
                            subType: targetInfo.subType,
                            relativeDepth,
                            docDepth
                        });
                    }

                    if (filterMatched && scopeMatched && conditionMatched) {
                        const targetIds: string[] = [];

                        if (targetInfo.type === "l") {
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
                            if (scope !== "self" && (actualTargetId === host.id || targetInfo.id === host.id)) {
                                continue;
                            }

                            const targetTags = globalSupertagsCache.get(actualTargetId) || (actualTargetId === targetInfo.id ? targetInfo.tags : []);
                            const cleanTargetTags = targetTags.map(t => cleanTagString(t));
                            if (scope !== "self" && cleanTargetTags.includes(cleanTag)) {
                                continue;
                            }

                            const triggerKey = `${host.id}:${cleanTag}:${rule.id}:${actualTargetId}`;
                            const lockOk = eventName === "block_attribute_changed" || eventName === "task_completed"
                                ? true
                                : acquireTriggerLock(triggerKey);
                            if (!triggeredKeys.has(triggerKey) && lockOk) {
                                if (eventName === "block_created" && targetInfo.isDoc && rule.includeDescendantDocs && relativeDepth !== undefined) {
                                    const cb = checkDescendantDepthCircuitBreaker(host.id, relativeDepth);
                                    if (!cb.allowed) {
                                        if (cb.justTripped) {
                                            showMessage(`⚠️ 检测到 #${cleanTag} 子孙文档规则连续跨多层递归触发，已自动熔断以防死循环`, 5000, "error");
                                        }
                                        continue;
                                    }
                                }
                                triggeredKeys.add(triggerKey);
                                await triggerConditionalCommands(host.id, cleanTag, eventName as TriggerEventName, {
                                    targetBlockId: actualTargetId,
                                    hostBlockId: host.id,
                                    ruleId: rule.id,
                                    relativeDepth,
                                    docDepth
                                });
                            }
                        }
                    }
                }
            }
        }
    } catch (e) {
        console.error("[Supertag-Scope] Failed to dispatch scope events:", e);
    }
}
