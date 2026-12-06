<script lang="ts">
    import { onMount, onDestroy } from "svelte";
    import { showMessage } from "siyuan";
    import {
        loadBlockAttributeData,
        updateBlockAttributeValue,
        type BlockAttributeData,
        type SupertagField
    } from "../inspector/attribute-model";
    import { supertagAVProjector } from "../projection/supertag-av-projector";
    import { openHostedAvSubdoc, ensureHostedDatabaseForTag } from "../projection/av-vault";

    export let blockId: string;
    export let mode: "page" | "popover" = "page";
    export let onClose: (() => void) | undefined = undefined;
    export let onSaved: ((blockId: string, rawKey: string, val: string) => void) | undefined = undefined;

    let data: BlockAttributeData | null = null;
    let loading = true;
    let collapsed = false;
    let lastLoadedId = "";
    let pendingFlush: (() => Promise<void>) | null = null;

    const OPTION_COLORS: Record<string, { bg: string; fg: string }> = {
        "1": { bg: "rgba(59, 130, 246, 0.14)", fg: "#2563EB" },
        "2": { bg: "rgba(239, 68, 68, 0.14)", fg: "#DC2626" },
        "3": { bg: "rgba(217, 167, 74, 0.18)", fg: "#B47B1E" },
        "4": { bg: "rgba(14, 165, 233, 0.15)", fg: "#0284C7" },
        "5": { bg: "rgba(139, 92, 246, 0.15)", fg: "#7C3AED" },
        "6": { bg: "rgba(236, 72, 153, 0.14)", fg: "#DB2777" },
        "7": { bg: "rgba(100, 116, 139, 0.15)", fg: "#475569" },
        "8": { bg: "rgba(16, 185, 129, 0.15)", fg: "#059669" }
    };

    async function load() {
        if (!blockId) return;
        loading = true;
        lastLoadedId = blockId;
        try {
            data = await loadBlockAttributeData(blockId);
        } catch (err) {
            console.error("[InlinePropertyEditor] 加载属性失败:", err);
        } finally {
            loading = false;
        }
    }

    onMount(() => {
        void load();
    });

    onDestroy(() => {
        if (pendingFlush) {
            void pendingFlush();
            pendingFlush = null;
        }
    });

    $: if (blockId && blockId !== lastLoadedId) {
        void load();
    }

    async function saveField(field: SupertagField, newValue: string) {
        if (!blockId) return;
        pendingFlush = null;
        field.value = newValue;
        data = data;
        const ok = await updateBlockAttributeValue(blockId, field.rawKey, newValue);
        if (!ok) {
            showMessage(`保存属性 ${field.label || field.key} 失败`, 2500, "error");
            return;
        }
        const group = data?.supertagGroups?.find(g => g.tag === field.tag) || data?.supertagGroups?.[0];
        if (group?.boundAvId) {
            const rootTag = (field.tag || group.tag).replace(/^#/, "").trim().toLowerCase().split(/[\.\/]/)[0];
            const mergedAttrs: Record<string, string> = {};
            for (const f of group.fields) {
                if (f.rawKey) mergedAttrs[f.rawKey] = f.value ?? "";
            }
            await supertagAVProjector.syncBlockToVirtualTable(blockId, rootTag, mergedAttrs);
            supertagAVProjector.notifyFrontendToRerender(group.boundAvId, blockId);
        }
        onSaved?.(blockId, field.rawKey, newValue);
    }

    async function handleOpenDatabase(tagName: string) {
        const cleanTag = tagName.replace(/^#/, "").trim();
        const rootTag = cleanTag.toLowerCase().split(/[\.\/]/)[0];
        if (!rootTag) return;
        try {
            const group = data?.supertagGroups?.find(g => g.tag.toLowerCase() === cleanTag.toLowerCase());
            if (group?.boundAvId) {
                const opened = await openHostedAvSubdoc(group.boundAvId, rootTag);
                if (opened) {
                    if (mode === "popover") onClose?.();
                    return;
                }
            }
            const ensured = await ensureHostedDatabaseForTag(rootTag);
            if (ensured?.avId) {
                if (group) {
                    group.boundAvId = ensured.avId;
                    data = data;
                }
                const opened = await openHostedAvSubdoc(ensured.avId, rootTag, ensured.docId || undefined);
                if (opened) {
                    if (mode === "popover") onClose?.();
                    return;
                }
            }
            showMessage(`无法打开 #${rootTag} 数据库`, 2500, "error");
        } catch (err) {
            console.error("[InlinePropertyEditor] 跳转数据库失败:", err);
            showMessage("跳转数据库失败", 2500, "error");
        }
    }

    function parseMultiValues(raw: string): string[] {
        if (!raw) return [];
        const trimmed = raw.trim();
        if (trimmed.startsWith("[")) {
            try {
                const parsed = JSON.parse(trimmed);
                if (Array.isArray(parsed)) return parsed.map(String);
            } catch {}
        }
        return trimmed.split(",").map(s => s.trim()).filter(Boolean);
    }

    async function toggleMultiOption(field: SupertagField, optionName: string) {
        const current = parseMultiValues(field.value);
        const exists = current.includes(optionName);
        const next = exists ? current.filter(v => v !== optionName) : [...current, optionName];
        await saveField(field, next.join(", "));
    }

    function getOptionStyle(field: SupertagField, value: string): string {
        const opt = field.options?.find(o => o.name === value);
        const palette = OPTION_COLORS[opt?.color || "1"] || OPTION_COLORS["1"];
        return `background: ${palette.bg}; color: ${palette.fg};`;
    }

    $: totalFields = data?.supertagGroups?.reduce((sum, g) => sum + g.fields.length, 0) || 0;
</script>

<div
    class="indexos-inline-props"
    class:is-page={mode === "page"}
    class:is-popover={mode === "popover"}
    on:mousedown|stopPropagation
    on:click|stopPropagation
>
    <div class="props-header">
        <div class="props-header-left">
            {#if mode === "page"}
                <button
                    type="button"
                    class="collapse-btn"
                    on:click={() => collapsed = !collapsed}
                >
                    <span class="collapse-arrow">{collapsed ? "▸" : "▾"}</span>
                    <span>Properties</span>
                </button>
            {:else}
                <span class="popover-title">🏷️ Properties</span>
            {/if}
            {#if data?.supertags?.length}
                <div class="header-tags">
                    {#each data.supertags as tag}
                        <span class="header-tag-pill">
                            <span>#{tag}</span>
                            <button
                                type="button"
                                class="tag-db-btn"
                                title={`跳转到 #${tag} 数据库`}
                                on:click={() => handleOpenDatabase(tag)}
                            >
                                🗄️
                            </button>
                        </span>
                    {/each}
                </div>
            {/if}
        </div>
        <div class="props-header-right">
            {#if data?.supertags?.length === 1}
                <button
                    type="button"
                    class="jump-db-btn"
                    title={`跳转到 #${data.supertags[0]} 数据库`}
                    on:click={() => handleOpenDatabase(data?.supertags?.[0] || "")}
                >
                    🗄️ 数据库
                </button>
            {/if}
            {#if mode === "popover" && onClose}
                <button type="button" class="close-btn" title="关闭" on:click={onClose}>✕</button>
            {/if}
        </div>
    </div>

    {#if !collapsed}
        <div class="props-body">
            {#if loading}
                <div class="props-empty">Loading properties...</div>
            {:else if !data || totalFields === 0}
                <div class="props-empty">No configured fields for this supertag.</div>
            {:else}
                {#each data.supertagGroups as group (group.tag)}
                    {#if group.fields.length > 0}
                        <div class="prop-group">
                            {#if data.supertagGroups.length > 1}
                                <div class="prop-group-label">#{group.tag}</div>
                            {/if}
                            <div class="prop-grid" class:page-grid={mode === "page"}>
                                {#each group.fields as field (field.rawKey)}
                                    <div class="prop-row">
                                        <span class="prop-key" title={field.rawKey}>{field.label || field.key}</span>
                                        <div class="prop-val">
                                            {#if field.type === "select"}
                                                <select
                                                    class="prop-select"
                                                    style={field.value ? getOptionStyle(field, field.value) : ""}
                                                    value={field.value || ""}
                                                    on:change={(e) => saveField(field, e.currentTarget.value)}
                                                >
                                                    <option value="">—</option>
                                                    {#each field.options || [] as opt}
                                                        <option value={opt.name}>{opt.name}</option>
                                                    {/each}
                                                    {#if field.value && !(field.options || []).some(o => o.name === field.value)}
                                                        <option value={field.value}>{field.value}</option>
                                                    {/if}
                                                </select>
                                            {:else if field.type === "mSelect"}
                                                <div class="multi-chips">
                                                    {#each field.options || [] as opt}
                                                        {@const active = parseMultiValues(field.value).includes(opt.name)}
                                                        <button
                                                            type="button"
                                                            class="multi-chip"
                                                            class:active
                                                            style={active ? getOptionStyle(field, opt.name) : ""}
                                                            on:click={() => toggleMultiOption(field, opt.name)}
                                                        >
                                                            {opt.name}
                                                        </button>
                                                    {/each}
                                                </div>
                                            {:else if field.type === "checkbox"}
                                                <label class="prop-check-wrap">
                                                    <input
                                                        type="checkbox"
                                                        checked={field.value === "true" || field.value === "1" || field.value === "checked"}
                                                        on:change={(e) => saveField(field, e.currentTarget.checked ? "true" : "false")}
                                                    />
                                                    <span>{field.value === "true" ? "Done" : "Off"}</span>
                                                </label>
                                            {:else if field.type === "date"}
                                                <input
                                                    type="date"
                                                    class="prop-input"
                                                    value={field.value || ""}
                                                    on:change={(e) => saveField(field, e.currentTarget.value)}
                                                />
                                            {:else if field.type === "number"}
                                                <input
                                                    type="number"
                                                    class="prop-input"
                                                    placeholder="—"
                                                    value={field.value || ""}
                                                    on:input={(e) => {
                                                        const val = e.currentTarget.value;
                                                        pendingFlush = () => saveField(field, val);
                                                    }}
                                                    on:change={(e) => saveField(field, e.currentTarget.value)}
                                                    on:blur={(e) => saveField(field, e.currentTarget.value)}
                                                />
                                            {:else}
                                                <input
                                                    type="text"
                                                    class="prop-input"
                                                    placeholder="Empty"
                                                    value={field.value || ""}
                                                    on:input={(e) => {
                                                        const val = e.currentTarget.value;
                                                        pendingFlush = () => saveField(field, val);
                                                    }}
                                                    on:change={(e) => saveField(field, e.currentTarget.value)}
                                                    on:blur={(e) => saveField(field, e.currentTarget.value)}
                                                    on:keydown={(e) => {
                                                        if (e.key === "Enter") {
                                                            e.currentTarget.blur();
                                                        }
                                                    }}
                                                />
                                            {/if}
                                        </div>
                                    </div>
                                {/each}
                            </div>
                        </div>
                    {/if}
                {/each}
            {/if}
        </div>
    {/if}
</div>

<style>
    .indexos-inline-props {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 12px;
        color: var(--indexos-text-main, var(--b3-theme-on-background));
        user-select: none;
    }

    .indexos-inline-props.is-page {
        margin: 8px 0 4px;
        border: 1px solid var(--indexos-border-light, rgba(161, 196, 230, 0.45));
        border-left: 3px solid var(--indexos-index-blue, #A1C4E6);
        border-radius: 6px;
        background: var(--indexos-bg-surface, var(--b3-theme-surface));
        overflow: hidden;
    }

    .indexos-inline-props.is-popover {
        width: 310px;
        max-height: 360px;
        display: flex;
        flex-direction: column;
        border: 1px solid var(--indexos-index-blue, #A1C4E6);
        border-radius: 8px;
        background: var(--indexos-bg-card, var(--b3-theme-background));
        box-shadow: 0 8px 24px rgba(15, 36, 59, 0.18);
        overflow: hidden;
    }

    .props-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 5px 10px;
        background: var(--indexos-bg-base, var(--b3-theme-surface));
        border-bottom: 1px solid var(--indexos-border-divider, var(--b3-border-color));
    }

    .props-header-left {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        flex-wrap: wrap;
    }

    .collapse-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        background: transparent;
        border: none;
        padding: 0;
        color: var(--indexos-text-muted);
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.03em;
        cursor: pointer;
    }

    .collapse-btn:hover {
        color: var(--indexos-text-main);
    }

    .popover-title {
        font-size: 11px;
        font-weight: 700;
        color: var(--indexos-text-main);
    }

    .header-tags {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
    }

    .header-tag-pill {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        font-size: 10px;
        font-weight: 600;
        padding: 1px 6px;
        border-radius: 4px;
        background: var(--indexos-accent-badge-bg, #DCEEFA);
        color: var(--indexos-accent-badge-text, #28517F);
    }

    .tag-db-btn {
        background: transparent;
        border: none;
        padding: 0;
        font-size: 10px;
        line-height: 1;
        cursor: pointer;
        opacity: 0.75;
    }

    .tag-db-btn:hover {
        opacity: 1;
    }

    .props-header-right {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
    }

    .jump-db-btn {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 2px 7px;
        border-radius: 4px;
        border: 1px solid var(--indexos-border-light, rgba(161, 196, 230, 0.55));
        background: var(--indexos-bg-card, var(--b3-theme-background));
        color: var(--indexos-accent-badge-text, #28517F);
        font-size: 10.5px;
        font-weight: 600;
        cursor: pointer;
        transition: all 0.15s;
    }

    .jump-db-btn:hover {
        background: var(--indexos-accent-badge-bg, #DCEEFA);
        border-color: var(--indexos-index-blue, #A1C4E6);
    }

    .close-btn {
        background: transparent;
        border: none;
        cursor: pointer;
        color: var(--indexos-text-muted);
        font-size: 12px;
        padding: 2px 4px;
        border-radius: 4px;
    }

    .close-btn:hover {
        background: var(--indexos-bg-highlight);
        color: var(--indexos-text-main);
    }

    .props-body {
        padding: 8px 10px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .props-empty {
        font-size: 11px;
        color: var(--indexos-text-muted);
        padding: 4px 2px;
    }

    .prop-group {
        display: flex;
        flex-direction: column;
        gap: 4px;
    }

    .prop-group-label {
        font-family: ui-monospace, monospace;
        font-size: 10px;
        font-weight: 700;
        color: var(--indexos-text-accent, #28517F);
        margin-bottom: 2px;
    }

    .prop-grid {
        display: flex;
        flex-direction: column;
        gap: 5px;
    }

    .prop-grid.page-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
        gap: 6px 14px;
    }

    .prop-row {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
    }

    .prop-key {
        width: 84px;
        flex-shrink: 0;
        font-family: ui-monospace, monospace;
        font-size: 11px;
        color: var(--indexos-text-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .prop-val {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
    }

    .prop-input,
    .prop-select {
        width: 100%;
        min-width: 0;
        padding: 3px 6px;
        font-size: 11.5px;
        border-radius: 4px;
        border: 1px solid transparent;
        background: var(--indexos-bg-card, var(--b3-theme-background));
        color: var(--indexos-text-main);
        outline: none;
        transition: border-color 0.15s, background 0.15s;
    }

    .prop-select {
        width: auto;
        max-width: 100%;
        font-weight: 600;
        cursor: pointer;
        border-color: var(--indexos-border-subtle);
    }

    .prop-input:hover,
    .prop-select:hover {
        border-color: var(--indexos-border-light);
    }

    .prop-input:focus,
    .prop-select:focus {
        border-color: var(--indexos-accent-primary, #28517F);
    }

    .multi-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 3px;
    }

    .multi-chip {
        padding: 1px 6px;
        border-radius: 4px;
        border: 1px solid var(--indexos-border-light);
        background: transparent;
        color: var(--indexos-text-muted);
        font-size: 10.5px;
        cursor: pointer;
    }

    .multi-chip.active {
        font-weight: 600;
        border-color: transparent;
    }

    .prop-check-wrap {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11px;
        color: var(--indexos-text-main);
        cursor: pointer;
    }
</style>
