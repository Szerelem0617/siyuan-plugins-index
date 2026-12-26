/**
 * home-snapshot.ts
 *
 * 主页文档校验、Kramdown 快照采集/还原、已有组件扫描与绑定确认弹窗。
 */

import { Dialog, fetchSyncPost } from "siyuan";
import { confirmDialog, escapeHtml } from "../../shared/utils";
import { ht } from "./home-ui";

export interface HomeSnapshot {
    kramdown: string;
    coverStyle?: string;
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
        const [kramRes, attrRes] = await Promise.all([
            fetchSyncPost("/api/block/getBlockKramdown", { id: docId }),
            fetchSyncPost("/api/attr/getBlockAttrs", { id: docId })
        ]);
        const rawKramdown = String(kramRes?.data?.kramdown || "");
        if (!rawKramdown.includes(";;;")) return null;

        const cleaned = stripBlockIdsForRestore(rawKramdown);
        if (!cleaned) return null;

        const coverStyle = typeof attrRes?.data?.["title-img"] === "string"
            ? attrRes.data["title-img"].trim()
            : "";

        if (prev && prev.kramdown === cleaned && (prev.coverStyle || "") === coverStyle) {
            return null;
        }

        return {
            kramdown: cleaned,
            ...(coverStyle ? { coverStyle } : {}),
            savedAt: Date.now()
        };
    } catch {
        return null;
    }
}

export async function detectExistingWidgetKeys(
    docId: string,
    pluginName: string,
    recentFocusWidgetId: string
): Promise<Set<string>> {
    const keys = new Set<string>();
    if (!docId) return keys;
    const kramRes = await fetchSyncPost("/api/block/getBlockKramdown", { id: docId });
    const raw = String(kramRes?.data?.kramdown || "");
    if (!raw) return keys;

    const prefix = `;;;${pluginName}/`;
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (!trimmed.startsWith(prefix)) continue;
        const widgetId = trimmed.slice(prefix.length).trim();
        const bodyLines: string[] = [];
        for (let j = i + 1; j < lines.length; j++) {
            if (lines[j].trim() === ";;;") {
                i = j;
                break;
            }
            bodyLines.push(lines[j]);
        }
        if (widgetId === recentFocusWidgetId) {
            const payload = bodyLines.join("\n");
            let recognizedSpecific = false;
            for (const tabKey of ["today-todos", "bookmarks", "tags"]) {
                if (payload.includes(`"${tabKey}"`)) {
                    keys.add(tabKey);
                    recognizedSpecific = true;
                }
            }
            if (!recognizedSpecific || payload.includes('"recent"') || payload.includes('"todos"') || payload.includes('"spaces"')) {
                keys.add(recentFocusWidgetId);
            }
        } else {
            keys.add(widgetId);
        }
    }
    return keys;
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
                    <span class="indexos-home-restore-hint">${ht(`检测到上次主页配置快照（保存于 ${timeLabel}），可一键恢复快捷方式、组件配置与多栏排版。`, `Found a previous homepage snapshot (${timeLabel}) with your shortcuts, widgets, and layout.`)}</span>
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
        dialog.element.classList.add("indexos-dialog");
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
