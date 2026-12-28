<script lang="ts">
    import { PLUGIN_NATIVE_COMMAND_IDS } from "../../registry/builtin";

    export let commands: any[] = [];
    export let onSelect: (cmd: any) => void;
    export let onClose: (() => void) | undefined = undefined;

    let searchQuery = "";

    $: filteredCommands = commands
        .filter(cmd => {
            const q = searchQuery.toLowerCase();
            return (cmd.name || "").toLowerCase().includes(q) ||
                (cmd.id || "").toLowerCase().includes(q) ||
                (cmd.description || "").toLowerCase().includes(q);
        })
        .sort((a, b) => {
            const aNative = PLUGIN_NATIVE_COMMAND_IDS.has(a.id) ? 0 : 1;
            const bNative = PLUGIN_NATIVE_COMMAND_IDS.has(b.id) ? 0 : 1;
            if (aNative !== bNative) return aNative - bNative;
            const aImp = a.alreadyImported ? 1 : 0;
            const bImp = b.alreadyImported ? 1 : 0;
            return aImp - bImp;
        });
</script>

<div class="index-modal-shell">
    <div class="index-modal-header">
        <div class="fn__flex" style="align-items: center; gap: 10px;">
            <span class="index-modal-badge">📦</span>
            <div>
                <div class="index-modal-title">导入命令</div>
                <div class="index-modal-subtitle">从系统内置命令库中选择并添加</div>
            </div>
        </div>
        <div class="fn__flex" style="align-items: center; gap: 10px;">
            <span class="index-modal-pill">{filteredCommands.length} 项</span>
            {#if onClose}
                <button type="button" class="index-modal-close" title="关闭" on:click={onClose}>✕</button>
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
            {@const isPluginNative = PLUGIN_NATIVE_COMMAND_IDS.has(cmd.id)}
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
    .selector-card-tier { font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 4px; background: var(--index-bg-highlight); color: var(--index-text-muted); flex-shrink: 0; }
    .selector-card-tier.is-imported-pill { background: var(--index-accent-badge-bg); color: var(--index-accent-primary); }
    .selector-card-tier.is-native-pill { background: color-mix(in srgb, var(--index-accent-primary, #3B82F6) 18%, transparent); color: var(--index-accent-primary, #3B82F6); }
    .selector-card.is-plugin-native {
        border-color: var(--index-accent-primary, #3B82F6);
        background: color-mix(in srgb, var(--index-accent-primary, #3B82F6) 9%, var(--index-bg-card));
        box-shadow: 0 0 0 1px rgba(59, 130, 246, 0.22), 0 2px 8px rgba(59, 130, 246, 0.12);
    }
    .selector-card.is-imported { opacity: 0.52; cursor: not-allowed; }
    .selector-card.is-imported:hover { background: var(--index-bg-card); border-color: var(--index-border-subtle); box-shadow: none; transform: none; }
    .selector-card-icon.is-composite { background: rgba(124, 58, 237, 0.14); }
    .selector-card-icon.is-native { background: color-mix(in srgb, var(--index-accent-primary, #3B82F6) 20%, transparent); }
</style>
