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
    DAILY_CALENDAR_WIDGET_ID,
    HABIT_STRIP_WIDGET_ID,
    HOME_HERO_WIDGET_ID,
    NativeHomeController,
    QUICK_ACTIONS_WIDGET_ID,
    RECENT_FOCUS_WIDGET_ID,
    SERENDIPITY_WIDGET_ID,
    TIME_PROGRESS_WIDGET_ID
} from "./native-home-controller";
import { ROOT_SUPERTAG_NAME } from "./root-data-source";
import { registerHomepageWebTab, unregisterHomepageWebTab } from "./web-tab";
import HomeHeroWidget from "./HomeHeroWidget.svelte";
import RecentFocusWidget from "./RecentFocusWidget.svelte";
import ActivityHeatmapWidget from "./ActivityHeatmapWidget.svelte";
import CountdownWidget from "./CountdownWidget.svelte";
import TimeProgressWidget from "./TimeProgressWidget.svelte";
import SerendipityWidget from "./SerendipityWidget.svelte";
import QuickActionsWidget from "./QuickActionsWidget.svelte";
import HabitStripWidget from "./HabitStripWidget.svelte";
import DailyCalendarWidget from "./DailyCalendarWidget.svelte";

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

async function seedDefaultHomeLayout(docId: string, emptyBlockId?: string): Promise<void> {
    if (!widgetManager || !widgetManager.supportsNativeCustomBlock) {
        showMessage("当前思源版本低于 v3.9，暂不支持自动插入主页组件", 3000, "error");
        return;
    }

    const md = [
        widgetManager.buildWidgetMarkdown(HOME_HERO_WIDGET_ID, "{}"),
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
}

export async function initHomepage(plugin: Plugin): Promise<void> {
    if (widgetManager) return;
    activePlugin = plugin;
    registerHomepageWebTab(plugin);

    widgetManager = new HomepageWidgetManager(plugin);

    widgetManager.register({
        id: HOME_HERO_WIDGET_ID,
        name: "起始页头与快捷方式",
        slashFilters: ["home-hero", "hero", "home", "起始页", "快捷方式", "搜索"],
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
        id: RECENT_FOCUS_WIDGET_ID,
        name: "最近编辑与核心空间",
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
        name: "创作热力图",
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
        name: "倒计时与里程碑",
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
        name: "时光进度条",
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
        name: "知识偶遇与往年今日",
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
        id: QUICK_ACTIONS_WIDGET_ID,
        name: "快捷动作条",
        slashFilters: ["quick-actions", "actions", "command", "快捷动作", "动作条"],
        defaultContent: "{}",
        mount: (container, ctx) => {
            const instance = new QuickActionsWidget({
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
        id: HABIT_STRIP_WIDGET_ID,
        name: "每日习惯打卡",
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

    widgetManager.register({
        id: DAILY_CALENDAR_WIDGET_ID,
        name: "日记迷你月历",
        slashFilters: ["calendar", "daily-calendar", "diary", "月历", "日历", "日记"],
        defaultContent: "{}",
        mount: (container, ctx) => {
            const instance = new DailyCalendarWidget({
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
