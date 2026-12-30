<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import HomeModalShell from "../HomeModalShell.svelte";
    import { ht } from "../home-ui";
    import { EXCERPT_STYLE_ORDER, type ExcerptStyleKind } from "../home-widget-prefs";

    export let selected: ExcerptStyleKind[] = ["mark"];
    export let styleMeta: Record<ExcerptStyleKind, {
        icon: string;
        zh: string;
        en: string;
        sampleZh: string;
        sampleEn: string;
        group: "inline" | "block";
    }>;

    const dispatch = createEventDispatcher<{
        close: void;
        save: ExcerptStyleKind[];
    }>();

    const inlineStyles = EXCERPT_STYLE_ORDER.filter(k => styleMeta[k].group === "inline");
    const blockStyles = EXCERPT_STYLE_ORDER.filter(k => styleMeta[k].group === "block");
    let draft: ExcerptStyleKind[] = [...selected];

    function toggle(kind: ExcerptStyleKind): void {
        if (draft.includes(kind)) {
            if (draft.length <= 1) return;
            draft = draft.filter(k => k !== kind);
        } else {
            draft = EXCERPT_STYLE_ORDER.filter(k => k === kind || draft.includes(k));
        }
    }
</script>

<HomeModalShell
    title={ht("管理摘录来源", "Excerpt Sources")}
    subtitle={ht("仅按需查询已勾选的思源原生格式，不重复抓取书签与标签", "Only selected native formats are queried — fast & focused")}
    compact
    on:close={() => dispatch("close")}
>
    {#each [
        { lbl: ht("行内格式", "Inline Formats"), list: inlineStyles },
        { lbl: ht("块级标注", "Block Formats"), list: blockStyles }
    ] as sec (sec.lbl)}
        <div class="src-section">
            <span class="src-section-lbl">{sec.lbl}</span>
            <div class="src-grid">
                {#each sec.list as st (st)}
                    {@const meta = styleMeta[st]}
                    {@const checked = draft.includes(st)}
                    {@const isOnly = checked && draft.length <= 1}
                    <button
                        type="button"
                        class="src-option"
                        class:active={checked}
                        disabled={isOnly}
                        on:click={() => toggle(st)}
                        title={isOnly ? ht("至少保留 1 个摘录来源", "Keep at least 1 source") : undefined}
                    >
                        <span class="src-opt-top">
                            <span class="src-opt-name">
                                <span class:is-u={st === "u"} class:is-code={st === "code"}>{meta.icon}</span>
                                {ht(meta.zh, meta.en)}
                            </span>
                            <span class="src-check">{checked ? "✓" : ""}</span>
                        </span>
                        <span class="src-sample">
                            {#if st === "mark"}
                                <span class="s-mark">{ht(meta.sampleZh, meta.sampleEn)}</span>
                            {:else if st === "u"}
                                <span class="s-u">{ht(meta.sampleZh, meta.sampleEn)}</span>
                            {:else if st === "text"}
                                <span class="s-color">{ht(meta.sampleZh, meta.sampleEn)}</span>
                            {:else if st === "inline-memo"}
                                <span class="s-memo">{ht(meta.sampleZh, meta.sampleEn)}</span>
                            {:else if st === "code"}
                                <span class="s-code ix-mono">{meta.sampleEn}</span>
                            {:else if st === "kbd"}
                                <span class="s-kbd ix-mono">{meta.sampleEn}</span>
                            {:else}
                                <span class="s-muted">{ht(meta.sampleZh, meta.sampleEn)}</span>
                            {/if}
                        </span>
                    </button>
                {/each}
            </div>
        </div>
    {/each}

    <div class="index-home-modal-footer">
        <span class="src-count">{ht(`已选 ${draft.length} 项（至少保留 1 项）`, `${draft.length} selected (min 1)`)}</span>
        <div class="index-home-actions">
            <button type="button" class="index-pill-btn" on:click={() => dispatch("close")}>{ht("取消", "Cancel")}</button>
            <button type="button" class="index-pill-btn primary" disabled={draft.length === 0} on:click={() => dispatch("save", draft)}>{ht("确定", "Apply")}</button>
        </div>
    </div>
</HomeModalShell>

<style>
    .src-section { display: flex; flex-direction: column; gap: 6px; }
    .src-section-lbl { font-size: 11px; font-weight: 700; color: var(--home-text-sub); }
    .src-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
    .src-option {
        display: flex; flex-direction: column; gap: 5px; padding: 8px 10px;
        border-radius: 9px; border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft); color: var(--home-text-hero);
        text-align: left; cursor: pointer; transition: border-color 0.14s ease, background 0.14s ease;
    }
    .src-option:hover:not(:disabled) { border-color: var(--home-glass-border-strong); background: var(--home-glass-strong); }
    .src-option.active { border-color: var(--index-accent-primary); background: rgba(56, 132, 244, 0.08); }
    .src-option:disabled { cursor: default; opacity: 0.82; }
    .src-opt-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .src-opt-name { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 700; }
    .is-u { text-decoration: underline; text-underline-offset: 2px; font-weight: 700; }
    .is-code { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 10px; font-weight: 700; }
    .src-check {
        width: 16px; height: 16px; border-radius: 5px; border: 1px solid var(--home-glass-border-strong);
        display: inline-flex; align-items: center; justify-content: center;
        font-size: 11px; font-weight: 700; color: #fff;
    }
    .src-option.active .src-check { border-color: var(--index-accent-primary); background: var(--index-accent-primary); }
    .src-sample { font-size: 11px; color: var(--home-text-sub); }
    .s-mark { background: var(--b3-protyle-inline-mark-background, rgba(250, 204, 21, 0.34)); padding: 0 3px; border-radius: 3px; }
    .s-u { border-bottom: 1.5px solid currentColor; }
    .s-color { color: #C2410C; background: rgba(251, 146, 60, 0.16); padding: 0 4px; border-radius: 3px; font-weight: 600; }
    .s-memo { background: var(--b3-card-info-background, rgba(59, 130, 246, 0.14)); border-bottom: 1.5px solid var(--b3-card-info-color, var(--home-season-lake)); padding: 0 3px; }
    .s-code { font-size: 10.5px; padding: 0 4px; border-radius: 4px; border: 1px solid var(--home-glass-divider); background: var(--home-glass-soft); }
    .s-kbd { font-size: 10px; font-weight: 600; padding: 0 5px; border-radius: 4px; border: 1px solid var(--home-glass-border-strong); border-bottom-width: 2px; background: var(--home-glass-soft); }
    .s-muted { opacity: 0.8; }
    .src-count { font-size: 11px; color: var(--home-text-sub); }
</style>
