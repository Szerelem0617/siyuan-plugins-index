import { type SupertagFieldSchema } from "../core/supertag-schema";

/**
 * 将真实 AV 列名映射到 SQLite / 块属性名（单名制：直接按名称匹配）
 */
export function resolveAttrForNativeColumn(
    colName: string,
    attrCols: string[],
    schemaMap: Map<string, SupertagFieldSchema>
): string {
    const clean = (colName || "").trim();
    const lower = clean.toLowerCase();

    const exactAttr = attrCols.find(a => a.toLowerCase() === lower);
    if (exactAttr) return exactAttr;

    for (const [slug, field] of schemaMap.entries()) {
        if ((field.label || "").trim().toLowerCase() === lower || slug === lower) {
            const matched = attrCols.find(a => a.toLowerCase() === slug);
            return matched || slug;
        }
    }

    return clean;
}

/**
 * 根据 nativeAvData.view.columns 预先建立 keyID -> SQLite 列名映射
 */
export function buildKeyToColMap(
    nativeColumns: any[],
    sqlColumns: string[],
    schema: SupertagFieldSchema[]
): Map<string, string> {
    const attrCols = sqlColumns.filter(c => c !== "id" && c !== "title" && !c.startsWith("_"));
    const schemaMap = new Map<string, SupertagFieldSchema>();
    for (const f of schema) {
        schemaMap.set(f.slug.toLowerCase(), f);
    }

    const map = new Map<string, string>();
    for (const col of nativeColumns) {
        if (!col?.id) continue;
        if (col.type === "block") {
            map.set(col.id, "title");
        } else {
            map.set(col.id, resolveAttrForNativeColumn(col.name || "", attrCols, schemaMap));
        }
    }
    return map;
}

function getFilterTargetStrings(val: any): string[] {
    if (!val || typeof val !== "object") return [];
    if (val.text?.content !== undefined) return [String(val.text.content)];
    if (val.block?.content !== undefined) return [String(val.block.content)];
    if (Array.isArray(val.mSelect)) {
        return val.mSelect.map((i: any) => String(i?.name || i?.content || "")).filter(Boolean);
    }
    if (val.number?.content !== undefined) return [String(val.number.content)];
    if (val.checkbox?.checked !== undefined) return [val.checkbox.checked ? "true" : "false"];
    if (val.date?.content !== undefined) return [String(val.date.content)];
    return [];
}

function matchSingleFilter(rowValRaw: any, filter: any): boolean {
    const op = filter?.operator || "";
    if (!op) return true;

    const rawStr = rowValRaw === null || rowValRaw === undefined ? "" : String(rowValRaw).trim();
    const lowerStr = rawStr.toLowerCase();

    if (op === "Is empty") return rawStr === "";
    if (op === "Is not empty") return rawStr !== "";
    if (op === "Is true") return lowerStr === "true" || lowerStr === "1";
    if (op === "Is false") return lowerStr !== "true" && lowerStr !== "1";

    const filterVal = filter?.value;
    const targets = getFilterTargetStrings(filterVal);
    const target = (targets[0] ?? "").trim();
    const lowerTarget = target.toLowerCase();

    // 数字比较
    if (filterVal?.type === "number" || filterVal?.number !== undefined) {
        const rowNum = Number(rawStr);
        const targetNum = Number(filterVal.number?.content);
        if (rawStr === "" || isNaN(rowNum) || isNaN(targetNum)) {
            return op === "!=";
        }
        if (op === "=") return rowNum === targetNum;
        if (op === "!=") return rowNum !== targetNum;
        if (op === ">") return rowNum > targetNum;
        if (op === ">=") return rowNum >= targetNum;
        if (op === "<") return rowNum < targetNum;
        if (op === "<=") return rowNum <= targetNum;
    }

    // 日期比较（思源存毫秒时间戳，SQLite 存 YYYY-MM-DD / 时间字符串或时间戳）
    if (filterVal?.type === "date" || filterVal?.date !== undefined) {
        const rowTs = /^\d+$/.test(rawStr) ? Number(rawStr) : new Date(rawStr).getTime();
        const targetTs = Number(filterVal.date?.content);
        if (!rawStr || isNaN(rowTs) || isNaN(targetTs)) {
            return op === "!=";
        }
        const dayStart = (ts: number) => new Date(ts).setHours(0, 0, 0, 0);
        const rDay = dayStart(rowTs);
        const tDay = dayStart(targetTs);
        if (op === "=") return rDay === tDay;
        if (op === "!=") return rDay !== tDay;
        if (op === ">") return rDay > tDay;
        if (op === ">=") return rDay >= tDay;
        if (op === "<") return rDay < tDay;
        if (op === "<=") return rDay <= tDay;
        if (op === "Is between" && filterVal.date?.content2) {
            const tDay2 = dayStart(Number(filterVal.date.content2));
            return rDay >= Math.min(tDay, tDay2) && rDay <= Math.max(tDay, tDay2);
        }
    }

    // 单选 / 多选比较
    if (targets.length > 0 && (filterVal?.type === "select" || filterVal?.type === "mSelect" || Array.isArray(filterVal?.mSelect))) {
        const rowItems = rawStr ? rawStr.split(",").map(s => s.trim().toLowerCase()).filter(Boolean) : [];
        const targetItems = targets.map(t => t.trim().toLowerCase()).filter(Boolean);
        if (op === "Contains" || op === "Contains any item" || op === "=") {
            return targetItems.some(t => rowItems.includes(t));
        }
        if (op === "Does not contains" || op === "Does not contain any item" || op === "!=") {
            return !targetItems.some(t => rowItems.includes(t));
        }
    }

    // 通用文本比较
    if (op === "=") return lowerStr === lowerTarget;
    if (op === "!=") return lowerStr !== lowerTarget;
    if (op === "Contains") return lowerStr.includes(lowerTarget);
    if (op === "Does not contains") return !lowerStr.includes(lowerTarget);
    if (op === "Starts with") return lowerStr.startsWith(lowerTarget);
    if (op === "Ends with") return lowerStr.endsWith(lowerTarget);

    return true;
}

function evaluateFilterNode(
    row: any[],
    sqlColumns: string[],
    node: any,
    keyToColMap: Map<string, string>
): boolean {
    if (!node) return true;
    if (Array.isArray(node.filters) && node.filters.length > 0) {
        const isOr = node.combination === "or";
        return isOr
            ? node.filters.some((child: any) => evaluateFilterNode(row, sqlColumns, child, keyToColMap))
            : node.filters.every((child: any) => evaluateFilterNode(row, sqlColumns, child, keyToColMap));
    }

    if (!node.column) return true;
    const colName = keyToColMap.get(node.column) || node.column.replace(/^col_/, "");
    const colIdx = sqlColumns.indexOf(colName);
    const cellVal = colIdx !== -1 ? row[colIdx] : "";
    return matchSingleFilter(cellVal, node);
}

/**
 * 按思源原生 view.filters 过滤 SQLite 行
 */
export function applyAvFilters(
    sqlColumns: string[],
    rows: any[][],
    filters: any[] | undefined,
    keyToColMap: Map<string, string>
): any[][] {
    if (!Array.isArray(filters) || filters.length === 0) return rows;
    return rows.filter(row =>
        filters.every(f => evaluateFilterNode(row, sqlColumns, f, keyToColMap))
    );
}

/**
 * 按思源原生 view.sorts 排序 SQLite 行
 */
export function applyAvSorts(
    sqlColumns: string[],
    rows: any[][],
    sorts: any[] | undefined,
    keyToColMap: Map<string, string>
): any[][] {
    if (!Array.isArray(sorts) || sorts.length === 0) return rows;
    const activeSorts = sorts.filter(s => s?.column && (s.order === "ASC" || s.order === "DESC"));
    if (activeSorts.length === 0) return rows;

    return [...rows].sort((a, b) => {
        for (const sort of activeSorts) {
            const colName = keyToColMap.get(sort.column) || sort.column.replace(/^col_/, "");
            const idx = sqlColumns.indexOf(colName);
            if (idx === -1) continue;

            const va = a[idx] ?? "";
            const vb = b[idx] ?? "";
            const sa = String(va).trim();
            const sb = String(vb).trim();

            if (sa === sb) continue;
            const numA = Number(sa);
            const numB = Number(sb);
            let cmp = 0;
            if (sa !== "" && sb !== "" && !isNaN(numA) && !isNaN(numB)) {
                cmp = numA - numB;
            } else {
                cmp = sa.localeCompare(sb, "zh-CN");
            }
            if (cmp !== 0) {
                return sort.order === "DESC" ? -cmp : cmp;
            }
        }
        return 0;
    });
}
