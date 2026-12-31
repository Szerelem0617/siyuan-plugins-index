/**
 * home-knowledge.ts
 *
 * 「知识回顾」闭环数据与思源原生写入层（100% 思源原生存储与原生可联动体系，零私有标签属性）：
 * - 旧记重温（Tiago Forte 渐进式总结）：按随机 / 往年今日 / 沉睡每次抽 8 篇，单击即在可编辑悬浮窗（Glance）中
 *   直接做行内标记、下划线、彩字、行内备注、块级上色，亦可一键打原生书签 / 原生标签 / 追加双链到今日日记 / 丢弃删除；
 * - 摘录回味：Readwise 式单条慢品摘录，按需采集思源原生 `==标记==` / 下划线 / 彩字底色 / 行内备注 / 行内代码 / 键盘 / 块级上色 / 引述整块，支持复制重点与顺手写感悟进今日日记；
 * - 启发一问：精选 48 道启发式深度问题，回答直接以引述块追加写入今日 Daily Note 并以 `custom-ix-daily-q` 记录回显。
 */

import { fetchSyncPost } from "siyuan";
import {
    HABIT_ATTR_NAME,
    POMODORO_ATTR_NAME,
    ensureTodayDailyNoteId
} from "./home-habits";
import {
    decodeDocIcon,
    fetchNotebookNameMap,
    parseSiYuanTimestamp
} from "./home-queries";
import {
    TIMEPLAN_DAILY_ATTR,
    TIMEPLAN_SLOTS_COUNT,
    computeDayAdherence,
    formatDurationHours,
    normalizeSlots
} from "./home-timeplan";
import {
    EXCERPT_STYLE_ORDER,
    homeWidgetPrefsStore,
    type ExcerptStyleKind
} from "./home-widget-prefs";
import { ht, notifyHomeDataChanged } from "./home-ui";
import {
    escapeSql,
    extractAttrFromIAL,
    formatDateKey,
    isVaultNotebook,
    parseIalTags
} from "./home-utils";

export { EXCERPT_STYLE_ORDER, type ExcerptStyleKind };

export const REVISIT_BATCH_SIZE = 8;

export type RevisitSourceMode = "random" | "onthisday" | "dormant";

export interface RevisitDocItem {
    id: string;
    box: string;
    path: string;
    title: string;
    notebookName: string;
    hpath: string;
    iconText: string;
    iconIsImage: boolean;
    updated: string;
    bookmark: string;
    tags: string[];
    badgeText?: string;
}

export interface ExcerptSegment {
    text: string;
    mark?: boolean;
    underline?: boolean;
    strong?: boolean;
    em?: boolean;
    strike?: boolean;
    code?: boolean;
    kbd?: boolean;
    color?: string;
    backgroundColor?: string;
    memo?: string;
    isMemoNote?: boolean;
}

export interface ExcerptItem {
    key: string;
    matchedStyles: ExcerptStyleKind[];
    blockColor?: string;
    blockBg?: string;
    text: string;
    focusText: string;
    hasInlineFocus: boolean;
    segments: ExcerptSegment[];
    blockId: string;
    rootId: string;
    docTitle: string;
    notebookName: string;
    hpath: string;
}

export interface ExcerptsData {
    items: ExcerptItem[];
    styleCounts: Record<ExcerptStyleKind, number>;
}

function formatDormantAge(days: number): string {
    if (days >= 365) {
        const years = (days / 365).toFixed(1).replace(/\.0$/, "");
        return ht(`${years} 年未改`, `${years}y idle`);
    }
    const months = Math.max(3, Math.round(days / 30));
    return ht(`${months} 月未改`, `${months}mo idle`);
}

/** 抽取一批（严格最多 8 篇）用于「旧记重温（Label or Discard）」的旧文档 */
export async function fetchRevisitBatch(
    source: RevisitSourceMode,
    excludeDocId = ""
): Promise<RevisitDocItem[]> {
    const now = new Date();
    const curYear = now.getFullYear();
    const mmdd = `${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;

    let stmt: string;
    if (source === "onthisday") {
        stmt = `SELECT id, box, path, hpath, content, created, updated, ial
                FROM blocks
                WHERE type = 'd'
                  AND substr(created, 5, 4) = '${mmdd}'
                  AND substr(created, 1, 4) < '${curYear}'
                ORDER BY created DESC
                LIMIT ${REVISIT_BATCH_SIZE * 2}`;
    } else if (source === "dormant") {
        const cutoff = new Date();
        cutoff.setHours(0, 0, 0, 0);
        cutoff.setDate(cutoff.getDate() - 90);
        const cutoffPrefix = `${cutoff.getFullYear()}${String(cutoff.getMonth() + 1).padStart(2, "0")}${String(cutoff.getDate()).padStart(2, "0")}000000`;
        stmt = `SELECT id, box, path, hpath, content, created, updated, ial
                FROM blocks
                WHERE type = 'd'
                  AND updated < '${cutoffPrefix}'
                ORDER BY RANDOM()
                LIMIT ${REVISIT_BATCH_SIZE * 2 + 6}`;
    } else {
        stmt = `SELECT id, box, path, hpath, content, created, updated, ial
                FROM blocks
                WHERE type = 'd'
                ORDER BY RANDOM()
                LIMIT ${REVISIT_BATCH_SIZE * 2 + 6}`;
    }

    const [sqlRes, notebookMap] = await Promise.all([
        fetchSyncPost("/api/query/sql", { stmt }),
        fetchNotebookNameMap()
    ]);

    const nowMs = Date.now();
    const rows: any[] = Array.isArray(sqlRes?.data) ? sqlRes.data : [];
    return rows
        .filter(r => r?.id && r.id !== excludeDocId && !isVaultNotebook(notebookMap, r.box))
        .slice(0, REVISIT_BATCH_SIZE)
        .map((r) => {
            const ial = String(r.ial || "");
            const iconMatch = ial.match(/icon="([^"]+)"/);
            const decoded = decodeDocIcon(iconMatch ? iconMatch[1] : "");
            const hpath = String(r.hpath || "");
            const title = String(r.content || "").trim() || hpath.split("/").pop() || "未命名文档";
            const updated = String(r.updated || "");

            let badgeText: string | undefined;
            if (source === "onthisday") {
                const createdYear = Number(String(r.created || "").slice(0, 4)) || curYear - 1;
                badgeText = ht(`${createdYear} · ${Math.max(1, curYear - createdYear)}年前`, `${createdYear}`);
            } else if (source === "dormant") {
                const updatedMs = parseSiYuanTimestamp(updated);
                const days = Number.isFinite(updatedMs)
                    ? Math.max(90, Math.floor((nowMs - updatedMs) / 86_400_000))
                    : 90;
                badgeText = formatDormantAge(days);
            }

            return {
                id: String(r.id),
                box: String(r.box || ""),
                path: String(r.path || ""),
                title,
                notebookName: notebookMap.get(r.box) || "",
                hpath,
                iconText: decoded.text,
                iconIsImage: decoded.isImage,
                updated,
                bookmark: extractAttrFromIAL(ial, "bookmark"),
                tags: parseIalTags(ial),
                badgeText
            };
        });
}

/** 写入思源原生文档书签（bookmark）与文档标签（tags），实时联动左侧书签/标签栏、快速跳转与摘录回味 */
export async function saveDocNativeMeta(
    docId: string,
    bookmark: string,
    tags: readonly string[]
): Promise<boolean> {
    const cleanBookmark = bookmark.trim();
    const seen = new Set<string>();
    const cleanTags: string[] = [];
    for (const raw of tags) {
        const t = raw.trim().replace(/^#+|#+$/g, "").replace(/,/g, "");
        if (t && !seen.has(t)) {
            seen.add(t);
            cleanTags.push(t);
        }
    }
    const res = await fetchSyncPost("/api/attr/setBlockAttrs", {
        id: docId,
        attrs: {
            bookmark: cleanBookmark,
            tags: cleanTags.join(",")
        }
    });
    if (res?.code !== 0) return false;
    notifyHomeDataChanged("doc");
    return true;
}

/** 将某篇旧笔记以思源原生块引用追加到今日日记，方便顺手建立连接 */
export async function appendDocRefToTodayDailyNote(docId: string, docTitle: string): Promise<boolean> {
    const dailyId = await ensureTodayDailyNoteId();
    if (!dailyId) return false;
    const safeTitle = docTitle.replace(/"/g, "'").trim() || docId;
    const res = await fetchSyncPost("/api/block/appendBlock", {
        dataType: "markdown",
        data: `- ((${docId} "${safeTitle}"))`,
        parentID: dailyId
    });
    if (res?.code !== 0) return false;
    notifyHomeDataChanged("doc");
    return true;
}

const SAFE_CSS_COLOR_RE = /^(?:var\(--[a-z0-9-]+\)|#[0-9a-f]{3,8}|(?:rgb|hsl)a?\([\d.,\s%/+-]+\)|[a-z]{3,20})$/i;

function sanitizeCssColor(raw: string): string | undefined {
    const clean = raw.trim();
    return clean && SAFE_CSS_COLOR_RE.test(clean) ? clean : undefined;
}

function decodeMemoPlainText(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (typeof DOMParser === "undefined") return trimmed.replace(/\s+/g, " ");
    const doc = new DOMParser().parseFromString(trimmed, "text/html");
    return (doc.body.textContent || "").replace(/[\u200B\u200D\uFEFF]/g, "").replace(/\s+/g, " ").trim();
}

interface InlineWalkStyle {
    mark?: boolean;
    underline?: boolean;
    strong?: boolean;
    em?: boolean;
    strike?: boolean;
    code?: boolean;
    kbd?: boolean;
    color?: string;
    backgroundColor?: string;
    memo?: string;
}

/** 将思源 /api/block/getBlockDOMs 返回的原生块 DOM 解析为结构化行内片段 + 块级色彩（零 {@html}、零 XSS） */
function parseBlockDOMToSegments(dom: string): {
    segments: ExcerptSegment[];
    plainText: string;
    blockColor?: string;
    blockBg?: string;
} {
    if (!dom || typeof DOMParser === "undefined") {
        return { segments: [], plainText: "" };
    }
    const doc = new DOMParser().parseFromString(dom, "text/html");
    const rootBlockEl = doc.body.firstElementChild as HTMLElement | null;
    const blockColor = rootBlockEl ? sanitizeCssColor(rootBlockEl.style.getPropertyValue("color")) : undefined;
    const blockBg = rootBlockEl ? sanitizeCssColor(rootBlockEl.style.getPropertyValue("background-color")) : undefined;

    const editables = Array.from(doc.body.querySelectorAll<HTMLElement>('[contenteditable="true"]'))
        .filter(el => !el.closest(".protyle-attr, .callout-info"))
        .slice(0, 3);
    if (editables.length === 0) {
        return { segments: [], plainText: "", blockColor, blockBg };
    }

    const segments: ExcerptSegment[] = [];

    const pushText = (raw: string, style: InlineWalkStyle): void => {
        const cleaned = raw.replace(/[\u200B\u200D\uFEFF]/g, "").replace(/\s+/g, " ");
        if (!cleaned) return;
        if (cleaned === " " && segments.length === 0) return;
        segments.push({ text: cleaned, ...style });
    };

    const walkNode = (node: Node, style: InlineWalkStyle): void => {
        if (node.nodeType === Node.TEXT_NODE) {
            pushText(node.textContent || "", style);
            return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const el = node as HTMLElement;
        if (el.classList.contains("protyle-attr") || el.tagName === "SVG") return;
        if (el.tagName === "BR") {
            pushText(" ", style);
            return;
        }
        if (el.tagName === "IMG") {
            const alt = el.getAttribute("alt") || "";
            if (alt && el.classList.contains("emoji")) pushText(alt, style);
            return;
        }

        const nextStyle: InlineWalkStyle = { ...style };
        let memoNote = "";
        const dataType = el.getAttribute("data-type");
        if (dataType) {
            const tokens = new Set(dataType.split(/\s+/).filter(Boolean));
            if (tokens.has("inline-math")) {
                const latex = (el.getAttribute("data-content") || "").trim();
                if (latex) pushText(latex, { ...nextStyle, code: true });
                return;
            }
            if (tokens.has("mark")) nextStyle.mark = true;
            if (tokens.has("u")) nextStyle.underline = true;
            if (tokens.has("strong")) nextStyle.strong = true;
            if (tokens.has("em")) nextStyle.em = true;
            if (tokens.has("s")) nextStyle.strike = true;
            if (tokens.has("code")) nextStyle.code = true;
            if (tokens.has("kbd")) nextStyle.kbd = true;
            if (tokens.has("text")) {
                const color = sanitizeCssColor(el.style.getPropertyValue("color"));
                const bg = sanitizeCssColor(el.style.getPropertyValue("background-color"));
                if (color) nextStyle.color = color;
                if (bg) nextStyle.backgroundColor = bg;
            }
            if (tokens.has("inline-memo")) {
                memoNote = decodeMemoPlainText(el.getAttribute("data-inline-memo-content") || "");
                nextStyle.memo = memoNote || " ";
            }
        }

        if (el.tagName === "KBD") nextStyle.kbd = true;

        for (const child of Array.from(el.childNodes)) {
            walkNode(child, nextStyle);
        }
        if (memoNote) {
            segments.push({ text: memoNote, isMemoNote: true });
        }
    };

    editables.forEach((editable, idx) => {
        if (idx > 0 && segments.length > 0) {
            segments.push({ text: " " });
        }
        for (const child of Array.from(editable.childNodes)) {
            walkNode(child, {});
        }
    });

    while (segments.length > 0 && !segments[0].isMemoNote) {
        segments[0].text = segments[0].text.replace(/^\s+/, "");
        if (!segments[0].text) segments.shift();
        else break;
    }
    while (segments.length > 0 && !segments[segments.length - 1].isMemoNote) {
        const last = segments[segments.length - 1];
        last.text = last.text.replace(/\s+$/, "");
        if (!last.text) segments.pop();
        else break;
    }

    const plainText = segments
        .filter(s => !s.isMemoNote)
        .map(s => s.text)
        .join("")
        .replace(/\s+/g, " ")
        .trim();

    return { segments, plainText, blockColor, blockBg };
}

function shuffleInPlace<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

function extractExcerptFocusText(
    segments: readonly ExcerptSegment[],
    matchedStyles: readonly ExcerptStyleKind[],
    plainText: string
): { focusText: string; hasInlineFocus: boolean } {
    const styleSet = new Set(matchedStyles);
    const isInlineFocus = (seg: ExcerptSegment): boolean => {
        if (seg.isMemoNote) return false;
        if (styleSet.has("mark") && seg.mark) return true;
        if (styleSet.has("u") && seg.underline) return true;
        if (styleSet.has("text") && Boolean(seg.color || seg.backgroundColor)) return true;
        if (styleSet.has("inline-memo") && Boolean(seg.memo)) return true;
        if (styleSet.has("code") && seg.code) return true;
        if (styleSet.has("kbd") && seg.kbd) return true;
        return false;
    };

    const chunks: string[] = [];
    let buf = "";
    for (const seg of segments) {
        if (seg.isMemoNote) continue;
        if (isInlineFocus(seg)) {
            buf += seg.text;
        } else if (buf.trim()) {
            chunks.push(buf.trim());
            buf = "";
        }
    }
    if (buf.trim()) chunks.push(buf.trim());

    if (chunks.length > 0) {
        const joined = chunks.join(" / ");
        if (joined && joined !== plainText) {
            return { focusText: joined, hasInlineFocus: true };
        }
    }
    return { focusText: plainText, hasInlineFocus: false };
}

function emptyExcerptStyleCounts(): Record<ExcerptStyleKind, number> {
    return {
        mark: 0,
        u: 0,
        text: 0,
        "inline-memo": 0,
        code: 0,
        kbd: 0,
        "block-color": 0,
        quote: 0
    };
}

/** 将一条摘录连同此刻感悟以原生块引用追加写入今日日记，建立跨时间连接 */
export async function appendExcerptNoteToTodayDailyNote(
    blockId: string,
    docTitle: string,
    excerptSnippet: string,
    thought: string
): Promise<boolean> {
    const cleanThought = thought.trim();
    if (!blockId || !cleanThought) return false;
    const dailyId = await ensureTodayDailyNoteId();
    if (!dailyId) return false;

    const cleanAnchor = (excerptSnippet.trim() || docTitle.trim() || blockId)
        .replace(/["\r\n]/g, " ")
        .replace(/\s+/g, " ")
        .slice(0, 48);
    const thoughtLines = cleanThought.split(/\r?\n/).map(line => `> ${line}`).join("\n");
    const md = `> 💬 ((${blockId} "${cleanAnchor}"))\n>\n${thoughtLines}`;

    const res = await fetchSyncPost("/api/block/appendBlock", {
        dataType: "markdown",
        data: md,
        parentID: dailyId
    });
    if (res?.code !== 0) return false;
    notifyHomeDataChanged("doc");
    return true;
}

/** 按需采集「摘录回味」：仅查询用户已启用的格式来源（零书签/标签重复，先随机抽样再 JOIN 降开销） */
export async function fetchReviewExcerpts(
    excludeDocId: string,
    enabledStyles: readonly ExcerptStyleKind[]
): Promise<ExcerptsData> {
    const activeStyles = EXCERPT_STYLE_ORDER.filter(k => enabledStyles.includes(k));
    if (activeStyles.length === 0) {
        return { items: [], styleCounts: emptyExcerptStyleCounts() };
    }

    const perStyleTarget = activeStyles.length === 1 ? 8 : activeStyles.length <= 3 ? 6 : 4;
    const sampleLimit = perStyleTarget * 3 + 4;
    const excludeInnerRoot = excludeDocId ? `AND root_id != '${escapeSql(excludeDocId)}'` : "";

    const buildSpanStyleSql = (spanWhere: string): string => `
        SELECT s.block_id, s.root_id, s.box,
               d.content AS doc_title, d.hpath
        FROM (
            SELECT block_id, root_id, box
            FROM spans
            WHERE ${spanWhere}
              ${excludeInnerRoot}
            GROUP BY block_id
            ORDER BY RANDOM()
            LIMIT ${sampleLimit}
        ) s
        JOIN blocks b ON b.id = s.block_id
        JOIN blocks d ON d.id = s.root_id AND d.type = 'd'
        WHERE b.type IN ('p', 'h', 'b', 'callout')
          AND length(trim(b.content)) >= 6
    `;

    const buildBlockStyleSql = (blockWhere: string): string => `
        SELECT b.id AS block_id, b.root_id, b.box,
               d.content AS doc_title, d.hpath
        FROM (
            SELECT id, root_id, box
            FROM blocks
            WHERE ${blockWhere}
              ${excludeInnerRoot}
            ORDER BY RANDOM()
            LIMIT ${sampleLimit}
        ) b
        JOIN blocks d ON d.id = b.root_id AND d.type = 'd'
    `;

    const styleSqlMap: Record<ExcerptStyleKind, string> = {
        mark: buildSpanStyleSql("(' ' || type || ' ') LIKE '% mark %'"),
        u: buildSpanStyleSql("(' ' || type || ' ') LIKE '% u %'"),
        text: buildSpanStyleSql("(' ' || type || ' ') LIKE '% text %' AND ial LIKE '%color:%'"),
        "inline-memo": buildSpanStyleSql("(' ' || type || ' ') LIKE '% inline-memo %'"),
        code: buildSpanStyleSql("(' ' || type || ' ') LIKE '% code %'"),
        kbd: buildSpanStyleSql("(' ' || type || ' ') LIKE '% kbd %'"),
        "block-color": buildBlockStyleSql("type IN ('p', 'h', 'b', 'callout', 'i') AND ial LIKE '%style=%' AND ial LIKE '%color:%' AND length(trim(content)) >= 6"),
        quote: buildBlockStyleSql("type IN ('b', 'callout') AND length(trim(content)) >= 12")
    };

    const [queryResults, notebookMap] = await Promise.all([
        Promise.all(
            activeStyles.map(async (kind) => ({
                kind,
                res: await fetchSyncPost("/api/query/sql", { stmt: styleSqlMap[kind] })
            }))
        ),
        fetchNotebookNameMap()
    ]);

    interface PendingBlockCandidate {
        blockId: string;
        rootId: string;
        box: string;
        docTitle: string;
        hpath: string;
        styles: Set<ExcerptStyleKind>;
    }
    const candidateMap = new Map<string, PendingBlockCandidate>();
    const idsByStyle = new Map<ExcerptStyleKind, string[]>();

    for (const { kind, res } of queryResults) {
        const rows: any[] = Array.isArray(res?.data) ? res.data : [];
        const list: string[] = [];
        for (const r of rows) {
            const bid = String(r?.block_id || "");
            if (!bid || isVaultNotebook(notebookMap, r.box)) continue;
            if (list.length >= perStyleTarget) break;
            let entry = candidateMap.get(bid);
            if (!entry) {
                const hpath = String(r.hpath || "");
                entry = {
                    blockId: bid,
                    rootId: String(r.root_id || ""),
                    box: String(r.box || ""),
                    docTitle: String(r.doc_title || "").trim() || hpath.split("/").pop() || "未命名文档",
                    hpath,
                    styles: new Set<ExcerptStyleKind>()
                };
                candidateMap.set(bid, entry);
            }
            entry.styles.add(kind);
            list.push(bid);
        }
        shuffleInPlace(list);
        idsByStyle.set(kind, list);
    }

    const candidateIds = Array.from(candidateMap.keys());
    const domRes = candidateIds.length > 0
        ? await fetchSyncPost("/api/block/getBlockDOMs", { ids: candidateIds })
        : null;
    const domMap: Record<string, string> = domRes?.data && typeof domRes.data === "object" ? domRes.data : {};

    const itemById = new Map<string, ExcerptItem>();
    const styleCounts = emptyExcerptStyleCounts();

    for (const cand of candidateMap.values()) {
        const rawDom = domMap[cand.blockId];
        if (!rawDom) continue;
        const { segments, plainText, blockColor, blockBg } = parseBlockDOMToSegments(rawDom);
        if (segments.length === 0 || plainText.length < 4) continue;

        const matchedStyles = activeStyles.filter(k => cand.styles.has(k));
        if (matchedStyles.length === 0) continue;

        for (const k of matchedStyles) {
            styleCounts[k] += 1;
        }
        const { focusText, hasInlineFocus } = extractExcerptFocusText(segments, matchedStyles, plainText);

        itemById.set(cand.blockId, {
            key: `blk:${cand.blockId}`,
            matchedStyles,
            ...(blockColor ? { blockColor } : {}),
            ...(blockBg ? { blockBg } : {}),
            text: plainText,
            focusText,
            hasInlineFocus,
            segments,
            blockId: cand.blockId,
            rootId: cand.rootId,
            docTitle: cand.docTitle,
            notebookName: notebookMap.get(cand.box) || "",
            hpath: cand.hpath
        });
    }

    // 跨启用来源轮询交错排布，保证「全部」流里高基数来源（如行内代码）不会淹没低频高亮/键盘
    const items: ExcerptItem[] = [];
    const seen = new Set<string>();
    const cursors = new Map<ExcerptStyleKind, number>(activeStyles.map(k => [k, 0]));
    let progressed = true;
    while (progressed) {
        progressed = false;
        for (const kind of activeStyles) {
            const list = idsByStyle.get(kind) || [];
            let idx = cursors.get(kind) || 0;
            while (idx < list.length) {
                const bid = list[idx++];
                if (seen.has(bid)) continue;
                const item = itemById.get(bid);
                if (!item) continue;
                seen.add(bid);
                items.push(item);
                progressed = true;
                break;
            }
            cursors.set(kind, idx);
        }
    }

    return { items, styleCounts };
}

export interface DayRetroSummary {
    habits?: {
        done: number;
        total: number;
        detail: string;
    };
    pomodoro?: {
        count: number;
        minutes: number;
    };
    timeplan?: {
        completionPct: number;
        completedHours: number;
        adherencePct: number;
        elapsedPlannedHours: number;
        actualHours: number;
        totalPlannedHours: number;
        detail: string;
    };
}

/** 读取某一天 Daily Note 上已归档的原生主页属性，供「创作月历」历史回溯展示 */
export async function fetchDayRetroSummary(
    dailyNoteId: string,
    dateKey: string
): Promise<DayRetroSummary | null> {
    if (!dailyNoteId) return null;
    await homeWidgetPrefsStore.init();

    const res = await fetchSyncPost("/api/query/sql", {
        stmt: `SELECT name, value
               FROM attributes
               WHERE block_id = '${escapeSql(dailyNoteId)}'
                 AND name IN ('${HABIT_ATTR_NAME}', '${POMODORO_ATTR_NAME}', '${TIMEPLAN_DAILY_ATTR}')`
    });
    const rows: Array<{ name?: string; value?: string }> =
        res?.code === 0 && Array.isArray(res?.data) ? res.data : [];
    if (rows.length === 0) return null;

    const attrMap = new Map<string, string>();
    for (const r of rows) {
        if (r?.name && r.value) attrMap.set(String(r.name), String(r.value));
    }

    const summary: DayRetroSummary = {};

    // 1. 习惯打卡回顾
    const rawHabits = attrMap.get(HABIT_ATTR_NAME);
    if (rawHabits) {
        try {
            const counts = JSON.parse(rawHabits) as Record<string, number>;
            if (counts && typeof counts === "object") {
                const defs = homeWidgetPrefsStore.getHabits();
                const defMap = new Map(defs.map(d => [d.id, d]));
                let done = 0;
                const detailParts: string[] = [];
                for (const def of defs) {
                    const c = Number(counts[def.id]) || 0;
                    if (c >= def.target) done += 1;
                    if (c > 0) detailParts.push(`${def.icon}${def.label} ${c}/${def.target}`);
                }
                // 兼容历史曾打卡但后来已删除定义的习惯条目
                let extraTotal = 0;
                for (const [id, val] of Object.entries(counts)) {
                    const n = Number(val) || 0;
                    if (n > 0 && !defMap.has(id)) {
                        done += 1;
                        extraTotal += 1;
                    }
                }
                const total = defs.length + extraTotal;
                if (detailParts.length > 0 || extraTotal > 0) {
                    summary.habits = {
                        done,
                        total: Math.max(done, total),
                        detail: detailParts.join(" · ")
                    };
                }
            }
        } catch {
            // ignore malformed JSON
        }
    }

    // 2. 番茄专注回顾
    const rawPomo = attrMap.get(POMODORO_ATTR_NAME);
    if (rawPomo) {
        try {
            const parsed = JSON.parse(rawPomo);
            const count = Number(parsed?.count) || 0;
            const minutes = Number(parsed?.minutes) || 0;
            if (count > 0 || minutes > 0) {
                summary.pomodoro = { count, minutes };
            }
        } catch {
            // ignore malformed JSON
        }
    }

    // 3. 时间规划履约回顾
    const rawTp = attrMap.get(TIMEPLAN_DAILY_ATTR);
    if (rawTp) {
        try {
            const parsed = JSON.parse(rawTp);
            const plan = normalizeSlots(parsed?.plan);
            const actual = normalizeSlots(parsed?.actual);
            const labels: Record<string, string> = parsed?.labels && typeof parsed.labels === "object" ? parsed.labels : {};
            const now = new Date();
            const todayKey = formatDateKey(now);
            const nowMinutes = now.getHours() * 60 + now.getMinutes();
            const stats = computeDayAdherence({ plan, actual }, dateKey, todayKey, nowMinutes);
            if (stats.actualHours > 0 || stats.totalPlannedHours > 0) {
                const src = stats.actualHours > 0 ? actual : plan;
                const counts: Record<string, number> = {};
                for (let i = 0; i < TIMEPLAN_SLOTS_COUNT; i++) {
                    const ch = src[i];
                    if (ch !== ".") counts[ch] = (counts[ch] || 0) + 1;
                }
                const parts = Object.entries(counts)
                    .map(([code, slots]) => `${labels[code] || code} ${formatDurationHours(slots * 0.5)}`);
                const head = stats.totalPlannedHours > 0
                    ? ht(
                        `总量完成 ${stats.completionPct}%（${formatDurationHours(stats.completedHours)} / 规划 ${formatDurationHours(stats.totalPlannedHours)}）` +
                        (stats.elapsedPlannedHours > 0 ? ` · 按点履约 ${stats.adherencePct}%` : ""),
                        `Quota ${stats.completionPct}% (${formatDurationHours(stats.completedHours)}/${formatDurationHours(stats.totalPlannedHours)})` +
                        (stats.elapsedPlannedHours > 0 ? ` · On-time ${stats.adherencePct}%` : "")
                    )
                    : ht(`执行 ${formatDurationHours(stats.actualHours)}`, `Done ${formatDurationHours(stats.actualHours)}`);
                summary.timeplan = {
                    completionPct: stats.completionPct,
                    completedHours: stats.completedHours,
                    adherencePct: stats.adherencePct,
                    elapsedPlannedHours: stats.elapsedPlannedHours,
                    actualHours: stats.actualHours,
                    totalPlannedHours: stats.totalPlannedHours,
                    detail: parts.length > 0 ? `${head} · ${parts.join(" / ")}` : head
                };
            }
        } catch {
            // ignore malformed JSON
        }
    }

    if (!summary.habits && !summary.pomodoro && !summary.timeplan) {
        return null;
    }
    return summary;
}
