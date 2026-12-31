/**
 * home-actions.ts
 * 主页交互动作层：文档/块跳转、外链规范化与打开、今日日记快记、待办勾选、思源 Agent 面板联动。
 */

import { fetchSyncPost, getAllModels, openTab, type App } from "siyuan";
import { fetchOpenNotebooks } from "./home-queries";
import { getLiveHomeGlobalSettings, ht, notifyHomeDataChanged, notifyLeaveHomepage } from "./home-ui";

const SIYUAN_ID_RE = /^\d{14}-[0-9a-z]{7}$/;
const SIYUAN_URL_ID_RE = /^siyuan:\/\/blocks\/(\d{14}-[0-9a-z]{7})/i;

export function parseSiYuanBlockId(rawTarget: string): string | null {
    const trimmed = String(rawTarget || "").trim();
    if (!trimmed) return null;
    if (SIYUAN_ID_RE.test(trimmed)) return trimmed;
    const match = trimmed.match(SIYUAN_URL_ID_RE);
    return match ? match[1] : null;
}

export function normalizeExternalUrl(rawUrl: string): string {
    const trimmed = String(rawUrl || "").trim();
    if (!trimmed) return "";
    const candidate = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
        const parsed = new URL(candidate);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
        return parsed.href;
    } catch {
        return "";
    }
}

export function extractDisplayHost(rawUrl: string): string {
    try {
        const u = new URL(normalizeExternalUrl(rawUrl));
        return u.hostname.replace(/^www\./i, "");
    } catch {
        return rawUrl.trim();
    }
}

export function openRootDocument(app: App, docId: string): void {
    if (!docId) return;
    notifyLeaveHomepage();
    openTab({ app, doc: { id: docId } });
}

export function openJumpBlock(app: App, item: { id: string; rootId?: string; type?: string }): void {
    if (!item?.id) return;
    notifyLeaveHomepage();
    const isDoc = item.type === "d" || !item.rootId || item.id === item.rootId;
    openTab({
        app,
        doc: isDoc ? { id: item.id } : { id: item.id, zoomIn: false }
    });
}

export function openShortcutTarget(
    app: App,
    kind: "doc" | "url",
    target: string,
    options?: {
        openInTab?: boolean;
        title?: string;
        splitRight?: boolean;
        openInTabFn?: (url: string, title?: string, splitRight?: boolean) => boolean;
    }
): void {
    const clean = String(target || "").trim();
    if (!clean) return;
    const blockId = kind === "doc" ? (parseSiYuanBlockId(clean) || clean) : parseSiYuanBlockId(clean);
    if (blockId) {
        openRootDocument(app, blockId);
        return;
    }
    const url = normalizeExternalUrl(clean);
    if (!url) return;
    if (options?.openInTab && options.openInTabFn?.(url, options.title, options.splitRight)) {
        return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
}

export async function appendToTodayDailyNote(
    text: string,
    notebookId?: string
): Promise<{ ok: boolean; docId?: string; blockId?: string; notebookName?: string; error?: string }> {
    const clean = text.trim();
    if (!clean) return { ok: false, error: ht("内容为空", "Empty content") };

    const notebooks = await fetchOpenNotebooks();
    if (notebooks.length === 0) {
        return { ok: false, error: ht("当前没有已打开的笔记本", "No open notebooks") };
    }
    const preferredNbId = notebookId || getLiveHomeGlobalSettings().dailyNotebookId;
    const targetNb = (preferredNbId && notebooks.find(n => n.id === preferredNbId)) || notebooks[0];

    const dailyRes = await fetchSyncPost("/api/filetree/createDailyNote", {
        notebook: targetNb.id
    });
    const dailyDocId = dailyRes?.data?.id;
    if (dailyRes?.code !== 0 || !dailyDocId) {
        return { ok: false, error: dailyRes?.msg || ht("创建/获取今日日记失败", "Failed to open today's daily note") };
    }

    const appendRes = await fetchSyncPost("/api/block/appendBlock", {
        dataType: "markdown",
        data: clean,
        parentID: dailyDocId
    });
    if (appendRes?.code !== 0) {
        return { ok: false, error: appendRes?.msg || ht("写入今日日记失败", "Failed to append to daily note") };
    }
    const createdBlockId = appendRes?.data?.[0]?.doOperations?.[0]?.id;
    notifyHomeDataChanged(TASK_UNCHECKED_RE.test(clean) || TASK_CHECKED_RE.test(clean) ? "todo" : "doc");
    return {
        ok: true,
        docId: dailyDocId,
        ...(typeof createdBlockId === "string" && createdBlockId ? { blockId: createdBlockId } : {}),
        notebookName: targetNb.name
    };
}

const TASK_UNCHECKED_RE = /^(\s*(?:[-*+]|\d+\.)\s+)\[ \]/;
const TASK_CHECKED_RE = /^(\s*(?:[-*+]|\d+\.)\s+)\[[xX]\]/;

export async function toggleTodoBlock(blockId: string, checked: boolean): Promise<boolean> {
    if (!blockId) return false;
    const domRes = await fetchSyncPost("/api/block/getBlockDOM", { id: blockId });
    const rawDom = String(domRes?.data?.dom || "");
    if (!rawDom) return false;

    const tpl = document.createElement("template");
    tpl.innerHTML = rawDom.trim();
    const itemEl = tpl.content.firstElementChild as HTMLElement | null;
    if (!itemEl || itemEl.getAttribute("data-subtype") !== "t") return false;

    const marker = checked ? "X" : " ";
    itemEl.setAttribute("data-task", marker);
    itemEl.classList.toggle("protyle-task--done", checked);
    const useEl = itemEl.querySelector(":scope > .protyle-action use");
    if (useEl) {
        useEl.setAttribute("xlink:href", checked ? "#iconCheck" : "#iconUncheck");
    }

    const res = await fetchSyncPost("/api/block/updateBlock", {
        dataType: "dom",
        data: itemEl.outerHTML,
        id: blockId
    });
    if (res?.code !== 0) return false;
    await fetchSyncPost("/api/sqlite/flushTransaction", {});
    return true;
}

export function openSiYuanGlobalSearch(app: App, rawKeyword: string): void {
    const keyword = rawKeyword.trim();
    if (!keyword) return;
    notifyLeaveHomepage();

    const existing = (getAllModels() as any)?.search?.[0];
    if (existing && typeof existing.updateSearch === "function") {
        existing.parent?.parent?.switchTab?.(existing.parent.headElement);
        existing.updateSearch(keyword, false);
        return;
    }

    const localData = (window as any)?.siyuan?.storage?.["local-searchdata"] || {};
    void openTab({
        app,
        search: {
            k: keyword,
            r: "",
            hasReplace: false,
            method: typeof localData.method === "number" ? localData.method : 0,
            hPath: "",
            idPath: [],
            group: typeof localData.group === "number" ? localData.group : 0,
            sort: typeof localData.sort === "number" ? localData.sort : 0,
            types: localData.types ? { ...localData.types } : {
                document: true,
                heading: true,
                list: true,
                listItem: true,
                codeBlock: true,
                htmlBlock: true,
                mathBlock: true,
                table: true,
                blockquote: true,
                superBlock: true,
                paragraph: true,
                embedBlock: true,
                databaseBlock: true
            }
        } as any
    });
}

export async function openSiYuanAgentWithPrompt(promptText: string): Promise<boolean> {
    const layout = (window as any).siyuan?.layout;
    const docks = [layout?.rightDock, layout?.leftDock, layout?.bottomDock].filter(Boolean);
    const targetDock = docks.find((d: any) =>
        d?.data?.agentChat !== undefined ||
        Boolean(d?.element?.querySelector?.('.dock__item[data-type="agentChat"]'))
    );
    if (!targetDock) return false;

    const activeItem = document.querySelector('.dock__item[data-type="agentChat"].dock__item--active');
    if (!targetDock.data?.agentChat || !activeItem) {
        targetDock.toggleModel("agentChat", true);
    } else if (typeof targetDock.isFloating === "function" && targetDock.isFloating()) {
        targetDock.showDock?.();
    }

    const trimmed = String(promptText || "").trim();
    for (let i = 0; i < 6; i++) {
        const composer = targetDock.data?.agentChat?.composer;
        if (composer && typeof composer.setData === "function") {
            if (trimmed) {
                composer.setData({ text: trimmed, blockHTML: "", references: [] });
            }
            composer.focus?.(true);
            return true;
        }
        await new Promise(r => setTimeout(r, 60));
    }
    return Boolean(targetDock.data?.agentChat);
}
