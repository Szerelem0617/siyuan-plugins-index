/**
 * safe-update-block.ts
 * 安全更新块内容 / 页面标题 (index.safeUpdateBlock)
 *
 * 机制：
 * 1. 更新前获取原块所有属性（特别是 custom-supertags, custom-av-*, av-names, memo, bookmark 等）；
 * 2. 多态支持：如果是文档根页面 (type='d') 则重命名文档标题；若是普通块则调用 updateBlock 更新；
 * 3. 原生 IAL 自定义属性与 SiYuan 数据库标记 (av-names) 自动还原；
 * 4. 零延迟前端同步：即时写回 DOM 属性，并在 .protyle-attr 中完整绘制数据库图标徽章与 Supertag 胶囊。
 */

import { post } from "../../../shared/api-client/request";
import { resolveTemplate, type CommandContext, type DispatchResult } from "../dispatcher";
import { SupertagRenderer } from "../../unified-attributes/renderer/SupertagRenderer";
import { formatDate } from "../../../shared/utils";
import {
    resolveTargetId,
    resolveTargetElement,
    resolveContentPayload,
    isDocEntity,
    dispatchSuccess,
    dispatchFailure
} from "../utils/command-helpers";

export async function triggerSafeUpdateBlock(
    params: Record<string, unknown>,
    context?: CommandContext
): Promise<DispatchResult> {
    const ctx: CommandContext = context || { blockEl: null as any, protyleEl: null, vars: {} };
    let id = resolveTargetId(params, ctx);

    if (id && (id.includes("{{") || id.includes("${"))) {
        id = await resolveTemplate(id, ctx);
    }

    if (!id) {
        return dispatchFailure("[SafeUpdateBlock] 无效或缺失目标 ID");
    }

    const { content: rawContent, dataType } = resolveContentPayload(params);
    const data = rawContent ? await resolveTemplate(rawContent, ctx) : "";
    const mode = String(params?.mode || "replace").trim().toLowerCase();

    if (!data) {
        return dispatchFailure("[SafeUpdateBlock] 缺失更新内容 (content/data)");
    }

    try {
        // 0. 统一多态实体判定 (DOM <0.01ms 极速通道 + SQL 兜底)
        const isDoc = await isDocEntity(id, ctx.blockEl);

        if (isDoc) {
            let finalTitle = data;
            if (mode === "append" || mode === "prepend") {
                const titleRes = await post("/api/query/sql", {
                    stmt: `SELECT content FROM blocks WHERE id = '${id}' LIMIT 1`
                });
                const rows = Array.isArray(titleRes) ? titleRes : (titleRes?.data || []);
                const currentTitle = String(rows[0]?.content || "").trim();
                const sep = currentTitle && !/\s$/.test(currentTitle) && !/^\s/.test(data) ? " " : "";
                finalTitle = mode === "append"
                    ? `${currentTitle}${sep}${data}`.trim()
                    : `${data}${sep}${currentTitle}`.trim();
            }

            let renamed = false;
            // 策略 A: 优先使用当前活动 Protyle 的 notebook 与 path
            const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
            if (activeProtyle?.notebookId && activeProtyle?.path && (activeProtyle?.block?.rootID === id || activeProtyle?.blockId === id)) {
                try {
                    await post("/api/filetree/renameDoc", {
                        notebook: activeProtyle.notebookId,
                        path: activeProtyle.path,
                        title: finalTitle
                    });
                    renamed = true;
                } catch (_) {}
            }

            // 策略 B: 尝试通过解析元数据获取 path 与 notebook 进行重命名
            if (!renamed) {
                try {
                    const { resolveEntityMetadata } = await import("../utils/command-helpers");
                    const meta = await resolveEntityMetadata(id, ctx.blockEl);
                    if (meta?.box && meta?.path) {
                        await post("/api/filetree/renameDoc", {
                            notebook: meta.box,
                            path: meta.path,
                            title: finalTitle
                        });
                        renamed = true;
                    }
                } catch (_) {}
            }

            // 策略 C: 尝试通过 getBlockInfo 预热内核索引缓存后再重命名
            if (!renamed) {
                try {
                    await post("/api/block/getBlockInfo", { id });
                } catch (_) {}
                await post("/api/filetree/renameDocByID", { id, title: finalTitle });
            }

            // 实时同步当前打开编辑器的标题 DOM 与左侧页签标题
            const titleEl = resolveTargetElement(id, ctx);
            if (titleEl) {
                const titleInput = titleEl.querySelector(".protyle-title__input") as HTMLElement | null;
                if (titleInput) {
                    titleInput.textContent = finalTitle;
                }
            }
            if (activeProtyle?.model?.parent?.updateTitle) {
                try {
                    activeProtyle.model.parent.updateTitle(finalTitle);
                } catch (_) {}
            }

            return dispatchSuccess(`Renamed document ${id} title to "${finalTitle}"`, {
                data: { id, title: finalTitle },
                value: finalTitle,
                id
            });
        }

        // 1. 获取原块所有属性
        let oldAttrs: Record<string, string> = {};
        try {
            const attrRes = await post("/api/attr/getBlockAttrs", { id });
            oldAttrs = attrRes?.data || attrRes || {};
        } catch (_) {}

        const preserveAttrs: Record<string, string> = {};
        for (const [key, val] of Object.entries(oldAttrs)) {
            if (
                key.startsWith("custom-") ||
                key.includes("av") ||
                key === "av-names" ||
                key === "memo" ||
                key === "bookmark" ||
                key === "style" ||
                key === "name" ||
                key === "alias"
            ) {
                preserveAttrs[key] = String(val);
            }
        }

        let finalData = data;
        if ((mode === "append" || mode === "prepend") && dataType === "markdown") {
            let existingMd = "";
            try {
                const kdRes = await post("/api/block/getBlockKramdown", { id });
                const rawKd = String(kdRes?.kramdown || kdRes?.data?.kramdown || "");
                existingMd = rawKd.replace(/\n\{:[^}]*\}\s*$/, "").trimEnd();
            } catch (_) {}

            if (mode === "append") {
                const sep = existingMd && !/\s$/.test(existingMd) && !/^\s/.test(data) ? " " : "";
                finalData = `${existingMd}${sep}${data}`;
            } else {
                const prefixMatch = existingMd.match(/^(#{1,6}\s+|>\s+|[-*+]\s+(?:\[[ xX]\]\s+)?)/);
                const prefix = prefixMatch ? prefixMatch[1] : "";
                const body = prefix ? existingMd.slice(prefix.length) : existingMd;
                const sep = body && !/^\s/.test(body) && !/\s$/.test(data) ? " " : "";
                finalData = `${prefix}${data}${sep}${body}`;
            }
        }

        // 2. 调用思源原生接口更新块内容
        const updateRes = await post("/api/block/updateBlock", { id, data: finalData, dataType });

        // 3. 还原保留的自定义属性与数据库关联属性
        if (Object.keys(preserveAttrs).length > 0) {
            try {
                await post("/api/attr/setBlockAttrs", {
                    id,
                    attrs: preserveAttrs
                });
            } catch (e) {
                console.error(`[SafeUpdateBlock] Failed to restore attributes for block ${id}:`, e);
            }
        }

        // 4. 纯前端零延迟同步：还原 DOM 属性与右侧数据库图标小标
        try {
            const blockEl = resolveTargetElement(id, ctx);

            if (blockEl) {
                for (const [k, v] of Object.entries(preserveAttrs)) {
                    blockEl.setAttribute(k, v);
                }

                SupertagRenderer.renderSingleBlockElement(blockEl);

                const avName = preserveAttrs["av-names"] || preserveAttrs["custom-av-name"];
                if (avName) {
                    let attrEl = blockEl.querySelector(".protyle-attr") as HTMLElement;
                    if (!attrEl) {
                        attrEl = document.createElement("div");
                        attrEl.className = "protyle-attr";
                        attrEl.setAttribute("contenteditable", "false");
                        blockEl.appendChild(attrEl);
                    }
                    let avBadge = attrEl.querySelector(".protyle-attr--av") as HTMLElement;
                    if (!avBadge) {
                        avBadge = document.createElement("div");
                        avBadge.className = "protyle-attr--av";
                        avBadge.innerHTML = `<svg><use xlink:href="#iconDatabase"></use></svg>${avName}`;
                        attrEl.appendChild(avBadge);
                    } else {
                        avBadge.innerHTML = `<svg><use xlink:href="#iconDatabase"></use></svg>${avName}`;
                    }
                }

                const avEl = blockEl.classList.contains("av") || blockEl.getAttribute("data-type") === "NodeAttributeView"
                    ? blockEl
                    : blockEl.querySelector('[data-type="NodeAttributeView"]');
                const avId = avEl?.getAttribute("data-av-id");
                if (avId) {
                    await post("/api/av/renderAttributeView", { id: avId });
                }
            }

            // 触发思源 UI 更新事务
            await post("/api/transactions", {
                app: "plugin-index",
                reqId: Date.now(),
                transactions: [{ doOperations: [{ action: "doUpdateUpdated", id, data: formatDate(new Date()) }] }]
            });
        } catch (uiErr) {
            console.warn("[SafeUpdateBlock] Failed to sync frontend UI after block update:", uiErr);
        }

        return dispatchSuccess(`Updated block ${id} safely`, {
            data: updateRes,
            value: updateRes,
            id
        });
    } catch (err: any) {
        console.error(`[SafeUpdateBlock] 更新失败 (${id}):`, err);
        return dispatchFailure(`[SafeUpdateBlock] 更新失败 (${id})`, err);
    }
}
