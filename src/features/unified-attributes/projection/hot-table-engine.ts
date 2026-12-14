/**
 * hot-table-engine.ts
 *
 * 内存投影热表引擎 (Pure TS Map Cache)
 * 负责 proj_xxx 内存热表的生命周期、全库打标块扫描装配、单块动态同步、反向单元格编辑与延迟回写
 */

import { post } from "../../../shared/api-client/request";
import { parseSupertags } from "../core/supertag-diff";
import { parsePhysicalAttrKey, getPhysicalAttrKey } from "../core/supertag-schema";
import { type VirtualAVBinding } from "./types";

export interface HotTable {
    cols: string[];
    rows: Map<string, Record<string, any>>;
}

const hotTables = new Map<string, HotTable>();

export function hasHotTable(tableName: string): boolean {
    return hotTables.has(tableName);
}

export function getHotTable(tableName: string): HotTable | undefined {
    return hotTables.get(tableName);
}

export function getHotTableDistinctValues(tableName: string, colName: string): string[] {
    const table = hotTables.get(tableName);
    if (!table) return [];
    const set = new Set<string>();
    for (const row of table.rows.values()) {
        const val = row[colName];
        if (val !== null && val !== undefined && String(val) !== "") {
            set.add(String(val));
        }
    }
    return Array.from(set);
}

export function queryHotTableMatrix(tableName: string): { columns: string[]; values: any[][] } {
    const table = hotTables.get(tableName);
    if (!table) return { columns: [], values: [] };
    const columns = [...table.cols];
    const sortedRows = Array.from(table.rows.values()).sort(
        (a, b) => (Number(b._updated) || 0) - (Number(a._updated) || 0)
    );
    const values = sortedRows.map(row => columns.map(c => row[c] ?? ""));
    return { columns, values };
}

export function parseIALString(ial: string): Record<string, string> {
    const result: Record<string, string> = {};
    if (!ial) return result;
    const regex = /([\w\-]+)="((?:\\.|[^"\\])*)"/g;
    let match;
    while ((match = regex.exec(ial)) !== null) {
        const key = match[1];
        let val = match[2];
        val = val.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
        result[key] = val;
    }
    return result;
}

export function extractCleanValue(data: any): string {
    if (data === null || data === undefined) return "";
    if (typeof data === "string" || typeof data === "number" || typeof data === "boolean") {
        return String(data);
    }
    if (data.text?.content !== undefined) return String(data.text.content);
    if (Array.isArray(data.mSelect) && data.mSelect.length > 0) {
        return data.mSelect[0].name || data.mSelect[0].content || "";
    }
    if (data.select?.name) return data.select.name;
    if (data.checkbox?.checked !== undefined) return data.checkbox.checked ? "true" : "false";
    return JSON.stringify(data);
}

/**
 * 扫描全库打标块并初始化/重建 SQLite 热表
 */
export async function projectSupertagToSQLite(
    tagName: string,
    _avId: string,
    binding: VirtualAVBinding
): Promise<{ success: boolean; rowCount: number; attrNames: string[]; message?: string }> {
    const cleanTag = tagName.replace(/^#/, "").trim();
    const rootTag = cleanTag.split(/[\.\/]/)[0].toLowerCase();
    const tableName = binding.tableName;

    try {
        // 1. 查询全库命中标签或带有该 tag custom 属性的物理块
        const blocksRes = await post("/api/query/sql", {
            stmt: `SELECT id, root_id, content, ial, tag, updated, created FROM blocks WHERE ial LIKE '%custom-supertags%' OR ial LIKE '%custom-${rootTag}%' OR ial LIKE '%custom-${cleanTag}%' OR tag LIKE '%#${rootTag}#%' OR tag = '${rootTag}' OR tag LIKE '%#${rootTag}.%' OR tag LIKE '%#${rootTag}/%' ORDER BY updated DESC LIMIT 500`
        });

        const rows: any[] = Array.isArray(blocksRes) ? blocksRes : (blocksRes?.data || []);
        const parsedRows: any[] = [];
        const attrKeysSet = new Set<string>();

        for (const row of rows) {
            const attrs = parseIALString(row.ial || "");
            const blockTags = new Set<string>();

            // 解析显式 Supertags
            if (attrs["custom-supertags"]) {
                parseSupertags(attrs["custom-supertags"]).forEach(t => blockTags.add(t.toLowerCase()));
            }

            // 解析行内标签与块 tag 属性
            if (row.tag) {
                row.tag.split(/[\s,]+/).forEach((t: string) => {
                    const cl = t.replace(/#/g, "").trim().toLowerCase();
                    if (cl) blockTags.add(cl);
                });
            }

            const isTagMatched = Array.from(blockTags).some(t => 
                t === cleanTag.toLowerCase() || 
                t === rootTag || 
                t.startsWith(`${rootTag}.`) || 
                t.startsWith(`${rootTag}/`)
            );

            // 检查是否有任何当前 Tag 专属属性 (包含 custom-tag-* 与 custom-b32-*)
            const hasTagCustomAttr = Object.keys(attrs).some(k => {
                const parsed = parsePhysicalAttrKey(k);
                if (parsed && parsed.tag) {
                    const pTag = parsed.tag.toLowerCase();
                    return pTag === rootTag || pTag === cleanTag;
                }
                return false;
            });

            if (!isTagMatched && !hasTagCustomAttr) {
                continue; // 严格过滤：非此 Tag 的块绝不投影！
            }

            parsedRows.push({
                id: row.id,
                content: String(row.content || "未命名项").replace(/#([^#\s]+)#?/g, "").trim() || "未命名项",
                root_id: row.root_id || "",
                updated: parseInt(row.updated || "0") || Date.now(),
                attrs
            });

            // 严格只收集属于当前 Supertag 的专属属性
            for (const k of Object.keys(attrs)) {
                const parsed = parsePhysicalAttrKey(k);
                if (parsed && parsed.tag) {
                    const pTag = parsed.tag.toLowerCase();
                    if (pTag === rootTag || pTag === cleanTag) {
                        attrKeysSet.add(parsed.slug);
                    }
                }
            }
        }

        try {
            const { getSupertagSchema } = await import("../core/supertag-schema");
            const schema = await getSupertagSchema(cleanTag);
            schema.forEach(f => attrKeysSet.add(f.slug));
        } catch (_) {}

        if (attrKeysSet.size === 0) attrKeysSet.add("状态");
        const attrNames = Array.from(attrKeysSet);
        binding.attrNames = attrNames;

        const cols = ["id", "title", "_root_id", "_updated", "_dirty", ...attrNames];
        const tableRows = new Map<string, Record<string, any>>();

        for (const r of parsedRows) {
            const rowObj: Record<string, any> = {
                id: r.id,
                title: r.content,
                _root_id: r.root_id,
                _updated: r.updated,
                _dirty: 0
            };
            for (const a of attrNames) {
                const directKey = getPhysicalAttrKey(cleanTag, a);
                const rootKey = getPhysicalAttrKey(rootTag, a);
                rowObj[a] = r.attrs[directKey] ?? r.attrs[rootKey] ?? "";
            }
            tableRows.set(r.id, rowObj);
        }

        hotTables.set(tableName, { cols, rows: tableRows });

        return { success: true, rowCount: parsedRows.length, attrNames };
    } catch (err) {
        console.error(`[HotTableEngine] 初始化内存热表失败:`, err);
        return { success: false, rowCount: 0, attrNames: [], message: String(err) };
    }
}

/**
 * 将单个块的属性实时同步/插入到内存虚拟投影热表中 (0 延迟即时呈现)
 */
export async function syncBlockToSQLite(
    binding: VirtualAVBinding,
    avId: string,
    blockId: string,
    tagName: string,
    customAttrs: Record<string, string>,
    blockContent?: string
) {
    const cleanTag = tagName.replace(/^#/, "").trim();
    const rootTag = cleanTag.split(/[\.\/]/)[0].toLowerCase();

    try {
        if (!hotTables.has(binding.tableName)) {
            await projectSupertagToSQLite(binding.tagName || rootTag, avId, binding);
        }

        const table = hotTables.get(binding.tableName);
        if (!table) return;

        // 如果 customAttrs 中有热表中尚未建立的专属新列，动态补列
        for (const [k] of Object.entries(customAttrs)) {
            const parsed = parsePhysicalAttrKey(k);
            if (parsed && parsed.tag) {
                const pTag = parsed.tag.toLowerCase();
                if (pTag === rootTag || pTag === cleanTag) {
                    const colName = parsed.slug;
                    if (!table.cols.includes(colName) && colName !== "id" && colName !== "title" && !colName.startsWith("_")) {
                        table.cols.push(colName);
                        if (!binding.attrNames.includes(colName)) {
                            binding.attrNames.push(colName);
                        }
                    }
                }
            }
        }

        // 构造行对象
        const existingRow = table.rows.get(blockId);
        let content = (blockContent || "").replace(/#([^#\s]+)#?/g, "").trim();
        if (!content && existingRow) {
            const existingTitle = String(existingRow.title || "").trim();
            if (existingTitle && existingTitle !== "未命名项") {
                content = existingTitle;
            }
        }
        if (!content) {
            try {
                const sqlRes = await post("/api/query/sql", {
                    stmt: `SELECT content FROM blocks WHERE id = '${blockId}' LIMIT 1`
                });
                const rows = Array.isArray(sqlRes) ? sqlRes : (sqlRes?.data || []);
                if (rows && rows.length > 0 && rows[0].content) {
                    content = String(rows[0].content).replace(/#([^#\s]+)#?/g, "").trim();
                }
            } catch (_) {}
        }
        if (!content) {
            content = "未命名项";
        }

        const nextRow: Record<string, any> = {
            id: blockId,
            title: content,
            _root_id: existingRow?._root_id ?? "",
            _updated: Date.now(),
            _dirty: 0
        };

        for (const col of table.cols) {
            if (col !== "id" && col !== "title" && col !== "_root_id" && col !== "_updated" && col !== "_dirty") {
                const directKey = getPhysicalAttrKey(cleanTag, col);
                const rootKey = getPhysicalAttrKey(rootTag, col);
                nextRow[col] = customAttrs[directKey] ?? customAttrs[rootKey] ?? "";
            }
        }

        table.rows.set(blockId, nextRow);
    } catch (err) {
        console.error(`[HotTableEngine] 同步块到热表失败:`, err);
    }
}

/**
 * 当块被移除 Supertag 时，实时从内存热表中删除该行
 */
export async function removeBlockFromSQLite(binding: VirtualAVBinding, blockId: string) {
    hotTables.get(binding.tableName)?.rows.delete(blockId);
}

/**
 * 单元格反向编辑：在内存热表中更新并即时写回物理 Markdown 属性
 */
export async function handleCellUpdateInSQLite(
    binding: VirtualAVBinding,
    operation: any,
    keyToAttrMap?: Map<string, string>
): Promise<void> {
    if (!operation) return;
    const avId = operation.avID || operation.avId;
    const keyId = operation.keyID || operation.keyId;
    const blockId = operation.rowID || operation.itemID || operation.rowId;
    const rawData = operation.data !== undefined ? operation.data : operation.value;

    if (!keyId || !blockId) return;

    try {
        const cleanAttrName = keyToAttrMap?.get(keyId) || keyId.replace(/^col_/, "");
        if (!cleanAttrName || cleanAttrName === "__block__" || cleanAttrName === "primary_block") return;

        const cleanValue = extractCleanValue(rawData);
        const table = hotTables.get(binding.tableName);
        if (table) {
            if (!table.cols.includes(cleanAttrName)) {
                table.cols.push(cleanAttrName);
                if (!binding.attrNames.includes(cleanAttrName)) {
                    binding.attrNames.push(cleanAttrName);
                }
            }

            const row = table.rows.get(blockId);
            if (row) {
                row[cleanAttrName] = cleanValue;
                row._updated = Date.now();
                row._dirty = 1;
            }
        }

        // 提交到批量写回协调器 (Debounced Batch Pipeline)
        const { writebackCoordinator } = await import("./writeback-coordinator");
        writebackCoordinator.enqueue(blockId, binding.tagName, cleanAttrName, cleanValue, avId);
    } catch (e) {
        console.error(`[HotTableEngine] handleCellUpdateInSQLite 异常:`, e);
    }
}

/**
 * AV 列改名后，批量迁移历史块上的 custom-* 属性并同步更新 SQLite 热表列名
 */
export async function renameColumnInSQLiteAndBlocks(
    binding: VirtualAVBinding,
    oldName: string,
    newName: string
): Promise<number> {
    const cleanOld = oldName.trim();
    const cleanNew = newName.trim();
    if (!cleanOld || !cleanNew || cleanOld === cleanNew || cleanOld === "__block__") return 0;

    const oldKey = getPhysicalAttrKey(binding.tagName, cleanOld);
    const newKey = getPhysicalAttrKey(binding.tagName, cleanNew);
    let migratedCount = 0;

    if (oldKey !== newKey) {
        try {
            const blocksRes = await post("/api/query/sql", {
                stmt: `SELECT id, ial FROM blocks WHERE ial LIKE '%${oldKey}%' LIMIT 500`
            });
            const rows: any[] = Array.isArray(blocksRes) ? blocksRes : (blocksRes?.data || []);
            const blockAttrs: Array<{ id: string; attrs: Record<string, string> }> = [];

            for (const row of rows) {
                const attrs = parseIALString(row.ial || "");
                if (Object.prototype.hasOwnProperty.call(attrs, oldKey)) {
                    const val = attrs[oldKey] ?? "";
                    const nextAttrs: Record<string, string> = { [oldKey]: "" };
                    if (!Object.prototype.hasOwnProperty.call(attrs, newKey) || !attrs[newKey]) {
                        nextAttrs[newKey] = val;
                    }
                    blockAttrs.push({ id: row.id, attrs: nextAttrs });
                }
            }

            if (blockAttrs.length > 0) {
                await post("/api/attr/batchSetBlockAttrs", { blockAttrs });
                migratedCount = blockAttrs.length;
            }
        } catch (err) {
            console.warn("[HotTableEngine] 批量迁移块属性失败:", err);
        }
    }

    const table = hotTables.get(binding.tableName);
    if (table) {
        const oldIdx = table.cols.indexOf(cleanOld);
        const newIdx = table.cols.indexOf(cleanNew);
        if (oldIdx !== -1 && newIdx === -1) {
            table.cols[oldIdx] = cleanNew;
            for (const row of table.rows.values()) {
                row[cleanNew] = row[cleanOld] ?? "";
                delete row[cleanOld];
            }
        } else if (oldIdx !== -1 && newIdx !== -1) {
            for (const row of table.rows.values()) {
                if (!row[cleanNew]) {
                    row[cleanNew] = row[cleanOld] ?? "";
                }
            }
        }
    }

    const idx = binding.attrNames.indexOf(cleanOld);
    if (idx !== -1) {
        binding.attrNames[idx] = cleanNew;
    } else if (!binding.attrNames.includes(cleanNew)) {
        binding.attrNames.push(cleanNew);
    }

    return migratedCount;
}

/**
 * 同步从内存热表与 binding.attrNames 中移除指定列（在删除请求发出前即可阻止渲染竞态复活）
 */
export async function dropHotTableColumnOnly(binding: VirtualAVBinding, colName: string): Promise<void> {
    const cleanCol = colName.trim();
    if (!cleanCol || cleanCol === "__block__") return;

    binding.attrNames = binding.attrNames.filter(a => a.trim().toLowerCase() !== cleanCol.toLowerCase());

    const table = hotTables.get(binding.tableName);
    if (table) {
        const exactCol = table.cols.find(c => c.toLowerCase() === cleanCol.toLowerCase());
        if (exactCol) {
            table.cols = table.cols.filter(c => c !== exactCol);
            for (const row of table.rows.values()) {
                delete row[exactCol];
            }
        }
    }
}

/**
 * AV 列删除后，批量移除所有历史块上对应的 custom-* 属性并同步清理 SQLite 热表列
 */
export async function deleteColumnInSQLiteAndBlocks(
    binding: VirtualAVBinding,
    colName: string
): Promise<number> {
    const cleanCol = colName.trim();
    if (!cleanCol || cleanCol === "__block__") return 0;

    await dropHotTableColumnOnly(binding, cleanCol);

    const attrKey = getPhysicalAttrKey(binding.tagName, cleanCol);
    let removedCount = 0;

    try {
        const blocksRes = await post("/api/query/sql", {
            stmt: `SELECT id, ial FROM blocks WHERE ial LIKE '%${attrKey}%' LIMIT 99999`
        });
        const rows: any[] = Array.isArray(blocksRes) ? blocksRes : (blocksRes?.data || []);
        const blockAttrs: Array<{ id: string; attrs: Record<string, string> }> = [];

        for (const row of rows) {
            const attrs = parseIALString(row.ial || "");
            if (Object.prototype.hasOwnProperty.call(attrs, attrKey)) {
                blockAttrs.push({ id: row.id, attrs: { [attrKey]: "" } });
            }
        }

        if (blockAttrs.length > 0) {
            await post("/api/attr/batchSetBlockAttrs", { blockAttrs });
            removedCount = blockAttrs.length;
        }

        if (typeof document !== "undefined") {
            document.querySelectorAll(`[${attrKey}]`).forEach(el => el.removeAttribute(attrKey));
        }
    } catch (err) {
        console.warn("[HotTableEngine] 批量清理已删除列块属性失败:", err);
    }

    try {
        // 同步从 SupertagStore 的 Schema 中移除该列，防止下次刷新时自动复活
        const cleanTag = binding.tagName.replace(/^#/, "").trim().toLowerCase();
        const { supertagStore } = await import("../store/supertag-store");
        await supertagStore.init();
        const current = supertagStore.getSchema(cleanTag);
        const filtered = current.filter(f => String(f?.slug || f?.label || "").trim().toLowerCase() !== cleanCol.toLowerCase());
        if (filtered.length !== current.length) {
            supertagStore.setSchema(cleanTag, filtered);
        }
    } catch (err) {
        console.warn("[HotTableEngine] 清理 supertag-db Schema 列失败:", err);
    }

    return removedCount;
}

/**
 * 删除指定的内存投影热表
 */
export async function dropHotTable(tableName: string) {
    hotTables.delete(tableName);
}
