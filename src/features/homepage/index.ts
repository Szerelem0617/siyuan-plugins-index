/**
 * homepage/index.ts
 *
 * IndexOS 原生主页与嵌入式组件模块入口（严格随 devMode 启停，仅面向思源 v3.9+ NodeCustomBlock）：
 * 1. 幂等确保 #root 超级标签存在（绝不覆盖用户已有规则与配置）；
 * 2. 注册三大水滴清透组件：home-hero（搜索与快捷方式）、root-board（#root 根空间看板）、recent-focus（最近编辑与书签）；
 * 3. 管理原生主页绑定、页面级清透主题接管与顶栏一键跳转，并监听文档与属性变更自动刷新组件。
 */

import { fetchSyncPost, showMessage, type Plugin } from "siyuan";
import { supertagStore } from "../unified-attributes/store/supertag-store";
import { refreshSupertagRegistry } from "../command/utils/sync-service";
import { HomepageWidgetManager } from "./widget-registry";
import {
    HOME_HERO_WIDGET_ID,
    NativeHomeController,
    RECENT_FOCUS_WIDGET_ID,
    ROOT_BOARD_WIDGET_ID
} from "./native-home-controller";
import { ROOT_SUPERTAG_NAME } from "./root-data-source";
import HomeHeroWidget from "./HomeHeroWidget.svelte";
import RootBoardWidget from "./RootBoardWidget.svelte";
import RecentFocusWidget from "./RecentFocusWidget.svelte";

let activePlugin: Plugin | null = null;
let widgetManager: HomepageWidgetManager | null = null;
let homeController: NativeHomeController | null = null;
let wsHandler: ((event: any) => void) | null = null;
let protyleThemeHandler: (() => void) | null = null;

function hasAttrOp(detail: any): boolean {
    const txList = Array.isArray(detail?.data) ? detail.data : [detail?.data];
    for (const tx of txList) {
        const ops = tx?.doOperations || (Array.isArray(tx) ? tx : []);
        if (!Array.isArray(ops)) continue;
        for (const op of ops) {
            if (op?.action === "setAttrs") return true;
        }
    }
    return false;
}

async function ensureRootSupertag(): Promise<void> {
    await supertagStore.init();
    if (supertagStore.get(ROOT_SUPERTAG_NAME)) return;
    supertagStore.ensure(ROOT_SUPERTAG_NAME, {
        enabled: true,
        isBuiltin: false,
        scope: "entity",
        description: "强结构空间根文档（用于 IndexOS 原生主页聚合与整棵子树规则总控）",
        schema: [
            {
                name: "domain",
                slug: "domain",
                type: "text",
                description: "所属领域标识（如 教研 / 项目 / 研发）"
            },
            {
                name: "status",
                slug: "status",
                type: "select",
                options: ["活跃", "规划", "归档"],
                description: "当前根空间状态"
            },
            {
                name: "desc",
                slug: "desc",
                type: "text",
                description: "根空间一句话定位说明"
            }
        ],
        defaults: [],
        widget: null,
        rules: []
    });
    await refreshSupertagRegistry();
}

async function seedDefaultHomeLayout(docId: string, emptyBlockId?: string): Promise<void> {
    if (!widgetManager || !widgetManager.supportsNativeCustomBlock) {
        showMessage("当前思源版本低于 v3.9，暂不支持自动插入自定义块组件", 3000, "error");
        return;
    }

    const md = [
        widgetManager.buildWidgetMarkdown(HOME_HERO_WIDGET_ID, "{}"),
        widgetManager.buildWidgetMarkdown(ROOT_BOARD_WIDGET_ID, "{}"),
        widgetManager.buildWidgetMarkdown(RECENT_FOCUS_WIDGET_ID, "{}")
    ].join("\n\n");

    const res = await fetchSyncPost("/api/block/prependBlock", {
        dataType: "markdown",
        data: md,
        parentID: docId
    });
    if (res?.code !== 0) {
        showMessage(`初始化主页布局失败: ${res?.msg || "未知错误"}`, 3000, "error");
        return;
    }
    if (emptyBlockId) {
        await fetchSyncPost("/api/block/deleteBlock", { id: emptyBlockId });
    }
    showMessage("已生成清透主页默认布局，可自由编辑或拖入超级块拼装 Bento 多栏", 3000);
}

export async function initHomepage(plugin: Plugin): Promise<void> {
    if (widgetManager) return;
    activePlugin = plugin;

    await ensureRootSupertag();

    widgetManager = new HomepageWidgetManager(plugin);

    widgetManager.register({
        id: HOME_HERO_WIDGET_ID,
        name: "主页起始页头与快捷方式",
        description: "Chrome 风格清透搜索栏与可自定义思源文档/外部链接快捷方式",
        slashFilters: ["home-hero", "home", "index-home", "快捷方式", "起始页", "主页"],
        defaultContent: "{}",
        mount: (container, ctx) => {
            const instance = new HomeHeroWidget({
                target: container,
                props: {
                    app: ctx.app,
                    content: ctx.content,
                    setContent: ctx.setContent
                }
            });
            return {
                refresh: () => instance.refresh(),
                destroy: () => instance.$destroy()
            };
        }
    });

    widgetManager.register({
        id: ROOT_BOARD_WIDGET_ID,
        name: "Root 根空间聚合看板",
        description: "在任意原生文档中嵌入 #root / #root.* 聚合看板（支持按块锁定子标签）",
        slashFilters: ["root-board", "index-root", "root", "聚合主页", "根空间"],
        defaultContent: "{}",
        mount: (container, ctx) => {
            const instance = new RootBoardWidget({
                target: container,
                props: {
                    app: ctx.app,
                    content: ctx.content,
                    setContent: ctx.setContent
                }
            });
            return {
                refresh: () => instance.refresh(),
                destroy: () => instance.$destroy()
            };
        }
    });

    widgetManager.register({
        id: RECENT_FOCUS_WIDGET_ID,
        name: "最近编辑与书签焦点",
        description: "聚合展示最近编辑的文档与思源原生书签文档，点击即达",
        slashFilters: ["recent-focus", "recent", "focus", "最近编辑", "书签焦点"],
        defaultContent: "{}",
        mount: (container, ctx) => {
            const instance = new RecentFocusWidget({
                target: container,
                props: {
                    app: ctx.app,
                    content: ctx.content,
                    setContent: ctx.setContent,
                    getHomeDocId: () => homeController?.getHomeDocId() || ""
                }
            });
            return {
                refresh: () => instance.refresh(),
                destroy: () => instance.$destroy()
            };
        }
    });

    homeController = new NativeHomeController(plugin, {
        onSeedEmptyHome: seedDefaultHomeLayout
    });
    await homeController.init();

    wsHandler = ({ detail }: any) => {
        const cmd = detail?.cmd;
        if (cmd === "move" || cmd === "rename" || cmd === "create" || cmd === "removeDoc") {
            widgetManager?.scheduleRefreshAll();
        } else if (cmd === "setBlockAttrs" || (cmd === "transactions" && hasAttrOp(detail))) {
            widgetManager?.scheduleRefreshAll();
        }
    };
    protyleThemeHandler = () => {
        homeController?.syncHomeThemeMark();
    };

    plugin.eventBus.on("ws-main", wsHandler);
    plugin.eventBus.on("loaded-protyle-static", protyleThemeHandler);
    plugin.eventBus.on("loaded-protyle-dynamic", protyleThemeHandler);
    plugin.eventBus.on("switch-protyle", protyleThemeHandler);
}

export function destroyHomepage(): void {
    if (activePlugin && wsHandler) {
        activePlugin.eventBus.off("ws-main", wsHandler);
    }
    if (activePlugin && protyleThemeHandler) {
        activePlugin.eventBus.off("loaded-protyle-static", protyleThemeHandler);
        activePlugin.eventBus.off("loaded-protyle-dynamic", protyleThemeHandler);
        activePlugin.eventBus.off("switch-protyle", protyleThemeHandler);
    }
    wsHandler = null;
    protyleThemeHandler = null;

    homeController?.destroy();
    homeController = null;

    widgetManager?.destroy();
    widgetManager = null;
    activePlugin = null;
}
