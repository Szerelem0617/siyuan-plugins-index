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
import { glanceDoc, glanceUrl } from "./home-glance";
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
    preconnectUrl?: string;
    action: () => void;
    glance?: () => void;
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

export type QuickCaptureBlockKind = "todo" | "todo_done" | "bullet" | "ordered" | "quote" | "heading" | "code";

export interface ParsedQuickCapture {
    kind: QuickCaptureBlockKind;
    markdown: string;
    previewBody: string;
    icon: string;
    titlePrefix: string;
}

/**
 * 识别思源常见块级富文本语法（支持前置与后置标注，以及中文输入法下的【】/》），
 * 规范化为 /api/block/appendBlock 可直接渲染的标准 Markdown。
 */
export function parseQuickCaptureMarkdown(raw: string): ParsedQuickCapture | null {
    const q = raw.trim();
    if (!q || looksLikeExternalUrl(q)) return null;

    let m: RegExpMatchArray | null;

    // 1. 已完成任务：[x] / 【x】 / - [x]（前置或后置，后置不强制空格）
    m = q.match(/^-\s*\[[xX]\]\s+(.+)$/)
        || q.match(/^(?:\[[xX]\]|【[xX]】)\s*(.+)$/)
        || q.match(/^(.+?)\s*(?:-\s*\[[xX]\]|\[[xX]\]|【[xX]】)$/);
    if (m && m[1].trim()) {
        const body = m[1].trim();
        return {
            kind: "todo_done",
            markdown: `- [x] ${body}`,
            previewBody: body,
            icon: "☑",
            titlePrefix: ht("记入已完成任务：", "Log Done Todo: ")
        };
    }

    // 2. 未完成任务：[] / [ ] / 【】 / 【 】 / - [ ]（前置或后置，后置不强制空格）
    m = q.match(/^-\s*\[\s?\]\s+(.+)$/)
        || q.match(/^(?:\[\s?\]|【\s?】)\s*(.+)$/)
        || q.match(/^(.+?)\s*(?:-\s*\[\s?\]|\[\s?\]|【\s?】)$/);
    if (m && m[1].trim()) {
        const body = m[1].trim();
        return {
            kind: "todo",
            markdown: `- [ ] ${body}`,
            previewBody: body,
            icon: "☐",
            titlePrefix: ht("记入今日任务：", "Log Todo: ")
        };
    }

    // 3. 代码块：```lang code（前置）
    m = q.match(/^```([a-zA-Z0-9_+-]*)\s+(.+)$/);
    if (m && m[2].trim()) {
        const lang = m[1] || "";
        const body = m[2].trim();
        return {
            kind: "code",
            markdown: `\`\`\`${lang}\n${body}\n\`\`\``,
            previewBody: lang ? `[${lang}] ${body}` : body,
            icon: "</>",
            titlePrefix: ht("记入代码块：", "Log Code: ")
        };
    }

    // 4. 标题：# ~ ######（前置需跟空格，后置需前有空格，避免与 #tag / C# 冲突）
    m = q.match(/^(#{1,6})\s+(.+)$/);
    if (m && m[2].trim()) {
        const hashes = m[1];
        const body = m[2].trim();
        return {
            kind: "heading",
            markdown: `${hashes} ${body}`,
            previewBody: body,
            icon: `H${hashes.length}`,
            titlePrefix: ht("记入今日标题：", "Log Heading: ")
        };
    }
    m = q.match(/^(.+?)\s*(#{1,6})$/);
    if (m && m[1].trim()) {
        const body = m[1].trim();
        const hashes = m[2];
        return {
            kind: "heading",
            markdown: `${hashes} ${body}`,
            previewBody: body,
            icon: `H${hashes.length}`,
            titlePrefix: ht("记入今日标题：", "Log Heading: ")
        };
    }

    // 5. 引用块：> / 》（前置或后置，后置不强制空格）
    m = q.match(/^(?:>\s+|》\s*)(.+)$/) || q.match(/^(.+?)\s*(?:>|》)$/);
    if (m && m[1].trim()) {
        const body = m[1].trim();
        return {
            kind: "quote",
            markdown: `> ${body}`,
            previewBody: body,
            icon: "❝",
            titlePrefix: ht("记入今日引用：", "Log Quote: ")
        };
    }

    // 6. 有序列表：1. 内容 或 内容 1.
    m = q.match(/^(\d+)\.\s+(.+)$/);
    if (m && m[2].trim()) {
        const num = m[1];
        const body = m[2].trim();
        return {
            kind: "ordered",
            markdown: `${num}. ${body}`,
            previewBody: body,
            icon: `${num}.`,
            titlePrefix: ht("记入有序列表：", "Log Numbered: ")
        };
    }
    m = q.match(/^(.+?)\s*(\d+)\.$/);
    if (m && m[1].trim()) {
        const body = m[1].trim();
        const num = m[2];
        return {
            kind: "ordered",
            markdown: `${num}. ${body}`,
            previewBody: body,
            icon: `${num}.`,
            titlePrefix: ht("记入有序列表：", "Log Numbered: ")
        };
    }

    // 7. 无序列表：- / * / + 内容 或 内容-（后置不强制空格）
    m = q.match(/^[-*+]\s+(.+)$/) || q.match(/^(.+?)\s*-$/);
    if (m && m[1].trim()) {
        const body = m[1].trim();
        return {
            kind: "bullet",
            markdown: `- ${body}`,
            previewBody: body,
            icon: "•",
            titlePrefix: ht("记入今日列表：", "Log Bullet: ")
        };
    }

    return null;
}

export function detectPunctuationIntent(q: string): "daily" | "agent" | null {
    if (looksLikeExternalUrl(q)) return null;
    if (parseQuickCaptureMarkdown(q)) return "daily";
    if (/[?？]$/.test(q)) return "agent";
    if (/[。.]$/.test(q)) return "daily";
    return null;
}

function toShortcutOption(sc: HomeShortcut, ctx: OmniOptionContext): SearchOption {
    const glance =
        sc.kind === "doc"
            ? () => {
                  const id = parseSiYuanBlockId(sc.target) || sc.target.trim();
                  ctx.finishAndClose();
                  if (id) glanceDoc(ctx.app, id, sc.label, true);
              }
            : sc.kind === "url"
                ? () => {
                      const url = normalizeExternalUrl(sc.target);
                      ctx.finishAndClose();
                      if (url) {
                          recordWebVisit(url, sc.label);
                          glanceUrl(ctx.app, url, sc.label);
                      }
                  }
                : undefined;
    return {
        key: `sc:${sc.id}`,
        kind: sc.kind === "cmd" ? "cmd" : "open",
        badge: sc.kind === "cmd" ? ht("快捷命令", "Cmd") : sc.kind === "url" ? ht("快捷外链", "Link") : ht("快捷方式", "Shortcut"),
        title: sc.label,
        subtitle: sc.kind === "cmd" ? sc.target : sc.kind === "url" ? extractDisplayHost(sc.target) : ht("思源文档", "Document"),
        icon: sc.icon || (sc.kind === "cmd" ? "⚡" : sc.kind === "url" ? "🌐" : "📄"),
        iconIsImage: Boolean(sc.iconIsImage),
        ...(sc.kind === "url" ? { preconnectUrl: normalizeExternalUrl(sc.target) } : {}),
        action: () => {
            ctx.finishAndClose();
            void ctx.runShortcut(sc);
        },
        ...(glance ? { glance } : {})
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
        },
        glance: () => {
            ctx.finishAndClose();
            glanceDoc(ctx.app, doc.id, doc.title, true);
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
        preconnectUrl: entry.url,
        action: () => openExternalUrlWithMode(entry.url, entry.title, ctx, true),
        glance: () => {
            recordWebVisit(entry.url, entry.title);
            ctx.finishAndClose();
            glanceUrl(ctx.app, entry.url, entry.title || entry.host);
        }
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
            preconnectUrl: url,
            action: () => openExternalUrlWithMode(url, host, ctx),
            glance: () => {
                recordWebVisit(url, host);
                ctx.finishAndClose();
                glanceUrl(ctx.app, url, host);
            }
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
            },
            glance: () => {
                ctx.finishAndClose();
                glanceDoc(ctx.app, directId, directId, false);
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
                preconnectUrl: "https://www.baidu.com",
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
                    preconnectUrl: "https://www.google.com",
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

    const parsedCapture = parseQuickCaptureMarkdown(q);
    const dailyOption: SearchOption = {
        key: `daily:${q}`,
        kind: "daily",
        badge: parsedCapture ? ht("Enter 写入", "Enter") : ctx.dailyShortcutLabel,
        title: parsedCapture
            ? `${parsedCapture.titlePrefix}${parsedCapture.previewBody}`
            : `${ht("记入今日日记：", "Log to Daily Note: ")}${q}`,
        subtitle: parsedCapture
            ? `${parsedCapture.markdown}  ·  ${ht("追加到今日日记", "Append to daily note")}`
            : ht("追加到今日日记末尾", "Append to today's daily note"),
        icon: parsedCapture ? parsedCapture.icon : "✎",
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
