/**
 * widget-registry.ts
 *
 * Index 嵌入式组件挂载底座（基于思源 3.9+ 原生 NodeCustomBlock）：
 * 注册 plugin.customBlockRenders，由思源内核托管事件隔离、生命周期回收与 .sy 持久化。
 */

import { fetchSyncPost, showMessage, type App, type Plugin } from "siyuan";

export interface IndexWidgetMountContext {
    app: App;
    blockId: string;
    content: string;
    setContent?: (next: string) => boolean;
}

export interface IndexWidgetInstance {
    refresh?: () => void | Promise<void>;
    destroy: () => void;
}

export interface IndexWidgetDef {
    id: string;
    name: string;
    defaultContent?: string;
    mount: (container: HTMLElement, ctx: IndexWidgetMountContext) => IndexWidgetInstance;
}

export class HomepageWidgetManager {
    private plugin: Plugin;
    private defs = new Map<string, IndexWidgetDef>();
    private activeInstances = new Set<IndexWidgetInstance>();
    private refreshTimer: ReturnType<typeof setTimeout> | null = null;
    private onHomeContentPersisted?: () => void;
    public readonly supportsNativeCustomBlock: boolean;

    constructor(
        plugin: Plugin,
        options?: {
            onHomeContentPersisted?: () => void;
        }
    ) {
        this.plugin = plugin;
        this.onHomeContentPersisted = options?.onHomeContentPersisted;
        this.supportsNativeCustomBlock = "customBlockRenders" in (plugin as any);
    }

    public register(def: IndexWidgetDef): void {
        this.defs.set(def.id, def);

        if (this.supportsNativeCustomBlock) {
            const renders = ((this.plugin as any).customBlockRenders ||= {});
            renders[def.id] = {
                render: ({ element, content, setContent }: {
                    element: HTMLElement;
                    content: string;
                    setContent: (next: string) => boolean;
                }) => {
                    const blockEl = element.closest<HTMLElement>("[data-node-id]");
                    const blockId = blockEl?.getAttribute("data-node-id") || "";
                    const persistContent = (next: string): boolean => {
                        const isInHome = Boolean(blockEl?.closest('.protyle[data-index-home="true"]'));
                        if (setContent(next)) {
                            if (isInHome) this.onHomeContentPersisted?.();
                            return true;
                        }
                        // 主页处于原生只读锁定时，Protyle 会拦截前端 setContent；
                        // 对于快捷方式、倒计时、习惯打卡等组件内日常交互，直接通过内核 updateBlock 落盘（保持文档锁定态不变）
                        const isLockedHome = Boolean(
                            blockId &&
                            blockEl?.closest('.protyle[data-index-home="true"][data-index-home-locked="true"]')
                        );
                        if (!isLockedHome) return false;
                        void fetchSyncPost("/api/block/updateBlock", {
                            id: blockId,
                            dataType: "markdown",
                            data: this.buildWidgetMarkdown(def.id, next)
                        }).then((res) => {
                            if (res?.code === 0) {
                                this.onHomeContentPersisted?.();
                            } else {
                                showMessage(`保存主页组件失败：${res?.msg || "当前工作区可能为只读"}`, 3000, "error");
                            }
                        });
                        return true;
                    };
                    const inst = def.mount(element, {
                        app: this.plugin.app,
                        blockId,
                        content,
                        setContent: persistContent
                    });
                    this.activeInstances.add(inst);
                    return () => {
                        this.activeInstances.delete(inst);
                        inst.destroy();
                    };
                }
            };
        }
    }

    public destroy(): void {
        if (this.refreshTimer) {
            clearTimeout(this.refreshTimer);
            this.refreshTimer = null;
        }
        if (this.supportsNativeCustomBlock && (this.plugin as any).customBlockRenders) {
            for (const id of this.defs.keys()) {
                delete (this.plugin as any).customBlockRenders[id];
            }
        }
        for (const inst of Array.from(this.activeInstances)) {
            inst.destroy();
        }
        this.activeInstances.clear();
        this.defs.clear();
    }

    public scheduleRefreshAll(): void {
        if (this.activeInstances.size === 0) return;
        if (this.refreshTimer) clearTimeout(this.refreshTimer);
        this.refreshTimer = setTimeout(() => {
            this.refreshTimer = null;
            for (const inst of this.activeInstances) {
                void inst.refresh?.();
            }
        }, 350);
    }

    public buildWidgetMarkdown(widgetId: string, content?: string): string {
        const def = this.defs.get(widgetId);
        const payload = content ?? def?.defaultContent ?? "{}";
        return `;;;${this.plugin.name}/${widgetId}\n${payload}\n;;;`;
    }
}
