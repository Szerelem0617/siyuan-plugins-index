/**
 * native-home-controller.ts
 *
 * 原生主页绑定与一键跳转：
 * - 已绑定且文档存在：点击顶栏「主页」或触发快捷键直接跳转；
 * - 未绑定或原主页已被删除（自动清理失效 ID）：弹窗询问是否将当前打开的文档设为主页，避免误点静默绑定；
 * - 需主动换绑时：在目标文档执行命令「将当前文档设为主页」。
 */

import { fetchSyncPost, openTab, showMessage, type Plugin } from "siyuan";
import { confirmDialog, escapeHtml } from "../../shared/utils";

export const ROOT_BOARD_WIDGET_ID = "root-board";
export const INDEXOS_HOME_ICON_ID = "iconIndexOSHome";
const HOME_CONFIG_STORAGE = "indexos-home.json";
const HOME_COMMAND_KEYS = new Set(["openIndexOSHome", "bindCurrentDocAsIndexOSHome"]);

const INDEXOS_HOME_ICON_SVG = `<symbol id="${INDEXOS_HOME_ICON_ID}" viewBox="0 0 24 24">
    <path fill="currentColor" d="M3 4.5A1.5 1.5 0 0 1 4.5 3h5A1.5 1.5 0 0 1 11 4.5v5A1.5 1.5 0 0 1 9.5 11h-5A1.5 1.5 0 0 1 3 9.5v-5Zm10 0A1.5 1.5 0 0 1 14.5 3h5A1.5 1.5 0 0 1 21 4.5v5a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 13 9.5v-5Zm-10 10A1.5 1.5 0 0 1 4.5 13h5a1.5 1.5 0 0 1 1.5 1.5v5A1.5 1.5 0 0 1 9.5 21h-5A1.5 1.5 0 0 1 3 19.5v-5Zm10 0a1.5 1.5 0 0 1 1.5-1.5h5a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5h-5a1.5 1.5 0 0 1-1.5-1.5v-5ZM5 5v4h4V5H5Zm10 0v4h4V5h-4ZM5 15v4h4v-4H5Zm10 0v4h4v-4h-4Z"/>
</symbol>`;

interface HomeConfig {
    homeDocId: string;
}

interface ActiveDocInfo {
    id: string;
    title: string;
}

function getActiveDocInfo(): ActiveDocInfo | null {
    const activeProtyle = document.querySelector<HTMLElement>(".layout__wnd--active .protyle:not(.fn__none)")
        || document.querySelector<HTMLElement>(".protyle:not(.fn__none)");
    const titleEl = activeProtyle?.querySelector<HTMLElement>(".protyle-title");
    const id = titleEl?.getAttribute("data-node-id") || "";
    if (!id) return null;
    const title = titleEl?.querySelector<HTMLElement>(".protyle-title__input")?.textContent?.trim() || "未命名文档";
    return { id, title };
}

/**
 * 通过内核实时内存树校验文档是否存在且所属笔记本已打开（零 SQLite 延迟）
 */
async function docExists(docId: string): Promise<boolean> {
    if (!docId) return false;
    const res = await fetchSyncPost("/api/filetree/getPathByID", { id: docId });
    return res?.code === 0 && typeof res?.data?.path === "string" && res.data.path.endsWith(`/${docId}.sy`);
}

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
                title: "主页",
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
            langText: "打开主页",
            hotkey: "",
            callback: () => {
                if (!this.active) return;
                void this.handleHomeAction();
            }
        });
        this.plugin.addCommand({
            langKey: "bindCurrentDocAsIndexOSHome",
            langText: "将当前文档设为主页",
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
        let wasDeleted = false;
        if (this.config.homeDocId) {
            if (await docExists(this.config.homeDocId)) {
                openTab({
                    app: this.plugin.app,
                    doc: { id: this.config.homeDocId }
                });
                return;
            }
            // 原绑定的主页已被删除或所在笔记本已关闭：立即清理失效 ID
            wasDeleted = true;
            this.config.homeDocId = "";
            await this.saveConfig();
        }

        const activeDoc = getActiveDocInfo();
        if (!activeDoc) {
            showMessage(
                wasDeleted
                    ? "原主页文档已不存在，请先打开新文档后再点击绑定"
                    : "尚未绑定主页，请先打开要设为主页的文档后再点击",
                3000,
                "info"
            );
            return;
        }

        const safeTitle = escapeHtml(activeDoc.title);
        const promptText = wasDeleted
            ? `原绑定的主页文档已不存在（可能已被删除或所在笔记本已关闭）。<br>是否将当前文档 <strong>「${safeTitle}」</strong> 设为主页？`
            : `当前尚未绑定主页。<br>是否将当前文档 <strong>「${safeTitle}」</strong> 设为主页？`;

        confirmDialog(
            "绑定主页",
            promptText,
            () => {
                void this.bindDocAsHome(activeDoc);
            },
            undefined,
            "设为主页"
        );
    }

    public async bindCurrentDocAsHome(): Promise<void> {
        const activeDoc = getActiveDocInfo();
        if (!activeDoc) {
            showMessage("请先打开要设为主页的文档", 3000, "error");
            return;
        }
        if (this.config.homeDocId === activeDoc.id) {
            showMessage(`「${activeDoc.title}」已是当前主页`, 2000);
            return;
        }
        await this.bindDocAsHome(activeDoc);
    }

    private async bindDocAsHome(doc: ActiveDocInfo): Promise<void> {
        if (!(await docExists(doc.id))) {
            showMessage("绑定失败：当前文档不存在或无法访问", 3000, "error");
            return;
        }
        this.config.homeDocId = doc.id;
        await this.saveConfig();
        showMessage(`已将「${doc.title}」设为主页`, 2500);
    }
}
