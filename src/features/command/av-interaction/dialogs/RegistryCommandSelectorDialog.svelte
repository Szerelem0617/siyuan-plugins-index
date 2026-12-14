<script lang="ts">
    export let commands: any[] = [];
    export let onSelect: (cmd: any) => void;
    export let onClose: (() => void) | undefined = undefined;

    let searchQuery = "";

    const PLUGIN_NATIVE_IDS = new Set([
        "index.insertIndex",
        "index.insertOutline",
        "index.buildDocs",
        "index.createListDatabase"
    ]);

    $: filteredCommands = commands
        .filter(cmd => {
            const q = searchQuery.toLowerCase();
            return (cmd.name || "").toLowerCase().includes(q) ||
                (cmd.id || "").toLowerCase().includes(q) ||
                (cmd.description || "").toLowerCase().includes(q);
        })
        .sort((a, b) => {
            const aNative = PLUGIN_NATIVE_IDS.has(a.id) ? 0 : 1;
            const bNative = PLUGIN_NATIVE_IDS.has(b.id) ? 0 : 1;
            if (aNative !== bNative) return aNative - bNative;
            const aImp = a.alreadyImported ? 1 : 0;
            const bImp = b.alreadyImported ? 1 : 0;
            return aImp - bImp;
        });
</script>

<div class="indexos-modal-shell">
    <div class="indexos-modal-header">
        <div class="fn__flex" style="align-items: center; gap: 10px;">
            <span class="indexos-modal-badge">📦</span>
            <div>
                <div class="indexos-modal-title">导入命令</div>
                <div class="indexos-modal-subtitle">从系统内置命令库中选择并添加</div>
            </div>
        </div>
        <div class="fn__flex" style="align-items: center; gap: 10px;">
            <span class="indexos-modal-pill">{filteredCommands.length} 项</span>
            {#if onClose}
                <button type="button" class="indexos-modal-close" title="关闭" on:click={onClose}>✕</button>
            {/if}
        </div>
    </div>

    <div class="selector-search-wrap">
        <div class="selector-search-box">
            <svg class="selector-search-icon"><use xlink:href="#iconSearch"></use></svg>
            <input
                type="text"
                class="selector-search-input"
                placeholder="搜索内置命令名称、ID 或功能描述..."
                bind:value={searchQuery}
            />
            {#if searchQuery}
                <button type="button" class="selector-clear" title="清空搜索" on:click={() => searchQuery = ""}>✕</button>
            {/if}
        </div>
    </div>

    <div class="selector-list">
        {#each filteredCommands as cmd}
            {@const isComposite = cmd.id?.startsWith("composite.") || cmd.id?.startsWith("pipeline.")}
            {@const isUser = cmd.id?.startsWith("user.")}
            {@const isPluginNative = PLUGIN_NATIVE_IDS.has(cmd.id)}
            {@const isLibrary = !isComposite && !isUser && cmd.tier === "library"}
            <button
                type="button"
                class="selector-card"
                class:is-plugin-native={isPluginNative && !cmd.alreadyImported}
                class:is-imported={cmd.alreadyImported}
                disabled={cmd.alreadyImported}
                on:click={() => !cmd.alreadyImported && onSelect(cmd)}
            >
                <div class="selector-card-top">
                    <div class="fn__flex" style="align-items: center; gap: 8px; min-width: 0;">
                        <span class="selector-card-icon {isComposite ? 'is-composite' : isPluginNative ? 'is-native' : ''}">
                            {isComposite ? "🔀" : isUser ? "🤖" : isPluginNative ? "🌟" : isLibrary ? "🧩" : "⚡"}
                        </span>
                        <span class="selector-card-name">{cmd.name || cmd.id}</span>
                        {#if isPluginNative}
                            <span class="selector-card-tier is-native-pill">插件内置</span>
                        {/if}
                        {#if cmd.alreadyImported}
                            <span class="selector-card-tier is-imported-pill">已添加</span>
                        {:else if isLibrary && !isPluginNative}
                            <span class="selector-card-tier">扩展库</span>
                        {/if}
                    </div>
                    <code class="selector-card-id">{cmd.id}</code>
                </div>
                {#if cmd.description}
                    <div class="selector-card-desc">{cmd.description}</div>
                {/if}
            </button>
        {/each}

        {#if filteredCommands.length === 0}
            <div class="selector-empty">
                <div style="font-size: 24px; opacity: 0.45;">🔍</div>
                <div>未找到匹配的命令</div>
            </div>
        {/if}
    </div>
</div>

<style>
    .selector-search-wrap { padding: 12px 18px 8px; flex-shrink: 0; }
    .selector-search-box {
        display: flex; align-items: center;
        background: var(--indexos-bg-card); border: 1px solid var(--indexos-border-light);
        border-radius: 8px; padding: 0 10px; transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }
    .selector-search-box:focus-within {
        border-color: var(--indexos-accent-primary);
        box-shadow: 0 0 0 3px var(--indexos-accent-glow);
    }
    .selector-search-icon { width: 14px; height: 14px; color: var(--indexos-text-muted); fill: currentColor; flex-shrink: 0; margin-right: 8px; }
    .selector-search-input { flex: 1; border: none; outline: none; background: transparent; color: var(--indexos-text-main); font-size: 12.5px; padding: 8px 0; min-width: 0; }
    .selector-clear { appearance: none; border: none; background: transparent; color: var(--indexos-text-muted); cursor: pointer; font-size: 11px; padding: 2px 4px; border-radius: 4px; }
    .selector-clear:hover { color: var(--indexos-text-main); background: var(--indexos-bg-highlight); }
    .selector-card-tier { font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 4px; background: var(--indexos-bg-highlight); color: var(--indexos-text-muted); flex-shrink: 0; }
    .selector-card-tier.is-imported-pill { background: var(--indexos-accent-badge-bg); color: var(--indexos-accent-primary); }
    .selector-card-tier.is-native-pill { background: color-mix(in srgb, var(--indexos-accent-primary, #3B82F6) 18%, transparent); color: var(--indexos-accent-primary, #3B82F6); }
    .selector-card.is-plugin-native {
        border-color: var(--indexos-accent-primary, #3B82F6);
        background: color-mix(in srgb, var(--indexos-accent-primary, #3B82F6) 9%, var(--indexos-bg-card));
        box-shadow: 0 0 0 1px rgba(59, 130, 246, 0.22), 0 2px 8px rgba(59, 130, 246, 0.12);
    }
    .selector-card.is-imported { opacity: 0.52; cursor: not-allowed; }
    .selector-card.is-imported:hover { background: var(--indexos-bg-card); border-color: var(--indexos-border-subtle); box-shadow: none; transform: none; }
    .selector-list { flex: 1; overflow-y: auto; padding: 6px 18px 14px; display: flex; flex-direction: column; gap: 8px; }
    .selector-card {
        appearance: none; text-align: left; width: 100%;
        display: flex; flex-direction: column; gap: 6px; padding: 11px 14px;
        background: var(--indexos-bg-card); border: 1px solid var(--indexos-border-subtle);
        border-radius: 8px; cursor: pointer; transition: all 0.16s ease; box-sizing: border-box;
    }
    .selector-card:hover {
        background: var(--indexos-bg-card-hover); border-color: var(--indexos-accent-primary);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.06); transform: translateY(-1px);
    }
    .selector-card-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; }
    .selector-card-icon { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 6px; font-size: 12px; background: var(--indexos-accent-badge-bg); flex-shrink: 0; }
    .selector-card-icon.is-composite { background: rgba(124, 58, 237, 0.14); }
    .selector-card-icon.is-native { background: color-mix(in srgb, var(--indexos-accent-primary, #3B82F6) 20%, transparent); }
    .selector-card-name { font-weight: 600; font-size: 13px; color: var(--indexos-text-main); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .selector-card-id { font-family: ui-monospace, monospace; font-size: 11px; padding: 2px 7px; border-radius: 5px; background: var(--indexos-bg-surface); border: 1px solid var(--indexos-border-divider); color: var(--indexos-text-accent); flex-shrink: 0; }
    .selector-card-desc { font-size: 11.5px; color: var(--indexos-text-muted); line-height: 1.45; padding-left: 30px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .selector-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; color: var(--indexos-text-muted); font-size: 12.5px; padding: 36px 0; }
</style>
