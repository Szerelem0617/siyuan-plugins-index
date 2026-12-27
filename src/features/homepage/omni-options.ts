/**
 * omni-options.ts
 * 全能搜索框纯逻辑选项构造与意图路由（计算器 / 网址 / 块 ID / 命令 / 快捷方式 / 文档 / 搜索引擎 / 日记 / Agent）。
 */

import type { App } from "siyuan";
import { commandRegistry } from "../command/registry/command-registry";
import { isDevInitSysEnabled } from "../command/registration";
import type { WorkspaceDocSummary } from "./home-queries";
import {
    extractDisplayHost,
    normalizeExternalUrl,
    openRootDocument,
    openShortcutTarget,
    openSiYuanGlobalSearch,
    parseSiYuanBlockId
} from "./home-actions";
import {
    hasOpenHomepageHandler,
    ht,
    resolveUrlOpenBehavior,
    triggerOpenHomepage,
    type HomeShortcut,
    type OmniSearchEngine,
    type UrlOpenMode
} from "./home-ui";
import { evaluateQuickMath } from "./omni-calc";
import { openInSiYuanWebTab } from "./web-tab";
import { getRecentWebHistory, recordWebVisit, searchWebHistory, type WebHistoryEntry } from "./web-history";

export interface SearchOption {
    key: string;
    kind: "open" | "cmd" | "calc" | "search" | "daily" | "agent";
    badge: string;
    title: string;
    subtitle: string;
    icon: string;
    iconIsImage: boolean;
    action: () => void;
}

export interface OmniOptionContext {
    app: App;
    floating?: boolean;
    shortcuts: HomeShortcut[];
    urlOpenMode: UrlOpenMode;
    searchEngine: OmniSearchEngine;
    canUseInAppWebview: boolean;
    dailyShortcutLabel: string;
    agentShortcutLabel: string;
    finishAndClose: () => void;
    runCommandById: (cmdId: string, params?: Record<string, unknown>) => Promise<void>;
    runShortcut: (sc: HomeShortcut) => Promise<void>;
    copyCalcResult: (result: string) => Promise<void>;
    triggerDailyCapture: (raw: string) => Promise<void>;
    triggerAgentWithQuery: (prompt: string) => Promise<void>;
}

export function looksLikeExternalUrl(q: string): boolean {
    const trimmed = q.trim();
    if (!trimmed || /\s/.test(trimmed)) return false;
    return /^https?:\/\//i.test(trimmed) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(trimmed);
}

export function detectPunctuationIntent(q: string): "daily" | "agent" | null {
    if (looksLikeExternalUrl(q)) return null;
    if (/[?？]$/.test(q)) return "agent";
    if (/[。.]$/.test(q)) return "daily";
    return null;
}

function toShortcutOption(sc: HomeShortcut, ctx: OmniOptionContext): SearchOption {
    return {
        key: `sc:${sc.id}`,
        kind: sc.kind === "cmd" ? "cmd" : "open",
        badge: sc.kind === "cmd" ? ht("快捷命令", "Cmd") : sc.kind === "url" ? ht("快捷外链", "Link") : ht("快捷方式", "Shortcut"),
        title: sc.label,
        subtitle: sc.kind === "cmd" ? sc.target : sc.kind === "url" ? extractDisplayHost(sc.target) : ht("思源文档", "Document"),
        icon: sc.icon || (sc.kind === "cmd" ? "⚡" : sc.kind === "url" ? "🌐" : "📄"),
        iconIsImage: Boolean(sc.iconIsImage),
        action: () => {
            ctx.finishAndClose();
            void ctx.runShortcut(sc);
        }
    };
}

function toDocOption(doc: WorkspaceDocSummary, keyPrefix: string, ctx: OmniOptionContext): SearchOption {
    return {
        key: `${keyPrefix}:${doc.id}`,
        kind: "open",
        badge: doc.notebookName,
        title: doc.title,
        subtitle: doc.hpath || doc.notebookName,
        icon: doc.iconText || "📄",
        iconIsImage: doc.iconIsImage,
        action: () => {
            openRootDocument(ctx.app, doc.id);
            ctx.finishAndClose();
        }
    };
}

function openExternalUrlWithMode(url: string, title: string, ctx: OmniOptionContext, recordHistory = true): void {
    if (recordHistory) recordWebVisit(url, title);
    const { openInTab, splitRight } = resolveUrlOpenBehavior(undefined, ctx.urlOpenMode);
    openShortcutTarget(ctx.app, "url", url, {
        openInTab,
        title,
        splitRight,
        openInTabFn: (u, t, split) => openInSiYuanWebTab(ctx.app, u, t, { splitRight: split })
    });
    ctx.finishAndClose();
}

function toWebHistoryOption(entry: WebHistoryEntry, keyPrefix: string, ctx: OmniOptionContext): SearchOption {
    return {
        key: `${keyPrefix}:${entry.url}`,
        kind: "open",
        badge: ht("历史网页", "History"),
        title: entry.title || entry.host,
        subtitle: entry.host,
        icon: "🕘",
        iconIsImage: false,
        action: () => openExternalUrlWithMode(entry.url, entry.title, ctx, true)
    };
}

export function buildZeroQueryOptions(recents: WorkspaceDocSummary[], ctx: OmniOptionContext): SearchOption[] {
    const options: SearchOption[] = [];
    if (ctx.floating && hasOpenHomepageHandler()) {
        options.push({
            key: "home:open",
            kind: "open",
            badge: ht("主页", "Home"),
            title: ht("打开主页", "Open Homepage"),
            subtitle: ht("切换至天光云影主页工作台", "Switch to Homepage"),
            icon: "🏠",
            iconIsImage: false,
            action: () => {
                ctx.finishAndClose();
                triggerOpenHomepage();
            }
        });
    }
    const seenDocIds = new Set<string>();
    const seenUrls = new Set<string>();
    for (const sc of ctx.shortcuts) {
        if (sc.kind === "doc") seenDocIds.add(sc.target);
        if (sc.kind === "url") seenUrls.add(normalizeExternalUrl(sc.target));
        options.push(toShortcutOption(sc, ctx));
    }
    for (const doc of recents) {
        if (!seenDocIds.has(doc.id)) options.push(toDocOption(doc, "recent", ctx));
    }
    for (const entry of getRecentWebHistory(2)) {
        if (!seenUrls.has(entry.url)) options.push(toWebHistoryOption(entry, "recent-web", ctx));
    }
    return options;
}

export function buildSearchOptions(
    q: string,
    docs: WorkspaceDocSummary[],
    ctx: OmniOptionContext
): { options: SearchOption[]; defaultIndex: number } {
    const lower = q.toLowerCase();
    const matches: SearchOption[] = [];
    const intent = detectPunctuationIntent(q);

    const mathEval = evaluateQuickMath(q);
    if (mathEval) {
        matches.push({
            key: `calc:${mathEval.expression}`,
            kind: "calc",
            badge: ht("计算", "Calc"),
            title: `= ${mathEval.result}`,
            subtitle: `${mathEval.expression}  ·  ${ht("回车复制结果", "Enter to copy")}`,
            icon: "＝",
            iconIsImage: false,
            action: () => { void ctx.copyCalcResult(mathEval.result); }
        });
    }

    if (looksLikeExternalUrl(q)) {
        const url = normalizeExternalUrl(q);
        const { openInTab, splitRight } = resolveUrlOpenBehavior(undefined, ctx.urlOpenMode);
        const urlBadge = !openInTab || !ctx.canUseInAppWebview
            ? ht("外链", "URL")
            : splitRight ? ht("右侧分屏", "Split") : ht("新页签", "Tab");
        const host = extractDisplayHost(url);
        matches.push({
            key: `url:${url}`,
            kind: "open",
            badge: urlBadge,
            title: `${ht("打开", "Open")} ${host}`,
            subtitle: url,
            icon: "🌐",
            iconIsImage: false,
            action: () => openExternalUrlWithMode(url, host, ctx)
        });
    }

    const directId = parseSiYuanBlockId(q);
    if (directId) {
        matches.push({
            key: `id:${directId}`,
            kind: "open",
            badge: ht("直达", "Jump"),
            title: `${ht("打开思源块", "Open Block")} ${directId}`,
            subtitle: `siyuan://blocks/${directId}`,
            icon: "◈",
            iconIsImage: false,
            action: () => {
                openRootDocument(ctx.app, directId);
                ctx.finishAndClose();
            }
        });
    }

    const seenCmdIds = new Set<string>();
    if (!intent && isDevInitSysEnabled()) {
        const matchedCommands = commandRegistry
            .getActiveCommands()
            .filter(c => c.name && c.name.toLowerCase().includes(lower))
            .sort((a, b) => {
                const an = a.name.toLowerCase();
                const bn = b.name.toLowerCase();
                const score = (n: string) => (n === lower ? 0 : n.startsWith(lower) ? 1 : 2);
                return score(an) - score(bn) || an.length - bn.length;
            });

        for (const cmd of matchedCommands.slice(0, 5)) {
            seenCmdIds.add(cmd.id);
            matches.push({
                key: `cmd:${cmd.id}`,
                kind: "cmd",
                badge: ht("命令", "Cmd"),
                title: cmd.name,
                subtitle: cmd.description || cmd.id,
                icon: "⚡",
                iconIsImage: false,
                action: () => {
                    ctx.finishAndClose();
                    void ctx.runCommandById(cmd.id);
                }
            });
        }
    }

    const seenDocIds = new Set<string>();
    const seenUrls = new Set<string>();
    if (looksLikeExternalUrl(q)) seenUrls.add(normalizeExternalUrl(q));
    for (const sc of ctx.shortcuts) {
        if (sc.kind === "cmd" && seenCmdIds.has(sc.target)) continue;
        if (sc.label.toLowerCase().includes(lower) || sc.target.toLowerCase().includes(lower)) {
            if (sc.kind === "doc") seenDocIds.add(sc.target);
            if (sc.kind === "url") seenUrls.add(normalizeExternalUrl(sc.target));
            matches.push(toShortcutOption(sc, ctx));
        }
    }

    for (const doc of docs) {
        if (!seenDocIds.has(doc.id)) matches.push(toDocOption(doc, "doc", ctx));
    }

    for (const entry of searchWebHistory(q, 4)) {
        if (!seenUrls.has(entry.url)) {
            seenUrls.add(entry.url);
            matches.push(toWebHistoryOption(entry, "web", ctx));
        }
    }

    const engineOption: SearchOption =
        ctx.searchEngine === "baidu"
            ? {
                key: `baidu:${q}`,
                kind: "search",
                badge: ht("百度搜索", "Baidu"),
                title: `${ht("百度搜索：", "Search Baidu: ")}${q}`,
                subtitle: "baidu.com",
                icon: "⌕",
                iconIsImage: false,
                action: () => openExternalUrlWithMode(`https://www.baidu.com/s?wd=${encodeURIComponent(q)}`, `${ht("百度", "Baidu")} · ${q}`, ctx, false)
            }
            : ctx.searchEngine === "google"
                ? {
                    key: `google:${q}`,
                    kind: "search",
                    badge: ht("谷歌搜索", "Google"),
                    title: `${ht("谷歌搜索：", "Search Google: ")}${q}`,
                    subtitle: "google.com",
                    icon: "⌕",
                    iconIsImage: false,
                    action: () => openExternalUrlWithMode(`https://www.google.com/search?q=${encodeURIComponent(q)}`, `Google · ${q}`, ctx, false)
                }
                : {
                    key: `gsearch:${q}`,
                    kind: "search",
                    badge: ht("全文搜索", "Full-Text"),
                    title: `${ht("在思源全文搜索：", "Full-Text Search: ")}${q}`,
                    subtitle: ht("检索工作区全部正文块", "Search all blocks across workspace"),
                    icon: "⌕",
                    iconIsImage: false,
                    action: () => {
                        openSiYuanGlobalSearch(ctx.app, q);
                        ctx.finishAndClose();
                    }
                };

    const dailyOption: SearchOption = {
        key: `daily:${q}`,
        kind: "daily",
        badge: ctx.dailyShortcutLabel,
        title: `${ht("记入今日日记：", "Log to Daily Note: ")}${q}`,
        subtitle: ht("追加到今日日记末尾", "Append to today's daily note"),
        icon: "✎",
        iconIsImage: false,
        action: () => { void ctx.triggerDailyCapture(q); }
    };
    const agentOption: SearchOption = {
        key: `agent:${q}`,
        kind: "agent",
        badge: ctx.agentShortcutLabel,
        title: `${ht("问问 Agent：", "Ask Agent: ")}${q}`,
        subtitle: ht("打开右侧思源 Agent 面板并自动填入消息", "Open SiYuan Agent panel with this prompt"),
        icon: "✦",
        iconIsImage: false,
        action: () => { void ctx.triggerAgentWithQuery(q); }
    };

    if (intent === "daily") return { options: [dailyOption, agentOption, ...matches.slice(0, 6), engineOption], defaultIndex: 0 };
    if (intent === "agent") return { options: [agentOption, dailyOption, ...matches.slice(0, 6), engineOption], defaultIndex: 0 };
    if (matches.length > 0) return { options: [...matches.slice(0, 7), engineOption, dailyOption, agentOption], defaultIndex: 0 };
    return { options: [engineOption, dailyOption, agentOption], defaultIndex: 0 };
}

export function resolvePrimaryEnterLabel(option: SearchOption | undefined, searchEngine: OmniSearchEngine): string {
    if (option?.kind === "daily") return ht("记入日记", "Daily Note");
    if (option?.kind === "agent") return ht("问 Agent", "Ask Agent");
    if (option?.kind === "search") {
        return searchEngine === "baidu" ? ht("百度搜索", "Baidu") : searchEngine === "google" ? ht("谷歌搜索", "Google") : ht("全文搜索", "Full-Text");
    }
    if (option?.kind === "cmd") return ht("执行", "Run");
    if (option?.kind === "calc") return ht("复制", "Copy");
    return ht("打开", "Open");
}
