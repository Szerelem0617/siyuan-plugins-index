/**
 * native-home-controller.ts
 *
 * 极简 IndexOS 原生主页绑定与一键跳转：
 * - 未绑定主页（或原主页已删除）时，点击顶栏按钮直接将当前打开的文档绑定为主页；
 * - 绑定后，之后每次点击顶栏按钮或触发快捷键都直接跳转至该页面；
 * - 需要换绑时，在目标页面执行命令「将当前文档设为 IndexOS 主页」即可。
 */

import { fetchSyncPost, openTab, showMessage, type Plugin } from "siyuan";

export const ROOT_BOARD_WIDGET_ID = "root-board";
export const INDEXOS_HOME_ICON_ID = "iconIndexOSHome";
const HOME_CONFIG_STORAGE = "indexos-home.json";

const INDEXOS_HOME_ICON_SVG = `<symbol id="${INDEXOS_HOME_ICON_ID}" viewBox="0 0 24 24">
    <path fill="currentColor" d="M3 4.5A1.5 1.5 0 0 1 4.5 3h5A1.5 1.5 0 0 1 11 4.5v5A1.5 1.5 0 0 1 9.5 11h-5A1.5 1.5 0 0 1 3 9.5v-5Zm10 0A1.5 1.5 0 0 1 14.5 3h5A1.5 1.5 0 0 1 21 4.5v5a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 13 9.5v-5Zm-10 10A1.5 1.5 0 0 1 4.5 13h5a1.5 1.5 0 0 1 1.5 1.5v5A1.5 1.5 0 0 1 9.5 21h-5A1.5 1.5 0 0 1 3 19.5v-5Zm10 0a1.5 1.5 0 0 1 1.5-1.5h5a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5h-5a1.5 1.5 0 0 1-1.5-1.5v-5ZM5 5v4h4V5H5Zm10 0v4h4V5h-4ZM5 15v4h4v-4H5Zm10 0v4h4v-4h-4Z"/>
</symbol>`;

interface HomeConfig {
    homeDocId: string;
}

function getActiveDocId(): string {
    const activeProtyle = document.querySelector<HTMLElement>(".layout__wnd--active .protyle:not(.fn__none)")
        || document.querySelector<HTMLElement>(".protyle:not(.fn__none)");
    const titleEl = activeProtyle?.querySelector<HTMLElement>(".protyle-title");
    return titleEl?.getAttribute("data-node-id") || "";
}

async function docExists(docId: string): Promise<boolean> {
    if (!docId) return false;
    const res = await fetchSyncPost("/api/query/sql", {
        stmt: `SELECT id FROM blocks WHERE id = '${docId}' AND type = 'd' LIMIT 1`
    });
    return Array.isArray(res?.data) && res.data.length > 0;
}

const HOME_COMMAND_KEYS = new Set(["openIndexOSHome", "bindCurrentDocAsIndexOSHome"]);

export class NativeHomeController {
    private plugin: Plugin;
    private config: HomeConfig = { homeDocId: "" };
    private topBarEl: HTMLElement | null = null;
    private active = false;

    constructor(plugin: Plugin) {
        this.plugin = plugin;
    }

    private removeRegisteredCommands(): void {
        if (!Array.isArray(this.plugin.commands)) return;
        this.plugin.commands = this.plugin.commands.filter(c => !HOME_COMMAND_KEYS.has(c.langKey));
    }

    public async init(): Promise<void> {
        this.active = true;
        this.plugin.addIcons(INDEXOS_HOME_ICON_SVG);

        const saved = await this.plugin.loadData(HOME_CONFIG_STORAGE);
        if (saved && typeof saved.homeDocId === "string") {
            this.config.homeDocId = saved.homeDocId;
        }

        if (!this.topBarEl) {
            this.topBarEl = this.plugin.addTopBar({
                icon: INDEXOS_HOME_ICON_ID,
                title: "IndexOS 主页",
                position: "left",
                callback: () => {
                    if (!this.active) return;
                    void this.handleHomeAction();
                }
            });
        }

        this.removeRegisteredCommands();
        this.plugin.addCommand({
            langKey: "openIndexOSHome",
            langText: "打开 IndexOS 主页",
            hotkey: "",
            callback: () => {
                if (!this.active) return;
                void this.handleHomeAction();
            }
        });
        this.plugin.addCommand({
            langKey: "bindCurrentDocAsIndexOSHome",
            langText: "将当前文档设为 IndexOS 主页",
            hotkey: "",
            callback: () => {
                if (!this.active) return;
                void this.bindCurrentDocAsHome();
            }
        });
    }

    public destroy(): void {
        this.active = false;
        this.removeRegisteredCommands();
        if (this.topBarEl) {
            if (Array.isArray(this.plugin.topBarIcons)) {
                const idx = this.plugin.topBarIcons.indexOf(this.topBarEl);
                if (idx !== -1) this.plugin.topBarIcons.splice(idx, 1);
            }
            this.topBarEl.remove();
            this.topBarEl = null;
        }
    }

    private async saveConfig(): Promise<void> {
        await this.plugin.saveData(HOME_CONFIG_STORAGE, this.config);
    }

    public async handleHomeAction(): Promise<void> {
        if (this.config.homeDocId && await docExists(this.config.homeDocId)) {
            openTab({
                app: this.plugin.app,
                doc: { id: this.config.homeDocId }
            });
            return;
        }
        await this.bindCurrentDocAsHome();
    }

    public async bindCurrentDocAsHome(): Promise<void> {
        const docId = getActiveDocId();
        if (!docId) {
            showMessage("请先打开要设为主页的文档，再点击绑定", 3000, "error");
            return;
        }
        this.config.homeDocId = docId;
        await this.saveConfig();
        showMessage("已将当前文档绑定为 IndexOS 主页，之后点击将直接跳转", 2500);
    }
}
