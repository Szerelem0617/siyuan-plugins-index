/**
 * widget-registry.ts
 *
 * IndexOS 嵌入式组件挂载底座（基于思源 3.9+ 原生 NodeCustomBlock）：
 * - 注册 plugin.customBlockRenders，由思源内核托管事件隔离、生命周期回收与 .sy 持久化；
 * - 仅当当前激活文档为已绑定主页时，将可选组件置顶注册到 `/` 斜杠菜单；切离主页即清空，零全局污染。
 */

import { fetchSyncPost, showMessage, type App, type Plugin } from "siyuan";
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
    slashFilters?: string[];
    defaultContent?: string;
    mount: (container: HTMLElement, ctx: IndexOSWidgetMountContext) => IndexOSWidgetInstance;
}

export class HomepageWidgetManager {
    private plugin: Plugin;
    private defs = new Map<string, IndexOSWidgetDef>();
    private activeInstances = new Set<IndexOSWidgetInstance>();
    private refreshTimer: ReturnType<typeof setTimeout> | null = null;
    private slashActive = false;
    private onHomeContentPersisted?: () => void;
    public readonly supportsNativeCustomBlock: boolean;

    constructor(plugin: Plugin, options?: { onHomeContentPersisted?: () => void }) {
        this.plugin = plugin;
        this.onHomeContentPersisted = options?.onHomeContentPersisted;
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
                    const persistContent = (next: string): boolean => {
                        const isInHome = Boolean(blockEl?.closest('.protyle[data-indexos-home="true"]'));
                        if (setContent(next)) {
                            if (isInHome) this.onHomeContentPersisted?.();
                            return true;
                        }
                        // 主页处于原生只读锁定时，Protyle 会拦截前端 setContent；
                        // 对于快捷方式、倒计时、习惯打卡等组件内日常交互，直接通过内核 updateBlock 落盘（保持文档锁定态不变）
                        const isLockedHome = Boolean(
                            blockId &&
                            blockEl?.closest('.protyle[data-indexos-home="true"][data-indexos-home-locked="true"]')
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

        if (this.slashActive) {
            this.pushSlashCommands();
        }
    }

    /**
     * 仅在主页文档激活时置顶暴露组件斜杠命令；切离主页时立即清空。
     */
    public setHomeSlashActive(active: boolean): void {
        if (this.slashActive === active) return;
        this.slashActive = active;
        if (active) {
            this.pushSlashCommands();
        } else {
            updateHomepageSlashCommands([]);
        }
    }

    private pushSlashCommands(): void {
        const cmds = Array.from(this.defs.values())
            .filter(def => Array.isArray(def.slashFilters) && def.slashFilters.length > 0)
            .map((def) => ({
                filter: def.slashFilters!,
                html: `<div class="b3-list-item__first"><span class="b3-list-item__text">◈ ${def.name}</span><span class="b3-list-item__meta">主页组件</span></div>`,
                id: `indexos-home-widget-${def.id}`,
                callback: (protyle: any) => {
                    if (!this.supportsNativeCustomBlock) {
                        showMessage("主页组件需要思源笔记 v3.9 及以上版本", 3000, "error");
                        return;
                    }
                    protyle.insert(this.buildWidgetMarkdown(def.id), true, true);
                }
            }));
        updateHomepageSlashCommands(cmds);
    }

    public destroy(): void {
        if (this.refreshTimer) {
            clearTimeout(this.refreshTimer);
            this.refreshTimer = null;
        }
        this.slashActive = false;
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
}
