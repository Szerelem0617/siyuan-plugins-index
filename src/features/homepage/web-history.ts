/**
 * web-history.ts
 *
 * 轻量本地网页访问记忆（localStorage，最多保留 100 条，约 15 KB）：
 * - 自动记忆通过 OmniSearch 打开的网址以及在思源内置阅读器中访问/输入的网页标题与链接；
 * - 自动过滤搜索引擎结果页噪音，按规范化 URL 去重并累计访问频次；
 * - 供 OmniSearch 即时模糊检索（标题 / 域名 / URL 多词匹配，按频次与近期活跃度排序）。
 */

import { extractDisplayHost, normalizeExternalUrl } from "./home-actions";

const STORAGE_KEY = "indexos-home-web-history-v1";
const MAX_HISTORY_ITEMS = 100;

export interface WebHistoryEntry {
    url: string;
    title: string;
    host: string;
    visits: number;
    lastVisited: number;
}

let cache: WebHistoryEntry[] | null = null;

function canonicalUrlKey(url: string): string {
    try {
        const u = new URL(url);
        u.hash = "";
        const href = u.href;
        return href.endsWith("/") && u.pathname !== "/" ? href.slice(0, -1) : href;
    } catch {
        return url;
    }
}

/** 过滤搜索引擎结果页，避免临时搜索词污染网页历史 */
function isSearchResultNoise(url: string): boolean {
    try {
        const u = new URL(url);
        const host = u.hostname.replace(/^www\./i, "").toLowerCase();
        if (host === "google.com" && u.pathname === "/search") return true;
        if (host === "baidu.com" && u.pathname === "/s") return true;
        if (host === "bing.com" && u.pathname === "/search") return true;
        return false;
    } catch {
        return false;
    }
}

function loadHistory(): WebHistoryEntry[] {
    if (cache) return cache;
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) {
            cache = [];
            return cache;
        }
        const parsed = JSON.parse(raw);
        cache = Array.isArray(parsed)
            ? parsed.filter((x: any) => x && typeof x.url === "string" && typeof x.host === "string")
            : [];
    } catch {
        cache = [];
    }
    return cache;
}

function saveHistory(list: WebHistoryEntry[]): void {
    cache = list;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    } catch {
        // ignore quota errors
    }
}

export function recordWebVisit(rawUrl: string, rawTitle?: string, bumpVisit = true): void {
    const normalized = normalizeExternalUrl(rawUrl);
    if (!normalized || isSearchResultNoise(normalized)) return;

    const key = canonicalUrlKey(normalized);
    const host = extractDisplayHost(normalized);
    const cleanTitle = (rawTitle || "").trim();
    const list = loadHistory();
    const idx = list.findIndex(item => canonicalUrlKey(item.url) === key);

    if (idx !== -1) {
        const cur = list[idx];
        const nextTitle = cleanTitle && cleanTitle !== host ? cleanTitle : (cur.title || host);
        const updated: WebHistoryEntry = {
            url: normalized,
            title: nextTitle,
            host,
            visits: bumpVisit ? cur.visits + 1 : cur.visits,
            lastVisited: bumpVisit ? Date.now() : cur.lastVisited
        };
        list.splice(idx, 1);
        list.unshift(updated);
    } else {
        list.unshift({
            url: normalized,
            title: cleanTitle || host,
            host,
            visits: 1,
            lastVisited: Date.now()
        });
    }

    if (list.length > MAX_HISTORY_ITEMS) {
        list.length = MAX_HISTORY_ITEMS;
    }
    saveHistory(list);
}

export function getRecentWebHistory(limit = 3): WebHistoryEntry[] {
    return loadHistory().slice(0, limit);
}

export function searchWebHistory(query: string, limit = 4): WebHistoryEntry[] {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return [];

    const now = Date.now();
    const scored: Array<{ entry: WebHistoryEntry; score: number }> = [];

    for (const entry of loadHistory()) {
        const titleL = entry.title.toLowerCase();
        const hostL = entry.host.toLowerCase();
        const urlL = entry.url.toLowerCase();
        const hay = `${titleL} ${hostL} ${urlL}`;
        if (!tokens.every(t => hay.includes(t))) continue;

        let score = 0;
        const q = tokens[0];
        if (hostL.startsWith(q)) score += 60;
        else if (titleL.startsWith(q)) score += 50;
        else if (hostL.includes(q)) score += 35;
        else if (titleL.includes(q)) score += 25;
        else score += 10;

        // 综合近期活跃度（7天半衰）与访问频次
        const ageDays = Math.max(0, (now - entry.lastVisited) / 86400000);
        score += Math.max(0, 20 - ageDays * 2) + Math.min(20, entry.visits * 2);
        scored.push({ entry, score });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map(s => s.entry);
}
