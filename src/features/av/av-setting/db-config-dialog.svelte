<script lang="ts">
    import {
        saveDbConfig,
        syncInheritanceToDb,
    } from "./db-config";
    import type { DbConfig, TagDefaultRule } from "./types";
    import { showMessage, confirm } from "siyuan";
    import { i18n } from "../../../shared/utils";
    import { openIndexDropdown } from "../../../ui/components/index-dropdown";
    import { post } from "../../../shared/api-client/request";
    import { replaceSupertagCommandSchema } from "../../unified-attributes/core/supertag-schema";
    import { supertagAVProjector } from "../../unified-attributes/projection/supertag-av-projector";
    import {
        supertagStore,
        type AggregateFieldType,
        type AggregateOp,
        type SupertagWidgetSpec
    } from "../../unified-attributes/store/supertag-store";

    export let avId: string;
    export let blockId: string;
    export let currentConfig: DbConfig;
    export let columns: any[];
    export let dialog: any;
    export let dbName = "";
    export let tagName = "";
    export let schemaFields: any[] = [];
    export let hasLinkedList = false;

    const resolvedTag = (tagName || dbName.replace(/^supertag-/i, "") || "").replace(/^#+/, "").trim().toLowerCase();

    const SYSTEM_EXCLUDED_COLS = new Set(["level", "father", "parent_id", "path", "created", "updated", "id", "主键", "文档", "block", "supertag"]);
    const FIELD_TYPES = [
        { value: "text", label: "文本 (text)" },
        { value: "select", label: "单选 (select)" },
        { value: "mSelect", label: "多选 (mSelect)" },
        { value: "number", label: "数字 (number)" },
        { value: "date", label: "日期 (date)" },
        { value: "checkbox", label: "复选框 (checkbox)" }
    ];

    interface EditableAttrRow {
        id: string;           // 真实 AV colId；新增或仅在 Schema 中存在时为空
        origName: string;     // 初始列名（用于改名/删列追踪）
        origType: string;     // 初始类型
        name: string;
        type: string;
        defaultValue: string;
        options: Array<{ id?: string; name: string; color?: string }>;
        isNew: boolean;
    }

    interface EditableSubtagAssignment {
        field: string;
        value: string;
    }

    interface EditableSubtagRule {
        tagName: string;
        assignments: EditableSubtagAssignment[];
        viewId?: string;
    }

    function initAttrRows(): EditableAttrRow[] {
        const savedRules = Array.isArray(currentConfig.tagDefaults) ? currentConfig.tagDefaults : [];
        const baseDefaults = savedRules.find(r => !r.tagPattern)?.defaults || {};

        const rows: EditableAttrRow[] = [];
        const seenLower = new Set<string>();

        // 1. 捕获真实数据库 AV 中已有的列
        for (const col of columns) {
            if (col.isSystem || col.isPrimary) continue;
            const nameLower = String(col.name || "").trim().toLowerCase();
            if (!nameLower || SYSTEM_EXCLUDED_COLS.has(nameLower)) continue;
            seenLower.add(nameLower);

            const schemaMatch = schemaFields.find(
                sf => String(sf.name || sf.label || sf.slug || "").trim().toLowerCase() === nameLower
            );
            const mergedOptions = Array.isArray(col.options) && col.options.length > 0
                ? col.options
                : (Array.isArray(schemaMatch?.options) ? schemaMatch.options : []);

            const defaultKey = Object.keys(baseDefaults).find(k => k.trim().toLowerCase() === nameLower);
            rows.push({
                id: col.id,
                origName: col.name,
                origType: col.type || "text",
                name: col.name,
                type: col.type || "text",
                defaultValue: defaultKey ? String(baseDefaults[defaultKey] ?? "") : "",
                options: mergedOptions,
                isNew: false
            });
        }

        // 2. 合并 Schema 中有但真实 AV 尚未建列的字段
        for (const sf of schemaFields) {
            const sfName = String(sf.name || sf.label || sf.slug || "").trim();
            const nameLower = sfName.toLowerCase();
            if (!sfName || SYSTEM_EXCLUDED_COLS.has(nameLower) || seenLower.has(nameLower)) continue;
            seenLower.add(nameLower);

            const defaultKey = Object.keys(baseDefaults).find(k => k.trim().toLowerCase() === nameLower);
            rows.push({
                id: "",
                origName: sfName,
                origType: sf.type || "text",
                name: sfName,
                type: sf.type || "text",
                defaultValue: defaultKey ? String(baseDefaults[defaultKey] ?? "") : "",
                options: Array.isArray(sf.options) ? sf.options : [],
                isNew: true
            });
        }

        return rows;
    }

    function initSubtagRules(): EditableSubtagRule[] {
        const savedRules = Array.isArray(currentConfig.tagDefaults) ? currentConfig.tagDefaults : [];
        return savedRules
            .filter(r => Boolean(r.tagPattern))
            .map(r => {
                const cleanSub = r.tagPattern.replace(/^#+/, "").trim();
                const shortSub = resolvedTag && cleanSub.toLowerCase().startsWith(`${resolvedTag}.`)
                    ? cleanSub.slice(resolvedTag.length + 1)
                    : cleanSub;
                return {
                    tagName: shortSub,
                    assignments: Object.entries(r.defaults || {}).map(([field, value]) => ({
                        field,
                        value: String(value ?? "")
                    })),
                    viewId: r.viewId
                };
            });
    }

    let attrRows: EditableAttrRow[] = initAttrRows();

    const initialWidget = resolvedTag ? supertagStore.getWidget(resolvedTag) : null;
    let badgeFieldName = (initialWidget && initialWidget.type !== "progress_checklist") ? initialWidget.attr : "";
    let aggregateActive = initialWidget?.type === "progress_checklist";
    let aggregateAttr = aggregateActive
        ? (initialWidget?.attr || "")
        : (initialWidget?.aggregateDraft?.attr || "");
    let aggregateType: AggregateFieldType = aggregateActive
        ? (initialWidget?.fieldType || "checkbox")
        : (initialWidget?.aggregateDraft?.fieldType || "checkbox");
    let aggregateOp: AggregateOp = aggregateActive
        ? (initialWidget?.op || "progress")
        : (initialWidget?.aggregateDraft?.op || "progress");

    const AGG_OPS_BY_TYPE: Record<AggregateFieldType, Array<{ value: AggregateOp; label: string }>> = {
        checkbox: [{ value: "progress", label: "进度条" }],
        number: [
            { value: "sum", label: "求和 (Σ)" },
            { value: "avg", label: "均值 (avg)" },
            { value: "count", label: "计数" }
        ],
        select: [
            { value: "count", label: "计数" },
            { value: "avg", label: "均分 (1~5星)" }
        ],
        date: [{ value: "due", label: "最近截止 / 逾期数" }],
        text: [{ value: "count", label: "计数" }]
    };

    $: currentAggOps = AGG_OPS_BY_TYPE[aggregateType] || AGG_OPS_BY_TYPE.text;
    $: if (!currentAggOps.some(o => o.value === aggregateOp)) {
        aggregateOp = currentAggOps[0].value;
    }

    function isFieldBadgeActive(name: string): boolean {
        const clean = name.trim().toLowerCase();
        return Boolean(clean && !aggregateActive && badgeFieldName.trim().toLowerCase() === clean);
    }

    function toggleFieldBadge(name: string) {
        const clean = name.trim();
        if (!clean) return;
        if (isFieldBadgeActive(clean)) {
            badgeFieldName = "";
        } else {
            badgeFieldName = clean;
            aggregateActive = false;
        }
    }

    function toggleAggregateDisplay() {
        if (!aggregateAttr.trim()) return;
        aggregateActive = !aggregateActive;
        if (aggregateActive) {
            badgeFieldName = "";
        }
    }
    let deletedRealCols: EditableAttrRow[] = [];
    let subtagRules: EditableSubtagRule[] = initSubtagRules();
    let saving = false;
    let creatingViews = new Set<string>();

    // 大纲继承规则
    let inheritanceRules = currentConfig.inheritanceRules || [];
    let inheritanceList = columns
        .filter(c => !c.isSystem && !c.isPrimary && !SYSTEM_EXCLUDED_COLS.has(c.name.toLowerCase()))
        .map(col => {
            const existing = inheritanceRules.find(r => r.colId === col.id);
            return { col, mode: existing?.mode || "none" };
        });

    function addAttrRow() {
        attrRows = [
            ...attrRows,
            {
                id: "",
                origName: "",
                origType: "text",
                name: "",
                type: "text",
                defaultValue: "",
                options: [],
                isNew: true
            }
        ];
    }

    function removeAttrRow(index: number) {
        const target = attrRows[index];
        if (!target) return;

        const doRemove = () => {
            if (!target.isNew && target.id) {
                deletedRealCols = [...deletedRealCols, target];
            }
            attrRows = attrRows.filter((_, i) => i !== index);
        };

        if (!target.isNew && target.id) {
            confirm(
                "确认删除属性列",
                `删除属性「${target.origName || target.name}」将在保存后同步移除数据库列及所有关联笔记块的属性，确定继续吗？`,
                doRemove
            );
        } else {
            doRemove();
        }
    }

    function addSubtagRule() {
        const firstField = attrRows.find(r => r.name.trim())?.name.trim() || "";
        subtagRules = [
            ...subtagRules,
            {
                tagName: "",
                assignments: firstField ? [{ field: firstField, value: "" }] : []
            }
        ];
    }

    function removeSubtagRule(index: number) {
        subtagRules = subtagRules.filter((_, i) => i !== index);
    }

    function addSubtagAssignment(ruleIndex: number) {
        const firstField = attrRows.find(r => r.name.trim())?.name.trim() || "";
        subtagRules[ruleIndex].assignments = [
            ...subtagRules[ruleIndex].assignments,
            { field: firstField, value: "" }
        ];
        subtagRules = subtagRules;
    }

    function removeSubtagAssignment(ruleIndex: number, assignIndex: number) {
        subtagRules[ruleIndex].assignments = subtagRules[ruleIndex].assignments.filter((_, i) => i !== assignIndex);
        subtagRules = subtagRules;
    }

    function getAttrOptions(fieldName: string) {
        const lower = fieldName.trim().toLowerCase();
        const found = attrRows.find(r => r.name.trim().toLowerCase() === lower);
        return found?.options || [];
    }

    function buildTagDefaultsPayload(): TagDefaultRule[] {
        const rules: TagDefaultRule[] = [];

        // 1. 原标签默认值
        const baseDefaults: Record<string, string> = {};
        for (const r of attrRows) {
            const name = r.name.trim();
            if (name && r.defaultValue !== "") {
                baseDefaults[name] = r.defaultValue;
            }
        }
        if (Object.keys(baseDefaults).length > 0) {
            rules.push({ tagPattern: "", defaults: baseDefaults });
        }

        // 2. Subtag 赋值规则
        for (const sub of subtagRules) {
            const subName = sub.tagName.trim().replace(/^#+/, "");
            if (!subName) continue;
            const defaults: Record<string, string> = {};
            for (const a of sub.assignments) {
                const k = a.field.trim();
                if (k) defaults[k] = a.value;
            }
            if (Object.keys(defaults).length > 0 || sub.viewId) {
                rules.push({
                    tagPattern: subName,
                    defaults,
                    ...(sub.viewId ? { viewId: sub.viewId } : {})
                });
            }
        }

        return rules;
    }

    async function syncSchemaAndAvColumns() {
        const validRows = attrRows.filter(r => r.name.trim() !== "");
        const txOps: any[] = [];
        const undoOps: any[] = [];
        const renamedPairs: Array<{ keyId: string; oldName: string; newName: string }> = [];
        const deletedPairs: Array<{ keyId: string; colName: string }> = [];

        // 1. 处理删除已有真实 AV 列
        for (const del of deletedRealCols) {
            if (!del.id) continue;
            await supertagAVProjector.prepareAVColDelete(avId, del.id, del.origName);
            txOps.push({
                action: "removeAttrViewCol",
                id: del.id,
                avID: avId,
                blockID: blockId,
                removeDest: false
            });
            undoOps.push({
                action: "addAttrViewCol",
                id: del.id,
                name: del.origName,
                avID: avId,
                blockID: blockId,
                type: del.origType
            });
            deletedPairs.push({ keyId: del.id, colName: del.origName });
        }

        // 2. 处理已有真实 AV 列改名 / 改类型
        for (const row of validRows) {
            if (row.isNew || !row.id) continue;
            const newName = row.name.trim();
            const newType = row.type || "text";
            if (newName !== row.origName || newType !== row.origType) {
                txOps.push({
                    action: "updateAttrViewCol",
                    id: row.id,
                    avID: avId,
                    name: newName,
                    type: newType
                });
                undoOps.push({
                    action: "updateAttrViewCol",
                    id: row.id,
                    avID: avId,
                    name: row.origName,
                    type: row.origType
                });
                if (newName !== row.origName) {
                    renamedPairs.push({ keyId: row.id, oldName: row.origName, newName });
                }
            }
        }

        if (txOps.length > 0) {
            await post("/api/transactions", {
                reqId: Date.now(),
                app: "plugin-index",
                transactions: [{ doOperations: txOps, undoOperations: undoOps }]
            });

            for (const del of deletedPairs) {
                await supertagAVProjector.handleAVColDelete(avId, del.keyId, del.colName);
            }
            for (const ren of renamedPairs) {
                await supertagAVProjector.handleAVColRename(avId, ren.keyId, ren.newName, ren.oldName);
            }
        }

        // 3. 处理新增属性列（直接写入真实数据库 AV）
        const newRows = validRows.filter(r => r.isNew || !r.id);
        if (newRows.length > 0) {
            let lastKeyId = "";
            const existingRealCols = validRows.filter(r => !r.isNew && r.id);
            if (existingRealCols.length > 0) {
                lastKeyId = existingRealCols[existingRealCols.length - 1].id;
            } else {
                const nonSys = columns.filter(c => !c.isSystem);
                if (nonSys.length > 0) lastKeyId = nonSys[nonSys.length - 1].id;
            }

            for (const row of newRows) {
                const newKeyId = (window as any).Lute?.NewNodeID?.() || `key_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
                await post("/api/av/addAttributeViewKey", {
                    avID: avId,
                    keyID: newKeyId,
                    keyName: row.name.trim(),
                    keyType: row.type || "text",
                    keyIcon: "",
                    previousKeyID: lastKeyId
                });
                row.id = newKeyId;
                row.origName = row.name.trim();
                row.origType = row.type || "text";
                row.isNew = false;
                lastKeyId = newKeyId;
            }
        }

        // 4. 同步写入 supertag-db Schema
        if (resolvedTag) {
            await replaceSupertagCommandSchema(
                resolvedTag,
                validRows.map(r => ({ name: r.name.trim(), type: r.type || "text", options: r.options }))
            );
        }

        deletedRealCols = [];
        supertagAVProjector.notifyFrontendToRerender(avId);
    }

    async function handleCreateSubtagView(sub: EditableSubtagRule) {
        const subName = sub.tagName.trim().replace(/^#+/, "");
        if (!subName) {
            showMessage("请先输入 Subtag 名称", 2500, "info");
            return;
        }
        const firstAssign = sub.assignments.find(a => a.field.trim() && a.value.trim());
        if (!firstAssign) {
            showMessage("请至少为该 Subtag 配置一个属性及赋值", 2500, "info");
            return;
        }
        if (creatingViews.has(subName)) return;
        creatingViews.add(subName);
        creatingViews = creatingViews;

        try {
            let viewExists = false;
            let avColumns: any[] = [];
            try {
                const renderRes = await post("/api/av/renderAttributeView", { id: avId });
                const viewsList: any[] = renderRes?.views || renderRes?.view?.views || [];
                avColumns = renderRes?.view?.columns || [];
                if (sub.viewId && viewsList.some((v: any) => v.id === sub.viewId)) {
                    viewExists = true;
                }
            } catch {}

            if (viewExists && sub.viewId) {
                await post("/api/transactions", {
                    reqId: Date.now(),
                    app: "plugin-index",
                    transactions: [{
                        doOperations: [{ action: "setAttrViewBlockView", avID: avId, id: sub.viewId, blockID: blockId }]
                    }]
                });
                showMessage(`✓ 已切换至现有视图: ${subName}`);
                return;
            }

            const newViewId = (window as any).Lute?.NewNodeID?.() || `${Date.now().toString().slice(0, 14)}-${Math.random().toString(36).slice(2, 9)}`;
            const targetField = firstAssign.field.trim();
            const targetVal = firstAssign.value.trim();
            const matchedCol = avColumns.find((c: any) => c.name === targetField) || columns.find((c: any) => c.name === targetField);

            showMessage("⏳ 正在创建过滤视图...", 2000);
            await post("/api/transactions", {
                reqId: Date.now(),
                app: "plugin-index",
                transactions: [{
                    doOperations: [
                        { action: "addAttrViewView", avID: avId, id: newViewId, blockID: blockId, layout: "table" },
                        { action: "setAttrViewViewName", avID: avId, id: newViewId, blockID: blockId, data: subName },
                        { action: "setAttrViewBlockView", avID: avId, id: newViewId, blockID: blockId }
                    ]
                }]
            });

            if (matchedCol?.id) {
                await new Promise(resolve => setTimeout(resolve, 100));
                const colType = matchedCol.type || "text";
                const filterVal: any = colType === "select" || colType === "mSelect"
                    ? { type: colType, mSelect: [{ content: targetVal, color: "1" }] }
                    : { type: "text", text: { content: targetVal } };
                await post("/api/transactions", {
                    reqId: Date.now(),
                    app: "plugin-index",
                    transactions: [{
                        doOperations: [{
                            action: "setAttrViewFilters",
                            avID: avId,
                            blockID: blockId,
                            data: [{ column: matchedCol.id, operator: "==", value: filterVal }]
                        }]
                    }]
                });
            }

            const res = { success: true, viewId: newViewId };
            if (res.success && res.viewId) {
                sub.viewId = res.viewId;
                subtagRules = subtagRules;
                await saveDbConfig({
                    avId,
                    tagName: resolvedTag,
                    tagDefaults: buildTagDefaultsPayload(),
                    inheritanceRules: hasLinkedList
                        ? (inheritanceList.filter(i => i.mode !== "none").map(i => ({ colId: i.col.id, mode: i.mode })) as any)
                        : undefined
                });
                showMessage(`✓ 已创建过滤视图: ${subName}`);
            } else {
                showMessage(`创建视图失败: ${res?.message || "未知错误"}`, 3000, "error");
            }
        } catch (err: any) {
            console.error("[DbConfig] 创建 Subtag 视图失败:", err);
            showMessage(`创建视图失败: ${err?.message || err}`, 4000, "error");
        } finally {
            creatingViews.delete(subName);
            creatingViews = creatingViews;
        }
    }

    const save = async () => {
        if (saving) return;
        saving = true;
        try {
            await syncSchemaAndAvColumns();

            const finalInheritanceRules = hasLinkedList
                ? inheritanceList
                    .filter(i => i.mode !== "none")
                    .map(i => ({ colId: i.col.id, mode: i.mode }))
                : undefined;

            await saveDbConfig({
                avId,
                tagName: resolvedTag,
                tagDefaults: buildTagDefaultsPayload(),
                inheritanceRules: finalInheritanceRules as any
            });

            if (resolvedTag) {
                const cleanAggAttr = aggregateAttr.trim();
                const cleanBadge = badgeFieldName.trim();
                const draft = cleanAggAttr
                    ? { attr: cleanAggAttr, fieldType: aggregateType, op: aggregateOp }
                    : undefined;

                let nextSpec: SupertagWidgetSpec | null = null;
                if (aggregateActive && cleanAggAttr) {
                    nextSpec = {
                        type: "progress_checklist",
                        attr: cleanAggAttr,
                        fieldType: aggregateType,
                        op: aggregateOp,
                        ...(draft ? { aggregateDraft: draft } : {})
                    };
                } else if (cleanBadge) {
                    const matchedRow = attrRows.find(r => r.name.trim().toLowerCase() === cleanBadge.toLowerCase());
                    nextSpec = {
                        type: matchedRow?.type === "checkbox" ? "checkbox" : "attr_pill",
                        attr: matchedRow ? matchedRow.name.trim() : cleanBadge,
                        ...(draft ? { aggregateDraft: draft } : {})
                    };
                } else if (draft) {
                    nextSpec = {
                        type: "attr_pill",
                        attr: "",
                        aggregateDraft: draft
                    };
                }
                supertagStore.setWidget(resolvedTag, nextSpec);
                if (typeof window !== "undefined") {
                    window.dispatchEvent(new CustomEvent("index-widget-refresh", { detail: { tagName: resolvedTag } }));
                }
            }

            if (hasLinkedList && finalInheritanceRules && finalInheritanceRules.length > 0) {
                const updatedCount = await syncInheritanceToDb(avId, { inheritanceRules: finalInheritanceRules as any }, blockId);
                if (updatedCount > 0) {
                    showMessage(`${i18n.dbConfig.saveSyncSuccess} ${updatedCount} ${i18n.dbConfig.saveSyncSuccessCells}`);
                }
            }
            showMessage("✓ 数据库与标签配置已保存并同步");
            dialog.destroy();
        } catch (e: any) {
            console.error("[DbConfig] 保存失败:", e);
            showMessage(`保存失败: ${e?.message || e}`, 4000, "error");
        } finally {
            saving = false;
        }
    };

    const modeOptions = [
        { value: "none", label: i18n.dbConfig.modeNone || "不继承" },
        { value: "weak", label: i18n.dbConfig.modeWeak || "弱继承 (仅补空)" },
        { value: "strong", label: i18n.dbConfig.modeStrong || "强继承 (覆盖)" },
    ];

    function getModeLabel(mode: string) {
        if (mode === "weak") return i18n.dbConfig.modeWeak || "弱继承";
        if (mode === "strong") return i18n.dbConfig.modeStrong || "强继承";
        return i18n.dbConfig.modeNone || "不继承";
    }

    function updateInheritanceMode(item: any, val: any) {
        item.mode = val as "strong" | "none" | "weak";
        inheritanceList = [...inheritanceList];
    }
</script>

<div
    class="fn__flex-column"
    style="height: 100%; padding: 16px; box-sizing: border-box; background: var(--indexos-bg-base); color: var(--indexos-text-main);"
>
    <!-- 顶部标题 -->
    <div style="font-size: 14px; font-weight: 600; color: var(--indexos-text-main); margin-bottom: 12px; display: flex; align-items: center; justify-content: space-between; flex-shrink: 0;">
        <span>⚙️ 数据库与标签配置</span>
        {#if resolvedTag || dbName}
            <span style="font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 4px; background: var(--indexos-accent-badge-bg); color: var(--indexos-accent-badge-text); font-family: ui-monospace, monospace;">
                #{resolvedTag || dbName}
            </span>
        {/if}
    </div>

    <div style="flex: 1; overflow-y: auto; overflow-x: hidden; display: flex; flex-direction: column; gap: 14px; padding-right: 2px;">
        <!-- 1. 标签属性区（与数据库 AV 列 & Schema 完全同步） -->
        <div class="cfg-card">
            <div class="cfg-card-header">
                <div>
                    <div class="cfg-title">🏷️ 标签属性（同步至数据库列）</div>
                    <div class="cfg-subtitle">直接管理字段名、类型与打上原标签时的默认值；保存时同步增删改数据库列。</div>
                </div>
                <button class="b3-button b3-button--outline cfg-add-btn" on:click={addAttrRow}>
                    + 添加属性
                </button>
            </div>

            {#if attrRows.length === 0}
                <div class="cfg-empty">当前数据库暂无自定义属性列，点击右上角「+ 添加属性」开始定义。</div>
            {:else}
                <div class="attr-table-head">
                    <span style="flex: 1.4;">属性名</span>
                    <span style="width: 120px;">类型</span>
                    <span style="flex: 1.4;">原标签默认值</span>
                    {#if resolvedTag}
                        <span style="width: 58px; text-align: center;">展示</span>
                    {/if}
                    <span style="width: 28px;"></span>
                </div>
                <div style="display: flex; flex-direction: column; gap: 6px;">
                    {#each attrRows as row, idx (row.id || `new_${idx}`)}
                        {@const badgeOn = resolvedTag ? isFieldBadgeActive(row.name) : false}
                        <div
                            class="attr-row"
                            style={badgeOn ? "border: 1px solid var(--indexos-detached-gold, #D9A74A); background: var(--indexos-detached-gold-bg, rgba(217, 167, 74, 0.09)); border-radius: 5px; padding: 3px 4px; margin: -3px -4px;" : ""}
                        >
                            <input
                                class="b3-text-field attr-name-input"
                                style="flex: 1.4;"
                                placeholder="英文属性名，如 priority"
                                bind:value={row.name}
                            />
                            <select class="b3-select" style="width: 120px; font-size: 12px;" bind:value={row.type}>
                                {#each FIELD_TYPES as ft}
                                    <option value={ft.value}>{ft.label}</option>
                                {/each}
                            </select>
                            <div style="flex: 1.4; min-width: 0; display: flex;">
                                {#if (row.type === "select" || row.type === "mSelect") && row.options.length > 0}
                                    <select class="b3-select" style="width: 100%; font-size: 12px;" bind:value={row.defaultValue}>
                                        <option value="">（无默认值）</option>
                                        {#each row.options as opt}
                                            <option value={opt.name}>{opt.name}</option>
                                        {/each}
                                        {#if row.defaultValue && !row.options.some(o => o.name === row.defaultValue)}
                                            <option value={row.defaultValue}>{row.defaultValue}</option>
                                        {/if}
                                    </select>
                                {:else if row.type === "checkbox"}
                                    <select class="b3-select" style="width: 100%; font-size: 12px;" bind:value={row.defaultValue}>
                                        <option value="">（无默认值）</option>
                                        <option value="true">true</option>
                                        <option value="false">false</option>
                                    </select>
                                {:else}
                                    <input
                                        class="b3-text-field"
                                        style="width: 100%; font-size: 12px; padding: 3px 6px;"
                                        placeholder="默认值（支持 {'{{date}}'}）"
                                        bind:value={row.defaultValue}
                                    />
                                {/if}
                            </div>
                            {#if resolvedTag}
                                <button
                                    type="button"
                                    title={badgeOn ? "当前正在 #标签 胶囊内展示（点击取消）" : "将该字段外露展示在 #标签 胶囊内"}
                                    style="width: 58px; flex-shrink: 0; height: 26px; font-size: 11px; border-radius: 4px; cursor: pointer; border: 1px solid {badgeOn ? 'var(--indexos-detached-gold, #D9A74A)' : 'var(--indexos-border-light)'}; background: {badgeOn ? 'var(--indexos-detached-gold-bg, rgba(217, 167, 74, 0.14))' : 'var(--indexos-bg-container)'}; color: {badgeOn ? 'var(--indexos-detached-gold, #B47B1E)' : 'var(--indexos-text-muted)'}; font-weight: {badgeOn ? '700' : '500'};"
                                    disabled={!row.name.trim()}
                                    on:click={() => toggleFieldBadge(row.name)}
                                >
                                    {badgeOn ? "✓ 展示" : "展示"}
                                </button>
                            {/if}
                            <button
                                class="b3-button b3-button--text cfg-del-btn"
                                title="删除此属性列"
                                on:click={() => removeAttrRow(idx)}
                            >
                                ✕
                            </button>
                        </div>
                    {/each}
                </div>
            {/if}

            {#if resolvedTag}
                {@const aggOn = aggregateActive && Boolean(aggregateAttr.trim())}
                <div style="margin-top: 10px; padding-top: 8px; border-top: 1px dashed var(--indexos-border-divider, var(--b3-border-color));">
                    <div style="font-size: 11px; font-weight: 600; color: var(--indexos-text-muted); margin-bottom: 5px;">
                        📊 聚合展示（关联子条目汇总，配置独立保留）
                    </div>
                    <div
                        class="attr-row"
                        style={aggOn ? "border: 1px solid var(--indexos-detached-gold, #D9A74A); background: var(--indexos-detached-gold-bg, rgba(217, 167, 74, 0.09)); border-radius: 5px; padding: 3px 4px; margin: -3px -4px;" : ""}
                    >
                        <input
                            class="b3-text-field attr-name-input"
                            style="flex: 1.4;"
                            placeholder="聚合字段，如 task.status"
                            bind:value={aggregateAttr}
                        />
                        <select class="b3-select" style="width: 120px; font-size: 12px;" bind:value={aggregateType}>
                            {#each FIELD_TYPES.filter(ft => ft.value !== "mSelect") as ft}
                                <option value={ft.value}>{ft.label}</option>
                            {/each}
                        </select>
                        <select
                            class="b3-select"
                            style="flex: 1.4; min-width: 0; font-size: 12px;"
                            disabled={currentAggOps.length <= 1}
                            bind:value={aggregateOp}
                        >
                            {#each currentAggOps as opOpt}
                                <option value={opOpt.value}>{opOpt.label}</option>
                            {/each}
                        </select>
                        <button
                            type="button"
                            title={aggOn ? "正在 #标签 胶囊内展示聚合结果（点击取消）" : "在 #标签 胶囊内展示此聚合结果"}
                            style="width: 58px; flex-shrink: 0; height: 26px; font-size: 11px; border-radius: 4px; cursor: pointer; border: 1px solid {aggOn ? 'var(--indexos-detached-gold, #D9A74A)' : 'var(--indexos-border-light)'}; background: {aggOn ? 'var(--indexos-detached-gold-bg, rgba(217, 167, 74, 0.14))' : 'var(--indexos-bg-container)'}; color: {aggOn ? 'var(--indexos-detached-gold, #B47B1E)' : 'var(--indexos-text-muted)'}; font-weight: {aggOn ? '700' : '500'};"
                            disabled={!aggregateAttr.trim()}
                            on:click={toggleAggregateDisplay}
                        >
                            {aggOn ? "✓ 展示" : "展示"}
                        </button>
                        <span style="width: 28px; flex-shrink: 0;"></span>
                    </div>
                </div>
            {/if}
        </div>

        <!-- 2. Subtag 配置区（从已有属性中选择一个或多个赋值） -->
        <div class="cfg-card">
            <div class="cfg-card-header">
                <div>
                    <div class="cfg-title">↳ Subtag（子标签与多属性联动）</div>
                    <div class="cfg-subtitle">添加子标签（如 bug → #{resolvedTag || "tag"}.bug），从上方已有属性中勾选一个或多个字段并赋值。</div>
                </div>
                <button class="b3-button b3-button--outline cfg-add-btn" on:click={addSubtagRule}>
                    + 添加 Subtag
                </button>
            </div>

            {#if subtagRules.length === 0}
                <div class="cfg-empty">暂无子标签规则，点击右上角「+ 添加 Subtag」创建。</div>
            {:else}
                <div style="display: flex; flex-direction: column; gap: 10px;">
                    {#each subtagRules as sub, sIdx}
                        <div class="subtag-box">
                            <div class="fn__flex" style="align-items: center; justify-content: space-between; gap: 8px;">
                                <div class="fn__flex" style="align-items: center; gap: 4px; flex: 1; min-width: 0;">
                                    <span style="font-family: ui-monospace, monospace; font-size: 12px; color: var(--indexos-text-accent); font-weight: 600;">
                                        #{resolvedTag || "tag"}.
                                    </span>
                                    <input
                                        class="b3-text-field"
                                        style="flex: 1; min-width: 80px; font-size: 12px; padding: 3px 6px; font-weight: 600;"
                                        placeholder="子标签名，如 bug"
                                        bind:value={sub.tagName}
                                    />
                                </div>
                                <div class="fn__flex" style="align-items: center; gap: 4px; flex-shrink: 0;">
                                    <button
                                        class="b3-button b3-button--outline"
                                        style="font-size: 11px; padding: 2px 7px;"
                                        title="为该 Subtag 增加一条属性赋值（可添加多个或重复选择属性）"
                                        on:click={() => addSubtagAssignment(sIdx)}
                                    >
                                        + 添加属性
                                    </button>
                                    <button
                                        class="b3-button b3-button--outline"
                                        style="font-size: 11px; padding: 2px 7px;"
                                        title="根据首个属性条件创建或切换到数据库过滤视图"
                                        disabled={creatingViews.has(sub.tagName.trim())}
                                        on:click={() => handleCreateSubtagView(sub)}
                                    >
                                        {sub.viewId ? "🔍 视图" : "+ 视图"}
                                    </button>
                                    <button
                                        class="b3-button b3-button--text cfg-del-btn"
                                        title="删除此 Subtag"
                                        on:click={() => removeSubtagRule(sIdx)}
                                    >
                                        ✕
                                    </button>
                                </div>
                            </div>

                            {#if sub.assignments.length === 0}
                                <div style="font-size: 11px; color: var(--indexos-text-muted);">暂无属性赋值，点击「+ 添加属性」选择字段。</div>
                            {:else}
                                <div style="display: flex; flex-direction: column; gap: 5px;">
                                    {#each sub.assignments as assign, aIdx}
                                        {@const opts = getAttrOptions(assign.field)}
                                        <div class="fn__flex" style="align-items: center; gap: 6px;">
                                            <select class="b3-select" style="width: 150px; font-size: 12px;" bind:value={assign.field}>
                                                {#each attrRows.filter(r => r.name.trim()) as attr}
                                                    <option value={attr.name.trim()}>{attr.name.trim()}</option>
                                                {/each}
                                                {#if assign.field && !attrRows.some(r => r.name.trim().toLowerCase() === assign.field.trim().toLowerCase())}
                                                    <option value={assign.field}>{assign.field}</option>
                                                {/if}
                                            </select>
                                            <span style="color: var(--indexos-text-muted);">=</span>
                                            {#if opts.length > 0}
                                                <select class="b3-select" style="flex: 1; font-size: 12px;" bind:value={assign.value}>
                                                    <option value="">-- 选择属性值 --</option>
                                                    {#each opts as opt}
                                                        <option value={opt.name}>{opt.name}</option>
                                                    {/each}
                                                    {#if assign.value && !opts.some(o => o.name === assign.value)}
                                                        <option value={assign.value}>{assign.value}</option>
                                                    {/if}
                                                </select>
                                            {:else}
                                                <input
                                                    class="b3-text-field"
                                                    style="flex: 1; font-size: 12px; padding: 3px 6px;"
                                                    placeholder="要赋予的值（支持 {'{{date}}'}）"
                                                    bind:value={assign.value}
                                                />
                                            {/if}
                                            <button
                                                class="b3-button b3-button--text cfg-del-btn"
                                                on:click={() => removeSubtagAssignment(sIdx, aIdx)}
                                            >
                                                ✕
                                            </button>
                                        </div>
                                    {/each}
                                </div>
                            {/if}
                        </div>
                    {/each}
                </div>
            {/if}

            {#if resolvedTag}
                {@const aggOn = aggregateActive && Boolean(aggregateAttr.trim())}
                <div style="margin-top: 10px; padding-top: 8px; border-top: 1px dashed var(--indexos-border-divider, var(--b3-border-color));">
                    <div style="font-size: 11px; font-weight: 600; color: var(--indexos-text-muted); margin-bottom: 5px;">
                        📊 聚合展示（关联子条目汇总，配置独立保留）
                    </div>
                    <div
                        class="attr-row"
                        style={aggOn ? "border: 1px solid var(--indexos-detached-gold, #D9A74A); background: var(--indexos-detached-gold-bg, rgba(217, 167, 74, 0.09)); border-radius: 5px; padding: 3px 4px; margin: -3px -4px;" : ""}
                    >
                        <input
                            class="b3-text-field attr-name-input"
                            style="flex: 1.4;"
                            placeholder="聚合字段，如 task.status"
                            bind:value={aggregateAttr}
                        />
                        <select class="b3-select" style="width: 120px; font-size: 12px;" bind:value={aggregateType}>
                            {#each FIELD_TYPES.filter(ft => ft.value !== "mSelect") as ft}
                                <option value={ft.value}>{ft.label}</option>
                            {/each}
                        </select>
                        <select
                            class="b3-select"
                            style="flex: 1.4; min-width: 0; font-size: 12px;"
                            disabled={currentAggOps.length <= 1}
                            bind:value={aggregateOp}
                        >
                            {#each currentAggOps as opOpt}
                                <option value={opOpt.value}>{opOpt.label}</option>
                            {/each}
                        </select>
                        <button
                            type="button"
                            title={aggOn ? "正在 #标签 胶囊内展示聚合结果（点击取消）" : "在 #标签 胶囊内展示此聚合结果"}
                            style="width: 58px; flex-shrink: 0; height: 26px; font-size: 11px; border-radius: 4px; cursor: pointer; border: 1px solid {aggOn ? 'var(--indexos-detached-gold, #D9A74A)' : 'var(--indexos-border-light)'}; background: {aggOn ? 'var(--indexos-detached-gold-bg, rgba(217, 167, 74, 0.14))' : 'var(--indexos-bg-container)'}; color: {aggOn ? 'var(--indexos-detached-gold, #B47B1E)' : 'var(--indexos-text-muted)'}; font-weight: {aggOn ? '700' : '500'};"
                            disabled={!aggregateAttr.trim()}
                            on:click={toggleAggregateDisplay}
                        >
                            {aggOn ? "✓ 展示" : "展示"}
                        </button>
                        <span style="width: 28px; flex-shrink: 0;"></span>
                    </div>
                </div>
            {/if}
        </div>

        <!-- 3. 大纲继承规则（仅关联大纲列表时显示） -->
        {#if hasLinkedList}
            <div class="cfg-card">
                <div class="cfg-card-header">
                    <div>
                        <div class="cfg-title">🔗 大纲列表继承规则</div>
                        <div class="cfg-subtitle">配置从大纲父级向子级列表项继承的列属性策略。</div>
                    </div>
                </div>
                <div style="display: flex; flex-direction: column; gap: 6px;">
                    {#each inheritanceList as item}
                        <div class="fn__flex" style="align-items: center; justify-content: space-between; padding: 6px 8px; background: var(--indexos-bg-surface); border-radius: 4px; border: 1px solid var(--indexos-border-subtle);">
                            <span style="font-size: 12px; font-weight: 500;">{item.col.name}</span>
                            <button
                                class="b3-select fn__flex"
                                style="align-items: center; justify-content: space-between; width: 140px; height: 26px; padding: 2px 8px; border: 1px solid var(--indexos-border-light); background: var(--indexos-bg-container); border-radius: 3px; cursor: pointer;"
                                on:click={(e) => {
                                    openIndexDropdown({
                                        event: e,
                                        options: modeOptions,
                                        selectedValue: item.mode,
                                        onSelect: (val) => updateInheritanceMode(item, val)
                                    });
                                }}
                            >
                                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">{getModeLabel(item.mode)}</span>
                                <svg class="dropdown-arrow" style="width: 10px; height: 10px; opacity: 0.5; flex-shrink: 0; margin-left: 4px;"><use xlink:href="#iconDown"></use></svg>
                            </button>
                        </div>
                    {/each}
                </div>
            </div>
        {/if}
    </div>

    <div class="fn__flex" style="margin-top: 14px; justify-content: flex-end; gap: 8px; flex-shrink: 0;">
        <button class="b3-button b3-button--cancel" on:click={() => dialog.destroy()}>
            {i18n.dbConfig.cancel || "取消"}
        </button>
        <button class="b3-button" disabled={saving} on:click={save}>
            {saving ? "保存中..." : (i18n.dbConfig.save || "保存")}
        </button>
    </div>
</div>

<style>
    .cfg-card {
        background: var(--indexos-bg-card);
        border: 1px solid var(--indexos-border-light);
        border-radius: 6px;
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 10px;
    }

    .cfg-card-header {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
    }

    .cfg-title {
        font-size: 13px;
        font-weight: 700;
        color: var(--indexos-text-main);
    }

    .cfg-subtitle {
        font-size: 11px;
        color: var(--indexos-text-muted);
        margin-top: 2px;
        line-height: 1.4;
    }

    .cfg-add-btn {
        font-size: 11px;
        padding: 3px 10px;
        flex-shrink: 0;
        white-space: nowrap;
    }

    .cfg-empty {
        font-size: 11.5px;
        color: var(--indexos-text-muted);
        padding: 6px 2px;
    }

    .attr-table-head {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        font-weight: 600;
        color: var(--indexos-text-muted);
        padding: 0 2px;
    }

    .attr-row {
        display: flex;
        align-items: center;
        gap: 6px;
    }

    .attr-name-input {
        font-family: ui-monospace, monospace;
        font-size: 12px;
        padding: 3px 6px;
    }

    .cfg-del-btn {
        width: 26px;
        padding: 2px 4px;
        color: var(--indexos-text-muted);
        flex-shrink: 0;
    }

    .cfg-del-btn:hover {
        color: var(--indexos-status-error, #DC2626);
    }

    .subtag-box {
        background: var(--indexos-bg-surface);
        border: 1px solid var(--indexos-border-subtle);
        border-left: 3px solid var(--indexos-index-blue, #A1C4E6);
        border-radius: 5px;
        padding: 8px 10px;
        display: flex;
        flex-direction: column;
        gap: 7px;
    }
</style>
