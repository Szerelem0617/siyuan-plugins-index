import { type SupertagFieldSchema } from "../core/supertag-schema";
import { resolveAttrForNativeColumn } from "./view-query-helper";

/**
 * 从 SQLite 热表结果集组装标准的 IAV 视图对象（优先透传真实 AV 的 Schema & View 骨架）
 */
export function buildVirtualIAVFromSQL(
    avId: string,
    tagName: string,
    tableName: string,
    columnsList: string[],
    valuesList: any[][],
    db: any,
    cachedSchema?: SupertagFieldSchema[],
    totalCount?: number,
    page: number = 1,
    pageSize: number = 50,
    nativeAvData?: any,
    keyToAttrOut?: Map<string, string>,
    missingNativeColsOut?: Array<{ attr: string; name: string; type: string }>
): any {
    // 1. 区分主键列与自定义属性列
    const attrCols = columnsList.filter((c: string) => c !== "id" && c !== "title" && !c.startsWith("_"));

    const schemaMap = new Map<string, SupertagFieldSchema>();
    if (cachedSchema && cachedSchema.length > 0) {
        cachedSchema.forEach(f => schemaMap.set(f.slug.toLowerCase(), f));
    }

    // 2. 构建列定义 (Columns)：优先复用真实 AV 的 keyID、类型、宽度、隐藏与选项配置
    const avColumns: any[] = [];
    const nativeColumns: any[] = Array.isArray(nativeAvData?.view?.columns) ? nativeAvData.view.columns : [];
    const nativePrimaryCol = nativeColumns.find(c => c?.type === "block");
    const primaryColId = nativePrimaryCol?.id || "col_primary_block";
    keyToAttrOut?.set(primaryColId, "__block__");

    // 主键列
    avColumns.push(nativePrimaryCol ? {
        ...nativePrimaryCol,
        id: primaryColId
    } : {
        id: primaryColId,
        name: "标题",
        type: "block",
        icon: "",
        width: "320px",
        hidden: false,
        wrapField: true
    });

    interface ColumnBinding {
        colId: string;
        attr: string;
        colType: string;
        options: Array<{ id: string; name: string; color: string }>;
        schemaField?: SupertagFieldSchema;
    }
    const boundColumns: ColumnBinding[] = [];
    const coveredAttrs = new Set<string>();

    // 2.1 先映射真实 AV 中已存在的列
    for (const nativeCol of nativeColumns) {
        if (!nativeCol || nativeCol.type === "block") continue;
        const matchedAttr = resolveAttrForNativeColumn(nativeCol.name || "", attrCols, schemaMap);
        coveredAttrs.add(matchedAttr.toLowerCase());
        keyToAttrOut?.set(nativeCol.id, matchedAttr);

        const schemaField = schemaMap.get(matchedAttr.toLowerCase());
        const options: Array<{ id: string; name: string; color: string }> = [];
        const optMap = new Map<string, { id: string; name: string; color: string }>();

        if (Array.isArray(nativeCol.options)) {
            nativeCol.options.forEach((opt: any) => {
                const item = { id: opt.id || `opt_${matchedAttr}_${opt.name}`, name: opt.name, color: opt.color || "1" };
                options.push(item);
                optMap.set(item.name, item);
            });
        }
        if (schemaField?.options && schemaField.options.length > 0) {
            schemaField.options.forEach(opt => {
                if (!optMap.has(opt.name)) {
                    const item = { id: opt.id, name: opt.name, color: opt.color || "1" };
                    options.push(item);
                    optMap.set(opt.name, item);
                }
            });
        }
        if (attrCols.includes(matchedAttr)) {
            try {
                const optRes = db.exec(`SELECT DISTINCT "${matchedAttr}" FROM "${tableName}" WHERE "${matchedAttr}" IS NOT NULL AND "${matchedAttr}" != '';`);
                if (optRes && optRes.length > 0) {
                    optRes[0].values.forEach((valArr: any[], idx: number) => {
                        const optVal = String(valArr[0]);
                        if (!optMap.has(optVal)) {
                            const item = {
                                id: `opt_${matchedAttr}_${optVal}`,
                                name: optVal,
                                color: String(((options.length + idx) % 8) + 1)
                            };
                            options.push(item);
                            optMap.set(optVal, item);
                        }
                    });
                }
            } catch (_) {}
        }

        const colType = nativeCol.type || schemaField?.type || "text";
        avColumns.push({
            ...nativeCol,
            id: nativeCol.id,
            type: colType,
            options: options.length > 0 ? options : nativeCol.options
        });
        boundColumns.push({ colId: nativeCol.id, attr: matchedAttr, colType, options, schemaField });
    }

    // 2.2 追加 SQLite 中有但真实 AV 尚未建列的自定义属性列
    for (const attr of attrCols) {
        if (coveredAttrs.has(attr.toLowerCase())) continue;
        const colId = `col_${attr}`;
        keyToAttrOut?.set(colId, attr);
        const schemaField = schemaMap.get(attr.toLowerCase());

        const options: Array<{ id: string; name: string; color: string }> = [];
        const optMap = new Map<string, { id: string; name: string; color: string }>();

        if (schemaField?.options && schemaField.options.length > 0) {
            schemaField.options.forEach(opt => {
                const item = { id: opt.id, name: opt.name, color: opt.color || "1" };
                options.push(item);
                optMap.set(opt.name, item);
            });
        }

        const optRes = db.exec(`SELECT DISTINCT "${attr}" FROM "${tableName}" WHERE "${attr}" IS NOT NULL AND "${attr}" != '';`);
        if (optRes && optRes.length > 0) {
            optRes[0].values.forEach((valArr: any[], idx: number) => {
                const optVal = String(valArr[0]);
                if (!optMap.has(optVal)) {
                    const item = {
                        id: `opt_${attr}_${optVal}`,
                        name: optVal,
                        color: String(((options.length + idx) % 8) + 1)
                    };
                    options.push(item);
                    optMap.set(optVal, item);
                }
            });
        }

        const displayName = schemaField?.label || attr;
        const colType = schemaField?.type || "text";

        if (nativeColumns.length > 0 && missingNativeColsOut) {
            missingNativeColsOut.push({ attr, name: displayName, type: colType });
        }

        avColumns.push({
            id: colId,
            name: displayName,
            type: colType,
            icon: "",
            width: "160px",
            hidden: false,
            wrapField: false,
            options
        });
        boundColumns.push({ colId, attr, colType, options, schemaField });
    }

    // 3. 构建数据行 (Rows & Cells)
    const idIdx = columnsList.indexOf("id");
    const titleIdx = columnsList.indexOf("title");

    const avRows = valuesList.map((rowArr: any[]) => {
        const rowId = String(rowArr[idIdx]);
        const rowTitle = String(rowArr[titleIdx] || "未命名项");
        const cells: any[] = [];

        // 主键单元格
        cells.push({
            id: `${rowId}_${primaryColId}`,
            color: "",
            bgColor: "",
            valueType: "block",
            value: {
                id: `${rowId}_${primaryColId}`,
                keyID: primaryColId,
                blockID: rowId,
                type: "block",
                block: {
                    id: rowId,
                    content: rowTitle,
                    icon: ""
                }
            }
        });

        // 各属性单元格
        for (const col of boundColumns) {
            const { colId, attr, colType, options, schemaField } = col;
            const aIdx = columnsList.indexOf(attr);
            const val = aIdx !== -1 && rowArr[aIdx] !== null && rowArr[aIdx] !== undefined ? String(rowArr[aIdx]) : "";

            let cellValue: any = null;
            let valueType = colType;

            if (colType === "checkbox") {
                valueType = "checkbox";
                cellValue = {
                    id: `${rowId}_${colId}`,
                    keyID: colId,
                    blockID: rowId,
                    type: "checkbox",
                    checkbox: {
                        checked: val === "true" || val === "1"
                    }
                };
            } else if (colType === "number") {
                valueType = "number";
                const num = Number(val);
                cellValue = {
                    id: `${rowId}_${colId}`,
                    keyID: colId,
                    blockID: rowId,
                    type: "number",
                    number: {
                        content: isNaN(num) ? 0 : num,
                        isNotEmpty: val.trim() !== ""
                    }
                };
            } else if (colType === "date") {
                valueType = "date";
                const ts = new Date(val).getTime();
                cellValue = {
                    id: `${rowId}_${colId}`,
                    keyID: colId,
                    blockID: rowId,
                    type: "date",
                    date: {
                        content: isNaN(ts) ? Date.now() : ts,
                        isNotEmpty: val.trim() !== "",
                        hasEndDate: false
                    }
                };
            } else if (colType === "select" || colType === "mSelect") {
                valueType = colType;
                const matchedOpt = options.find(o => o.name === val) || schemaField?.options?.find(o => o.name === val);
                const optColor = matchedOpt?.color || "1";
                const selectItems = val ? [{
                    id: matchedOpt?.id || `opt_${attr}_${val}`,
                    content: val,
                    name: val,
                    color: optColor
                }] : [];

                cellValue = {
                    id: `${rowId}_${colId}`,
                    keyID: colId,
                    blockID: rowId,
                    type: colType,
                    mSelect: selectItems
                };
            } else {
                valueType = "text";
                cellValue = {
                    id: `${rowId}_${colId}`,
                    keyID: colId,
                    blockID: rowId,
                    type: "text",
                    text: {
                        content: val
                    }
                };
            }

            cells.push({
                id: `${rowId}_${colId}`,
                color: "",
                bgColor: "",
                valueType,
                value: cellValue
            });
        }

        return {
            id: rowId,
            cells
        };
    });

    // 4. 组装标准 IAV 数据对象：优先复用真实 AV 原生 View 骨架（保留多视图、筛选、排序、分组、列宽）
    const total = typeof totalCount === "number" ? totalCount : avRows.length;
    const pageCount = Math.ceil(total / pageSize);

    if (nativeAvData?.view) {
        return {
            ...nativeAvData,
            view: {
                ...nativeAvData.view,
                pageSize,
                page,
                pageCount,
                columns: avColumns,
                rows: avRows,
                rowCount: total
            }
        };
    }

    const viewId = "view_sql_table";
    const cleanTagName = (tagName || "").replace(/^#/, "").toLowerCase();

    return {
        id: avId,
        name: `supertag-${cleanTagName}`,
        viewID: viewId,
        viewType: "table",
        views: [
            {
                id: viewId,
                name: "表格",
                type: "table",
                icon: "iconTable",
                hideAttrViewName: false,
                pageSize,
                page,
                pageCount,
                showIcon: true,
                wrapField: false,
                filters: [],
                sorts: [],
                groups: []
            }
        ],
        view: {
            id: viewId,
            name: "表格",
            type: "table",
            icon: "iconTable",
            hideAttrViewName: false,
            pageSize,
            page,
            pageCount,
            showIcon: true,
            wrapField: false,
            columns: avColumns,
            rows: avRows,
            rowCount: total,
            filters: [],
            sorts: [],
            groups: []
        }
    };
}

/**
 * 构造空虚拟 IAV 视图对象（优先透传真实 AV 的 Schema & View 骨架）
 */
export function buildEmptyIAV(
    avId: string,
    tagName: string,
    attrNames: string[],
    page = 1,
    pageSize = 50,
    nativeAvData?: any,
    keyToAttrOut?: Map<string, string>
): any {
    if (nativeAvData?.view) {
        const nativeCols: any[] = Array.isArray(nativeAvData.view.columns) ? nativeAvData.view.columns : [];
        for (const col of nativeCols) {
            if (!col?.id) continue;
            if (col.type === "block") {
                keyToAttrOut?.set(col.id, "__block__");
            } else {
                const name = (col.name || "").trim();
                if (name) keyToAttrOut?.set(col.id, name);
            }
        }
        return {
            ...nativeAvData,
            view: {
                ...nativeAvData.view,
                pageSize,
                page,
                pageCount: 0,
                rows: [],
                rowCount: 0
            }
        };
    }

    const viewId = "view_sql_table";
    const primaryColId = "col_primary_block";
    keyToAttrOut?.set(primaryColId, "__block__");
    const avColumns: any[] = [{
        id: primaryColId,
        name: "标题",
        type: "block",
        icon: "",
        width: "320px",
        hidden: false,
        wrapField: true
    }];

    for (const attr of attrNames) {
        const colId = `col_${attr}`;
        keyToAttrOut?.set(colId, attr);
        const colType = (attr === "截止时间" || attr === "创建日期" || attr === "会议日期" || attr === "收录日期" || attr === "完成时间")
            ? "date"
            : (attr === "状态" || attr === "优先级")
                ? "select"
                : "text";

        avColumns.push({
            id: colId,
            name: attr,
            type: colType,
            icon: "",
            width: "160px",
            hidden: false,
            wrapField: false,
            options: []
        });
    }

    const cleanTagName = (tagName || "").replace(/^#/, "").toLowerCase();
    return {
        id: avId,
        name: `supertag-${cleanTagName}`,
        viewID: viewId,
        viewType: "table",
        views: [{
            id: viewId,
            name: "表格",
            type: "table",
            icon: "iconTable",
            hideAttrViewName: false,
            pageSize,
            page,
            pageCount: 0,
            showIcon: true,
            wrapField: false,
            filters: [],
            sorts: [],
            groups: []
        }],
        view: {
            id: viewId,
            name: "表格",
            type: "table",
            icon: "iconTable",
            hideAttrViewName: false,
            pageSize,
            page,
            pageCount: 0,
            showIcon: true,
            wrapField: false,
            columns: avColumns,
            rows: [],
            rowCount: 0,
            filters: [],
            sorts: [],
            groups: []
        }
    };
}
