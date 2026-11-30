<script lang="ts">
    export let commands: any[] = [];
    export let onSelect: (cmd: any) => void;
    export let onClose: (() => void) | undefined = undefined;

    let searchQuery = "";

    $: filteredCommands = commands.filter(cmd =>
        (cmd.name || "").toLowerCase().includes(searchQuery.toLowerCase()) ||
        (cmd.id || "").toLowerCase().includes(searchQuery.toLowerCase()) ||
        (cmd.description || "").toLowerCase().includes(searchQuery.toLowerCase())
    );
</script>

<div class="indexos-selector-shell">
    <!-- 顶部标题栏 -->
    <div class="indexos-selector-header">
        <div class="indexos-selector-title-wrap">
            <span class="indexos-selector-badge">📦</span>
            <div>
                <div class="indexos-selector-title">导入命令</div>
                <div class="indexos-selector-subtitle">从系统内置命令库中选择并添加至命令管理</div>
            </div>
        </div>
        <div class="indexos-selector-header-right">
            <span class="indexos-selector-count">{filteredCommands.length} 项</span>
            {#if onClose}
                <button
                    class="indexos-selector-close"
                    title="关闭"
                    on:click={onClose}
                >
                    ✕
                </button>
            {/if}
        </div>
    </div>

    <!-- 搜索区 -->
    <div class="indexos-selector-search-wrap">
        <div class="indexos-selector-search-box">
            <svg class="indexos-selector-search-icon"><use xlink:href="#iconSearch"></use></svg>
            <input
                type="text"
                class="indexos-selector-search-input"
                placeholder="搜索内置命令名称、ID 或功能描述..."
                bind:value={searchQuery}
            />
            {#if searchQuery}
                <button
                    class="indexos-selector-clear"
                    title="清空搜索"
                    on:click={() => searchQuery = ""}
                >✕</button>
            {/if}
        </div>
    </div>

    <!-- 命令卡片列表 -->
    <div class="indexos-selector-list">
        {#each filteredCommands as cmd}
            {@const isComposite = cmd.id?.startsWith("composite.") || cmd.id?.startsWith("pipeline.")}
            {@const isUser = cmd.id?.startsWith("user.")}
            <button
                type="button"
                class="indexos-selector-card"
                on:click={() => onSelect(cmd)}
            >
                <div class="indexos-selector-card-top">
                    <div class="indexos-selector-card-name-group">
                        <span class="indexos-selector-card-icon {isComposite ? 'is-composite' : ''}">
                            {isComposite ? "🔀" : isUser ? "🤖" : "⚡"}
                        </span>
                        <span class="indexos-selector-card-name">{cmd.name || cmd.id}</span>
                    </div>
                    <code class="indexos-selector-card-id">{cmd.id}</code>
                </div>
                {#if cmd.description}
                    <div class="indexos-selector-card-desc">
                        {cmd.description}
                    </div>
                {/if}
            </button>
        {/each}

        {#if filteredCommands.length === 0}
            <div class="indexos-selector-empty">
                <div style="font-size: 24px; opacity: 0.45;">🔍</div>
                <div>未找到匹配的命令</div>
            </div>
        {/if}
    </div>
</div>

<style>
    .indexos-selector-shell {
        display: flex;
        flex-direction: column;
        height: 100%;
        background: var(--indexos-bg-base, var(--b3-theme-background));
        color: var(--indexos-text-main, var(--b3-theme-on-background));
        box-sizing: border-box;
        overflow: hidden;
    }

    .indexos-selector-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 14px 18px 12px;
        background: var(--indexos-bg-surface, var(--b3-theme-surface));
        border-bottom: 1px solid var(--indexos-border-subtle, var(--b3-border-color));
        flex-shrink: 0;
    }

    .indexos-selector-title-wrap {
        display: flex;
        align-items: center;
        gap: 10px;
    }

    .indexos-selector-badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 32px;
        height: 32px;
        border-radius: 8px;
        background: var(--indexos-accent-badge-bg, rgba(59, 130, 246, 0.12));
        font-size: 16px;
        flex-shrink: 0;
    }

    .indexos-selector-title {
        font-size: 14px;
        font-weight: 700;
        color: var(--indexos-text-main, var(--b3-theme-on-background));
        line-height: 1.25;
    }

    .indexos-selector-subtitle {
        font-size: 11px;
        color: var(--indexos-text-muted, var(--b3-theme-on-surface-light));
        margin-top: 2px;
    }

    .indexos-selector-header-right {
        display: flex;
        align-items: center;
        gap: 10px;
    }

    .indexos-selector-count {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        font-weight: 600;
        padding: 2px 8px;
        border-radius: 999px;
        background: var(--indexos-accent-badge-bg, rgba(59, 130, 246, 0.12));
        color: var(--indexos-accent-badge-text, var(--indexos-accent-primary));
    }

    .indexos-selector-close {
        appearance: none;
        border: 1px solid transparent;
        background: transparent;
        color: var(--indexos-text-muted, var(--b3-theme-on-surface-light));
        width: 26px;
        height: 26px;
        border-radius: 6px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 13px;
        transition: all 0.15s ease;
    }

    .indexos-selector-close:hover {
        background: rgba(220, 38, 38, 0.1);
        color: var(--indexos-status-error, #DC2626);
        border-color: rgba(220, 38, 38, 0.25);
    }

    .indexos-selector-search-wrap {
        padding: 12px 18px 8px;
        flex-shrink: 0;
    }

    .indexos-selector-search-box {
        position: relative;
        display: flex;
        align-items: center;
        background: var(--indexos-bg-card, var(--b3-theme-background));
        border: 1px solid var(--indexos-border-light, var(--b3-border-color));
        border-radius: 8px;
        padding: 0 10px;
        transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }

    .indexos-selector-search-box:focus-within {
        border-color: var(--indexos-accent-primary, #28517F);
        box-shadow: 0 0 0 3px var(--indexos-accent-glow, rgba(59, 130, 246, 0.15));
    }

    .indexos-selector-search-icon {
        width: 14px;
        height: 14px;
        color: var(--indexos-text-muted, var(--b3-theme-on-surface-light));
        fill: currentColor;
        flex-shrink: 0;
        margin-right: 8px;
    }

    .indexos-selector-search-input {
        flex: 1;
        border: none;
        outline: none;
        background: transparent;
        color: var(--indexos-text-main, var(--b3-theme-on-background));
        font-size: 12.5px;
        padding: 8px 0;
        min-width: 0;
    }

    .indexos-selector-clear {
        appearance: none;
        border: none;
        background: transparent;
        color: var(--indexos-text-muted);
        cursor: pointer;
        font-size: 11px;
        padding: 2px 4px;
        border-radius: 4px;
    }

    .indexos-selector-clear:hover {
        color: var(--indexos-text-main);
        background: var(--indexos-bg-highlight);
    }

    .indexos-selector-list {
        flex: 1;
        overflow-y: auto;
        padding: 6px 18px 14px;
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .indexos-selector-card {
        appearance: none;
        text-align: left;
        width: 100%;
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 11px 14px;
        background: var(--indexos-bg-card, var(--b3-theme-background));
        border: 1px solid var(--indexos-border-subtle, var(--b3-border-color));
        border-radius: 8px;
        cursor: pointer;
        transition: all 0.16s ease;
        box-sizing: border-box;
    }

    .indexos-selector-card:hover {
        background: var(--indexos-bg-card-hover, var(--b3-list-hover));
        border-color: var(--indexos-accent-primary, #3B82F6);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.06);
        transform: translateY(-1px);
    }

    .indexos-selector-card-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        width: 100%;
    }

    .indexos-selector-card-name-group {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
    }

    .indexos-selector-card-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 22px;
        height: 22px;
        border-radius: 6px;
        font-size: 12px;
        background: var(--indexos-accent-badge-bg, rgba(59, 130, 246, 0.1));
        flex-shrink: 0;
    }

    .indexos-selector-card-icon.is-composite {
        background: rgba(139, 92, 246, 0.14);
    }

    .indexos-selector-card-name {
        font-weight: 600;
        font-size: 13px;
        color: var(--indexos-text-main, var(--b3-theme-on-background));
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .indexos-selector-card-id {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        padding: 2px 7px;
        border-radius: 5px;
        background: var(--indexos-bg-surface, var(--b3-theme-surface));
        border: 1px solid var(--indexos-border-divider, var(--b3-border-color));
        color: var(--indexos-text-accent, var(--indexos-accent-primary));
        flex-shrink: 0;
    }

    .indexos-selector-card-desc {
        font-size: 11.5px;
        color: var(--indexos-text-muted, var(--b3-theme-on-surface-light));
        line-height: 1.45;
        padding-left: 30px;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
    }

    .indexos-selector-empty {
        flex: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 8px;
        color: var(--indexos-text-muted, var(--b3-theme-on-surface-light));
        font-size: 12.5px;
        padding: 36px 0;
    }
</style>
