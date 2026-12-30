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

export { EXCERPT_STYLE_ORDER, type ExcerptStyleKind };

export const DAILY_QUESTION_ATTR = "custom-ix-daily-q";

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

export interface DailyQuestionItem {
    zh: string;
    en: string;
}

export interface DailyQuestionRecord {
    dateKey: string;
    docId: string;
    blockId: string;
    question: string;
    answer: string;
}

const DAILY_QUESTIONS: readonly DailyQuestionItem[] = [
    { zh: "如果今天只能做成一件事，哪一件完成后会让你觉得今天很值？", en: "If today had room for only one win, which one would make the day worthwhile?" },
    { zh: "最近哪个曾深信不疑的观念，正在被新的事实动摇？", en: "Which belief you once held firmly is being challenged by new evidence?" },
    { zh: "此刻占用你最多心力的事，一年后回头看还重要吗？", en: "Will what consumes most of your mind today still matter a year from now?" },
    { zh: "最近哪一次「主动说不」帮你省下了最宝贵的时间或精力？", en: "What recent 'no' saved you the most precious time or energy?" },
    { zh: "有没有一件事，你明明知道该做，却一直在用「准备」来拖延？", en: "What are you postponing under the disguise of 'preparing'?" },
    { zh: "本周哪一个微小瞬间，让你感到内心非常平静或充实？", en: "Which small moment this week brought you genuine calm or fulfillment?" },
    { zh: "如果把你现在最难的卡点交给最佩服的朋友处理，他第一步会做什么？", en: "If a friend you deeply admire faced your hardest blocker, what would their first move be?" },
    { zh: "最近读过或听过的一句话里，哪一句最值得你放进日常行动？", en: "Which line you read or heard recently deserves to become a daily habit?" },
    { zh: "你最近做的事情中，哪 20% 产生了 80% 的真实推进？", en: "Which 20% of your recent effort created 80% of the real progress?" },
    { zh: "如果不考虑别人怎么看，你现在最想尝试的一个小实验是什么？", en: "Ignoring outside expectations, what small experiment would you try right now?" },
    { zh: "最近哪个让你烦躁的瞬间，其实暴露了你在意的一条底线？", en: "What recent annoyance quietly revealed a boundary you truly care about?" },
    { zh: "过去一周里，你学到了哪一个「反直觉」的细节？", en: "What counterintuitive detail did you learn over the past week?" },
    { zh: "此刻如果必须从你的待办清单里永久删掉一半，你会先划掉哪些？", en: "If you had to permanently delete half of your task list, what goes first?" },
    { zh: "哪一个老问题反复出现，说明你一直在治标而没治本？", en: "Which recurring problem signals you've been treating symptoms instead of the root cause?" },
    { zh: "最近是谁的一句提醒或帮助，你还没来得及认真说声谢谢？", en: "Who helped or reminded you recently that you haven't properly thanked yet?" },
    { zh: "如果把今天当成未来十年的一个微缩样本，你喜欢这个节奏吗？", en: "If today were a miniature sample of your next decade, would you love its rhythm?" },
    { zh: "你最近是在「解决真实问题」，还是在「打磨一个看起来很忙的幻觉」？", en: "Have you been solving a real problem lately, or polishing the illusion of being busy?" },
    { zh: "有没有一个拖了很久的 5 分钟小事，现在顺手做掉就能立刻松一口气？", en: "What lingering 5-minute task would bring instant relief if cleared right now?" },
    { zh: "最近你在哪件事上明显比半年前更从容了？", en: "Where are you noticeably calmer and more capable than six months ago?" },
    { zh: "如果只能保留 3 个核心项目，其余全部暂停一个月，你会留哪 3 个？", en: "If you could keep only 3 projects and pause everything else for a month, which 3 stay?" },
    { zh: "最近哪一次犯错或走弯路，回头看其实是最便宜的一堂学费？", en: "Which recent mistake or detour turned out to be the cheapest tuition you could pay?" },
    { zh: "今天有什么事情，其实只需要做到 70 分就完全够用了？", en: "What on your plate today only needs to be 70% good to be completely done?" },
    { zh: "你上一次完全忘记看时间、沉浸在心流里，是在做什么？", en: "What were you doing the last time you lost track of time in deep flow?" },
    { zh: "最近有没有一个模糊的想法，只要写下 3 行大纲就能立刻变清晰？", en: "What vague idea in your head would snap into focus if you wrote 3 bullet points?" },
    { zh: "你现在拥有的哪一样平常东西，其实是三年前的你非常向往的？", en: "What ordinary part of your life today was something your 3-years-ago self longed for?" },
    { zh: "如果在某个领域你想成为「不可替代」，下一步最该补齐哪块拼图？", en: "To become irreplaceable in your craft, which missing piece matters most next?" },
    { zh: "最近哪一类信息消费让你看完只剩焦虑，几乎没留下任何收获？", en: "Which source of information leaves you anxious without leaving anything useful behind?" },
    { zh: "你最近一次改变主意是什么时候？是什么说服了你？", en: "When did you last change your mind, and what actually convinced you?" },
    { zh: "今天结束后，怎么判断自己今天「休息得很好」而不是「刷手机刷累了」？", en: "How will you tell if tonight was true rest rather than exhausted scrolling?" },
    { zh: "如果明早醒来一切复杂工具都消失，只剩纸和笔，你最先会写下什么？", en: "If all tools vanished tomorrow leaving only pen and paper, what would you write first?" },
    { zh: "哪一个长期目标，其实可以通过「每天只做 10 分钟」无痛启动？", en: "Which long-term goal could start painlessly with just 10 minutes a day?" },
    { zh: "你知识库里攒下的那么多笔记，哪一个主题最值得整理成一篇给自己的指南？", en: "Across all your notes, which topic most deserves to be distilled into a personal guide?" },
    { zh: "最近有没有一个你一直回避的对话，其实早点摊开讲反而更轻松？", en: "Which avoided conversation would actually bring relief once spoken honestly?" },
    { zh: "如果给当下的生活状态起一个章节名，你会叫它什么？", en: "If this phase of your life were a book chapter, what would its title be?" },
    { zh: "你最近做的决定里，哪一个是出于「害怕错过」，而不是「真心想要」？", en: "Which recent decision came from fear of missing out rather than genuine desire?" },
    { zh: "有什么好习惯曾让你受益匪浅，但最近不知不觉断掉了？", en: "What habit once served you deeply but quietly slipped away recently?" },
    { zh: "当精力降到 30% 时，哪一件低耗能的小事依然能让你保持前进？", en: "When your energy is at 30%, what low-friction task still moves the needle?" },
    { zh: "最近哪一个人、一本书或一个作品，悄然拉高了你的审美标准？", en: "Which person, book, or work quietly raised your bar of taste recently?" },
    { zh: "你现在担心的最坏结果如果真的发生，具体会怎样？你能怎么兜底？", en: "If your current worst-case fear happened, what concretely follows and how would you recover?" },
    { zh: "今天的日程里，有没有留出哪怕 30 分钟完全属于自己的空白时间？", en: "Does today's schedule leave even 30 minutes of unscheduled space just for yourself?" },
    { zh: "最近完成的事情中，哪一件是你愿意发自内心给自己鼓掌的？", en: "Which recent accomplishment genuinely deserves your own quiet applause?" },
    { zh: "如果只能向五年后的自己提一个问题，你会问什么？", en: "If you could ask your 5-years-from-now self just one question, what would it be?" },
    { zh: "你手头哪件看起来很复杂的事，其实可以拆成「先发一条消息 / 先写第一行」？", en: "Which intimidating task reduces to simply sending one message or writing one first line?" },
    { zh: "最近哪一个瞬间让你意识到：慢一点，反而更快？", en: "What recent moment reminded you that going slower is actually faster?" },
    { zh: "如果本周结束时只复盘一条教训，你最不想重复踩哪个坑？", en: "If you take only one lesson from this week, which trap do you refuse to step into again?" },
    { zh: "有哪些一直在消耗你、却其实完全不是你责任的事情？", en: "What has been draining you lately that was never actually your responsibility?" },
    { zh: "最近什么事情让你产生了纯粹的好奇心，不图回报也想弄明白？", en: "What sparked pure curiosity recently—something you'd explore with zero reward?" },
    { zh: "如果把今天的自己当成要细心照顾的好朋友，你现在会建议他做什么？", en: "If you treated yourself today like a close friend you care for, what would you suggest right now?" }
];

function escapeSql(value: string): string {
    return value.replace(/'/g, "''");
}

function isVaultNotebook(notebookMap: Map<string, string>, boxId: string): boolean {
    return (notebookMap.get(boxId) || "") === "Index_AV_Vault";
}

function extractIalAttr(ial: string, attrName: string): string {
    if (!ial) return "";
    const re = new RegExp(`(?:^|[\\s{])${attrName}="([^"]*)"`);
    const m = re.exec(ial);
    return m ? m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").trim() : "";
}

function parseIalTags(ial: string): string[] {
    const raw = extractIalAttr(ial, "tags");
    if (!raw) return [];
    return raw.split(",").map(t => t.trim()).filter(Boolean);
}

function formatDormantAge(days: number): string {
    if (days >= 365) {
        const years = (days / 365).toFixed(1).replace(/\.0$/, "");
        return ht(`${years} 年未改`, `${years}y idle`);
    }
    const months = Math.max(3, Math.round(days / 30));
    return ht(`${months} 月未改`, `${months}mo idle`);
}

function formatDateStamp(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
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
                bookmark: extractIalAttr(ial, "bookmark"),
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

/** 采集整篇文档（含其内部任意子块）的最新修改签名，用于判定悬浮精读关闭后是否进行了渐进式标注 */
export async function fetchDocModStamp(docId: string): Promise<string> {
    if (!docId) return "";
    const safeId = escapeSql(docId);
    const res = await fetchSyncPost("/api/query/sql", {
        stmt: `SELECT MAX(updated) AS max_u, COUNT(*) AS cnt,
                      (SELECT ial FROM blocks WHERE id = '${safeId}' LIMIT 1) AS doc_ial
               FROM blocks
               WHERE root_id = '${safeId}'`
    });
    const row = Array.isArray(res?.data) ? res.data[0] : null;
    if (!row) return "";
    return `${row.max_u || ""}|${row.cnt || 0}|${row.doc_ial || ""}`;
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

/** 选出「启发一问」，支持 offset 随时换题 */
export function getDailyQuestionForDate(dateKey: string, offset = 0): DailyQuestionItem {
    let hash = 2166136261;
    for (let i = 0; i < dateKey.length; i++) {
        hash ^= dateKey.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    const len = DAILY_QUESTIONS.length;
    const idx = (((hash >>> 0) % len) + ((offset % len) + len)) % len;
    return DAILY_QUESTIONS[idx];
}

export function getTodayDateStamp(): string {
    return formatDateStamp(new Date());
}

/** 读取今日日记上已记录的「启发一问」原生属性（若今日尚未建日记或未作答则返回 null） */
export async function fetchTodayDailyQuestionRecord(): Promise<DailyQuestionRecord | null> {
    const todayKey = getTodayDateStamp();
    const stamp = todayKey.replace(/-/g, "");
    const sqlRes = await fetchSyncPost("/api/query/sql", {
        stmt: `SELECT a1.block_id AS doc_id, a2.value AS payload
               FROM attributes a1
               JOIN attributes a2 ON a2.block_id = a1.block_id AND a2.name = '${DAILY_QUESTION_ATTR}'
               WHERE a1.name = 'custom-dailynote-${stamp}'
               LIMIT 1`
    });
    const row = Array.isArray(sqlRes?.data) ? sqlRes.data[0] : null;
    if (!row?.doc_id || !row?.payload) return null;
    try {
        const parsed = JSON.parse(String(row.payload));
        if (!parsed || typeof parsed.answer !== "string" || !parsed.answer.trim()) return null;
        return {
            dateKey: todayKey,
            docId: String(row.doc_id),
            blockId: String(parsed.blockId || row.doc_id),
            question: String(parsed.question || ""),
            answer: String(parsed.answer).trim()
        };
    } catch {
        return null;
    }
}

/** 将「启发一问」回答以清爽引述块写入今日日记，并在日记属性记录回显 */
export async function submitDailyQuestionAnswer(
    question: string,
    answer: string
): Promise<DailyQuestionRecord | null> {
    const cleanAnswer = answer.trim();
    if (!cleanAnswer) return null;

    const docId = await ensureTodayDailyNoteId();
    if (!docId) return null;

    const safeQ = question.trim();
    const answerLines = cleanAnswer.split(/\r?\n/).map(line => `> ${line}`).join("\n");
    const md = `> **🪞 ${ht("启发一问", "Thought Prompt")}**：${safeQ}\n>\n${answerLines}`;

    const appendRes = await fetchSyncPost("/api/block/appendBlock", {
        dataType: "markdown",
        data: md,
        parentID: docId
    });
    if (appendRes?.code !== 0) return null;

    const createdId = appendRes?.data?.[0]?.doOperations?.[0]?.id
        ? String(appendRes.data[0].doOperations[0].id)
        : docId;

    const record: DailyQuestionRecord = {
        dateKey: getTodayDateStamp(),
        docId,
        blockId: createdId,
        question: safeQ,
        answer: cleanAnswer
    };

    await fetchSyncPost("/api/attr/setBlockAttrs", {
        id: docId,
        attrs: {
            [DAILY_QUESTION_ATTR]: JSON.stringify({
                question: record.question,
                answer: record.answer,
                blockId: record.blockId
            })
        }
    });
    notifyHomeDataChanged("doc");
    return record;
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
        adherencePct: number;
        elapsedPlannedHours: number;
        actualHours: number;
        totalPlannedHours: number;
        detail: string;
    };
    dailyQuestion?: {
        question: string;
        answer: string;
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
                 AND name IN ('${HABIT_ATTR_NAME}', '${POMODORO_ATTR_NAME}', '${TIMEPLAN_DAILY_ATTR}', '${DAILY_QUESTION_ATTR}')`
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
            const todayKey = formatDateStamp(now);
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
                const head = stats.elapsedPlannedHours > 0
                    ? ht(`履约 ${stats.adherencePct}%（执行 ${formatDurationHours(stats.actualHours)} / 规划 ${formatDurationHours(stats.totalPlannedHours)}）`, `Adherence ${stats.adherencePct}% (${formatDurationHours(stats.actualHours)}/${formatDurationHours(stats.totalPlannedHours)})`)
                    : stats.actualHours > 0
                        ? ht(`执行 ${formatDurationHours(stats.actualHours)}`, `Done ${formatDurationHours(stats.actualHours)}`)
                        : ht(`规划 ${formatDurationHours(stats.totalPlannedHours)}`, `Plan ${formatDurationHours(stats.totalPlannedHours)}`);
                summary.timeplan = {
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

    // 4. 启发一问回顾
    const rawDq = attrMap.get(DAILY_QUESTION_ATTR);
    if (rawDq) {
        try {
            const parsed = JSON.parse(rawDq);
            const answer = typeof parsed?.answer === "string" ? parsed.answer.trim() : "";
            const question = typeof parsed?.question === "string" ? parsed.question.trim() : "";
            if (answer) {
                summary.dailyQuestion = { question, answer };
            }
        } catch {
            // ignore malformed JSON
        }
    }

    if (!summary.habits && !summary.pomodoro && !summary.timeplan && !summary.dailyQuestion) {
        return null;
    }
    return summary;
}
