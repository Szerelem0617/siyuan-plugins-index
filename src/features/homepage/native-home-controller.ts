/**
 * native-home-controller.ts
 *
 * 原生主页绑定、一键跳转、页面级清透主题接管与锁定/解锁编辑控制：
 * - 仅允许将空白文档设为主页，确认绑定后直接生成默认双组件布局（起始页头 + 最近编辑/核心空间）；
 * - 主页默认处于锁定态，自动隐藏文档图标、标题、添加标签提示与块标，仅在右上角展示悬浮锁按钮；
 * - 点击右上角锁按钮切换解锁态后恢复完整思源编辑器控件，便于编辑布局或调整题头图；
 * - 原主页被删除时自动清理失效绑定并提示重新绑定；关闭开发者模式时彻底还原主题与命令。
 */

import { fetchSyncPost, openTab, showMessage, type Plugin } from "siyuan";
import { confirmDialog, escapeHtml } from "../../shared/utils";

export const HOME_HERO_WIDGET_ID = "home-hero";
export const RECENT_FOCUS_WIDGET_ID = "recent-focus";
export const ACTIVITY_HEATMAP_WIDGET_ID = "activity-heatmap";
export const COUNTDOWN_WIDGET_ID = "countdown";
export const TIME_PROGRESS_WIDGET_ID = "time-progress";
export const SERENDIPITY_WIDGET_ID = "serendipity";
export const QUICK_ACTIONS_WIDGET_ID = "quick-actions";
export const HABIT_STRIP_WIDGET_ID = "habit-strip";
export const DAILY_CALENDAR_WIDGET_ID = "daily-calendar";
export const INDEXOS_HOME_ICON_ID = "iconIndexOSHome";

const HOME_CONFIG_STORAGE = "indexos-home.json";
const HOME_ATTR = "data-indexos-home";
const HOME_LOCKED_ATTR = "data-indexos-home-locked";
const HOME_TAB_ATTR = "data-indexos-home-tab";
const HOME_NAV_STYLE_ID = "indexos-home-nav-style";
const LOCK_BTN_CLASS = "indexos-home-lock-btn";
const HOME_COMMAND_KEYS = new Set([
    "openIndexOSHome",
    "bindCurrentDocAsIndexOSHome",
    "unbindIndexOSHome"
]);

const INDEXOS_HOME_ICON_SVG = `<symbol id="${INDEXOS_HOME_ICON_ID}" viewBox="0 0 24 24">
    <path fill="currentColor" d="M3 4.5A1.5 1.5 0 0 1 4.5 3h5A1.5 1.5 0 0 1 11 4.5v5A1.5 1.5 0 0 1 9.5 11h-5A1.5 1.5 0 0 1 3 9.5v-5Zm10 0A1.5 1.5 0 0 1 14.5 3h5A1.5 1.5 0 0 1 21 4.5v5a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 13 9.5v-5Zm-10 10A1.5 1.5 0 0 1 4.5 13h5a1.5 1.5 0 0 1 1.5 1.5v5A1.5 1.5 0 0 1 9.5 21h-5A1.5 1.5 0 0 1 3 19.5v-5Zm10 0a1.5 1.5 0 0 1 1.5-1.5h5a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5h-5a1.5 1.5 0 0 1-1.5-1.5v-5ZM5 5v4h4V5H5Zm10 0v4h4V5h-4ZM5 15v4h4v-4H5Zm10 0v4h4v-4h-4Z"/>
</symbol>`;

const LOCKED_SVG = `<svg><use xlink:href="#iconLock"></use></svg>`;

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
    private hintObservers = new Map<HTMLElement, MutationObserver>();
    private readonlyObservers = new Map<HTMLElement, MutationObserver>();
    private onSeedHome?: (docId: string, emptyBlockId?: string) => Promise<void>;
    private onHomeActiveChange?: (isHomeActive: boolean) => void;

    constructor(
        plugin: Plugin,
        options?: {
            onSeedHome?: (docId: string, emptyBlockId?: string) => Promise<void>;
            onHomeActiveChange?: (isHomeActive: boolean) => void;
        }
    ) {
        this.plugin = plugin;
        this.onSeedHome = options?.onSeedHome;
        this.onHomeActiveChange = options?.onHomeActiveChange;
    }

    public getHomeDocId(): string {
        return this.config.homeDocId;
    }

    private removeRegisteredCommands(): void {
        if (!Array.isArray(this.plugin.commands)) return;
        this.plugin.commands = this.plugin.commands.filter(c => !HOME_COMMAND_KEYS.has(c.langKey));
    }

    /**
     * 读取思源原生文档只读锁状态（直接以思源原生 readonly 为唯一真相源）
     */
    private isNativeProtyleLocked(protyleEl: HTMLElement): boolean {
        const wysiwyg = protyleEl.querySelector<HTMLElement>(":scope > .protyle-content > .protyle-wysiwyg");
        if (wysiwyg?.getAttribute("data-readonly") === "true") return true;
        const nativeUse = protyleEl.querySelector<SVGUseElement>(':scope > .protyle-breadcrumb button[data-type="readonly"] use');
        return nativeUse?.getAttribute("xlink:href") === "#iconLock";
    }

    /**
     * 仅在锁定隐藏面包屑时渲染右上角悬浮水滴锁；点击直接透传给思源原生 readonly 按钮完成解锁。
     */
    private ensureFloatingUnlockButton(protyleEl: HTMLElement): void {
        let btn = protyleEl.querySelector<HTMLButtonElement>(`:scope > .${LOCK_BTN_CLASS}`);
        if (!btn) {
            btn = document.createElement("button");
            btn.type = "button";
            btn.className = LOCK_BTN_CLASS;
            btn.innerHTML = LOCKED_SVG;
            btn.title = "主页已只读锁定（点击解锁以编辑布局、快捷方式与页签）";
            btn.setAttribute("aria-label", "解锁主页编辑");
            btn.addEventListener("click", (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                const nativeBtn = protyleEl.querySelector<HTMLButtonElement>(':scope > .protyle-breadcrumb button[data-type="readonly"]');
                if (nativeBtn) {
                    nativeBtn.click();
                } else if (this.config.homeDocId) {
                    void fetchSyncPost("/api/attr/setBlockAttrs", {
                        id: this.config.homeDocId,
                        attrs: { "custom-sy-readonly": "false" }
                    });
                }
            });
            protyleEl.appendChild(btn);
        }
    }

    /**
     * 监听 .protyle-wysiwyg 的 data-readonly 变化，实时联动主页锁定/解锁沉浸态。
     */
    private attachReadonlyObserver(protyleEl: HTMLElement): void {
        const wysiwyg = protyleEl.querySelector<HTMLElement>(":scope > .protyle-content > .protyle-wysiwyg");
        if (!wysiwyg || this.readonlyObservers.has(protyleEl)) return;
        const sync = () => {
            const locked = this.isNativeProtyleLocked(protyleEl);
            protyleEl.setAttribute(HOME_LOCKED_ATTR, locked ? "true" : "false");
        };
        const observer = new MutationObserver(sync);
        observer.observe(wysiwyg, { attributes: true, attributeFilter: ["data-readonly"] });
        this.readonlyObservers.set(protyleEl, observer);
    }

    private detachReadonlyObserver(protyleEl: HTMLElement): void {
        const obs = this.readonlyObservers.get(protyleEl);
        if (obs) {
            obs.disconnect();
            this.readonlyObservers.delete(protyleEl);
        }
    }

    /**
     * 思源内核 hintSlash 固定将 plugin.protyleSlash 追加在内置项之后，且包裹在 .protyle-hint > div 内、
     * 对 data-value 做了 encodeURIComponent，而 data-id 保持原始 id；
     * 在主页专属 .protyle-hint 上监听渲染，按 data-id 将本插件主页组件项原地置顶到最上方。
     */
    private attachSlashHoistObserver(protyleEl: HTMLElement): void {
        const hintEl = protyleEl.querySelector<HTMLElement>(":scope > .protyle-hint");
        if (!hintEl || this.hintObservers.has(protyleEl)) return;

        let hoisting = false;
        const hoistHomeSlashItems = () => {
            if (hoisting) return;
            const listBox = hintEl.querySelector<HTMLElement>(":scope > div") ?? hintEl;
            const buttons = Array.from(
                listBox.querySelectorAll<HTMLButtonElement>(':scope > button[data-id^="indexos-home-widget-"]')
            );
            if (buttons.length === 0) return;

            hoisting = true;
            try {
                if (listBox.firstElementChild !== buttons[0]) {
                    const frag = document.createDocumentFragment();
                    for (const btn of buttons) {
                        frag.appendChild(btn);
                    }
                    listBox.querySelector(".indexos-home-slash-sep")?.remove();
                    if (listBox.children.length > buttons.length) {
                        const sep = document.createElement("div");
                        sep.className = "b3-menu__separator indexos-home-slash-sep";
                        frag.appendChild(sep);
                    }
                    listBox.prepend(frag);
                    listBox.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
                    buttons[0].classList.add("b3-list-item--focus");
                    listBox.scrollTop = 0;
                }
            } finally {
                hoisting = false;
            }
        };

        const observer = new MutationObserver(hoistHomeSlashItems);
        observer.observe(hintEl, { childList: true, subtree: true });
        this.hintObservers.set(protyleEl, observer);
    }

    private detachSlashHoistObserver(protyleEl: HTMLElement): void {
        const obs = this.hintObservers.get(protyleEl);
        if (obs) {
            obs.disconnect();
            this.hintObservers.delete(protyleEl);
        }
    }

    private cleanupHomeDecorations(protyleEl: HTMLElement): void {
        if (protyleEl.hasAttribute(HOME_ATTR)) protyleEl.removeAttribute(HOME_ATTR);
        if (protyleEl.hasAttribute(HOME_LOCKED_ATTR)) protyleEl.removeAttribute(HOME_LOCKED_ATTR);
        protyleEl.querySelector(`:scope > .${LOCK_BTN_CLASS}`)?.remove();
        this.detachReadonlyObserver(protyleEl);
        this.detachSlashHoistObserver(protyleEl);
    }

    /**
     * 为左侧文档树中的主页节点注入蓝金色轮廓样式（纯 CSS 规则，树折叠/刷新自动保持）。
     */
    private syncFileTreeHighlight(homeId: string): void {
        const existing = document.getElementById(HOME_NAV_STYLE_ID);
        if (!homeId || !/^[a-zA-Z0-9-]+$/.test(homeId)) {
            existing?.remove();
            return;
        }
        const css = `
.sy__file li[data-node-id="${homeId}"] {
    border-radius: 6px;
    box-shadow: inset 0 0 0 1px rgba(217, 167, 74, 0.78), 0 0 0 1px rgba(161, 196, 230, 0.28);
    background: linear-gradient(90deg, rgba(217, 167, 74, 0.13) 0%, rgba(161, 196, 230, 0.14) 100%);
}
.sy__file li[data-node-id="${homeId}"].b3-list-item--focus {
    box-shadow: inset 0 0 0 1.5px rgba(217, 167, 74, 0.92), 0 0 8px rgba(161, 196, 230, 0.36);
}`.trim();
        if (existing) {
            if (existing.textContent !== css) existing.textContent = css;
        } else {
            const style = document.createElement("style");
            style.id = HOME_NAV_STYLE_ID;
            style.textContent = css;
            document.head.appendChild(style);
        }
    }

    /**
     * 精确同步页面级主题接管标记、思源原生只读锁联动、主页斜杠置顶观察器以及页签/文档树蓝金轮廓。
     */
    public syncHomeThemeMark(): void {
        if (typeof document === "undefined") return;
        const homeId = this.active ? this.config.homeDocId : "";
        const homeTabIds = new Set<string>();
        const protyles = document.querySelectorAll<HTMLElement>(".protyle.fn__flex-1");
        protyles.forEach((protyleEl) => {
            const docId = protyleEl.querySelector<HTMLElement>(".protyle-background, .protyle-title")?.getAttribute("data-node-id") || "";
            if (homeId && docId === homeId) {
                const locked = this.isNativeProtyleLocked(protyleEl);
                protyleEl.setAttribute(HOME_ATTR, "true");
                protyleEl.setAttribute(HOME_LOCKED_ATTR, locked ? "true" : "false");
                this.ensureFloatingUnlockButton(protyleEl);
                this.attachReadonlyObserver(protyleEl);
                this.attachSlashHoistObserver(protyleEl);
                const tabId = protyleEl.closest<HTMLElement>(".layout-tab-container > [data-id]")?.getAttribute("data-id");
                if (tabId) homeTabIds.add(tabId);
            } else {
                this.cleanupHomeDecorations(protyleEl);
            }
        });

        document.querySelectorAll<HTMLElement>('.layout-tab-bar li[data-type="tab-header"]').forEach((tabEl) => {
            const tabId = tabEl.getAttribute("data-id") || "";
            let isHomeTab = Boolean(homeId && homeTabIds.has(tabId));
            // 思源首次加载时未激活页签采用懒加载，尚未渲染 .protyle，其文档 rootId 保存在 data-initdata 中
            if (!isHomeTab && homeId) {
                const initRaw = tabEl.getAttribute("data-initdata");
                if (initRaw && initRaw.includes(homeId)) {
                    try {
                        const initData = JSON.parse(initRaw);
                        if (initData?.instance === "Editor" && initData?.rootId === homeId) {
                            isHomeTab = true;
                        }
                    } catch {
                        // ignore invalid JSON
                    }
                }
            }
            if (isHomeTab) {
                tabEl.setAttribute(HOME_TAB_ATTR, "true");
            } else if (tabEl.hasAttribute(HOME_TAB_ATTR)) {
                tabEl.removeAttribute(HOME_TAB_ATTR);
            }
        });

        this.syncFileTreeHighlight(homeId);

        const activeDoc = getActiveDocInfo();
        const isHomeActive = Boolean(homeId && activeDoc?.id === homeId);
        this.onHomeActiveChange?.(isHomeActive);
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
            langText: "将当前空白文档设为主页",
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
        this.onHomeActiveChange?.(false);
        this.removeRegisteredCommands();
        for (const obs of this.hintObservers.values()) {
            obs.disconnect();
        }
        this.hintObservers.clear();
        for (const obs of this.readonlyObservers.values()) {
            obs.disconnect();
        }
        this.readonlyObservers.clear();
        if (typeof document !== "undefined") {
            document.querySelectorAll<HTMLElement>(`[${HOME_ATTR}]`).forEach(el => this.cleanupHomeDecorations(el));
            document.querySelectorAll<HTMLElement>(`[${HOME_TAB_ATTR}]`).forEach(el => el.removeAttribute(HOME_TAB_ATTR));
            document.getElementById(HOME_NAV_STYLE_ID)?.remove();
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

        await this.promptBindCurrentEmptyDoc(wasDeleted);
    }

    public async bindCurrentDocAsHome(): Promise<void> {
        const activeDoc = getActiveDocInfo();
        if (!activeDoc) {
            showMessage("请先打开一篇空白文档再设为主页", 3000, "error");
            return;
        }
        if (this.config.homeDocId === activeDoc.id) {
            this.syncHomeThemeMark();
            showMessage(`「${activeDoc.title}」已是当前主页`, 2000);
            return;
        }
        await this.promptBindCurrentEmptyDoc(false);
    }

    private async promptBindCurrentEmptyDoc(wasDeleted: boolean): Promise<void> {
        const activeDoc = getActiveDocInfo();
        if (!activeDoc) {
            showMessage(
                wasDeleted
                    ? "原主页文档已不存在，请新建并打开一篇空白文档后再绑定"
                    : "尚未绑定主页，请新建并打开一篇空白文档后再点击",
                3000,
                "info"
            );
            return;
        }

        const emptyCheck = await getEmptyDocPlaceholderBlockId(activeDoc.id);
        if (!emptyCheck.isEmpty) {
            showMessage("仅支持将空白文档设为主页，请新建一篇空白文档后再绑定", 3000, "error");
            return;
        }

        const safeTitle = escapeHtml(activeDoc.title);
        const promptText = wasDeleted
            ? `原绑定的主页文档已不存在。<br>是否将空白文档 <strong>「${safeTitle}」</strong> 设为主页？确认后将自动启用清透样式并生成起始页组件。`
            : `当前尚未绑定主页。<br>是否将空白文档 <strong>「${safeTitle}」</strong> 设为主页？确认后将自动启用清透样式并生成起始页组件。`;

        confirmDialog(
            "绑定主页",
            promptText,
            () => {
                void this.bindEmptyDocAsHome(activeDoc, emptyCheck.emptyBlockId);
            },
            undefined,
            "设为主页"
        );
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

    private async bindEmptyDocAsHome(doc: ActiveDocInfo, emptyBlockId?: string): Promise<void> {
        if (!(await docExists(doc.id))) {
            showMessage("绑定失败：当前文档不存在或无法访问", 3000, "error");
            return;
        }
        this.config.homeDocId = doc.id;
        await this.saveConfig();

        if (this.onSeedHome) {
            await this.onSeedHome(doc.id, emptyBlockId);
        }
        // 生成默认组件后自动启用思源原生只读锁，立即进入纯交互锁定态
        await fetchSyncPost("/api/attr/setBlockAttrs", {
            id: doc.id,
            attrs: { "custom-sy-readonly": "true" }
        });
        this.syncHomeThemeMark();
        showMessage(`已将「${doc.title}」设为主页`, 2500);
    }
}
