/**
 * homepage/index.ts
 *
 * IndexOS 原生主页与嵌入式组件模块入口（随 devMode 启停）：
 * 1. 幂等确保 #root 超级标签存在（绝不覆盖用户已有规则与配置）；
 * 2. 注册嵌入式组件底座与首个组件 root-board（3.9+ NodeCustomBlock / 3.x IAL 兼容）；
 * 3. 管理原生主页极简绑定与顶栏一键跳转，并监听文档与属性变更自动刷新看板。
 */

import type { Plugin } from "siyuan";
import { supertagStore } from "../unified-attributes/store/supertag-store";
import { refreshSupertagRegistry } from "../command/utils/sync-service";
import { HomepageWidgetManager } from "./widget-registry";
import { NativeHomeController, ROOT_BOARD_WIDGET_ID } from "./native-home-controller";
import { ROOT_SUPERTAG_NAME } from "./root-data-source";
import RootBoardWidget from "./RootBoardWidget.svelte";

let activePlugin: Plugin | null = null;
let widgetManager: HomepageWidgetManager | null = null;
let homeController: NativeHomeController | null = null;
let wsHandler: ((event: any) => void) | null = null;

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

export async function initHomepage(plugin: Plugin): Promise<void> {
    if (widgetManager) return;
    activePlugin = plugin;

    await ensureRootSupertag();

    widgetManager = new HomepageWidgetManager(plugin);
    widgetManager.register({
        id: ROOT_BOARD_WIDGET_ID,
        name: "Root 根空间聚合看板",
        description: "在任意原生文档中嵌入 #root / #root.* 聚合看板与快捷跳转",
        slashFilters: ["root-board", "index-root", "root", "聚合主页", "根空间"],
        defaultContent: "{}",
        mount: (container, ctx) => {
            const instance = new RootBoardWidget({
                target: container,
                props: {
                    app: ctx.app
                }
            });
            return {
                refresh: () => instance.refresh(),
                destroy: () => instance.$destroy()
            };
        }
    });
    homeController = new NativeHomeController(plugin);
    await homeController.init();

    wsHandler = ({ detail }: any) => {
        const cmd = detail?.cmd;
        if (cmd === "move" || cmd === "rename" || cmd === "create" || cmd === "removeDoc") {
            widgetManager?.scheduleRefreshAll();
        } else if (cmd === "setBlockAttrs" || (cmd === "transactions" && hasAttrOp(detail))) {
            widgetManager?.scheduleRefreshAll();
        }
    };

    plugin.eventBus.on("ws-main", wsHandler);
}

export function destroyHomepage(): void {
    if (activePlugin && wsHandler) {
        activePlugin.eventBus.off("ws-main", wsHandler);
    }
    wsHandler = null;

    homeController?.destroy();
    homeController = null;

    widgetManager?.destroy();
    widgetManager = null;
    activePlugin = null;
}
