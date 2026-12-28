<script lang="ts">
    import { openIndexDropdown } from "../../../ui/components/index-dropdown";

    export let params: any[] = [];
    export let values: Record<string, any> = {};
    export let onChange: (key: string, val: any) => void;
    export let onFocusParam: ((key: string) => void) | undefined = undefined;
    export let mode: "card" | "compact" | "step" = "card";
    export let showBuiltInTokens = false;
    export let upstreamTokens: Array<{ label: string; token: string }> = [];
    export let getSuggestion: ((param: any) => { varName: string } | null) | undefined = undefined;
    export let highlightOverridden = false;
    export let allowTextarea = false;

    const BLOCK_TOPOLOGY_PILLS = [
        { label: "自身", token: "{{self.id}}" },
        { label: "当前文档", token: "{{doc.id}}" },
        { label: "后一文档", token: "{{doc.next.id}}" },
        { label: "前一文档", token: "{{doc.prev.id}}" },
        { label: "父级文档", token: "{{doc.parent.id}}" },
        { label: "前一块", token: "{{prev.id}}" },
        { label: "后一块", token: "{{next.id}}" },
        { label: "父容器块", token: "{{parent.id}}" },
        { label: "页面首块", token: "{{block.id}}" },
        { label: "笔记本", token: "{{notebook.id}}" },
        { label: "交互输入", token: "{{prompt:请输入目标ID}}" }
    ];

    const TEXT_VAR_PILLS = [
        { label: "选中文本", token: "{{selection}}" },
        { label: "当前块文本", token: "{{self.content}}" },
        { label: "当前文档标题", token: "{{doc.title}}" }
    ];

    function normalizeOptions(param: any): Array<{ value: string; label: string }> {
        const raw = param?.options || param?.values || [];
        if (!Array.isArray(raw)) return [];
        return raw.map((item: any) =>
            item && typeof item === "object"
                ? { value: String(item.value ?? item.label ?? ""), label: String(item.label ?? item.value ?? "") }
                : { value: String(item), label: String(item) }
        );
    }

    function displayOptionLabel(opts: Array<{ value: string; label: string }>, val: unknown, emptyText: string): string {
        const str = String(val ?? "");
        const matched = opts.find(o => o.value === str);
        return matched ? matched.label : (str || emptyText);
    }

    function applyToken(param: any, token: string, replaceMode: boolean): void {
        const cur = String(values[param.key] ?? "");
        const nextVal = replaceMode ? token : (cur ? `${cur}${token}` : token);
        onChange(param.key, nextVal);
    }
</script>

{#each params as param (param.key)}
    {@const opts = normalizeOptions(param)}
    {@const isSelect = (param.type === "enum" || param.type === "select") && opts.length > 0}
    {@const sug = getSuggestion ? getSuggestion(param) : null}
    {@const hasVal = values[param.key] !== undefined && values[param.key] !== ""}
    {@const curSelectVal = String(values[param.key] ?? param.default ?? "")}
    <div class="cpi-item" class:cpi-card={mode === "card"} class:cpi-compact={mode === "compact"}>
        <div class="cpi-head">
            <span class="cpi-label">
                {param.label || param.key}
                {#if param.required}<span class="cpi-req">*</span>{/if}
                {#if mode === "compact"}<code class="cpi-code">{param.key}</code>{/if}
                {#if mode === "step" && param.description}<span class="cpi-inline-desc">{param.description}</span>{/if}
            </span>
            {#if mode === "card"}
                <span class="cpi-meta">{param.key} ({param.type})</span>
            {:else if sug}
                <span class="cpi-sug-wrap">
                    <span class="cpi-sug-tag">推荐:</span>
                    <button type="button" class="cpi-sug-chip" title="点击将智能推导变量填入输入框" on:click={() => onChange(param.key, sug.varName)}>
                        {sug.varName}
                    </button>
                </span>
            {/if}
        </div>

        {#if isSelect}
            <button
                type="button"
                class="index-select-btn"
                class:compact={mode === "compact"}
                class:cpi-gold={highlightOverridden && hasVal}
                on:click={(e) => openIndexDropdown({
                    event: e,
                    options: opts,
                    selectedValue: curSelectVal,
                    minWidth: mode === "compact" ? 220 : undefined,
                    onSelect: (val) => onChange(param.key, val)
                })}
            >
                <span class="cpi-select-text">{displayOptionLabel(opts, curSelectVal, mode === "compact" ? "请选择..." : "-- 默认 --")}</span>
                <svg class="cpi-arrow"><use xlink:href="#iconDown"></use></svg>
            </button>
        {:else if param.type === "boolean" && mode === "card"}
            <label class="cpi-bool-row">
                <input
                    type="checkbox"
                    class="b3-switch fn__flex-center"
                    checked={Boolean(values[param.key])}
                    on:change={(e) => onChange(param.key, e.currentTarget.checked)}
                />
                <span class="cpi-bool-text">{values[param.key] ? "已开启 (true)" : "已关闭 (false)"}</span>
            </label>
        {:else if allowTextarea && (param.key === "data" || param.key === "content" || param.type === "text")}
            <textarea
                class="index-input"
                rows="2"
                placeholder={param.default !== undefined ? String(param.default) : `输入 ${param.label || param.key}`}
                value={values[param.key] ?? ""}
                on:focus={() => onFocusParam?.(param.key)}
                on:input={(e) => onChange(param.key, e.currentTarget.value)}
            ></textarea>
        {:else}
            <input
                type="text"
                class="index-input"
                class:mono={mode === "card"}
                class:compact={mode === "compact"}
                class:cpi-gold={highlightOverridden && hasVal}
                placeholder={sug
                    ? `默认: ${sug.varName} (智能推导)`
                    : (mode === "compact"
                        ? (param.default !== undefined ? `默认: ${param.default}` : (param.description || "空 = 继承缺省；支持 {{变量}}"))
                        : (param.description || (param.default !== undefined ? String(param.default) : `输入 ${param.label || param.key}`)))}
                value={values[param.key] ?? ""}
                on:focus={() => onFocusParam?.(param.key)}
                on:input={(e) => onChange(param.key, e.currentTarget.value)}
            />
        {/if}

        {#if showBuiltInTokens && (param.type === "blockid" || param.key === "target" || param.key === "id")}
            <div class="cpi-pills">
                <span class="cpi-pills-label">快捷拓扑:</span>
                {#each BLOCK_TOPOLOGY_PILLS as pill}
                    <button type="button" class="index-chip" on:click={() => applyToken(param, pill.token, true)}>{pill.label}</button>
                {/each}
            </div>
        {:else if showBuiltInTokens && (param.type === "string" || param.type === "text")}
            <div class="cpi-pills">
                <span class="cpi-pills-label">快捷变量:</span>
                {#each TEXT_VAR_PILLS as pill}
                    <button type="button" class="index-chip" on:click={() => applyToken(param, pill.token, false)}>{pill.label}</button>
                {/each}
            </div>
        {:else if !isSelect && upstreamTokens.length > 0 && (param.key === "id" || param.key === "parent" || param.key === "title" || param.key === "data" || param.key === "attrs")}
            <div class="cpi-pills">
                {#each upstreamTokens as tok}
                    <button type="button" class="index-chip" on:click={() => applyToken(param, tok.token, param.key === "id" || param.key === "parent")}>
                        {tok.label}
                    </button>
                {/each}
            </div>
        {/if}

        {#if mode === "card" && param.description}
            <div class="cpi-desc">💡 {param.description}</div>
        {/if}
    </div>
{/each}

<style>
    .cpi-item { display: flex; flex-direction: column; gap: 4px; flex-shrink: 0; }
    .cpi-item.cpi-card { gap: 6px; background: var(--index-bg-container); padding: 10px 12px; border-radius: 5px; border: 1px solid var(--index-border-light); }
    .cpi-item.cpi-compact { gap: 3px; }
    .cpi-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .cpi-label { font-size: 12px; font-weight: 600; color: var(--index-text-main); display: inline-flex; align-items: baseline; gap: 5px; flex-wrap: wrap; }
    .cpi-compact .cpi-label { font-size: 10.5px; font-weight: 500; color: var(--index-text-muted); }
    .cpi-req { color: var(--index-status-error); }
    .cpi-code { font-size: 9px; opacity: 0.7; }
    .cpi-inline-desc { font-size: 11px; font-weight: 400; color: var(--index-text-muted); }
    .cpi-meta { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--index-text-muted); flex-shrink: 0; }
    .cpi-sug-wrap { display: inline-flex; align-items: center; gap: 3px; font-size: 10px; }
    .cpi-sug-tag { color: var(--index-detached-gold, #D9A74A); font-weight: 600; }
    .cpi-sug-chip {
        font-family: ui-monospace, monospace; font-size: 10px; padding: 1px 4px; border-radius: 3px; cursor: pointer;
        color: var(--index-detached-gold, #D9A74A); background: var(--index-detached-gold-bg, rgba(217, 167, 74, 0.12));
        border: 1px dashed var(--index-detached-gold, #D9A74A);
    }
    .cpi-select-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .cpi-arrow { width: 10px; height: 10px; opacity: 0.5; flex-shrink: 0; margin-left: 4px; }
    .cpi-gold { border-color: var(--index-detached-gold, #D9A74A) !important; }
    .cpi-bool-row { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; height: 28px; }
    .cpi-bool-text { font-size: 12px; color: var(--index-text-muted); }
    .cpi-pills { display: flex; flex-wrap: wrap; gap: 4px; padding-top: 2px; }
    .cpi-pills-label { font-size: 10px; color: var(--index-text-muted); margin-right: 2px; align-self: center; }
    .cpi-desc { font-size: 11px; color: var(--index-text-muted); line-height: 1.4; padding-left: 2px; }
</style>
