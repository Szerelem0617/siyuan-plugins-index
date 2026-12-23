import { client, withDocWriteLock } from "../../../../shared/api-client";
import { post } from "../../../../shared/api-client/request";
import { findExistingMocBlock } from "../../../insert-moc/shared/moc-common";
import { autoUpdateIndex } from "../../../insert-moc/index/action";

export type SpecialColKind = "icon" | "title-img" | "template";

export interface DocEffectTarget {
    docId: string;
    value: string;
}

export interface DocEffectBundle {
    icon?: string;
    titleImg?: string;
    template?: string;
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
    if (/^[0-9a-fA-F]{4,}(?:-[0-9a-fA-F]+)*$/.test(trimmed)) {
        return trimmed.toLowerCase();
    }
    if (trimmed.includes(".") || trimmed.includes("/")) {
        return trimmed;
    }
    return Array.from(trimmed)
        .map(ch => ch.codePointAt(0)?.toString(16) || "")
        .filter(h => h && h !== "fe0f")
        .join("-");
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

function resolveTemplateAbsPath(templatePath: string): string {
    const cleanPath = templatePath.trim();
    const dataDir = (window as any).siyuan?.config?.system?.dataDir;
    if (!dataDir || cleanPath.startsWith(dataDir)) return cleanPath;
    let relPath = cleanPath.startsWith("/") ? cleanPath : "/" + cleanPath;
    if (!relPath.startsWith("/templates/")) relPath = "/templates" + relPath;
    const fullPath = relPath.endsWith(".md") ? relPath : relPath + ".md";
    return (dataDir + fullPath).replace(/\/+/g, "/");
}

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
 * 仅在调用方未提供 knownDocIds 时，过滤出真实存在的文档块 ID（type = 'd'）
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

    return valid;
}

async function applyTemplateToEmptyDoc(docId: string, absPath: string): Promise<boolean> {
    const children = await post("/api/block/getChildBlocks", { id: docId });
    const list = Array.isArray(children) ? children : [];
    let emptyBlockId: string | undefined;
    if (list.length === 1) {
        const b = list[0];
        if (b.type === "p" && (!b.content || !String(b.content).replace(/\u200B/g, "").trim())) {
            emptyBlockId = b.id;
        } else {
            return false;
        }
    } else if (list.length > 1) {
        return false;
    }

    const renderRes = await post("/api/template/render", { id: docId, path: absPath, preview: false });
    const dom = renderRes?.content || renderRes?.dom || "";
    if (!dom) return false;

    await post("/api/block/prependBlock", {
        dataType: "dom",
        data: dom,
        parentID: docId
    });
    if (emptyBlockId) {
        await post("/api/block/deleteBlock", { id: emptyBlockId });
    }
    return true;
}

/**
 * 按文档聚合的原子写回引擎（AV → Document Write-Through）：
 * - 每篇文档在单个 withDocWriteLock(docId) 内完成
 * - icon 与 title-img 合并为单次 /api/attr/setBlockAttrs 写盘（非静默，失败即重试）
 * - template 在同一把写锁内完成判空与 prependBlock，避免 WriteFileIfUnchanged 竞态
 * - 若调用方已透传 knownDocIds，跳过 SQLite 过滤（零索引延迟）
 */
export async function applyDocEffectsBatch(
    effectsByDoc: Map<string, DocEffectBundle>,
    knownDocIds?: Set<string>
): Promise<{ attrApplied: number; templateApplied: number; iconApplied: number }> {
    if (effectsByDoc.size === 0) {
        return { attrApplied: 0, templateApplied: 0, iconApplied: 0 };
    }

    const docIds = Array.from(effectsByDoc.keys());
    const validDocs = knownDocIds
        ? new Set(docIds.filter(id => knownDocIds.has(id)))
        : await filterValidDocumentIds(docIds);

    const entries = docIds
        .filter(id => validDocs.has(id))
        .map(id => [id, effectsByDoc.get(id)!] as const);

    let attrApplied = 0;
    let templateApplied = 0;
    let iconApplied = 0;

    await runWithConcurrency(entries, 6, async ([docId, bundle]) => {
        await withDocWriteLock(docId, async () => {
            const attrs: Record<string, string> = {};
            if (bundle.icon !== undefined) {
                attrs.icon = emojiToDocIconAttr(bundle.icon);
            }
            if (bundle.titleImg !== undefined) {
                attrs["title-img"] = formatTitleImgAttr(bundle.titleImg);
            }

            if (Object.keys(attrs).length > 0) {
                try {
                    await post("/api/attr/setBlockAttrs", { id: docId, attrs });
                    attrApplied++;
                    if (bundle.icon !== undefined) iconApplied++;
                } catch (err) {
                    console.warn(`[DocEffects] setBlockAttrs(${docId}) 失败:`, err);
                }
            }

            if (bundle.template) {
                const absPath = resolveTemplateAbsPath(bundle.template);
                try {
                    const applied = await applyTemplateToEmptyDoc(docId, absPath);
                    if (applied) templateApplied++;
                } catch (err) {
                    console.warn(`[DocEffects] applyTemplate(${docId}) 失败:`, err);
                }
            }
        });
    });

    if (iconApplied > 0) {
        setTimeout(() => {
            void refreshActiveDirectoryAndFiletree();
        }, 0);
    }

    return { attrApplied, templateApplied, iconApplied };
}

/**
 * 将模板应用到指定空白文档列表
 */
export async function applyTemplateToEmptyDocs(docIds: string[], templatePath: string): Promise<number> {
    const cleanPath = (templatePath || "").trim();
    if (!cleanPath || docIds.length === 0) return 0;

    const map = new Map<string, DocEffectBundle>();
    for (const id of docIds) {
        if (id) map.set(id, { template: cleanPath });
    }
    const res = await applyDocEffectsBatch(map);
    return res.templateApplied;
}

/**
 * 单列写回快捷入口（供单格编辑、表头批量操作、单列同步调用）
 */
export async function applySpecialColEffects(
    colName: string,
    colType: string,
    targets: DocEffectTarget[]
): Promise<DocEffectResult | null> {
    const kind = detectSpecialColKind(colName, colType);
    if (!kind || targets.length === 0) return null;

    const map = new Map<string, DocEffectBundle>();
    for (const t of targets) {
        if (!t.docId) continue;
        const bundle = map.get(t.docId) || {};
        if (kind === "icon") bundle.icon = t.value;
        else if (kind === "title-img") bundle.titleImg = t.value;
        else if (kind === "template" && t.value.trim()) bundle.template = t.value.trim();
        map.set(t.docId, bundle);
    }

    const res = await applyDocEffectsBatch(map);
    return {
        kind,
        appliedCount: kind === "template" ? res.templateApplied : res.attrApplied
    };
}

/**
 * 写回文档图标后，异步刷新左侧文档树与当前打开的目录块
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
