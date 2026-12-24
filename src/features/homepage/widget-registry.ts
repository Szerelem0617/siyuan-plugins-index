/**
 * widget-registry.ts
 *
 * IndexOS 嵌入式组件挂载底座（基于思源 3.9+ 原生 NodeCustomBlock）：
 * 直接注册 plugin.customBlockRenders，由思源内核托管事件隔离、生命周期回收与 .sy 持久化。
 */

import { showMessage, type App, type Plugin } from "siyuan";
import { updateHomepageSlashCommands } from "../../core/slash";

export interface IndexOSWidgetMountContext {
    app: App;
    blockId: string;
    content: string;
    setContent?: (next: string) => boolean;
}

export interface IndexOSWidgetInstance {
    refresh?: () => void | Promise<void>;
    destroy: () => void;
}

export interface IndexOSWidgetDef {
    id: string;
    name: string;
    description: string;
    slashFilters: string[];
    defaultContent?: string;
    mount: (container: HTMLElement, ctx: IndexOSWidgetMountContext) => IndexOSWidgetInstance;
}

export class HomepageWidgetManager {
    private plugin: Plugin;
    private defs = new Map<string, IndexOSWidgetDef>();
    private activeInstances = new Set<IndexOSWidgetInstance>();
    private refreshTimer: ReturnType<typeof setTimeout> | null = null;
    public readonly supportsNativeCustomBlock: boolean;

    constructor(plugin: Plugin) {
        this.plugin = plugin;
        this.supportsNativeCustomBlock = "customBlockRenders" in (plugin as any);
    }

    public register(def: IndexOSWidgetDef): void {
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
                    const inst = def.mount(element, {
                        app: this.plugin.app,
                        blockId,
                        content,
                        setContent
                    });
                    this.activeInstances.add(inst);
                    return () => {
                        this.activeInstances.delete(inst);
                        inst.destroy();
                    };
                }
            };
        }

        this.syncSlashCommands();
    }

    private syncSlashCommands(): void {
        const cmds = Array.from(this.defs.values()).map((def) => ({
            filter: def.slashFilters,
            html: `<div class="b3-list-item__first"><span class="b3-list-item__text">◈ ${def.name}</span><span class="b3-list-item__meta">IndexOS</span></div>`,
            id: `indexos-widget-${def.id}`,
            callback: (protyle: any) => {
                this.insertWidgetViaSlash(protyle, def);
            }
        }));
        updateHomepageSlashCommands(cmds);
    }

    public destroy(): void {
        if (this.refreshTimer) {
            clearTimeout(this.refreshTimer);
            this.refreshTimer = null;
        }
        updateHomepageSlashCommands([]);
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

    private insertWidgetViaSlash(protyle: any, def: IndexOSWidgetDef): void {
        if (!this.supportsNativeCustomBlock) {
            showMessage("IndexOS 嵌入式组件需要思源笔记 v3.9 及以上版本", 3000, "error");
            return;
        }
        protyle.insert(this.buildWidgetMarkdown(def.id), true, true);
    }
}
