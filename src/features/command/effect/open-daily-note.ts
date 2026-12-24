/**
 * open-daily-note.ts
 * "打开今日笔记" 命令执行器 (index.openDailyNote)
 */

import { fetchSyncPost, openTab } from "siyuan";
import { plugin } from "../../../shared/utils";
import type { CommandContext, DispatchResult } from "../dispatcher";
import { dispatchSuccess, dispatchFailure } from "../utils/command-helpers";

export async function handleOpenDailyNoteCommand(
    params: Record<string, unknown>,
    _context?: CommandContext
): Promise<DispatchResult> {
    const lsRes = await fetchSyncPost("/api/notebook/lsNotebooks", {});
    const notebooks: any[] = Array.isArray(lsRes?.data?.notebooks) ? lsRes.data.notebooks : [];
    const openNotebooks = notebooks.filter(
        nb => nb?.id && !nb.closed && !String(nb.name || "").startsWith("IndexOS_AV_Vault")
    );
    if (openNotebooks.length === 0) {
        return dispatchFailure("[OpenDailyNote] 当前没有已打开的笔记本");
    }

    const wanted = String(params?.notebook ?? "").trim();
    const targetNb = wanted
        ? openNotebooks.find(nb => nb.id === wanted || nb.name === wanted)
        : openNotebooks[0];
    if (!targetNb) {
        return dispatchFailure(`[OpenDailyNote] 未找到已打开的笔记本：${wanted}`);
    }

    const createRes = await fetchSyncPost("/api/filetree/createDailyNote", {
        notebook: targetNb.id
    });
    const docId = createRes?.data?.id;
    if (createRes?.code !== 0 || !docId) {
        return dispatchFailure(`[OpenDailyNote] 打开/创建今日笔记失败：${createRes?.msg || "未知错误"}`);
    }

    const rawPos = String(params?.position || "tab").toLowerCase();
    const position: "right" | "bottom" | undefined =
        rawPos === "right" || rawPos === "bottom" ? rawPos : undefined;

    openTab({
        app: plugin.app,
        doc: { id: docId },
        position
    });
    return dispatchSuccess(`Opened daily note ${docId}`, { id: docId });
}
