<script lang="ts">
    import { onMount, onDestroy } from "svelte";
    import { showMessage } from "siyuan";
    import {
        loadBlockAttributeData,
        updateBlockAttributeValue,
        updateAVCellAttributeValue,
        type BlockAttributeData
    } from "./attribute-model";
    import { activeBlockTracker, type ActiveBlockContext } from "./active-block-tracker";
    import { supertagAVProjector } from "../projection/supertag-av-projector";
    import BaseAttributesTab from "./BaseAttributesTab.svelte";
    import GovernedAttributesTab from "./GovernedAttributesTab.svelte";

    let currentContext: ActiveBlockContext | null = null;
    let blockId: string = "";
    let loading = false;
    let data: BlockAttributeData | null = null;
    let governedExpanded = true;
    let baseExpanded = false;

    let saveStatus = "✓ 实时同步就绪";
    let saveStatusTimer: any = null;

    let unsubscribeTracker: (() => void) | null = null;

    onMount(() => {
        activeBlockTracker.init();
        unsubscribeTracker = activeBlockTracker.subscribe(async (ctx) => {
            currentContext = ctx;
            if (ctx && ctx.blockId !== blockId) {
                blockId = ctx.blockId;
                await reloadData();
            }
        });
    });

    onDestroy(() => {
        if (unsubscribeTracker) {
            unsubscribeTracker();
        }
        activeBlockTracker.clearHighlight();
    });

    async function reloadData() {
        if (!blockId) {
            data = null;
            loading = false;
            return;
        }
        loading = true;
        try {
            data = await loadBlockAttributeData(blockId);
        } catch (e) {
            console.error("[DockInspector] 加载属性异常:", e);
        } finally {
            loading = false;
        }
    }

    function triggerSaveFeedback() {
        saveStatus = "💾 正在同步...";
        if (saveStatusTimer) clearTimeout(saveStatusTimer);
        saveStatusTimer = setTimeout(() => {
            saveStatus = "✓ 已自动实时同步";
        }, 500);
    }

    async function handleBlockFieldChange(attrKey: string, attrValue: string) {
        if (!blockId) return;
        triggerSaveFeedback();
        await updateBlockAttributeValue(blockId, attrKey, attrValue);
        if (data?.projectionInfo?.isProjected) {
            supertagAVProjector.notifyFrontendToRerender(data.projectionInfo.tableName || "", blockId);
        }
    }

    async function handleAVCellChange(avId: string, keyId: string, itemId: string, newValue: string, colType: string) {
        triggerSaveFeedback();
        await updateAVCellAttributeValue(avId, keyId, itemId, newValue, colType);
    }

    function copyText(txt: string, tip = "已复制") {
        if (!txt) return;
        navigator.clipboard.writeText(txt).then(() => {
            showMessage(`✓ ${tip}`);
        }).catch(() => {
            showMessage(txt);
        });
    }

    function copyBlockId() {
        copyText(blockId, "块 ID 已复制");
    }

    function getFriendlyTypeName(t: string): string {
        switch (t) {
            case "NodeDocument": return "📄 文档";
            case "NodeListItem": return "📝 列表项";
            case "NodeList": return "📋 列表";
            case "NodeHeading": return "🔖 标题";
            case "NodeParagraph": return "¶ 段落";
            case "NodeBlockquote": return "💬 引述";
            case "NodeCodeBlock": return "💻 代码块";
            case "NodeSuperBlock": return "📦 超级块";
            case "NodeAttributeView": return "⚡ 数据库";
            default: return t ? t.replace("Node", "") : "块";
        }
    }
</script>

<div class="index-dock-inspector index-dock-shell">
    <!-- 顶栏：品牌标识 + 当前块上下文感知（与快捷面板同款风格） -->
    <div class="index-dock-header">
        <div class="index-dock-brand">
            <span class="index-dock-brand-badge">INDEX</span>
            <span class="index-dock-brand-text">属性面板</span>
        </div>
        <div class="context-banner">
            <span class="block-type-chip">{getFriendlyTypeName(currentContext?.blockType || data?.blockType || 'NodeBlock')}</span>
            {#if currentContext?.textSnippet}
                <span class="block-snippet" title={currentContext.textSnippet}>
                    {currentContext.textSnippet}
                </span>
            {/if}
        </div>

        {#if blockId}
            <div class="meta-subline">
                <span class="meta-block-id" role="button" tabindex="0" title="点击复制 Block ID" on:click={() => copyBlockId()} on:keydown={e => e.key === 'Enter' && copyBlockId()}>
                    ID: {blockId.slice(0, 14)}...
                </span>
                {#if data?.projectionInfo?.isProjected}
                    <span class="meta-proj-badge">⚡ 虚拟投影已就绪</span>
                {/if}
            </div>
        {/if}
    </div>

    <!-- 内容滚动区（标签属性优先展示，与基础属性均支持折叠） -->
    <div class="dock-body">
        {#if loading && blockId}
            <div class="loading-wrap">
                <div class="spinner"></div>
                <span>正在读取属性...</span>
            </div>
        {:else if !blockId}
            <div class="index-empty-state">
                <span style="font-size: 20px; opacity: 0.3;">🎯</span>
                <span>请选中块或页面来查看属性</span>
            </div>
        {:else if data}
            <div class="accordion-section">
                <button
                    type="button"
                    class="index-dock-section-head"
                    on:click={() => governedExpanded = !governedExpanded}
                >
                    <span class="accordion-title">🏷️ 标签属性</span>
                    <span class="accordion-arrow">{governedExpanded ? "▾" : "▸"}</span>
                </button>
                {#if governedExpanded}
                    <div class="accordion-content">
                        <GovernedAttributesTab
                            {blockId}
                            {data}
                            onBlockFieldChange={handleBlockFieldChange}
                            onAVCellChange={handleAVCellChange}
                            onReload={reloadData}
                        />
                    </div>
                {/if}
            </div>

            <div class="accordion-section">
                <button
                    type="button"
                    class="index-dock-section-head"
                    on:click={() => baseExpanded = !baseExpanded}
                >
                    <span class="accordion-title">⚙️ 基础属性</span>
                    <span class="accordion-arrow">{baseExpanded ? "▾" : "▸"}</span>
                </button>
                {#if baseExpanded}
                    <div class="accordion-content">
                        <BaseAttributesTab
                            {blockId}
                            {data}
                            onFieldChange={handleBlockFieldChange}
                            onReload={reloadData}
                        />
                    </div>
                {/if}
            </div>
        {:else}
            <div class="index-empty-state">
                <span style="font-size: 20px; opacity: 0.5;">⚠️</span>
                <span>属性加载失败，请重新选中块或页面</span>
            </div>
        {/if}
    </div>

    <!-- 底部状态指示栏 -->
    <div class="dock-footer">
        <span class="status-indicator">{saveStatus}</span>
    </div>
</div>

<style>
    .index-dock-inspector {
        user-select: text;
    }

    .context-banner {
        display: flex;
        align-items: center;
        gap: 6px;
        overflow: hidden;
    }

    .block-type-chip {
        font-size: 11px;
        font-weight: 700;
        background: var(--index-accent-badge-bg, rgba(59, 130, 246, 0.15));
        color: var(--index-accent-badge-text, #28517F);
        padding: 2px 6px;
        border-radius: 4px;
        white-space: nowrap;
        flex-shrink: 0;
    }

    .block-snippet {
        font-size: 11px;
        color: var(--index-text-muted, var(--b3-theme-on-surface-light));
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .meta-subline {
        display: flex;
        align-items: center;
        justify-content: space-between;
    }

    .meta-block-id {
        font-size: 10px;
        font-family: ui-monospace, monospace;
        color: var(--index-text-muted, var(--b3-theme-on-surface-light));
        cursor: pointer;
    }

    .meta-block-id:hover {
        color: var(--index-accent-primary, #3B82F6);
    }

    .meta-proj-badge {
        font-size: 9px;
        background: rgba(16, 185, 129, 0.12);
        color: var(--index-status-success, #059669);
        padding: 1px 4px;
        border-radius: 3px;
        font-weight: 600;
    }

    .accordion-section {
        border: 1px solid var(--index-border-light, var(--b3-border-color));
        border-radius: 6px;
        background: var(--index-bg-card, var(--b3-theme-background));
        overflow: hidden;
        flex-shrink: 0;
    }

    .accordion-arrow {
        font-size: 11px;
        color: var(--index-text-muted, var(--b3-theme-on-surface-light));
    }

    .accordion-content {
        padding: 6px 8px 8px;
        border-top: 1px solid var(--index-border-divider, var(--b3-border-color));
        background: var(--index-bg-card, var(--b3-theme-background));
    }

    .dock-body {
        flex: 1;
        overflow-y: auto;
        padding: 8px 10px;
        min-height: 0;
        display: flex;
        flex-direction: column;
        gap: 10px;
    }

    .loading-wrap {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        padding: 30px 0;
        gap: 8px;
        color: var(--b3-theme-on-surface-light);
    }

    .spinner {
        width: 20px;
        height: 20px;
        border: 2px solid rgba(59, 130, 246, 0.2);
        border-top-color: var(--index-accent-primary, #3B82F6);
        border-radius: 50%;
        animation: spin 0.8s linear infinite;
    }

    @keyframes spin {
        to { transform: rotate(360deg); }
    }

    .dock-footer {
        padding: 4px 10px;
        background: var(--index-bg-base, var(--b3-theme-surface));
        border-top: 1px solid var(--index-border-light, var(--b3-border-color));
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 10px;
        color: var(--b3-theme-on-surface-light);
        flex-shrink: 0;
    }

    .status-indicator {
        opacity: 0.8;
    }

    /* 子组件中的原生思源控件统一覆盖为插件配色 */
    .index-dock-inspector :global(.b3-text-field) {
        background-color: var(--index-bg-container, var(--b3-theme-background)) !important;
        color: var(--index-text-main, var(--b3-theme-on-background)) !important;
        border: 1px solid var(--index-border-light, var(--b3-border-color)) !important;
        border-radius: 5px;
        box-shadow: none;
        box-sizing: border-box;
    }

    .index-dock-inspector :global(.b3-text-field:focus) {
        border-color: var(--index-accent-primary, #3B82F6);
        box-shadow: 0 0 0 2px var(--index-accent-glow, rgba(59, 130, 246, 0.2));
        outline: none;
    }

    .index-dock-inspector :global(.b3-button--primary) {
        background: var(--index-accent-primary, #28517F);
        color: var(--index-btn-primary-text, #FFFFFF);
        border: 1px solid var(--index-accent-primary, #28517F);
        border-radius: 5px;
    }

    .index-dock-inspector :global(.b3-button--primary:hover) {
        background: var(--index-accent-hover, #1E40AF);
        border-color: var(--index-accent-hover, #1E40AF);
    }

    .index-dock-inspector :global(.b3-button--text) {
        color: var(--index-text-muted, var(--b3-theme-on-surface-light));
    }

    .index-dock-inspector :global(.b3-button--text:hover) {
        color: var(--index-accent-primary, #3B82F6);
        background: var(--index-bg-highlight);
    }

    .index-dock-inspector :global(.b3-switch:checked) {
        background-color: var(--index-accent-primary, #3B82F6);
    }
</style>
