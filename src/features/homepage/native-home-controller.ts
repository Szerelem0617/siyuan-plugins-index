/**
 * native-home-controller.ts
 *
 * 原生主页绑定、一键跳转与页面级主题接管：
 * - 已绑定且文档存在：点击顶栏「主页」或触发快捷键直接跳转；
 * - 绑定后的主页文档自动挂载 data-indexos-home="true"，接管水滴清透主题渲染（不影响任何其他文档）；
 * - 未绑定或原主页已被删除（自动清理失效 ID）：弹窗询问是否绑定当前文档；若为空文档，可一键生成默认清透布局；
 * - 支持「将当前文档设为主页」与「解除主页绑定」命令，关闭开发者模式时彻底还原主题与命令。
 */

import { fetchSyncPost, openTab, showMessage, type Plugin } from "siyuan";
import { confirmDialog, escapeHtml } from "../../shared/utils";

export const HOME_HERO_WIDGET_ID = "home-hero";
export const ROOT_BOARD_WIDGET_ID = "root-board";
export const RECENT_FOCUS_WIDGET_ID = "recent-focus";
export const INDEXOS_HOME_ICON_ID = "iconIndexOSHome";

const HOME_CONFIG_STORAGE = "indexos-home.json";
const HOME_ATTR = "data-indexos-home";
const HOME_COMMAND_KEYS = new Set([
    "openIndexOSHome",
    "bindCurrentDocAsIndexOSHome",
    "unbindIndexOSHome"
]);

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
    const protyleEl = document.querySelector<HTMLElement>(".layout__wnd--active .protyle.fn__flex-1:not(.fn__none)")
        || document.querySelector<HTMLElement>(".protyle.fn__flex-1:not(.fn__none)");
    const domId = protyleEl?.querySelector<HTMLElement>(".protyle-background, .protyle-title")?.getAttribute("data-node-id") || "";
    if (domId) {
        const title = protyleEl?.querySelector<HTMLElement>(".protyle-title__input")?.textContent?.trim() || "未命名文档";
        return { id: domId, title };
    }

    const activeProtyle = (window as any).activeProtyleInstance;
    const instId = activeProtyle?.block?.rootID || "";
    if (!instId) return null;
    const title = activeProtyle?.title?.editElement?.textContent?.trim() || "未命名文档";
    return { id: instId, title };
}

/**
 * 通过内核实时内存树校验文档是否存在且所属笔记本已打开（零 SQLite 延迟）
 */
async function docExists(docId: string): Promise<boolean> {
    if (!docId) return false;
    const res = await fetchSyncPost("/api/filetree/getPathByID", { id: docId });
    return res?.code === 0 && typeof res?.data?.path === "string" && res.data.path.endsWith(`/${docId}.sy`);
}

async function getEmptyDocPlaceholderBlockId(docId: string): Promise<{ isEmpty: boolean; emptyBlockId?: string }> {
    const res = await fetchSyncPost("/api/block/getChildBlocks", { id: docId });
    const list = Array.isArray(res?.data) ? res.data : [];
    if (list.length === 0) return { isEmpty: true };
    if (list.length === 1) {
        const b = list[0];
        if (b?.type === "p" && (!b.content || !String(b.content).replace(/\u200B/g, "").trim())) {
            return { isEmpty: true, emptyBlockId: b.id };
        }
    }
    return { isEmpty: false };
}

export class NativeHomeController {
    private plugin: Plugin;
    private config: HomeConfig = { homeDocId: "" };
    private topBarEl: HTMLElement | null = null;
    private active = false;
    private onSeedEmptyHome?: (docId: string, emptyBlockId?: string) => Promise<void>;

    constructor(plugin: Plugin, options?: { onSeedEmptyHome?: (docId: string, emptyBlockId?: string) => Promise<void> }) {
        this.plugin = plugin;
        this.onSeedEmptyHome = options?.onSeedEmptyHome;
    }

    public getHomeDocId(): string {
        return this.config.homeDocId;
    }

    private removeRegisteredCommands(): void {
        if (!Array.isArray(this.plugin.commands)) return;
        this.plugin.commands = this.plugin.commands.filter(c => !HOME_COMMAND_KEYS.has(c.langKey));
    }

    /**
     * 精确同步页面级主题接管标记：仅在承载已绑定主页文档的主编辑器 .protyle 上设置 data-indexos-home="true"。
     */
    public syncHomeThemeMark(): void {
        if (typeof document === "undefined") return;
        const homeId = this.active ? this.config.homeDocId : "";
        const protyles = document.querySelectorAll<HTMLElement>(".protyle.fn__flex-1");
        protyles.forEach((protyleEl) => {
            const docId = protyleEl.querySelector<HTMLElement>(".protyle-background, .protyle-title")?.getAttribute("data-node-id") || "";
            if (homeId && docId === homeId) {
                protyleEl.setAttribute(HOME_ATTR, "true");
            } else if (protyleEl.hasAttribute(HOME_ATTR)) {
                protyleEl.removeAttribute(HOME_ATTR);
            }
        });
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
        this.plugin.addCommand({
            langKey: "unbindIndexOSHome",
            langText: "解除主页绑定",
            hotkey: "",
            callback: () => {
                if (!this.active) return;
                void this.unbindHome();
            }
        });

        this.syncHomeThemeMark();
    }

    public destroy(): void {
        this.active = false;
        this.removeRegisteredCommands();
        if (typeof document !== "undefined") {
            document.querySelectorAll<HTMLElement>(`[${HOME_ATTR}]`).forEach(el => el.removeAttribute(HOME_ATTR));
        }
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
                setTimeout(() => this.syncHomeThemeMark(), 120);
                return;
            }
            wasDeleted = true;
            this.config.homeDocId = "";
            await this.saveConfig();
            this.syncHomeThemeMark();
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
            ? `原绑定的主页文档已不存在（可能已被删除或所在笔记本已关闭）。<br>是否将当前文档 <strong>「${safeTitle}」</strong> 设为主页并启用清透主页主题？`
            : `当前尚未绑定主页。<br>是否将当前文档 <strong>「${safeTitle}」</strong> 设为主页并启用清透主页主题？`;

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
            this.syncHomeThemeMark();
            showMessage(`「${activeDoc.title}」已是当前主页`, 2000);
            return;
        }
        await this.bindDocAsHome(activeDoc);
    }

    public async unbindHome(): Promise<void> {
        if (!this.config.homeDocId) {
            showMessage("当前尚未绑定主页", 2000, "info");
            return;
        }
        this.config.homeDocId = "";
        await this.saveConfig();
        this.syncHomeThemeMark();
        showMessage("已解除主页绑定并还原原主题样式", 2500);
    }

    private async bindDocAsHome(doc: ActiveDocInfo): Promise<void> {
        if (!(await docExists(doc.id))) {
            showMessage("绑定失败：当前文档不存在或无法访问", 3000, "error");
            return;
        }
        this.config.homeDocId = doc.id;
        await this.saveConfig();
        this.syncHomeThemeMark();

        const emptyCheck = await getEmptyDocPlaceholderBlockId(doc.id);
        if (emptyCheck.isEmpty && this.onSeedEmptyHome) {
            const safeTitle = escapeHtml(doc.title);
            confirmDialog(
                "初始化清透主页布局",
                `已将 <strong>「${safeTitle}」</strong> 设为主页。<br>检测到该文档为空，是否一键插入默认起始页组件（搜索与快捷方式 + #root 空间看板 + 最近编辑与书签）？`,
                () => {
                    void this.onSeedEmptyHome?.(doc.id, emptyCheck.emptyBlockId);
                },
                undefined,
                "一键插入",
                "保持空白"
            );
            return;
        }

        showMessage(`已将「${doc.title}」设为主页`, 2500);
    }
}
