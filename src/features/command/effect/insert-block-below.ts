/**
 * insert-block-below.ts
 * 在下方插入块/内容命令 (index.insertContentBelow) - Universal 真实写逻辑与多态执行器
 *
 * 核心机制：
 * 1. 🛡️ 严格 Block ID 校验 (resolveTargetId)；
 * 2. 🧱 普通内容块 (type != 'd')：调用 /api/block/insertBlock + previousID 在同级正下方插入；
 * 3. 📄 文档页面 (type == 'd')：
 *    - child_doc 策略：获取父页面 HPath，拼出 /目录/父页面/新子页面 发送给 createDocWithMd + parentID，精准生成子页面；
 *    - bottom 策略 (默认)：SQL 查出页面底层最后一个内容块 (lastBlockId)，以 insertBlock + previousID 安全追加；若为空页面则用 insertBlock + parentID 挂载；
 *    - top 策略：调用 /api/block/prependBlock + parentID 首行插入；
 * 4. 自动暴露 createdblock / id 出参供复合命令流水线使用。
 */

import { post } from "../../../shared/api-client/request";
import type { CommandContext, DispatchResult } from "../dispatcher";
import { formatDate } from "../utils/template-engine";
import {
    resolveTargetId,
    resolveContentPayload,
    resolveEntityMetadata,
    dispatchSuccess,
    dispatchFailure
} from "../utils/command-helpers";

export async function triggerInsertBlockBelow(
    resolvedParams: Record<string, unknown>,
    context: CommandContext
): Promise<DispatchResult> {
    const targetId = resolveTargetId(resolvedParams, context);
    if (!targetId) {
        return dispatchFailure("[InsertBlockBelow] 无法获得合法的思源 Block/Doc ID");
    }

    const { content: dataContent } = resolveContentPayload(resolvedParams);
    const insertType = String(resolvedParams.insertType || "p").trim().toLowerCase();
    const pageInsertMode = String(resolvedParams.pageInsertMode || "bottom").trim().toLowerCase();

    try {
        // 1. 获取目标多态元数据
        const meta = await resolveEntityMetadata(targetId, context?.blockEl);
        const isDoc = meta ? meta.isDoc : false;
        const notebookBox = meta?.box || "";

        // 2. 格式化 Markdown 内容 (防空)
        const safeMarkdown = formatMarkdownContent(dataContent, insertType);
        let createdId = "";

        // 3. 多态派发写入
        if (isDoc) {
            // ─── 目标为页面 (Doc Page) ───
            if (pageInsertMode === "child_doc") {
                // 策略 A: 创建子页面
                let parentHPath = "";
                try {
                    const hpathRes = await post("/api/filetree/getHPathByID", { id: targetId });
                    parentHPath = typeof hpathRes === "string" ? hpathRes : (hpathRes?.data || "");
                } catch (e) {
                    console.warn("[InsertBlockBelow] 获取父页面 HPath 警告", e);
                }

                const docTitle = dataContent || `新页面-${formatDate(new Date())}`;
                const childHPath = parentHPath ? `${parentHPath}/${docTitle}` : `/${docTitle}`;

                const docRes = await post("/api/filetree/createDocWithMd", {
                    notebook: notebookBox,
                    path: childHPath,
                    parentID: targetId,
                    markdown: "\u200B"
                });
                createdId = typeof docRes === "string" ? docRes : (docRes?.data || docRes?.id || "");
            } else if (pageInsertMode === "top") {
                // 策略 B: 页面头部插入 prependBlock
                const prepRes = await post("/api/block/prependBlock", {
                    parentID: targetId,
                    dataType: "markdown",
                    data: safeMarkdown
                });
                createdId = extractIdFromInsertRes(prepRes);
            } else {
                // 策略 C (默认): 在页面底部追加块 (安全挂载机制，防护内核 Panic)
                const lastBlockRes = await post("/api/query/sql", {
                    stmt: `SELECT id FROM blocks WHERE root_id = '${targetId}' AND parent_id = '${targetId}' AND type != 'd' ORDER BY sort DESC, created DESC LIMIT 1`
                });

                const lastRows: any[] = Array.isArray(lastBlockRes)
                    ? lastBlockRes
                    : (Array.isArray(lastBlockRes?.data) ? lastBlockRes.data : []);
                const lastBlockId = lastRows.length > 0 ? lastRows[0].id : "";

                let appRes: any;
                if (lastBlockId && lastBlockId !== targetId) {
                    appRes = await post("/api/block/insertBlock", {
                        previousID: lastBlockId,
                        dataType: "markdown",
                        data: safeMarkdown
                    });
                } else {
                    appRes = await post("/api/block/insertBlock", {
                        parentID: targetId,
                        dataType: "markdown",
                        data: safeMarkdown
                    });
                }
                createdId = extractIdFromInsertRes(appRes);
            }
        } else {
            // ─── 目标为普通内容块 ───
            const insRes = await post("/api/block/insertBlock", {
                previousID: targetId,
                dataType: "markdown",
                data: safeMarkdown
            });
            createdId = extractIdFromInsertRes(insRes);
        }

        return dispatchSuccess(`Successfully inserted below ${targetId}`, {
            value: createdId,
            id: createdId,
            outputs: {
                createdblock: createdId,
                id: createdId
            }
        });
    } catch (error: any) {
        console.error("💥 [InsertBlockBelow] 运行时异常捕获:", error);
        return dispatchFailure(`[InsertBlockBelow] 插入失败 (${targetId})`, error);
    }
}

/** 辅助：格式化 Markdown 文本并安全防空 */
function formatMarkdownContent(content: string, insertType: string): string {
    const rawText = (content || "").trim();
    const safeText = rawText || "新节点";

    switch (insertType) {
        case "h":
        case "heading":
        case "h1":
            return `# ${safeText}`;
        case "h2":
            return `## ${safeText}`;
        case "h3":
            return `### ${safeText}`;
        case "c":
        case "code":
            return `\`\`\`\n${safeText}\n\`\`\``;
        case "b":
        case "blockquote":
            return `> ${safeText}`;
        case "l":
        case "list":
            return `* ${safeText}`;
        case "t":
        case "table":
            return `| ${safeText} |\n| --- |\n|  |`;
        case "tb":
            return `---`;
        case "p":
        case "paragraph":
        default:
            return safeText;
    }
}

/** 辅助：提取响应中的 ID */
function extractIdFromInsertRes(res: any): string {
    if (!res) return "";
    if (typeof res === "string") return res;
    if (Array.isArray(res)) {
        return res[0]?.doOperations?.[0]?.id || res[0]?.id || "";
    }
    if (typeof res === "object") {
        return res.data?.[0]?.doOperations?.[0]?.id || res.data?.id || res.id || "";
    }
    return "";
}
