/**
 * home-snapshot.ts
 *
 * 主页文档校验、Kramdown 快照采集/还原、已有组件扫描与绑定确认弹窗。
 */

import { Dialog, fetchSyncPost } from "siyuan";
import { confirmDialog, escapeHtml } from "../../shared/utils";
import { ht } from "./home-ui";
import {
    DECK_DEFINITIONS,
    parseDeckConfig,
    resolveDeckTone,
    type DeckId,
    type DeckTabItem,
    type DeckTabKind,
    type DeckVisualTone
} from "./deck/deck-types";

export const HOME_DOC_ICON_FILE = "index-home.svg";
const LEGACY_HOME_COVER_FILE = "index-home-cover.webp";
const LEGACY_HOME_COVER_PATH = `/data/assets/${LEGACY_HOME_COVER_FILE}`;

const HOME_DOC_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
    <path fill="rgba(122, 184, 245, 0.28)" d="M5.4 9.5 L12 3.9 L18.6 9.5 V18.4 A1.8 1.8 0 0 1 16.8 20.2 H7.2 A1.8 1.8 0 0 1 5.4 18.4 Z"/>
    <path fill="rgba(255, 255, 255, 0.86)" stroke="#4A90D9" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" d="M9.75 20.2 V15.4 A2.25 2.25 0 0 1 14.25 15.4 V20.2"/>
    <path fill="none" stroke="#4A90D9" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" d="M5.4 10 V18.4 A1.8 1.8 0 0 0 7.2 20.2 H16.8 A1.8 1.8 0 0 0 18.6 18.4 V10"/>
    <path fill="none" stroke="#4A90D9" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="M3 10.6 L11.15 3.65 A1.3 1.3 0 0 1 12.85 3.65 L21 10.6"/>
</svg>`;

let homeIconEnsured = false;

/** 将主页专属蓝玻璃小房子 SVG 写入 /data/emojis/index-home.svg，供文档 icon 属性直接引用 */
export async function ensureHomeDocIconFile(): Promise<boolean> {
    if (homeIconEnsured) return true;
    try {
        const fd = new FormData();
        fd.append("path", `/data/emojis/${HOME_DOC_ICON_FILE}`);
        fd.append("isDir", "false");
        fd.append("modTime", String(Math.floor(Date.now() / 1000)));
        fd.append("file", new Blob([HOME_DOC_ICON_SVG], { type: "image/svg+xml" }), HOME_DOC_ICON_FILE);
        const res = await fetch("/api/file/putFile", { method: "POST", body: fd });
        if (res.ok) {
            homeIconEnsured = true;
            return true;
        }
    } catch {
        // ignore upload errors
    }
    return false;
}

/** 一次性清理旧版（v1.12.1）写入工作区的遗留主页题头图文件与文档 title-img 引用 */
export async function cleanupLegacyHomeCoverAsset(homeDocId?: string): Promise<void> {
    if (homeDocId) {
        try {
            const attrRes = await fetchSyncPost("/api/attr/getBlockAttrs", { id: homeDocId });
            const titleImg = typeof attrRes?.data?.["title-img"] === "string" ? attrRes.data["title-img"] : "";
            if (titleImg.includes(LEGACY_HOME_COVER_FILE)) {
                await fetchSyncPost("/api/attr/setBlockAttrs", {
                    id: homeDocId,
                    attrs: { "title-img": "" }
                });
            }
        } catch {
            // ignore attr cleanup errors
        }
    }
    try {
        await fetchSyncPost("/api/file/removeFile", { path: LEGACY_HOME_COVER_PATH });
    } catch {
        // file may already be removed
    }
}

export interface HomeSnapshot {
    kramdown: string;
    savedAt: number;
}

/**
 * 清理 Kramdown 中的旧块 ID 与文档级属性，保留全部自定义块 JSON 与多栏超级块宽幅 style，
 * 以便无冲突地还原到新空白主页文档中。
 */
export function stripBlockIdsForRestore(kramdown: string): string {
    const lines = kramdown.split(/\r?\n/);
    const out: string[] = [];
    let inCustomBlock = false;
    for (const line of lines) {
        if (line.trimStart().startsWith(";;;")) {
            inCustomBlock = !inCustomBlock;
            out.push(line);
            continue;
        }
        if (!inCustomBlock && /^\{:\s+.+\}\s*$/.test(line)) {
            const cleaned = line
                .replace(/\s+(?:id|updated|title|type|title-img|custom-sy-readonly)="[^"]*"/g, "")
                .replace(/^\{:\s+/, "{: ")
                .trim();
            if (cleaned !== "{: }" && cleaned !== "{:}") {
                out.push(cleaned);
            }
            continue;
        }
        out.push(line);
    }
    return out.join("\n").trim();
}

function formatSnapshotTime(ts: number): string {
    const d = new Date(ts);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 通过内核实时内存树校验文档是否存在且所属笔记本已打开（零 SQLite 延迟） */
export async function docExists(docId: string): Promise<boolean> {
    if (!docId) return false;
    const res = await fetchSyncPost("/api/filetree/getPathByID", { id: docId });
    return res?.code === 0 && typeof res?.data?.path === "string" && res.data.path.endsWith(`/${docId}.sy`);
}

export async function getEmptyDocPlaceholderBlockId(docId: string): Promise<{ isEmpty: boolean; emptyBlockId?: string }> {
    const res = await fetchSyncPost("/api/block/getChildBlocks", { id: docId });
    const list = Array.isArray(res?.data) ? res.data : [];
    if (list.length === 0) return { isEmpty: true };
    if (list.length === 1) {
        const b = list[0];
        if (b?.type === "p" && (!b.content || !String(b.content).replace(/\u200B/g, "").trim())) {
            return { isEmpty: true, emptyBlockId: b.id };
        }
    }
    return { isEmpty: false };
}

export async function captureHomepageSnapshot(
    docId: string,
    prev?: HomeSnapshot
): Promise<HomeSnapshot | null> {
    if (!docId) return null;
    try {
        const kramRes = await fetchSyncPost("/api/block/getBlockKramdown", { id: docId });
        const rawKramdown = String(kramRes?.data?.kramdown || "");
        if (!rawKramdown.includes(";;;")) return null;

        const cleaned = stripBlockIdsForRestore(rawKramdown);
        if (!cleaned) return null;

        if (prev && prev.kramdown === cleaned) {
            return null;
        }

        return {
            kramdown: cleaned,
            savedAt: Date.now()
        };
    } catch {
        return null;
    }
}

export interface HomepageDeckBlockInfo {
    blockId: string;
    deckId: DeckId;
    tone: DeckVisualTone;
    tabs: DeckTabItem[];
    limit: number;
}

export interface HomepageWidgetInventory {
    hasHero: boolean;
    decks: HomepageDeckBlockInfo[];
    presentTabKinds: Set<DeckTabKind>;
}

const VALID_DECK_IDS = new Set<string>(Object.keys(DECK_DEFINITIONS));

/** 解析主页文档 Kramdown，盘点当前已挂载的 Hero 与全部 Deck 卡片及其内部页签 */
export async function inspectHomepageWidgets(
    docId: string,
    pluginName: string
): Promise<HomepageWidgetInventory> {
    const decks: HomepageDeckBlockInfo[] = [];
    const presentTabKinds = new Set<DeckTabKind>();
    let hasHero = false;

    if (!docId) return { hasHero, decks, presentTabKinds };
    const kramRes = await fetchSyncPost("/api/block/getBlockKramdown", { id: docId });
    const raw = String(kramRes?.data?.kramdown || "");
    if (!raw) return { hasHero, decks, presentTabKinds };

    const prefix = `;;;${pluginName}/`;
    const lines = raw.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (!trimmed.startsWith(prefix)) continue;

        const widgetId = trimmed.slice(prefix.length).trim();
        const bodyLines: string[] = [];
        let closeIdx = -1;
        for (let j = i + 1; j < lines.length; j++) {
            if (lines[j].trim() === ";;;") {
                closeIdx = j;
                break;
            }
            bodyLines.push(lines[j]);
        }
        if (closeIdx === -1) break;

        let blockId = "";
        const ialLine = (lines[closeIdx + 1] || "").trim();
        if (ialLine.startsWith("{:") && ialLine.endsWith("}")) {
            const m = /\bid="([^"]+)"/.exec(ialLine);
            if (m) blockId = m[1];
            i = closeIdx + 1;
        } else {
            i = closeIdx;
        }

        if (widgetId === "home-hero") {
            hasHero = true;
        } else if (VALID_DECK_IDS.has(widgetId) && blockId) {
            const deckId = widgetId as DeckId;
            const parsed = parseDeckConfig(deckId, bodyLines.join("\n"));
            const tone = resolveDeckTone(deckId, parsed.tabs);
            decks.push({
                blockId,
                deckId,
                tone,
                tabs: parsed.tabs,
                limit: parsed.limit
            });
            for (const tab of parsed.tabs) {
                presentTabKinds.add(tab.kind);
            }
        }
    }

    return { hasHero, decks, presentTabKinds };
}

export function openBindHomepageDialog(
    title: string,
    wasDeleted: boolean,
    snapshot: HomeSnapshot | undefined,
    onConfirm: (useSnapshot: boolean) => void
): void {
    const safeTitle = escapeHtml(title);

    if (snapshot?.kramdown) {
        const timeLabel = formatSnapshotTime(snapshot.savedAt);
        const lead = wasDeleted
            ? ht("原绑定的主页文档已不存在。", "The previously bound homepage document no longer exists.")
            : ht("当前尚未绑定主页。", "No homepage is bound yet.");
        const dialog = new Dialog({
            title: ht("绑定主页", "Bind Homepage"),
            content: `<div class="b3-dialog__content">
                <div class="ft__breakword">
                    ${lead}<br>
                    ${ht(`是否将空白文档 <strong>「${safeTitle}」</strong> 设为主页？`, `Set empty document <strong>"${safeTitle}"</strong> as your homepage?`)}<br>
                    <span class="index-home-restore-hint">${ht(`检测到上次主页配置快照（保存于 ${timeLabel}），可一键恢复快捷方式、组件配置与多栏排版。`, `Found a previous homepage snapshot (${timeLabel}) with your shortcuts, widgets, and layout.`)}</span>
                </div>
            </div>
            <div class="b3-dialog__action">
                <button class="b3-button b3-button--cancel" data-act="cancel">${ht("取消", "Cancel")}</button>
                <div class="fn__space"></div>
                <button class="b3-button b3-button--cancel" data-act="default">${ht("使用默认模板", "Default Template")}</button>
                <div class="fn__space"></div>
                <button class="b3-button b3-button--text" data-act="restore">${ht("恢复上次配置", "Restore Snapshot")}</button>
            </div>`,
            width: "540px"
        });
        dialog.element.classList.add("index-dialog");
        dialog.element.querySelector('[data-act="cancel"]')?.addEventListener("click", () => dialog.destroy());
        dialog.element.querySelector('[data-act="default"]')?.addEventListener("click", () => {
            dialog.destroy();
            onConfirm(false);
        });
        dialog.element.querySelector('[data-act="restore"]')?.addEventListener("click", () => {
            dialog.destroy();
            onConfirm(true);
        });
        return;
    }

    const promptText = wasDeleted
        ? `原绑定的主页文档已不存在。<br>是否将空白文档 <strong>「${safeTitle}」</strong> 设为主页？确认后将自动启用清透样式并生成起始页组件。`
        : `当前尚未绑定主页。<br>是否将空白文档 <strong>「${safeTitle}」</strong> 设为主页？确认后将自动启用清透样式并生成起始页组件。`;

    confirmDialog("绑定主页", promptText, () => onConfirm(false), undefined, "设为主页");
}
