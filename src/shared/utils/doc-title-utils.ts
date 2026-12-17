import { post } from "../api-client/request";

export interface DocTitleInfo {
    id: string;
    format: "plain" | "inline-ast";
    text: string;
    blockDOM: string;
    revision: string;
    markdown: string;
}

let cachedRichLute: any = null;

/**
 * 获取与思源编辑器行为一致的 Lute 实例（优先复用 activeProtyleInstance.lute，否则初始化完整行内语法配置）
 */
export function getConfiguredLute(): any {
    const activeLute = (window as any).activeProtyleInstance?.lute || (window as any).siyuan?.ws?.protyle?.lute;
    if (activeLute) return activeLute;

    if (cachedRichLute) return cachedRichLute;
    const LuteCtor = (window as any).Lute;
    if (!LuteCtor?.New) {
        throw new Error("Lute is unavailable");
    }
    const lute = LuteCtor.New();
    lute.SetProtyleWYSIWYG?.(true);
    lute.SetTextMark?.(true);
    lute.SetHTMLTag2TextMark?.(true);
    lute.SetBlockRef?.(true);
    lute.SetFileAnnotationRef?.(true);
    lute.SetTag?.(true);
    lute.SetInlineMath?.(true);
    lute.SetInlineMathAllowDigitAfterOpenMarker?.(true);
    lute.SetGFMStrikethrough?.(true);
    lute.SetGFMStrikethrough1?.(false);
    lute.SetMark?.(true);
    lute.SetSup?.(true);
    lute.SetSub?.(true);
    lute.SetKramdownIAL?.(true);
    lute.SetInlineAsterisk?.(true);
    lute.SetInlineUnderscore?.(true);
    cachedRichLute = lute;
    return cachedRichLute;
}

/**
 * 清理行内 Markdown 中的零宽边界字符与尾随 IAL
 */
export function normalizeInlineMd(md: string): string {
    return String(md || "")
        .replace(/\{:[^}]+\}/g, "")
        .replace(/[\u200B\u2060]/g, "")
        .replace(/[\r\n]+/g, " ")
        .trim();
}

/**
 * 将单段 blockDOM 转为标准行内 Markdown（BlockDOM2StdMd，而非会输出 <span> 的 BlockDOM2Md）
 */
export function blockDOMToInlineMd(blockDOM: string): string {
    if (!blockDOM) return "";
    const lute = getConfiguredLute();
    const stdMd = typeof lute.BlockDOM2StdMd === "function"
        ? lute.BlockDOM2StdMd(blockDOM)
        : lute.BlockDOM2Md(blockDOM);
    return normalizeInlineMd(stdMd);
}

const INLINE_PARSE_SENTINEL = "INDEXOSINLINE";

/**
 * 将行内 Markdown 转为思源文档标题接口要求的单段 NodeParagraph blockDOM。
 * 使用行首哨兵阻止 Lute 将 `1. ` / `- ` / `> ` / `# ` 等前缀误解析为块级列表/引述/标题。
 */
export function inlineMdToParagraphDOM(inlineMd: string, nodeId?: string): string {
    const safeMd = normalizeInlineMd(inlineMd);
    const lute = getConfiguredLute();
    const rawDom = String(lute.Md2BlockDOM(INLINE_PARSE_SENTINEL + safeMd) || "");

    const tpl = document.createElement("template");
    tpl.innerHTML = rawDom;
    const firstEditable = tpl.content.querySelector('[contenteditable="true"]');
    let innerHtml = firstEditable ? firstEditable.innerHTML : safeMd;
    if (innerHtml.startsWith(INLINE_PARSE_SENTINEL)) {
        innerHtml = innerHtml.slice(INLINE_PARSE_SENTINEL.length);
    }
    const id = nodeId || (window as any).Lute?.NewNodeID?.() || "";

    return `<div data-node-id="${id}" data-type="NodeParagraph" class="p"><div contenteditable="true" spellcheck="false">${innerHtml}</div><div class="protyle-attr" contenteditable="false"></div></div>`;
}

/**
 * 从思源内核读取文档完整标题信息（含行内富文本 blockDOM、revision 与标准行内 Markdown）
 */
export async function getDocTitleInfo(docId: string): Promise<DocTitleInfo | null> {
    const data = await post("/api/block/getDocTitle", { id: docId });
    if (!data) return null;
    const markdown = data.format === "inline-ast" && data.blockDOM
        ? blockDOMToInlineMd(data.blockDOM)
        : normalizeInlineMd(data.text || "");
    return {
        id: data.id || docId,
        format: data.format || "plain",
        text: String(data.text || "").trim(),
        blockDOM: data.blockDOM || "",
        revision: String(data.revision || ""),
        markdown
    };
}

/**
 * 将行内富文本 Markdown 写入文档标题（使用新版 setDocTitle 事务 + expectedRevision 乐观锁）
 */
export async function setDocTitleRich(docId: string, inlineMd: string): Promise<boolean> {
    const current = await getDocTitleInfo(docId);
    if (!current) return false;

    const cleanTarget = normalizeInlineMd(inlineMd);
    if (!cleanTarget || cleanTarget === current.markdown) return true;

    const blockDOM = inlineMdToParagraphDOM(cleanTarget);
    const res = await fetch("/api/transactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            app: "plugin-index",
            reqId: Date.now(),
            transactions: [{
                doOperations: [{
                    action: "setDocTitle",
                    id: docId,
                    data: {
                        blockDOM,
                        expectedRevision: current.revision
                    }
                }]
            }]
        })
    });
    const json = await res.json();
    if (json.code === -409) {
        console.warn(`[DocTitle] 写入冲突 (-409)，跳过覆盖文档 ${docId}`);
        return false;
    }
    if (json.code !== 0) {
        throw new Error(json.msg || `setDocTitle failed (${json.code})`);
    }
    return true;
}

/**
 * 从行内 Markdown 提取纯文本（用于 createDocByParent 初始纯文本标题）
 */
export function inlineMdToPlainText(inlineMd: string): string {
    const clean = normalizeInlineMd(inlineMd);
    if (!clean) return "";
    const lute = getConfiguredLute();
    const dom = String(lute.Md2BlockDOM(INLINE_PARSE_SENTINEL + clean) || "");
    const tpl = document.createElement("template");
    tpl.innerHTML = dom;
    const editable = tpl.content.querySelector('[contenteditable="true"]');
    let text = (editable?.textContent || tpl.content.textContent || "").replace(/[\u200B\u2060]/g, "");
    if (text.startsWith(INLINE_PARSE_SENTINEL)) {
        text = text.slice(INLINE_PARSE_SENTINEL.length);
    }
    return text.trim() || clean;
}

/**
 * 从「链接挂在图标上」的列表 Markdown 中解析每个块 ID 对应的可编辑行内富文本标题：
 * - `[icon](siyuan://blocks/id) title`
 * - `((id "icon")) title`
 */
export function parseIconBoundTitlesFromMarkdown(md: string): Map<string, string> {
    const result = new Map<string, string>();
    if (!md) return result;

    for (const rawLine of md.split("\n")) {
        const line = normalizeInlineMd(rawLine.replace(/\{:[^}]+\}/g, ""));
        if (!line) continue;

        const iconLinkMatch = line.match(/^(?:>\s*)*(?:[*+-]|\d+\.)\s+\[[^\]]+\]\(siyuan:\/\/blocks\/([a-zA-Z0-9-]+)\)\s+(.+)$/);
        if (iconLinkMatch) {
            const title = iconLinkMatch[2].trim();
            if (title) result.set(iconLinkMatch[1], title);
            continue;
        }

        const iconRefMatch = line.match(/^(?:>\s*)*(?:[*+-]|\d+\.)\s+\(\((\d{14}-[0-9a-z]{7})\s+["'][^"']*["']\)\)\s+(.+)$/);
        if (iconRefMatch) {
            const title = iconRefMatch[2].trim();
            if (title) result.set(iconRefMatch[1], title);
        }
    }

    return result;
}
