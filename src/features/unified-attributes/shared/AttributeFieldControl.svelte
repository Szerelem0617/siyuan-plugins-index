<script lang="ts">
    export let type: string = "text";
    export let value: string = "";
    export let options: Array<{ name: string; color?: string }> = [];
    export let readonly = false;
    export let variant: "dock" | "inline" = "dock";
    export let allowMultiToggle = true;
    export let placeholder = "";
    export let trueLabel = "True (开启)";
    export let falseLabel = "False (关闭)";
    export let onCommit: (val: string) => void;
    export let onDraftInput: ((val: string) => void) | undefined = undefined;

    const COLOR_MAP: Record<string, { bg: string; text: string; border: string }> = {
        "1": { bg: "rgba(59, 130, 246, 0.14)", text: "#2563EB", border: "rgba(59, 130, 246, 0.3)" },
        "2": { bg: "rgba(16, 185, 129, 0.14)", text: "#059669", border: "rgba(16, 185, 129, 0.3)" },
        "3": { bg: "rgba(245, 158, 11, 0.15)", text: "#D97706", border: "rgba(245, 158, 11, 0.3)" },
        "4": { bg: "rgba(239, 68, 68, 0.14)", text: "#DC2626", border: "rgba(239, 68, 68, 0.3)" },
        "5": { bg: "rgba(139, 92, 246, 0.14)", text: "#7C3AED", border: "rgba(139, 92, 246, 0.3)" },
        "6": { bg: "rgba(236, 72, 153, 0.14)", text: "#DB2777", border: "rgba(236, 72, 153, 0.3)" },
        "7": { bg: "rgba(20, 184, 166, 0.14)", text: "#0D9488", border: "rgba(20, 184, 166, 0.3)" },
        "8": { bg: "rgba(107, 114, 128, 0.14)", text: "#4B5563", border: "rgba(107, 114, 128, 0.3)" }
    };

    function parseMulti(raw: string): string[] {
        if (!raw) return [];
        const trimmed = raw.trim();
        if (trimmed.startsWith("[")) {
            try {
                const arr = JSON.parse(trimmed);
                if (Array.isArray(arr)) return arr.map(String);
            } catch {}
        }
        return trimmed.split(/[,;]+/).map(s => s.trim()).filter(Boolean);
    }

    function colorOf(color?: string) {
        return COLOR_MAP[color || "1"] || COLOR_MAP["1"];
    }

    function optionInlineStyle(val: string): string {
        if (!val) return "";
        const opt = options.find(o => o.name === val);
        const c = colorOf(opt?.color);
        return `background: ${c.bg}; color: ${c.text};`;
    }

    function toggleOption(name: string): void {
        if (type === "mSelect" && allowMultiToggle) {
            const cur = parseMulti(value);
            const next = cur.includes(name) ? cur.filter(x => x !== name) : [...cur, name];
            onCommit(next.join(", "));
        } else {
            onCommit(value === name ? "" : name);
        }
    }

    $: isChecked = value === "true" || value === "1" || value === "checked";
</script>

{#if readonly}
    <div class="afc-readonly">{value || "(计算中或空)"}</div>
{:else if variant === "inline" && type === "select"}
    <select
        class="afc-inline-select"
        style={optionInlineStyle(value)}
        {value}
        on:change={(e) => onCommit(e.currentTarget.value)}
    >
        <option value="">—</option>
        {#each options as opt}<option value={opt.name}>{opt.name}</option>{/each}
        {#if value && !options.some(o => o.name === value)}<option {value}>{value}</option>{/if}
    </select>
{:else if type === "select" || type === "mSelect"}
    <div class="afc-capsules">
        {#if options.length > 0}
            {#each options as opt}
                {@const c = colorOf(opt.color)}
                {@const active = type === "mSelect" && allowMultiToggle ? parseMulti(value).includes(opt.name) : value === opt.name}
                <button
                    type="button"
                    class="afc-capsule"
                    class:is-inline={variant === "inline"}
                    class:selected={active}
                    style="background: {active ? c.bg : (variant === 'inline' ? 'transparent' : 'var(--index-bg-card)')}; color: {active ? c.text : 'var(--index-text-main)'}; border-color: {active ? c.border : 'var(--index-border-light)'};"
                    on:click={() => toggleOption(opt.name)}
                >
                    {opt.name}
                </button>
            {/each}
        {:else if variant === "dock"}
            <input
                type="text"
                class="b3-text-field afc-dock-input"
                placeholder={placeholder || "输入选项值..."}
                {value}
                on:change={(e) => onCommit(e.currentTarget.value)}
            />
        {/if}
    </div>
{:else if type === "checkbox"}
    <label class="afc-check-row">
        <input
            type="checkbox"
            class={variant === "dock" ? "b3-switch" : ""}
            checked={isChecked}
            on:change={(e) => onCommit(e.currentTarget.checked ? "true" : "false")}
        />
        <span>{isChecked ? trueLabel : falseLabel}</span>
    </label>
{:else if type === "date"}
    <input
        type="date"
        class={variant === "dock" ? "b3-text-field afc-dock-input" : "afc-inline-input"}
        {value}
        on:change={(e) => onCommit(e.currentTarget.value)}
    />
{:else if type === "number"}
    <input
        type="number"
        class={variant === "dock" ? "b3-text-field afc-dock-input" : "afc-inline-input"}
        placeholder={placeholder || "—"}
        {value}
        on:input={(e) => onDraftInput?.(e.currentTarget.value)}
        on:change={(e) => onCommit(e.currentTarget.value)}
        on:blur={(e) => { if (variant === "inline") onCommit(e.currentTarget.value); }}
    />
{:else if variant === "dock"}
    <textarea
        class="b3-text-field afc-dock-textarea"
        rows="2"
        {value}
        placeholder={placeholder || "输入属性值..."}
        on:change={(e) => onCommit(e.currentTarget.value)}
    ></textarea>
{:else}
    <input
        type="text"
        class="afc-inline-input"
        placeholder={placeholder || "Empty"}
        {value}
        on:input={(e) => onDraftInput?.(e.currentTarget.value)}
        on:change={(e) => onCommit(e.currentTarget.value)}
        on:blur={(e) => onCommit(e.currentTarget.value)}
        on:keydown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
    />
{/if}

<style>
    .afc-readonly { font-size: 11px; padding: 4px 6px; background: var(--index-bg-base, var(--b3-theme-surface)); border: 1px solid var(--index-border-light, var(--b3-border-color)); border-radius: 4px; color: var(--index-text-muted); font-style: italic; }
    .afc-capsules { display: flex; flex-wrap: wrap; gap: 4px; }
    .afc-capsule { border-radius: 12px; padding: 2px 8px; font-size: 10px; cursor: pointer; border: 1px solid transparent; transition: all 0.15s; }
    .afc-capsule.is-inline { border-radius: 4px; padding: 1px 6px; font-size: 10.5px; }
    .afc-capsule.selected { font-weight: 700; box-shadow: 0 0 0 1px currentColor; }
    .afc-capsule.is-inline.selected { box-shadow: none; }
    .afc-check-row { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: 11px; color: var(--index-text-main); }
    .afc-dock-input { font-size: 11px; height: 26px; width: 100%; }
    .afc-dock-textarea { font-size: 11px; width: 100%; resize: vertical; }
    .afc-inline-input, .afc-inline-select {
        width: 100%; min-width: 0; padding: 3px 6px; font-size: 11.5px; border-radius: 4px;
        border: 1px solid transparent; background: var(--index-bg-card, var(--b3-theme-background));
        color: var(--index-text-main); outline: none; transition: border-color 0.15s, background 0.15s;
    }
    .afc-inline-select { width: auto; max-width: 100%; font-weight: 600; cursor: pointer; border-color: var(--index-border-subtle); }
    .afc-inline-input:hover, .afc-inline-select:hover { border-color: var(--index-border-light); }
    .afc-inline-input:focus, .afc-inline-select:focus { border-color: var(--index-accent-primary, #28517F); }
</style>
