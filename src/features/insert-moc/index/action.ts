import { settings } from "../../../core/settings";
import { getDocid, i18n, confirmDialog, getAttrFromIAL } from "../../../shared/utils";
import { getDocTitleInfo, setDocTitleRich, inlineMdToPlainText, normalizeInlineMd, parseIconBoundTitlesFromMarkdown } from "../../../shared/utils/doc-title-utils";
import { post } from "../../../shared/api-client/request";
import { BlockService, client } from "../../../shared/api-client";
import { IndexQueue } from "../../../shared/utils/index-queue";
import { generateIndex, queuePopAll } from "./generator";
import { isDevInitSysEnabled } from "../../command/registration";
import { commandStore } from "../../command/store/command-store";

function normalizeIndexMdForDiff(md: string): string {
    return String(md || "")
        .split("\n")
        .map(line => line
            .replace(/\{:[^}]+\}/g, "")
            .replace(/[\u200B\u2060]/g, "")
            .replace(/^(\s*)[*+-]\s+/, "$1- ")
            .trimEnd()
        )
        .filter(line => line.trim() !== "")
        .join("\n");
}

/**
 * 扫描目录列表 Markdown，识别用户新敲入的未绑定链接行，按缩进层级自动新建子文档（含行内富文本标题），
 * 并对包含新增项的父层级调用 /api/filetree/changeSort，保持文档树与目录中的插入位置一致。
 */
async function createDocsForNewIndexLines(
    existingMd: string,
    notebookId: string,
    rootDocId: string,
    options?: {
        chunkSize?: number;
        onChunk?: (createdSoFar: number, totalNew: number) => Promise<void> | void;
    }
): Promise<number> {
    if (!existingMd) return 0;
    const isNotebookRoot = rootDocId === notebookId;
    const baseParentId: string | null = isNotebookRoot ? null : rootDocId;
    const stack: Array<{ indent: number; docId: string | null }> = [];
    const orderedChildrenByParent = new Map<string, string[]>();
    const parentsWithNewDocs = new Set<string>();
    const knownPaths = new Map<string, string>();
    let createdCount = 0;

    // 预统计待新建文档总数，便于按 chunk 触发进度刷新
    const rawLines = existingMd.split("\n");
    let totalNew = 0;
    for (const rawLine of rawLines) {
        const cleanLine = rawLine.replace(/\{:[^}]+\}/g, "");
        const listMatch = cleanLine.match(/^(\s*)(?:[*+-]|\d+\.)\s+(.+)$/);
        if (!listMatch) continue;
        const body = normalizeInlineMd(listMatch[2]);
        if (!body) continue;
        if (!/^\[[^\]]+\]\(siyuan:\/\/blocks\/[a-zA-Z0-9-]+\)/.test(body) && !/^\(\([a-zA-Z0-9-]+\s+"[^"]*"\)\)/.test(body)) {
            totalNew++;
        }
    }
    const chunkSize = options?.chunkSize ?? 8;

    const pushChildOrder = (parentDocId: string | null, childId: string) => {
        const key = parentDocId || "__root__";
        if (!orderedChildrenByParent.has(key)) orderedChildrenByParent.set(key, []);
        orderedChildrenByParent.get(key)!.push(childId);
    };

    for (const rawLine of rawLines) {
        // Kramdown 列表项的 IAL 可能出现在 `- {: id="..."}` 开头或独立行上，先全部剥离
        const cleanLine = rawLine.replace(/\{:[^}]+\}/g, "");
        const listMatch = cleanLine.match(/^(\s*)(?:[*+-]|\d+\.)\s+(.+)$/);
        if (!listMatch) continue;

        const indent = listMatch[1].replace(/\t/g, "    ").length;
        const body = normalizeInlineMd(listMatch[2]);
        if (!body) continue;

        while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
            stack.pop();
        }

        const parentDocId = stack.length > 0 ? stack[stack.length - 1].docId : baseParentId;

        const existingLinkMatch = body.match(/^\[[^\]]+\]\(siyuan:\/\/blocks\/([a-zA-Z0-9-]+)\)/)
            || body.match(/^\(\(([a-zA-Z0-9-]+)\s+"[^"]*"\)\)/);
        if (existingLinkMatch) {
            const docId = existingLinkMatch[1];
            stack.push({ indent, docId });
            pushChildOrder(parentDocId, docId);
            continue;
        }

        const newDocId = (window as any).Lute?.NewNodeID?.();
        if (!newDocId) continue;

        const plainTitle = inlineMdToPlainText(body) || "Untitled";
        const safePlainTitle = plainTitle.replace(/[\\/]/g, "／").trim() || "Untitled";
        const nextCount = createdCount + 1;
        const isChunkBoundary = nextCount % chunkSize === 0 || nextCount === totalNew;

        try {
            const docRes = await post("/api/filetree/createDocByParent", {
                notebook: notebookId,
                parentID: parentDocId === notebookId ? null : parentDocId,
                id: newDocId,
                title: { format: "plain", text: safePlainTitle },
                markdown: "\u200B",
                listDocTree: isChunkBoundary
            });
            const createdId = typeof docRes === "string" ? docRes : (docRes?.id || docRes?.data?.id || "");
            if (createdId) {
                const createdPath = docRes?.document?.path;
                if (createdPath) knownPaths.set(createdId, createdPath);
                if (body !== safePlainTitle) {
                    await setDocTitleRich(createdId, body);
                }
                stack.push({ indent, docId: createdId });
                pushChildOrder(parentDocId, createdId);
                parentsWithNewDocs.add(parentDocId || "__root__");
                createdCount = nextCount;

                if (isChunkBoundary && options?.onChunk && createdCount < totalNew) {
                    await options.onChunk(createdCount, totalNew);
                }
            }
        } catch (err) {
            console.warn(`[IndexAutoUpdate] 为新增目录行创建子文档失败 (${body}):`, err);
        }
    }

    // 同步排序：将包含新增文档的层级按当前列表顺序写入思源文档树排序
    if (parentsWithNewDocs.size > 0) {
        const missingPathIds = new Set<string>();
        for (const parentKey of parentsWithNewDocs) {
            for (const cid of orderedChildrenByParent.get(parentKey) || []) {
                if (!knownPaths.has(cid)) missingPathIds.add(cid);
            }
        }
        if (missingPathIds.size > 0) {
            await Promise.all(Array.from(missingPathIds).map(async (cid) => {
                try {
                    const pRes = await post("/api/filetree/getPathByID", { id: cid });
                    if (pRes?.path) knownPaths.set(cid, pRes.path);
                } catch (_) {}
            }));
        }
        for (const parentKey of parentsWithNewDocs) {
            const paths = (orderedChildrenByParent.get(parentKey) || [])
                .map(cid => knownPaths.get(cid))
                .filter((p): p is string => Boolean(p));
            if (paths.length > 1) {
                try {
                    await post("/api/filetree/changeSort", { notebook: notebookId, paths });
                } catch (err) {
                    console.warn(`[IndexAutoUpdate] 同步文档树排序失败:`, err);
                }
            }
        }
    }

    return createdCount;
}

/**
 * 高速批量从列表构建子文档并转为标准双向目录：
 * 1 次 getBlockKramdown ➔ 每篇 1 次 createDocByParent(listDocTree:false) ➔ 按层 1 次 changeSort ➔ 1 次整体更新目录块
 */
export async function buildDocsFromListFast(listBlockId: string): Promise<{ createdCount: number }> {
    await settings.load();
    const blockInfo = await client.getBlockInfo({ id: listBlockId });
    if (!blockInfo?.data) {
        throw new Error(`无法获取列表块信息: ${listBlockId}`);
    }
    const { box: notebookId, rootID: rootDocId, path: docPath } = blockInfo.data;
    const kramRes = await client.getBlockKramdown({ id: listBlockId });
    const existingMd = kramRes?.data?.kramdown || "";
    if (!existingMd) return { createdCount: 0 };

    const mergedConfig = settings.getMergedConfig({ icon: true });
    const isNotebookDoc = rootDocId === notebookId || docPath === `/${notebookId}.sy`;
    const targetPath = isNotebookDoc ? "/" : docPath;

    const flushIndexView = async () => {
        const indexQueue = new IndexQueue();
        const syncMap: Record<string, string> = {};
        await generateIndex(notebookId, targetPath, indexQueue, 0, mergedConfig, syncMap);
        const data = queuePopAll(indexQueue, "", mergedConfig);
        if (data !== "") {
            await BlockService.insertOrUpdate(
                rootDocId,
                data,
                "custom-index-create",
                { ...mergedConfig, syncMap },
                "index",
                listBlockId
            );
        }
    };

    const createdCount = await createDocsForNewIndexLines(existingMd, notebookId, rootDocId, {
        chunkSize: 8,
        onChunk: async (done, total) => {
            client.pushMsg({ msg: `⏳ 正在构建子文档 (${done}/${total})...`, timeout: 2000 });
            await flushIndexView();
        }
    });

    await flushIndexView();

    return { createdCount };
}

export interface MocCommandOptions {
    docId?: string;
    anchorBlockId?: string;
    position?: "inherit" | "top" | "bottom" | "after" | "before";
    title?: string;
    configOverrides?: Record<string, any>;
}

function getActiveSelectionBlockId(): string | undefined {
    const sel = window.getSelection();
    if (!sel || !sel.anchorNode) return undefined;
    const node = sel.anchorNode.nodeType === Node.ELEMENT_NODE
        ? (sel.anchorNode as HTMLElement)
        : sel.anchorNode.parentElement;
    const block = node?.closest?.("[data-node-id]") as HTMLElement | null;
    if (!block || block.classList.contains("protyle-title")) return undefined;
    return block.getAttribute("data-node-id") || undefined;
}

/**
 * 若对应内置命令已在命令管理系统中导入并启用，则提取其配置的插入位置与前置标题，
 * 使插件原生入口（顶栏/快捷键/斜杠菜单）自动应用命令配置。
 */
export function resolveManagedMocOptions(
    commandId: "index.insertIndex" | "index.insertOutline",
    targetBlockId?: string
): MocCommandOptions | undefined {
    if (!isDevInitSysEnabled()) return undefined;
    const entity = commandStore.get(commandId);
    if (!entity || !entity.enabled) return undefined;

    const defaults = entity.defaultInput || {};
    const position = defaults.position && defaults.position !== "inherit"
        ? defaults.position
        : undefined;
    const title = typeof defaults.title === "string" ? defaults.title.trim() : "";
    if (!position && !title) return undefined;

    return {
        anchorBlockId: targetBlockId || getActiveSelectionBlockId(),
        position,
        title
    };
}

export async function insertAction(targetBlockId?: string, commandOptions?: MocCommandOptions) {
    await settings.load();
    const effectiveOptions = commandOptions || resolveManagedMocOptions("index.insertIndex", targetBlockId);
    let forceLocalConfig: any = effectiveOptions?.configOverrides
        ? settings.getMergedConfig(effectiveOptions.configOverrides)
        : null;


    let parentId = effectiveOptions?.docId || getDocid();
    if (!parentId) {
        // console.error("No doc ID"); 
        // Should show error msg
        return;
    }


    let rs = await client.sql({
        stmt: `SELECT * FROM blocks WHERE root_id = '${parentId}' AND ial like '%custom-index-create%' order by updated desc limit 1`
    });

    if (!commandOptions && rs.data[0]?.id != undefined) {
        let ial = await client.getBlockAttrs({ id: rs.data[0].id });
        let str = ial.data["custom-index-create"];

        let localSettings: any = {};
        try {
            localSettings = JSON.parse(str);
        } catch (e) {
            console.error("[IndexPlugin] Error parsing settings", e);
        }

        // Migrate old local settings values (ref→link, embed→reference, useDynamicAnchor→dynamic-ref)
        if (localSettings.linkType === "ref") localSettings.linkType = "link";
        if (localSettings.linkType === "embed") localSettings.linkType = "reference";
        if (localSettings.useDynamicAnchor === true && localSettings.linkType !== "dynamic-ref") localSettings.linkType = "dynamic-ref";
        delete localSettings.useDynamicAnchor;

        const keysToCheck = ["depth", "listType", "linkType", "fold", "col", "icon"];
        let mismatch = false;
        for (const key of keysToCheck) {
            if (localSettings[key] !== settings.get(key)) {
                mismatch = true;
                break;
            }
        }

        if (mismatch) {
            await new Promise<void>((resolve) => {
                confirmDialog(i18n.confirmDialog.title, i18n.confirmDialog.content, () => {
                    resolve();
                }, () => {
                    // Use local configuration only for THIS operation
                    forceLocalConfig = settings.getMergedConfig(localSettings);
                    resolve();
                }, i18n.update, i18n.keep);
            });
        }

    }

    let block = await client.getBlockInfo({ id: parentId });
    if (!block.data) return;

    let indexQueue = new IndexQueue();
    // Use the forced local config if available, otherwise use global/merged defaults
    const currentConfig = forceLocalConfig || settings.getMergedConfig({});

    // 适配 3.7.3 顶层笔记本文档：顶层笔记本文档的 rootID 就是 notebookID (box)，即 block.data.rootID === block.data.box。
    // 在顶层笔记本文档中，listDocsByPath 需要传 "/" 才能获取到笔记本根层的一级子文档。
    const isNotebookDoc = block.data.rootID === block.data.box || block.data.path === `/${block.data.box}.sy`;
    const targetPath = isNotebookDoc ? "/" : block.data.path;

    const syncMap: Record<string, string> = {};
    await generateIndex(block.data.box, targetPath, indexQueue, 0, currentConfig, syncMap);
    let data = queuePopAll(indexQueue, "", currentConfig);

    if (data != '') {
        await BlockService.insertOrUpdate(
            parentId,
            data,
            "custom-index-create",
            { ...currentConfig, syncMap },
            "index",
            targetBlockId,
            undefined,
            effectiveOptions
                ? { position: effectiveOptions.position, title: effectiveOptions.title, anchorBlockId: effectiveOptions.anchorBlockId }
                : undefined
        );
        // client.pushMsg({ msg: i18n.msg_success });
    } else {
        client.pushMsg({ msg: i18n.msg_no_index, timeout: 3000 });
        // client.pushErrMsg
    }
}



export async function autoUpdateIndex(notebookId: string, path: string, parentId: string, existingBlock?: any) {


    let id, ialStr;

    if (existingBlock) {
        id = existingBlock.id;
        ialStr = existingBlock.ial;
    } else {
        let rs = await client.sql({
            stmt: `SELECT * FROM blocks WHERE root_id = '${parentId}' AND ial like '%custom-index-create%' order by updated desc limit 1`
        });
        if (rs.data[0]?.id != undefined) {
            existingBlock = rs.data[0];
            id = rs.data[0].id;
            ialStr = rs.data[0].ial;
        }
    }

    if (id != undefined) {
        let str = getAttrFromIAL(ialStr, "custom-index-create");

        let localSettings: any = {};
        try {
            if (str) localSettings = JSON.parse(str);
        } catch (e) {
            console.error("Error parsing settings", e);
        }

        // Check if local autoUpdate is enabled
        if (localSettings.autoUpdate === false) {
            return;
        }

        // Get merged configuration snapshot (migrated) without side effects
        const localConfig = settings.getMergedConfig(localSettings);

        // Check if final effective autoUpdate is enabled
        if (!localConfig.autoUpdate) return;

        // 双向同步：从内核实时读取 Kramdown（避免 SQLite 索引延迟导致读到旧内容把用户刚敲的行覆写丢掉）
        const prevSyncMap: Record<string, string> = localSettings.syncMap || {};
        let existingMd = existingBlock?.markdown || "";
        try {
            const kramRes = await client.getBlockKramdown({ id });
            if (kramRes?.data?.kramdown) {
                existingMd = kramRes.data.kramdown;
            }
        } catch (_) {}
        let createdNewDocs = 0;
        let pushedToDoc = false;
        if (localConfig.icon && existingMd) {
            createdNewDocs = await createDocsForNewIndexLines(existingMd, notebookId, parentId);
            if (Object.keys(prevSyncMap).length > 0) {
                const currentItems = parseIconBoundTitlesFromMarkdown(existingMd);
                for (const [docId, listTitleMd] of currentItems.entries()) {
                    const baseTitle = prevSyncMap[docId];
                    if (!baseTitle || listTitleMd === baseTitle) continue;
                    try {
                        const docInfo = await getDocTitleInfo(docId);
                        if (docInfo && docInfo.markdown === baseTitle) {
                            const ok = await setDocTitleRich(docId, listTitleMd);
                            if (ok) pushedToDoc = true;
                        }
                    } catch (err) {
                        console.warn(`[IndexAutoUpdate] 反向同步标题失败 (${docId}):`, err);
                    }
                }
            }
        }

        let indexQueue = new IndexQueue();

        // 适配 3.7.3 顶层笔记本文档：顶层笔记本文档的 path 为 /<boxID>.sy 或 /
        const targetPath = path === `/${notebookId}.sy` ? "/" : path;

        const nextSyncMap: Record<string, string> = {};
        await generateIndex(notebookId, targetPath, indexQueue, 0, localConfig, nextSyncMap);
        let data = queuePopAll(indexQueue, "", localConfig);

        if (data != '') {
            const contentUnchanged = createdNewDocs === 0
                && !pushedToDoc
                && existingMd
                && normalizeIndexMdForDiff(existingMd) === normalizeIndexMdForDiff(data);

            if (!contentUnchanged) {
                // Write back the MIGRATED local settings to preserve per-block config
                await BlockService.insertOrUpdate(
                    parentId,
                    data,
                    "custom-index-create",
                    { ...localConfig, syncMap: nextSyncMap },
                    "index",
                    undefined,
                    existingBlock // Pass existing block info to skip SQL in BlockService
                );
            }

            if (createdNewDocs > 0 && ialStr?.includes("custom-index-linked-av")) {
                const { createDatabaseWithBlocks } = await import("../../av/list/create-db");
                await createDatabaseWithBlocks([id], true, true);
            }
        }
    }
}
