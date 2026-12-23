import { client, withDocWriteLock } from "../../../../shared/api-client";
import { post } from "../../../../shared/api-client/request";
import { findExistingMocBlock } from "../../../insert-moc/shared/moc-common";
import { autoUpdateIndex } from "../../../insert-moc/index/action";

export type SpecialColKind = "icon" | "title-img" | "template";

export interface DocEffectTarget {
    docId: string;
    value: string;
}

export interface DocEffectResult {
    kind: SpecialColKind;
    appliedCount: number;
}

/**
 * 识别是否为受支持的文档属性联动特殊列
 */
export function detectSpecialColKind(colName: string, colType?: string): SpecialColKind | null {
    const name = (colName || "").trim().toLowerCase();
    const type = (colType || "").trim().toLowerCase();
    if (name === "icon") return "icon";
    if (type === "masset" || name === "title-img" || name === "title_img" || name === "titleimg") return "title-img";
    if (type === "template" || name === "template") return "template";
    return null;
}

/**
 * 从 AV 单元格值对象中提取纯字符串值（兼容 text / template / mAsset / string）
 */
export function extractSpecialCellText(val: any): string {
    if (val === null || val === undefined) return "";
    if (typeof val === "string") return val.trim();
    if (typeof val.text?.content === "string") return val.text.content.trim();
    if (typeof val.template?.content === "string") return val.template.content.trim();
    if (Array.isArray(val.mAsset) && val.mAsset.length > 0) {
        return String(val.mAsset[0]?.content || "").trim();
    }
    if (typeof val.content === "string") return val.content.trim();
    return "";
}

/**
 * 将 Emoji / Hex / 自定义图片路径转换为思源文档 `icon` 块属性所需格式
 */
export function emojiToDocIconAttr(raw: string): string {
    const trimmed = (raw || "").trim();
    if (!trimmed) return "";
    // 已经是 Hex 序列（如 1f525 或 1f468-200d-1f4bb）
    if (/^[0-9a-fA-F]{4,}(?:-[0-9a-fA-F]+)*$/.test(trimmed)) {
        return trimmed.toLowerCase();
    }
    // 自定义图片路径或动态图标（如 kmind/kmind.svg）
    if (trimmed.includes(".") || trimmed.includes("/")) {
        return trimmed;
    }
    const hexParts = Array.from(trimmed)
        .map(ch => ch.codePointAt(0)?.toString(16) || "")
        .filter(h => h && h !== "fe0f");
    return hexParts.join("-");
}

/**
 * 将 AV `title-img` 列的值格式化为思源文档 `title-img` 块属性所需格式
 */
export function formatTitleImgAttr(raw: string): string {
    const trimmed = (raw || "").trim();
    if (!trimmed) return "";
    if (/background(?:-image|-color)?\s*:/i.test(trimmed)) {
        return trimmed;
    }
    return `background-image:url("${trimmed}")`;
}

/**
 * 批量过滤出真实存在的文档块 ID（type = 'd'），避免误往普通列表项/标题块写文档专属属性
 */
async function filterValidDocumentIds(ids: string[]): Promise<Set<string>> {
    const unique = Array.from(new Set(ids.filter(Boolean)));
    const valid = new Set<string>();
    if (unique.length === 0) return valid;

    const chunkSize = 80;
    for (let i = 0; i < unique.length; i += chunkSize) {
        const chunk = unique.slice(i, i + chunkSize).map(id => `'${id}'`).join(",");
        const res = await client.sql({
            stmt: `SELECT id FROM blocks WHERE id IN (${chunk}) AND type = 'd'`
        });
        for (const row of res?.data || []) {
            if (row?.id) valid.add(row.id);
        }
    }

    // 刚新建的文档尚未完成 SQLite 异步建索引时，改走内核实时内存 API getBlockInfo 确认（零延迟）
    const missing = unique.filter(id => !valid.has(id));
    if (missing.length > 0 && missing.length <= 20) {
        await runWithConcurrency(missing, 6, async (id) => {
            try {
                const info = await client.getBlockInfo({ id });
                if (info?.data?.rootID === id) {
                    valid.add(id);
                }
            } catch (_) {}
        });
    }

    return valid;
}

/**
 * 受控并发执行器，避免数百个文档同时写盘压垮内核
 */
async function runWithConcurrency<T>(
    items: T[],
    concurrency: number,
    worker: (item: T) => Promise<void>
): Promise<void> {
    let cursor = 0;
    const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (cursor < items.length) {
            const idx = cursor++;
            await worker(items[idx]);
        }
    });
    await Promise.all(runners);
}

/**
 * 将模板应用到指定空白文档列表（实时 getChildBlocks 判空，0 SQLite 延迟，绝不覆盖非空正文）
 */
export async function applyTemplateToEmptyDocs(docIds: string[], templatePath: string): Promise<number> {
    const cleanPath = (templatePath || "").trim();
    if (!cleanPath || docIds.length === 0) return 0;

    const dataDir = (window as any).siyuan?.config?.system?.dataDir;
    let absPath = cleanPath;
    if (dataDir && !cleanPath.startsWith(dataDir)) {
        let relPath = cleanPath.startsWith("/") ? cleanPath : "/" + cleanPath;
        if (!relPath.startsWith("/templates/")) relPath = "/templates" + relPath;
        const fullPath = relPath.endsWith(".md") ? relPath : relPath + ".md";
        absPath = (dataDir + fullPath).replace(/\/+/g, "/");
    }

    const validDocs = await filterValidDocumentIds(docIds);
    const candidates = Array.from(validDocs);
    if (candidates.length === 0) return 0;

    let applied = 0;
    await runWithConcurrency(candidates, 6, async (docId) => {
        try {
            const children = await post("/api/block/getChildBlocks", { id: docId });
            const list = Array.isArray(children) ? children : [];
            let emptyBlockId: string | undefined;
            if (list.length === 1) {
                const b = list[0];
                if (b.type === "p" && (!b.content || !String(b.content).replace(/\u200B/g, "").trim())) {
                    emptyBlockId = b.id;
                } else {
                    return; // 非空文档，跳过
                }
            } else if (list.length > 1) {
                return; // 非空文档，跳过
            }

            const renderRes = await post("/api/template/render", { id: docId, path: absPath, preview: false });
            const dom = renderRes?.content || renderRes?.dom || "";
            if (!dom) return;

            await post("/api/block/prependBlock", {
                dataType: "dom",
                data: dom,
                parentID: docId
            });
            if (emptyBlockId) {
                await post("/api/block/deleteBlock", { id: emptyBlockId });
            }
            applied++;
        } catch (err) {
            console.warn(`[TemplateAutoApply] 应用模板到空白页失败 (${docId}):`, err);
        }
    });
    return applied;
}

/**
 * 统一文档属性写回引擎（AV → Document Write-Through）：
 * 无论通过单格编辑、表头批量、层级同步还是继承回填修改 icon / title-img / template，
 * 均经此入口将变更实时同步至目标文档（Source of Truth）。
 */
export async function applySpecialColEffects(
    colName: string,
    colType: string,
    targets: DocEffectTarget[]
): Promise<DocEffectResult | null> {
    const kind = detectSpecialColKind(colName, colType);
    if (!kind || targets.length === 0) return null;

    if (kind === "template") {
        // 按模板路径分组批量应用
        const byPath = new Map<string, string[]>();
        for (const t of targets) {
            const p = (t.value || "").trim();
            if (!p || !t.docId) continue;
            if (!byPath.has(p)) byPath.set(p, []);
            byPath.get(p)!.push(t.docId);
        }
        let total = 0;
        for (const [tplPath, docIds] of byPath.entries()) {
            total += await applyTemplateToEmptyDocs(docIds, tplPath);
        }
        return { kind, appliedCount: total };
    }

    const validDocs = await filterValidDocumentIds(targets.map(t => t.docId));
    const filtered = targets.filter(t => validDocs.has(t.docId));
    if (filtered.length === 0) return { kind, appliedCount: 0 };

    let appliedCount = 0;
    await runWithConcurrency(filtered, 10, async ({ docId, value }) => {
        try {
            const attrPayload: Record<string, string> = kind === "icon"
                ? { icon: emojiToDocIconAttr(value) }
                : { "title-img": formatTitleImgAttr(value) };
            await client.setBlockAttrs({ id: docId, attrs: attrPayload });
            appliedCount++;
        } catch (err) {
            console.warn(`[DocEffects] 写回文档 ${kind} 失败 (${docId}):`, err);
        }
    });

    if (kind === "icon" && appliedCount > 0) {
        await refreshActiveDirectoryAndFiletree();
    }

    return { kind, appliedCount };
}

/**
 * 写回文档图标后，顺带刷新当前页的目录块与左侧文档树，保证视觉即时同步
 */
async function refreshActiveDirectoryAndFiletree(): Promise<void> {
    try {
        await post("/api/ui/reloadFiletree", {}).catch(() => {});
        const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
        const rootId = activeProtyle?.block?.rootID;
        const notebookId = activeProtyle?.notebookId;
        const docPath = activeProtyle?.path;
        if (!rootId || !notebookId || !docPath) return;

        const existingIndex = await findExistingMocBlock(rootId, "custom-index-create");
        if (existingIndex) {
            await withDocWriteLock(rootId, () => autoUpdateIndex(notebookId, docPath, rootId, existingIndex));
        }
    } catch (err) {
        console.warn("[DocEffects] 刷新目录/文档树失败:", err);
    }
}
