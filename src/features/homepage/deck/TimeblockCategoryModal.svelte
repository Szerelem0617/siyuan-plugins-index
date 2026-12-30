<script lang="ts">
    import { createEventDispatcher, onDestroy } from "svelte";
    import HomeModalShell from "../HomeModalShell.svelte";
    import { searchWorkspaceDocuments, type WorkspaceDocSummary } from "../home-queries";
    import { parseSiYuanBlockId } from "../home-actions";
    import { ht } from "../home-ui";
    import {
        cloneCategories,
        type TimePlanCatCode,
        type TimePlanCategory
    } from "../home-timeplan";

    export let weekKey: string;
    export let weekRangeLabel: string;
    export let categories: TimePlanCategory[] = [];

    const dispatch = createEventDispatcher<{
        close: void;
        save: TimePlanCategory[];
    }>();

    let draftCategories: TimePlanCategory[] = cloneCategories(categories);
    let searchingCatCode: TimePlanCatCode | null = null;
    let searchQuery = "";
    let searchResults: WorkspaceDocSummary[] = [];
    let searchTimer: ReturnType<typeof setTimeout> | null = null;

    function startBindSearch(code: TimePlanCatCode): void {
        searchingCatCode = code;
        searchQuery = "";
        searchResults = [];
        void runDocSearch("");
    }

    async function runDocSearch(q: string): Promise<void> {
        searchResults = await searchWorkspaceDocuments(q, 6);
    }

    function handleSearchInput(ev: Event): void {
        const val = (ev.currentTarget as HTMLInputElement).value;
        searchQuery = val;
        if (searchTimer) clearTimeout(searchTimer);
        searchTimer = setTimeout(() => { void runDocSearch(val); }, 160);
    }

    function bindTargetToDraft(code: TimePlanCatCode, targetId: string, targetTitle: string): void {
        draftCategories = draftCategories.map(c =>
            c.code === code ? { ...c, targetId, targetTitle } : c
        );
        searchingCatCode = null;
        searchQuery = "";
        searchResults = [];
    }

    function tryBindRawBlockId(code: TimePlanCatCode): void {
        const parsed = parseSiYuanBlockId(searchQuery);
        if (!parsed) return;
        bindTargetToDraft(code, parsed, parsed);
    }

    function unbindDraftTarget(code: TimePlanCatCode): void {
        draftCategories = draftCategories.map(c => {
            if (c.code !== code) return c;
            const { targetId: _id, targetTitle: _title, ...rest } = c;
            return rest;
        });
    }

    onDestroy(() => {
        if (searchTimer) clearTimeout(searchTimer);
    });
</script>

<HomeModalShell
    title={ht(`配置 ${weekKey}（${weekRangeLabel}）分类`, `Configure ${weekKey} Categories`)}
    on:close={() => dispatch("close")}
>
    <div class="tb-cfg-scope-note">
        {ht("修改仅作用于当前周，历史周的颜色含义与统计完全保留；未来新的一周会自动继承最近一周的配置。", "Changes only apply to this week; past weeks keep their original labels & links.")}
    </div>

    <div class="tb-cfg-list">
        {#each draftCategories as cat (cat.code)}
            <div class="tb-cfg-row">
                <input type="color" class="tb-cfg-color" bind:value={cat.color} title={ht("自定义颜色", "Pick color")} />
                <input type="text" class="index-glass-input tb-cfg-label" maxlength="14" bind:value={cat.label} placeholder={ht("分类名称", "Category label")} />

                {#if cat.targetId}
                    <div class="tb-cfg-bound">
                        <span class="tb-cfg-bound-name" title={`${cat.targetTitle} (${cat.targetId})`}>
                            📄 {cat.targetTitle || cat.targetId}
                        </span>
                        <button type="button" class="tb-cfg-clear" on:click={() => unbindDraftTarget(cat.code)} title={ht("取消绑定", "Unbind")}>×</button>
                    </div>
                {:else}
                    <button type="button" class="tb-cfg-bind-btn" on:click={() => startBindSearch(cat.code)}>
                        {ht("🔗 绑定页面/块", "🔗 Link doc/block")}
                    </button>
                {/if}
            </div>

            {#if searchingCatCode === cat.code}
                <div class="tb-bind-picker">
                    <div class="tb-bind-input-row">
                        <input
                            type="text"
                            class="index-glass-input tb-bind-input"
                            placeholder={ht("搜索文档标题，或直接粘贴思源块 ID / siyuan:// 链接…", "Search doc title or paste SiYuan block ID…")}
                            value={searchQuery}
                            on:input={handleSearchInput}
                            on:keydown={(ev) => { if (ev.key === "Enter") { ev.preventDefault(); tryBindRawBlockId(cat.code); } }}
                        />
                        {#if parseSiYuanBlockId(searchQuery)}
                            <button type="button" class="index-pill-btn primary tb-bind-ok" on:click={() => tryBindRawBlockId(cat.code)}>
                                {ht("绑定块", "Bind ID")}
                            </button>
                        {/if}
                        <button type="button" class="tb-cfg-clear" on:click={() => { searchingCatCode = null; }} title={ht("关闭", "Close")}>×</button>
                    </div>
                    {#if searchResults.length > 0}
                        <div class="tb-bind-results">
                            {#each searchResults as doc (doc.id)}
                                <button type="button" class="tb-bind-option" on:click={() => bindTargetToDraft(cat.code, doc.id, doc.title)}>
                                    <span class="tb-bind-opt-title">{doc.title}</span>
                                    <span class="tb-bind-opt-meta">{doc.notebookName}{doc.hpath}</span>
                                </button>
                            {/each}
                        </div>
                    {/if}
                </div>
            {/if}
        {/each}
    </div>

    <div class="index-home-modal-footer end">
        <button type="button" class="index-pill-btn" on:click={() => dispatch("close")}>{ht("取消", "Cancel")}</button>
        <button type="button" class="index-pill-btn primary" on:click={() => dispatch("save", draftCategories)}>{ht("保存本周配置", "Save Week")}</button>
    </div>
</HomeModalShell>

<style>
    .tb-cfg-scope-note {
        padding: 7px 10px; border-radius: 7px; background: var(--home-glass-soft);
        border: 1px solid var(--home-glass-divider); font-size: 11.5px; color: var(--home-text-sub); line-height: 1.45;
    }
    .tb-cfg-list { display: flex; flex-direction: column; gap: 8px; }
    .tb-cfg-row { display: flex; align-items: center; gap: 8px; }
    .tb-cfg-color { width: 26px; height: 26px; padding: 1px; border-radius: 6px; border: 1px solid var(--home-glass-border); background: var(--home-glass-soft); cursor: pointer; flex-shrink: 0; }
    .tb-cfg-label { width: 116px; flex-shrink: 0; height: 28px; padding: 0 8px; font-size: 12px; }
    .tb-cfg-bound {
        flex: 1; min-width: 0; display: inline-flex; align-items: center; justify-content: space-between;
        gap: 6px; height: 28px; padding: 0 8px; border-radius: 7px; border: 1px solid var(--home-glass-border);
        background: var(--home-glass-soft); font-size: 11.5px; color: var(--home-text-hero);
    }
    .tb-cfg-bound-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tb-cfg-bind-btn {
        flex: 1; height: 28px; padding: 0 10px; border-radius: 7px; border: 1px dashed var(--home-glass-border-strong);
        background: var(--home-glass-soft); color: var(--home-text-sub); font-size: 11.5px; font-weight: 600; text-align: left; cursor: pointer;
    }
    .tb-cfg-bind-btn:hover { border-style: solid; border-color: var(--index-accent-primary); color: var(--index-accent-primary); background: var(--home-glass-strong); }
    .tb-cfg-clear { width: 20px; height: 20px; padding: 0; border: none; border-radius: 4px; background: transparent; color: var(--home-text-sub); font-size: 14px; cursor: pointer; flex-shrink: 0; }
    .tb-cfg-clear:hover { color: var(--index-status-error); background: rgba(220, 38, 38, 0.12); }
    .tb-bind-picker { display: flex; flex-direction: column; gap: 6px; padding: 8px; border-radius: 8px; border: 1px solid var(--home-glass-border); background: var(--home-glass-soft); }
    .tb-bind-input-row { display: flex; align-items: center; gap: 6px; }
    .tb-bind-input { flex: 1; min-width: 0; height: 28px; padding: 0 8px; font-size: 12px; }
    .tb-bind-ok { height: 26px; padding: 0 10px; font-size: 11px; }
    .tb-bind-results { display: flex; flex-direction: column; gap: 3px; max-height: 150px; overflow-y: auto; }
    .tb-bind-option {
        display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 8px;
        border-radius: 6px; border: 1px solid transparent; background: var(--home-glass-strong);
        color: var(--home-text-hero); font-size: 11.5px; text-align: left; cursor: pointer;
    }
    .tb-bind-option:hover { border-color: var(--index-accent-primary); }
    .tb-bind-opt-title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tb-bind-opt-meta { font-size: 10.5px; color: var(--home-text-sub); max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex-shrink: 0; }
</style>
