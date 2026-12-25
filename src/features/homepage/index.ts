/**
 * homepage/index.ts
 *
 * IndexOS 原生主页与嵌入式组件模块入口（严格随 devMode 启停，仅面向思源 v3.9+ NodeCustomBlock）：
 * 1. 幂等确保 #root 超级标签存在（绝不覆盖用户已有规则与配置）；
 * 2. 注册主页清透组件：home-hero（起始页头/搜索/Agent 联动/快捷方式）、recent-focus（可拖拽拆分合并的最近编辑与核心空间）、activity-heatmap（创作热力图）；
 * 3. 仅在主页激活时将可选组件置顶注册到 `/` 斜杠菜单；管理空白文档绑定、默认锁定沉浸态与右上角解锁按钮。
 */

import { fetchSyncPost, showMessage, type Plugin } from "siyuan";
import { supertagStore } from "../unified-attributes/store/supertag-store";
import { refreshSupertagRegistry } from "../command/utils/sync-service";
import { HomepageWidgetManager } from "./widget-registry";
import {
    ACTIVITY_HEATMAP_WIDGET_ID,
    COUNTDOWN_WIDGET_ID,
    HABIT_STRIP_WIDGET_ID,
    HOME_HERO_WIDGET_ID,
    NativeHomeController,
    RECENT_FOCUS_WIDGET_ID,
    SERENDIPITY_WIDGET_ID,
    TIME_PROGRESS_WIDGET_ID
} from "./native-home-controller";
import { ROOT_SUPERTAG_NAME } from "./home-queries";
import { ht } from "./home-ui";
import { registerHomepageWebTab, unregisterHomepageWebTab } from "./web-tab";
import HomeHeroWidget from "./HomeHeroWidget.svelte";
import RecentFocusWidget from "./RecentFocusWidget.svelte";
import ActivityHeatmapWidget from "./ActivityHeatmapWidget.svelte";
import CountdownWidget from "./CountdownWidget.svelte";
import TimeProgressWidget from "./TimeProgressWidget.svelte";
import SerendipityWidget from "./SerendipityWidget.svelte";
import HabitStripWidget from "./HabitStripWidget.svelte";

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

export async function ensureRootSupertag(): Promise<void> {
    await supertagStore.init();
    if (supertagStore.get(ROOT_SUPERTAG_NAME)) return;
    supertagStore.ensure(ROOT_SUPERTAG_NAME, {
        enabled: true,
        isBuiltin: false,
        scope: "entity",
        description: "强结构空间根文档（用于 IndexOS 原生主页核心空间聚合与整棵子树规则总控）",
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

const DEFAULT_HERO_CONTENT = JSON.stringify({
    shortcuts: [
        {
            id: "sc-default-daily-note",
            kind: "cmd",
            label: "今日笔记",
            target: "index.openDailyNote",
            icon: "📅"
        }
    ]
});

async function seedDefaultHomeLayout(docId: string, emptyBlockId?: string, restoreKramdown?: string): Promise<void> {
    if (!widgetManager || !widgetManager.supportsNativeCustomBlock) {
        showMessage("当前思源版本低于 v3.9，暂不支持自动插入主页组件", 3000, "error");
        return;
    }

    const md = restoreKramdown?.trim()
        ? restoreKramdown
        : [
            widgetManager.buildWidgetMarkdown(HOME_HERO_WIDGET_ID),
            widgetManager.buildWidgetMarkdown(RECENT_FOCUS_WIDGET_ID)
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
}

export async function initHomepage(plugin: Plugin): Promise<void> {
    if (widgetManager) return;
    // 主页基于思源 v3.9+ 原生 NodeCustomBlock；低版本思源直接跳过初始化，避免产生无效入口或半残绑定
    if (!("customBlockRenders" in (plugin as any))) return;
    activePlugin = plugin;
    registerHomepageWebTab(plugin);

    widgetManager = new HomepageWidgetManager(plugin, {
        onHomeContentPersisted: () => {
            homeController?.scheduleSnapshotBackup();
        }
    });

    widgetManager.register({
        id: HOME_HERO_WIDGET_ID,
        name: ht("起始页头与快捷方式", "Hero & Shortcuts"),
        slashFilters: ["home-hero", "hero", "home", "起始页", "快捷方式", "搜索"],
        defaultContent: DEFAULT_HERO_CONTENT,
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
        id: RECENT_FOCUS_WIDGET_ID,
        name: ht("最近编辑与核心空间", "Recent & Focus Board"),
        slashFilters: ["recent-focus", "focus", "root", "最近编辑", "核心空间"],
        defaultContent: "{}",
        mount: (container, ctx) => {
            const instance = new RecentFocusWidget({
                target: container,
                props: {
                    app: ctx.app,
                    blockId: ctx.blockId,
                    pluginName: plugin.name,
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

    widgetManager.register({
        id: ACTIVITY_HEATMAP_WIDGET_ID,
        name: ht("创作热力图", "Activity Heatmap"),
        slashFilters: ["heatmap", "activity-heatmap", "stats", "热力图", "统计"],
        defaultContent: "{}",
        mount: (container, ctx) => {
            const instance = new ActivityHeatmapWidget({
                target: container,
                props: {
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
        id: COUNTDOWN_WIDGET_ID,
        name: ht("倒计时与里程碑", "Countdown & Milestones"),
        slashFilters: ["countdown", "milestone", "deadline", "倒计时", "里程碑"],
        defaultContent: "{}",
        mount: (container, ctx) => {
            const instance = new CountdownWidget({
                target: container,
                props: {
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
        id: TIME_PROGRESS_WIDGET_ID,
        name: ht("时光进度条", "Time Progress"),
        slashFilters: ["progress", "time-progress", "year", "life", "时光进度", "进度条"],
        defaultContent: "{}",
        mount: (container, ctx) => {
            const instance = new TimeProgressWidget({
                target: container,
                props: {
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
        id: SERENDIPITY_WIDGET_ID,
        name: ht("知识偶遇与往年今日", "Random & On This Day"),
        slashFilters: ["random", "serendipity", "onthisday", "随机", "偶遇", "往年今日"],
        defaultContent: "{}",
        mount: (container, ctx) => {
            const instance = new SerendipityWidget({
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

    widgetManager.register({
        id: HABIT_STRIP_WIDGET_ID,
        name: ht("每日习惯打卡", "Daily Habits"),
        slashFilters: ["habit", "counter", "habit-strip", "打卡", "习惯"],
        defaultContent: "{}",
        mount: (container, ctx) => {
            const instance = new HabitStripWidget({
                target: container,
                props: {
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

    homeController = new NativeHomeController(plugin, {
        onSeedHome: seedDefaultHomeLayout,
        onHomeActiveChange: (isHomeActive) => {
            widgetManager?.setHomeSlashActive(isHomeActive);
        }
    });
    await homeController.init();

    wsHandler = ({ detail }: any) => {
        const cmd = detail?.cmd;
        if (cmd === "move" || cmd === "rename" || cmd === "create" || cmd === "removeDoc") {
            widgetManager?.scheduleRefreshAll();
        } else if (cmd === "setBlockAttrs" || (cmd === "transactions" && hasAttrOp(detail))) {
            widgetManager?.scheduleRefreshAll();
        }
        // 仅当当前激活聚焦的文档本身就是主页时，才捕捉排版/增删块事务并防抖刷新快照（避免在普通文档打字时触发无效请求）
        if ((cmd === "transactions" || cmd === "setBlockAttrs") && homeController?.isHomeCurrentlyActive()) {
            homeController.scheduleSnapshotBackup();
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

export function syncHomepageState(): void {
    homeController?.syncHomeThemeMark();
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
    unregisterHomepageWebTab();
    activePlugin = null;
}
