/**
 * homepage/index.ts
 *
 * Index 原生主页与嵌入式组件模块入口（面向思源 v3.9+ NodeCustomBlock）：
 * 1. 注册主页清透组件：home-hero（起始页头/搜索/Agent 联动/快捷方式）与四大可分可合 Bento Deck（快速跳转 / 今日焦点 / 可视看板 / 知识回顾）；
 * 2. 仅在主页激活时将可选组件置顶注册到 `/` 斜杠菜单；管理空白文档绑定、默认锁定沉浸态与右上角解锁按钮。
 */

import { fetchSyncPost, showMessage, type Plugin } from "siyuan";
import { HomepageWidgetManager } from "./widget-registry";
import {
    HOME_HERO_WIDGET_ID,
    KNOWLEDGE_REVIEW_WIDGET_ID,
    NativeHomeController,
    QUICK_JUMP_WIDGET_ID,
    TODAY_FOCUS_WIDGET_ID,
    VISUAL_BOARD_WIDGET_ID
} from "./native-home-controller";
import { ht } from "./home-ui";
import { registerHomepageWebTab, unregisterHomepageWebTab } from "./web-tab";
import { timePlanStore } from "./home-timeplan";
import { homeWidgetPrefsStore } from "./home-widget-prefs";
import HomeHeroWidget from "./HomeHeroWidget.svelte";
import HomeDeckWidget from "./HomeDeckWidget.svelte";
import { DECK_DEFINITIONS, DEFAULT_HERO_WIDGET_CONTENT, type DeckId } from "./deck/deck-types";

let activePlugin: Plugin | null = null;
let widgetManager: HomepageWidgetManager | null = null;
let homeController: NativeHomeController | null = null;
let wsHandler: ((event: any) => void) | null = null;
let protyleThemeHandler: ((ev?: any) => void) | null = null;
let protyleDynamicHandler: (() => void) | null = null;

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

async function seedDefaultHomeLayout(docId: string, emptyBlockId?: string, restoreKramdown?: string): Promise<void> {
    if (!widgetManager || !widgetManager.supportsNativeCustomBlock) {
        showMessage("当前思源版本低于 v3.9，暂不支持自动插入主页组件", 3000, "error");
        return;
    }

    const md = restoreKramdown?.trim()
        ? restoreKramdown
        : [
            widgetManager.buildWidgetMarkdown(HOME_HERO_WIDGET_ID),
            [
                "{{{col",
                widgetManager.buildWidgetMarkdown(TODAY_FOCUS_WIDGET_ID),
                "",
                widgetManager.buildWidgetMarkdown(QUICK_JUMP_WIDGET_ID),
                "}}}"
            ].join("\n"),
            [
                "{{{col",
                widgetManager.buildWidgetMarkdown(KNOWLEDGE_REVIEW_WIDGET_ID),
                "",
                widgetManager.buildWidgetMarkdown(VISUAL_BOARD_WIDGET_ID),
                "}}}"
            ].join("\n")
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
        defaultContent: DEFAULT_HERO_WIDGET_CONTENT,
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

    const deckIds: DeckId[] = [
        QUICK_JUMP_WIDGET_ID,
        TODAY_FOCUS_WIDGET_ID,
        VISUAL_BOARD_WIDGET_ID,
        KNOWLEDGE_REVIEW_WIDGET_ID
    ];
    for (const deckId of deckIds) {
        const def = DECK_DEFINITIONS[deckId];
        widgetManager.register({
            id: deckId,
            name: ht(def.name, def.nameEn),
            defaultContent: "{}",
            mount: (container, ctx) => {
                const instance = new HomeDeckWidget({
                    target: container,
                    props: {
                        app: ctx.app,
                        deckId,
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
    }

    let wasHomeActive = false;
    let dirtyWhileHidden = true;
    homeController = new NativeHomeController(plugin, {
        onSeedHome: seedDefaultHomeLayout,
        onHomeActiveChange: (isHomeActive) => {
            if (isHomeActive && !wasHomeActive && dirtyWhileHidden) {
                dirtyWhileHidden = false;
                widgetManager?.scheduleRefreshAll();
            }
            wasHomeActive = isHomeActive;
        }
    });
    await homeController.init();

    wsHandler = ({ detail }: any) => {
        const cmd = detail?.cmd;
        const affectsWidgets =
            cmd === "move" || cmd === "rename" || cmd === "create" || cmd === "removeDoc" ||
            cmd === "setBlockAttrs" || (cmd === "transactions" && hasAttrOp(detail));
        const isHomeActive = Boolean(homeController?.isHomeCurrentlyActive());
        if (affectsWidgets) {
            if (isHomeActive) {
                widgetManager?.scheduleRefreshAll();
            } else {
                dirtyWhileHidden = true;
            }
        }
        // 仅当当前激活聚焦的文档本身就是主页时，才捕捉排版/增删块事务并防抖刷新快照（避免在普通文档打字时触发无效请求）
        if ((cmd === "transactions" || cmd === "setBlockAttrs") && isHomeActive) {
            homeController?.scheduleSnapshotBackup();
        }
    };
    protyleThemeHandler = (ev?: any) => {
        const protyleEl = ev?.detail?.protyle?.element as HTMLElement | undefined;
        // 仅处理主编辑区 (.layout__center) 内文档事件；忽略 Glance 预览浮窗、块浮窗、侧栏等 Protyle 加载事件
        if (protyleEl && (protyleEl.closest(".glance-backdrop") || !protyleEl.closest(".layout__center"))) {
            return;
        }
        const homeId = homeController?.getHomeDocId();
        const switchedRootId = ev?.detail?.protyle?.block?.rootID;
        const inHomeOverlay = Boolean(protyleEl?.closest(".index-home-overlay"));

        // 任何路径在主工作区页签栏内打开/切回主页文档时，立即关闭该页签并转交无页签悬浮主页展示
        if (!inHomeOverlay && homeId && switchedRootId === homeId) {
            homeController?.closeHomeTabs(true);
            return;
        }
        if (switchedRootId && homeId && switchedRootId !== homeId && !homeController?.shouldIgnoreProtyleAutoHide(switchedRootId)) {
            homeController?.hideHomeOverlay();
        }
        homeController?.syncHomeThemeMark();
    };
    // loaded-protyle-dynamic 仅代表已打开文档滚动/resize 时的分块动态加载，绝不触发自动收起主页
    protyleDynamicHandler = () => {
        homeController?.syncHomeThemeMark();
    };

    plugin.eventBus.on("ws-main", wsHandler);
    plugin.eventBus.on("loaded-protyle-static", protyleThemeHandler);
    plugin.eventBus.on("loaded-protyle-dynamic", protyleDynamicHandler);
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
        activePlugin.eventBus.off("switch-protyle", protyleThemeHandler);
    }
    if (activePlugin && protyleDynamicHandler) {
        activePlugin.eventBus.off("loaded-protyle-dynamic", protyleDynamicHandler);
    }
    wsHandler = null;
    protyleThemeHandler = null;
    protyleDynamicHandler = null;

    timePlanStore.flush();
    homeWidgetPrefsStore.flush();

    homeController?.destroy();
    homeController = null;

    widgetManager?.destroy();
    widgetManager = null;
    unregisterHomepageWebTab();
    activePlugin = null;
}
