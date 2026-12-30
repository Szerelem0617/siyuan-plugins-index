/**
 * home-knowledge.ts
 *
 * 「知识回顾」闭环数据与原生写入层（100% 思源原生存储，零额外配置文件）：
 * - 旧记重温（Label or Discard）：按随机 / 往年今日 / 沉睡每次抽 8 篇，支持打原生属性 `custom-ix-label` / `custom-ix-excerpt`、
 *   追加引用到今日日记、或直接删除；
 * - 摘录回味：聚合你亲手 Label 标记过的精选笔记 + 全库 `==高亮==` / `> 引述` / Callout 原文片段，按 Label 分组复习；
 * - 每日一问：精选 48 道启发式深度问题，回答直接以引述块追加写入今日 Daily Note 并以 `custom-ix-daily-q` 记录回显。
 */

import { fetchSyncPost } from "siyuan";
import { ensureTodayDailyNoteId } from "./home-habits";
import {
    decodeDocIcon,
    fetchNotebookNameMap,
    parseSiYuanTimestamp
} from "./home-queries";
import { ht, notifyHomeDataChanged } from "./home-ui";

export const REVIEW_LABEL_ATTR = "custom-ix-label";
export const REVIEW_EXCERPT_ATTR = "custom-ix-excerpt";
export const DAILY_QUESTION_ATTR = "custom-ix-daily-q";

export const REVISIT_BATCH_SIZE = 8;

export const PRESET_REVIEW_LABELS: readonly { label: string; labelEn: string; icon: string }[] = [
    { label: "洞见", labelEn: "Insight", icon: "💡" },
    { label: "方法", labelEn: "Method", icon: "🛠" },
    { label: "常青", labelEn: "Evergreen", icon: "🌲" },
    { label: "待完善", labelEn: "Refine", icon: "✏️" }
];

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
    existingLabel: string;
    existingExcerpt: string;
    badgeText?: string;
}

export interface ExcerptLabelCount {
    name: string;
    count: number;
}

export interface ExcerptItem {
    key: string;
    sourceKind: "label" | "mark" | "quote";
    label?: string;
    text: string;
    blockId: string;
    rootId: string;
    docTitle: string;
    notebookName: string;
    hpath: string;
}

export interface ExcerptsData {
    items: ExcerptItem[];
    labels: ExcerptLabelCount[];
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

function cleanSnippetText(raw: string): string {
    return String(raw || "")
        .replace(/^\s*(?:>\s*)+/gm, "")
        .replace(/^\s*\[![A-Z]+\]\s*/i, "")
        .replace(/\s+/g, " ")
        .trim();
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
                existingLabel: extractIalAttr(ial, REVIEW_LABEL_ATTR),
                existingExcerpt: extractIalAttr(ial, REVIEW_EXCERPT_ATTR),
                badgeText
            };
        });
}

/** 读取全库已使用过的自定义复习 Label 列表（供「旧记重温」打标快速复用） */
export async function fetchExistingReviewLabels(): Promise<ExcerptLabelCount[]> {
    const res = await fetchSyncPost("/api/query/sql", {
        stmt: `SELECT value AS name, COUNT(DISTINCT block_id) AS cnt
               FROM attributes
               WHERE name = '${REVIEW_LABEL_ATTR}' AND value != ''
               GROUP BY value
               ORDER BY cnt DESC, value ASC
               LIMIT 30`
    });
    const rows: any[] = Array.isArray(res?.data) ? res.data : [];
    return rows
        .filter(r => r?.name)
        .map(r => ({ name: String(r.name), count: Number(r.cnt) || 0 }));
}

/** 为文档写入思源原生 `custom-ix-label` 与可选 `custom-ix-excerpt` 属性 */
export async function saveDocReviewLabel(
    docId: string,
    label: string,
    excerpt = ""
): Promise<boolean> {
    const cleanLabel = label.trim();
    const cleanExcerpt = excerpt.trim();
    const attrs: Record<string, string> = {
        [REVIEW_LABEL_ATTR]: cleanLabel,
        [REVIEW_EXCERPT_ATTR]: cleanExcerpt
    };
    const res = await fetchSyncPost("/api/attr/setBlockAttrs", { id: docId, attrs });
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

/** 聚合「摘录回味」：你亲手 Label 标记过的精选笔记 + 全库 ==高亮== / > 引述 / Callout 片段 */
export async function fetchReviewExcerpts(excludeDocId = ""): Promise<ExcerptsData> {
    const excludeClause = excludeDocId ? `AND root_id != '${escapeSql(excludeDocId)}'` : "";
    const excludeDocClause = excludeDocId ? `AND b.id != '${escapeSql(excludeDocId)}'` : "";

    const [labeledRes, markRes, quoteRes, notebookMap] = await Promise.all([
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT a.block_id, a.value AS label,
                          (SELECT a2.value FROM attributes a2
                           WHERE a2.block_id = a.block_id AND a2.name = '${REVIEW_EXCERPT_ATTR}' LIMIT 1) AS excerpt,
                          b.content AS title, b.box, b.hpath
                   FROM attributes a
                   JOIN blocks b ON b.id = a.block_id
                   WHERE a.name = '${REVIEW_LABEL_ATTR}' AND a.value != '' AND b.type = 'd' ${excludeDocClause}
                   ORDER BY RANDOM()
                   LIMIT 28`
        }),
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT s.id, s.block_id, s.root_id, s.box, s.content,
                          d.content AS doc_title, d.hpath
                   FROM spans s
                   JOIN blocks d ON d.id = s.root_id AND d.type = 'd'
                   WHERE s.type LIKE '%mark%'
                     AND length(trim(s.content)) >= 8
                     ${excludeClause.replace("root_id", "s.root_id")}
                   ORDER BY RANDOM()
                   LIMIT 16`
        }),
        fetchSyncPost("/api/query/sql", {
            stmt: `SELECT b.id, b.root_id, b.box, b.type, b.content,
                          d.content AS doc_title, d.hpath
                   FROM blocks b
                   JOIN blocks d ON d.id = b.root_id AND d.type = 'd'
                   WHERE b.type IN ('b', 'callout')
                     AND length(trim(b.content)) >= 12
                     ${excludeClause.replace("root_id", "b.root_id")}
                   ORDER BY RANDOM()
                   LIMIT 16`
        }),
        fetchNotebookNameMap()
    ]);

    const labeledRows: any[] = (Array.isArray(labeledRes?.data) ? labeledRes.data : [])
        .filter(r => r?.block_id && !isVaultNotebook(notebookMap, r.box));

    // 对于有 Label 但没手写批注的文档，批量补查其首个正文段/引述块作为可读摘录
    const needFallbackIds = labeledRows
        .filter(r => !String(r.excerpt || "").trim())
        .map(r => String(r.block_id));

    const docLeadMap = new Map<string, string>();
    if (needFallbackIds.length > 0) {
        const inClause = needFallbackIds.map(id => `'${escapeSql(id)}'`).join(",");
        const bodyRes = await fetchSyncPost("/api/query/sql", {
            stmt: `SELECT root_id, content
                   FROM blocks
                   WHERE root_id IN (${inClause})
                     AND type IN ('p', 'b', 'callout', 'h')
                     AND length(trim(content)) >= 8
                   ORDER BY id ASC
                   LIMIT ${needFallbackIds.length * 4}`
        });
        const bodyRows: any[] = Array.isArray(bodyRes?.data) ? bodyRes.data : [];
        for (const br of bodyRows) {
            const rid = String(br?.root_id || "");
            if (!rid || docLeadMap.has(rid)) continue;
            const txt = cleanSnippetText(br.content);
            if (txt.length >= 6) docLeadMap.set(rid, txt);
        }
    }

    const labelCountMap = new Map<string, number>();
    const items: ExcerptItem[] = [];
    const seenKeys = new Set<string>();

    for (const r of labeledRows) {
        const docId = String(r.block_id);
        const label = String(r.label || "").trim();
        if (!label) continue;
        labelCountMap.set(label, (labelCountMap.get(label) || 0) + 1);
        const hpath = String(r.hpath || "");
        const docTitle = String(r.title || "").trim() || hpath.split("/").pop() || "未命名文档";
        const manualExcerpt = cleanSnippetText(r.excerpt);
        const text = manualExcerpt || docLeadMap.get(docId) || docTitle;
        const key = `label:${docId}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        items.push({
            key,
            sourceKind: "label",
            label,
            text,
            blockId: docId,
            rootId: docId,
            docTitle,
            notebookName: notebookMap.get(r.box) || "",
            hpath
        });
    }

    const markRows: any[] = (Array.isArray(markRes?.data) ? markRes.data : [])
        .filter(r => r?.block_id && !isVaultNotebook(notebookMap, r.box));
    for (const r of markRows) {
        const text = cleanSnippetText(r.content);
        if (text.length < 8) continue;
        const key = `mark:${r.block_id}:${text.slice(0, 20)}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const hpath = String(r.hpath || "");
        items.push({
            key,
            sourceKind: "mark",
            text,
            blockId: String(r.block_id),
            rootId: String(r.root_id),
            docTitle: String(r.doc_title || "").trim() || hpath.split("/").pop() || "未命名文档",
            notebookName: notebookMap.get(r.box) || "",
            hpath
        });
    }

    const quoteRows: any[] = (Array.isArray(quoteRes?.data) ? quoteRes.data : [])
        .filter(r => r?.id && !isVaultNotebook(notebookMap, r.box));
    for (const r of quoteRows) {
        const text = cleanSnippetText(r.content);
        if (text.length < 10) continue;
        const key = `quote:${r.id}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const hpath = String(r.hpath || "");
        items.push({
            key,
            sourceKind: "quote",
            text,
            blockId: String(r.id),
            rootId: String(r.root_id),
            docTitle: String(r.doc_title || "").trim() || hpath.split("/").pop() || "未命名文档",
            notebookName: notebookMap.get(r.box) || "",
            hpath
        });
    }

    const labels: ExcerptLabelCount[] = Array.from(labelCountMap.entries())
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

    return { items, labels };
}

/** 按日期确定性地选出当日「每日一问」，支持 offset 换一题 */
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

/** 读取今日日记上已记录的「每日一问」原生属性（若今日尚未建日记或未作答则返回 null） */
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

/** 将「每日一问」回答以清爽引述块写入今日日记，并在日记属性记录今日回显 */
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
    const md = `> **🪞 ${ht("每日一问", "Daily Question")}**：${safeQ}\n>\n${answerLines}`;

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
