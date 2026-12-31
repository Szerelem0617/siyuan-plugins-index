/**
 * native-home-controller.ts
 *
 * 原生主页生命周期与状态编排：
 * - 主页文档绑定/解绑与快照恢复（委托 home-snapshot.ts）；
 * - Protyle 主题标记、锁态与角标控件（委托 home-protyle-ui.ts）；
 * - 水面 Canvas 实例、组件库弹窗与悬浮搜索的挂载管理。
 */

import { fetchSyncPost, getAllModels, openTab, Protyle, showMessage, type Plugin } from "siyuan";
import {
    ht,
    notifyHomeEntered,
    parseHeroSearchConfigFromKramdown,
    parseHomeClickOpenMode,
    parseHomeThemeStyle,
    parseUrlOpenMode,
    registerLeaveHomepageHandler,
    setLiveHeroSearchConfig,
    setLiveHomeGlobalSettings,
    type HomeClickOpenMode,
    type HomeThemeStyle,
    type UrlOpenMode
} from "./home-ui";
import { fetchOpenNotebooks } from "./home-queries";
import { supportsInAppWebview } from "./web-tab";
import FloatingOmniSearch from "./FloatingOmniSearch.svelte";
import HomePageSettingsModal from "./HomePageSettingsModal.svelte";
import HomePomodoroIsland from "./HomePomodoroIsland.svelte";
import WidgetPickerModal, { type BuiltinWidgetKind } from "./WidgetPickerModal.svelte";
import { closeHomeGlance } from "./home-glance";
import { closeFloatingFlashcardReview } from "./home-flashcards";
import { HomeWaterSurface } from "./water-canvas";
import { type WeatherMode, isWeatherMode } from "./water/weather-model";
import {
    BUILTIN_TABS,
    DECK_DEFINITIONS,
    DEFAULT_HERO_WIDGET_CONTENT,
    QUADRANT_DECK_ORDER,
    clearRebuiltDeckActiveTabs,
    loadRememberedActiveTab,
    removeRememberedActiveTab,
    saveRememberedActiveTab,
    stageRebuiltDeckActiveTabs,
    type DeckId,
    type DeckTabKind
} from "./deck/deck-types";
import {
    captureHomepageSnapshot,
    cleanupLegacyHomeCoverAsset,
    docExists,
    ensureHomeDocIconFile,
    getEmptyDocPlaceholderBlockId,
    HOME_DOC_ICON_FILE,
    inspectHomepageWidgets,
    openBindHomepageDialog,
    type HomepageDeckBlockInfo,
    type HomepageWidgetInventory,
    type HomeSnapshot
} from "./home-snapshot";
import {
    cleanupProtyleDomDecorations,
    createReadonlyObserver,
    ensureCornerControls,
    getActiveDocInfo,
    HOME_ATTR,
    HOME_LOCKED_ATTR,
    HOME_NAV_STYLE_ID,
    HOME_THEME_ATTR,
    INDEX_HOME_ICON_ID,
    INDEX_HOME_ICON_SVG,
    isNativeProtyleLocked,
    pinTopBarLeftmost,
    syncFileTreeHighlight,
    type ActiveDocInfo
} from "./home-protyle-ui";

export { INDEX_HOME_ICON_ID };
export const HOME_HERO_WIDGET_ID = "home-hero";
export const QUICK_JUMP_WIDGET_ID = "quick-jump";
export const TODAY_FOCUS_WIDGET_ID = "today-focus";
export const VISUAL_BOARD_WIDGET_ID = "visual-board";
export const KNOWLEDGE_REVIEW_WIDGET_ID = "knowledge-review";

const HOME_CONFIG_STORAGE = "index-home.json";
const HOME_COMMAND_KEYS = new Set([
    "openIndexHome",
    "openIndexOmniSearch",
    "bindCurrentDocAsIndexHome",
    "unbindIndexHome"
]);

interface HomeConfig {
    homeDocId: string;
    openOnStartup?: boolean;
    themeStyle?: HomeThemeStyle;
    clickOpenMode?: HomeClickOpenMode;
    urlOpenMode?: UrlOpenMode;
    dailyNotebookId?: string;
    weather?: WeatherMode;
    legacyCoverCleaned?: boolean;
    snapshot?: HomeSnapshot;
}

export class NativeHomeController {
    private plugin: Plugin;
    private config: HomeConfig = { homeDocId: "" };
    private topBarEl: HTMLElement | null = null;
    private active = false;
    private readonlyObservers = new Map<HTMLElement, MutationObserver>();
    private waterSurfaces = new Map<HTMLElement, HomeWaterSurface>();
    private snapshotTimer: ReturnType<typeof setTimeout> | null = null;
    private startupTimer: ReturnType<typeof setTimeout> | null = null;
    private topBarObserver: MutationObserver | null = null;
    private topBarSyncHandler: (() => void) | null = null;
    private floatingSearchMount: { instance: FloatingOmniSearch; host: HTMLElement } | null = null;
    private widgetPickerMount: { instance: WidgetPickerModal; host: HTMLElement } | null = null;
    private pageSettingsMount: { instance: HomePageSettingsModal; host: HTMLElement } | null = null;
    private pomodoroIslandMount: { instance: HomePomodoroIsland; host: HTMLElement } | null = null;
    private homeOverlayEl: HTMLElement | null = null;
    private homeProtyleHostEl: HTMLElement | null = null;
    private homeProtyle: Protyle | null = null;
    private homeOverlayDocId = "";
    private homeOverlayVisible = false;
    private underlyingTabId = "";
    private underlyingRootId = "";
    private suppressAutoHideUntil = 0;
    private fileTreeClickHandler: ((ev: MouseEvent) => void) | null = null;
    private tabBarClickHandler: ((ev: MouseEvent) => void) | null = null;
    private homeKeydownHandler: ((ev: KeyboardEvent) => void) | null = null;
    private emptyCenterObserver: MutationObserver | null = null;
    private onSeedHome?: (docId: string, emptyBlockId?: string, restoreKramdown?: string) => Promise<void>;
    private onHomeActiveChange?: (isHomeActive: boolean) => void;

    constructor(
        plugin: Plugin,
        options?: {
            onSeedHome?: (docId: string, emptyBlockId?: string, restoreKramdown?: string) => Promise<void>;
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

    public isAutoHideSuppressed(): boolean {
        return Date.now() < this.suppressAutoHideUntil;
    }

    private getFocusedCenterTabId(): string {
        const focusedTab = document.querySelector<HTMLElement>(
            '.layout__center .layout__wnd--active .layout-tab-bar li[data-type="tab-header"].item--focus'
        ) ?? document.querySelector<HTMLElement>(
            '.layout__center .layout-tab-bar li[data-type="tab-header"].item--focus'
        );
        return focusedTab?.getAttribute("data-id") || "";
    }

    private getUnderlyingCenterDocId(): string {
        const protyleEl = Array.from(
            document.querySelectorAll<HTMLElement>(".layout__center .protyle.fn__flex-1:not(.fn__none)")
        ).find(el => !el.closest(".index-home-overlay"));
        return protyleEl?.querySelector<HTMLElement>(".protyle-background, .protyle-title")?.getAttribute("data-node-id") || "";
    }

    private captureUnderlyingCenterTab(): void {
        this.underlyingTabId = this.getFocusedCenterTabId();
        this.underlyingRootId = this.getUnderlyingCenterDocId();
    }

    private resolveHomeStageHost(): HTMLElement | null {
        const centerEl = document.querySelector<HTMLElement>(".layout__center");
        if (!centerEl) return null;
        // 锚定到单个 [data-type="wnd"] 窗格，确保右侧分屏打开网页/文档时主页完整保留在左侧窗格；仅无页签空态才挂 .layout__center
        const activeWnd = centerEl.querySelector<HTMLElement>('[data-type="wnd"].layout__wnd--active');
        if (activeWnd) return activeWnd;
        const firstWnd = centerEl.querySelector<HTMLElement>('[data-type="wnd"]');
        return firstWnd || centerEl;
    }

    /**
     * 收起左/右/底侧边栏时，思源 Dock.toggleModel 会自动调用 switchTab 重新聚焦主区底层原有页签并触发 switch-protyle；
     * 另外在分屏态下，右侧分屏窗格切换文档也绝不应误关左侧的主页。
     */
    public shouldIgnoreProtyleAutoHide(switchedRootId: string, switchedProtyleEl?: HTMLElement): boolean {
        if (this.isAutoHideSuppressed()) return true;
        if (!this.homeOverlayVisible) return false;
        const overlayHost = this.homeOverlayEl?.parentElement;
        if (overlayHost?.getAttribute("data-type") === "wnd" && switchedProtyleEl) {
            const switchedWnd = switchedProtyleEl.closest<HTMLElement>('[data-type="wnd"]');
            if (switchedWnd && switchedWnd !== overlayHost) return true;
        }
        if (!this.underlyingRootId) return false;
        if (switchedRootId !== this.underlyingRootId) return false;
        const currentTabId = this.getFocusedCenterTabId();
        return !this.underlyingTabId || !currentTabId || currentTabId === this.underlyingTabId;
    }

    /** 导航离开主页：若请求右侧分屏且当前主页宿主窗格具备真实页签可分屏，则保留左侧主页并让新页签在右侧打开 */
    public leaveForNavigation(options?: { splitRight?: boolean }): void {
        if (!this.homeOverlayVisible) return;
        const host = this.homeOverlayEl?.parentElement;
        if (
            options?.splitRight &&
            host?.getAttribute("data-type") === "wnd" &&
            host.querySelector('.layout-tab-bar li[data-type="tab-header"]')
        ) {
            return;
        }
        this.hideHomeOverlay();
    }

    public closeHomeTabs(showAfter = false): void {
        const homeId = this.active ? this.config.homeDocId : "";
        if (!homeId || !document.getElementById("toolbar")) return;
        for (const item of getAllModels().editor as any[]) {
            if (item.editor?.protyle?.block?.rootID === homeId && item.parent?.parent?.removeTab) {
                if (showAfter) this.suppressAutoHideUntil = Date.now() + 400;
                item.parent.parent.removeTab(item.parent.id, false, false);
            }
        }
        if (showAfter) {
            this.showHomeOverlay(homeId);
            requestAnimationFrame(() => this.syncHomeOverlayOffset());
        }
    }

    public isHomeCurrentlyActive(): boolean {
        if (!this.active || !this.config.homeDocId) return false;
        if (this.homeOverlayVisible) return true;
        return getActiveDocInfo()?.id === this.config.homeDocId;
    }

    private syncHomeOverlayOffset(): void {
        if (!this.homeOverlayEl) return;
        const centerEl = this.homeOverlayEl.parentElement;
        const tabBar = centerEl?.querySelector<HTMLElement>(".layout-tab-bar");
        const barHeight = tabBar ? Math.round(tabBar.getBoundingClientRect().height) : 0;
        this.homeOverlayEl.style.top = `${barHeight > 0 ? barHeight : 0}px`;
    }

    public showHomeOverlay(docId = this.config.homeDocId): void {
        if (!this.active || !docId || typeof document === "undefined") return;
        const stageHost = this.resolveHomeStageHost();
        if (!stageHost) return;

        if (this.homeProtyle && (this.homeOverlayDocId !== docId || !this.homeOverlayEl?.isConnected)) {
            this.destroyHomeOverlay();
        }

        const wasVisible = this.homeOverlayVisible;
        const reusedExisting = Boolean(this.homeOverlayEl);

        if (!this.homeOverlayEl) {
            stageHost.classList.add("index-home-stage-host");
            const overlay = document.createElement("div");
            overlay.className = "index-home-overlay";
            const protyleHost = document.createElement("div");
            protyleHost.className = "fn__flex-1";
            overlay.appendChild(protyleHost);
            stageHost.appendChild(overlay);

            this.homeOverlayEl = overlay;
            this.homeProtyleHostEl = protyleHost;
            this.homeOverlayDocId = docId;
            this.homeProtyle = new Protyle(this.plugin.app, protyleHost, {
                blockId: docId,
                rootId: docId,
                render: {
                    background: true,
                    title: true,
                    gutter: true,
                    scroll: true,
                    breadcrumb: true,
                    breadcrumbContext: false
                },
                action: ["cb-get-all"],
                after: () => {
                    if (!this.active) return;
                    this.syncHomeThemeMark();
                    this.focusHomepageSearchInput();
                }
            });
        } else {
            if (this.homeOverlayEl.parentElement !== stageHost) {
                this.homeOverlayEl.parentElement?.classList.remove("index-home-stage-active", "index-home-stage-host");
                stageHost.classList.add("index-home-stage-host");
                stageHost.appendChild(this.homeOverlayEl);
            }
            this.homeOverlayEl.classList.remove("fn__none");
            this.homeProtyleHostEl?.classList.remove("fn__none");
        }

        if (!this.tabBarClickHandler) {
            this.tabBarClickHandler = (ev: MouseEvent) => {
                if (!this.homeOverlayVisible) return;
                const target = ev.target as HTMLElement | null;
                const tabHeader = target?.closest<HTMLElement>('.layout-tab-bar li[data-type="tab-header"]');
                const host = this.homeOverlayEl?.parentElement;
                if (tabHeader && (!host || host.contains(tabHeader))) {
                    this.hideHomeOverlay();
                }
            };
            document.addEventListener("mousedown", this.tabBarClickHandler, true);
        }

        if (!this.homeKeydownHandler) {
            this.homeKeydownHandler = (ev: KeyboardEvent) => {
                if (!this.homeOverlayVisible || ev.defaultPrevented) return;
                if (this.pageSettingsMount || this.widgetPickerMount || this.floatingSearchMount) return;
                if (document.querySelector(".index-home-modal-backdrop, .glance-backdrop, .hero-sky-popover, .b3-dialog--open, .b3-menu:not(.fn__none)")) return;
                const active = document.activeElement as HTMLElement | null;
                if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT" || active.tagName === "WEBVIEW" || active.isContentEditable)) {
                    return;
                }
                const overlayHost = this.homeOverlayEl?.parentElement;
                if (overlayHost?.getAttribute("data-type") === "wnd" && active) {
                    const activeWnd = active.closest<HTMLElement>('[data-type="wnd"]');
                    if (activeWnd && activeWnd !== overlayHost) return;
                }
                if (ev.key === "Escape") {
                    if (ev.isComposing) return;
                    ev.preventDefault();
                    this.hideHomeOverlay();
                    return;
                }
                // 锁定态「打字即搜索」：直接敲字符或中文输入法起手，自动聚焦到 OmniSearch 并将本次按键自然送入输入框
                if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
                const isPrintableOrIme = (ev.key.length === 1 && ev.key !== " ") || ev.key === "Process";
                if (!isPrintableOrIme) return;
                const protyleEl = this.homeOverlayEl?.querySelector<HTMLElement>(`.protyle[${HOME_ATTR}="true"]`);
                if (protyleEl?.getAttribute(HOME_LOCKED_ATTR) !== "true") return;
                const input = protyleEl.querySelector<HTMLInputElement>(".index-home-omni-input");
                input?.focus();
            };
            document.addEventListener("keydown", this.homeKeydownHandler);
        }

        if (!wasVisible) {
            this.captureUnderlyingCenterTab();
        }
        this.homeOverlayVisible = true;
        stageHost.classList.add("index-home-stage-active");
        this.dismissUnpinnedBlockPanels();
        this.syncHomeOverlayOffset();
        this.syncHomeThemeMark();
        if (!wasVisible && reusedExisting) {
            notifyHomeEntered();
        }
        setTimeout(() => this.focusHomepageSearchInput(), 60);
    }

    private dismissUnpinnedBlockPanels(): void {
        const panels = (window as unknown as {
            siyuan?: { blockPanels?: Array<{ element?: HTMLElement; destroy?: () => void }> };
        }).siyuan?.blockPanels;
        if (!Array.isArray(panels) || panels.length === 0) return;
        for (const panel of [...panels]) {
            if (panel?.element?.getAttribute("data-pin") === "true") continue;
            panel?.destroy?.();
        }
    }

    public hideHomeOverlay(): void {
        if (!this.homeOverlayVisible) return;
        closeHomeGlance();
        closeFloatingFlashcardReview();
        this.homeOverlayVisible = false;
        this.underlyingTabId = "";
        this.underlyingRootId = "";
        this.homeOverlayEl?.parentElement?.classList.remove("index-home-stage-active");
        this.homeOverlayEl?.classList.add("fn__none");
        this.homeProtyleHostEl?.classList.add("fn__none");
        this.syncHomeThemeMark();
    }

    private destroyHomeOverlay(): void {
        this.homeOverlayVisible = false;
        this.homeOverlayDocId = "";
        this.underlyingTabId = "";
        this.underlyingRootId = "";
        this.homeOverlayEl?.parentElement?.classList.remove("index-home-stage-active");
        if (this.tabBarClickHandler) {
            document.removeEventListener("mousedown", this.tabBarClickHandler, true);
            this.tabBarClickHandler = null;
        }
        if (this.homeKeydownHandler) {
            document.removeEventListener("keydown", this.homeKeydownHandler);
            this.homeKeydownHandler = null;
        }
        if (this.homeProtyleHostEl) {
            this.cleanupHomeDecorations(this.homeProtyleHostEl);
        }
        try {
            this.homeProtyle?.destroy();
        } catch {
            // ignore protyle destroy errors
        }
        this.homeProtyle = null;
        this.homeProtyleHostEl = null;
        this.homeOverlayEl?.remove();
        this.homeOverlayEl = null;
    }

    private getThemeStyle(): HomeThemeStyle {
        return parseHomeThemeStyle(this.config.themeStyle);
    }

    private syncLiveGlobalSettings(): void {
        setLiveHomeGlobalSettings({
            themeStyle: this.getThemeStyle(),
            clickOpenMode: parseHomeClickOpenMode(this.config.clickOpenMode),
            urlOpenMode: parseUrlOpenMode(this.config.urlOpenMode),
            dailyNotebookId: typeof this.config.dailyNotebookId === "string" ? this.config.dailyNotebookId : ""
        });
    }

    private getWeather(): WeatherMode {
        return isWeatherMode(this.config.weather) ? this.config.weather : "auto";
    }

    private setWeather(next: WeatherMode): void {
        if (this.getWeather() === next) return;
        this.config.weather = next;
        for (const surface of this.waterSurfaces.values()) {
            surface.setWeather(next);
        }
        void this.saveConfig();
    }

    private closePageSettings(): void {
        if (!this.pageSettingsMount) return;
        this.pageSettingsMount.instance.$destroy();
        this.pageSettingsMount.host.remove();
        this.pageSettingsMount = null;
    }

    private async openPageSettings(): Promise<void> {
        if (this.pageSettingsMount) {
            this.closePageSettings();
            return;
        }
        const notebooks = await fetchOpenNotebooks();
        const host = document.createElement("div");
        document.body.appendChild(host);
        const instance = new HomePageSettingsModal({
            target: host,
            props: {
                openOnStartup: Boolean(this.config.openOnStartup),
                themeStyle: this.getThemeStyle(),
                clickOpenMode: parseHomeClickOpenMode(this.config.clickOpenMode),
                urlOpenMode: parseUrlOpenMode(this.config.urlOpenMode),
                dailyNotebookId: this.config.dailyNotebookId || "",
                notebooks,
                canUseInAppWebview: supportsInAppWebview()
            }
        });
        instance.$on("close", () => this.closePageSettings());
        instance.$on("unbind", () => {
            this.closePageSettings();
            void this.unbindHome();
        });
        instance.$on("save", (ev) => {
            const d = ev.detail;
            this.config.openOnStartup = d.openOnStartup;
            this.config.themeStyle = d.themeStyle;
            this.config.clickOpenMode = d.clickOpenMode;
            this.config.urlOpenMode = d.urlOpenMode;
            this.config.dailyNotebookId = d.dailyNotebookId;
            this.syncLiveGlobalSettings();
            this.syncHomeOverlayOffset();
            void this.saveConfig();
            this.syncHomeThemeMark();
            this.closePageSettings();
            showMessage(ht("主页设置已保存", "Homepage settings saved"), 1600);
        });
        this.pageSettingsMount = { instance, host };
    }

    private pruneDisconnectedObservers(): void {
        for (const [el, obs] of this.readonlyObservers) {
            if (!el.isConnected) { obs.disconnect(); this.readonlyObservers.delete(el); }
        }
        for (const [el, surface] of this.waterSurfaces) {
            if (!el.isConnected) { surface.destroy(); this.waterSurfaces.delete(el); }
        }
    }

    private removeRegisteredCommands(): void {
        if (!Array.isArray(this.plugin.commands)) return;
        this.plugin.commands = this.plugin.commands.filter(c => !HOME_COMMAND_KEYS.has(c.langKey));
    }

    private ensureWaterSurface(protyleEl: HTMLElement, enabled: boolean): void {
        let surface = this.waterSurfaces.get(protyleEl);
        if (!surface) {
            surface = new HomeWaterSurface(protyleEl, {
                initialWeather: this.getWeather(),
                onWeatherChange: (kind) => this.setWeather(kind)
            });
            this.waterSurfaces.set(protyleEl, surface);
        } else {
            surface.setWeather(this.getWeather());
        }
        surface.setEnabled(enabled);
        surface.syncRunState();
    }

    private cleanupHomeDecorations(protyleEl: HTMLElement): void {
        cleanupProtyleDomDecorations(protyleEl);
        this.readonlyObservers.get(protyleEl)?.disconnect();
        this.readonlyObservers.delete(protyleEl);
        this.waterSurfaces.get(protyleEl)?.destroy();
        this.waterSurfaces.delete(protyleEl);
    }

    public syncHomeThemeMark(): void {
        if (typeof document === "undefined") return;
        this.pruneDisconnectedObservers();
        const homeId = this.active ? this.config.homeDocId : "";
        const themeStyle = this.getThemeStyle();

        document.querySelectorAll<HTMLElement>(".protyle.fn__flex-1").forEach((protyleEl) => {
            const docId = protyleEl.querySelector<HTMLElement>(".protyle-background, .protyle-title")?.getAttribute("data-node-id") || "";
            if (homeId && docId === homeId) {
                protyleEl.setAttribute(HOME_ATTR, "true");
                protyleEl.setAttribute(HOME_LOCKED_ATTR, isNativeProtyleLocked(protyleEl) ? "true" : "false");
                protyleEl.setAttribute(HOME_THEME_ATTR, themeStyle);
                ensureCornerControls(protyleEl, homeId, {
                    onOpenSettings: () => void this.openPageSettings(),
                    onOpenWidgetPicker: (el) => void this.openWidgetPicker(el)
                });
                if (!this.readonlyObservers.has(protyleEl)) {
                    const obs = createReadonlyObserver(protyleEl, () => this.pomodoroIslandMount?.instance.resyncDock());
                    if (obs) this.readonlyObservers.set(protyleEl, obs);
                }
                this.ensureWaterSurface(protyleEl, themeStyle === "crystal");
            } else {
                this.cleanupHomeDecorations(protyleEl);
            }
        });

        syncFileTreeHighlight(homeId);
        pinTopBarLeftmost(this.topBarEl);
        this.pomodoroIslandMount?.instance.resyncDock();

        const isHomeActive = Boolean(homeId && (this.homeOverlayVisible || getActiveDocInfo()?.id === homeId));
        if (this.topBarEl) {
            this.topBarEl.setAttribute("data-index-home-active", isHomeActive ? "true" : "false");
        }
        this.onHomeActiveChange?.(isHomeActive);
    }

    private attachTopBarObserver(): void {
        if (this.topBarObserver || typeof document === "undefined") return;
        const toolbar = document.getElementById("toolbar");
        if (!toolbar) return;
        let pinning = false;
        this.topBarObserver = new MutationObserver(() => {
            if (pinning || !this.active) return;
            pinning = true;
            try { pinTopBarLeftmost(this.topBarEl); } finally { pinning = false; }
        });
        this.topBarObserver.observe(toolbar, { childList: true });
    }

    /** 监听主编辑区空页签（关闭最后一个页签后思源插入 .layout__empty），自动切回主页；浅层观察零打字开销 */
    private attachEmptyCenterObserver(): void {
        if (this.emptyCenterObserver || typeof document === "undefined") return;
        const centerEl = document.querySelector<HTMLElement>(".layout__center");
        if (!centerEl) return;
        this.emptyCenterObserver = new MutationObserver((records) => {
            if (!this.active || !this.config.homeDocId || this.homeOverlayVisible) return;
            for (const rec of records) {
                for (const node of Array.from(rec.addedNodes)) {
                    if (!(node instanceof HTMLElement)) continue;
                    if (node.classList.contains("index-home-overlay")) continue;
                    if (node.classList.contains("layout__empty") || node.querySelector(".layout__empty")) {
                        queueMicrotask(() => {
                            if (!this.active || !this.config.homeDocId || this.homeOverlayVisible) return;
                            if (centerEl.querySelector(".layout__empty")) {
                                this.showHomeOverlay(this.config.homeDocId);
                            }
                        });
                        return;
                    }
                }
            }
        });
        this.emptyCenterObserver.observe(centerEl, { childList: true });
    }

    public async init(): Promise<void> {
        this.active = true;
        this.plugin.addIcons(INDEX_HOME_ICON_SVG);

        const saved = await this.plugin.loadData(HOME_CONFIG_STORAGE);
        if (saved && typeof saved.homeDocId === "string") {
            this.config.homeDocId = saved.homeDocId;
        }
        this.config.openOnStartup = Boolean(saved?.openOnStartup);
        this.config.themeStyle = parseHomeThemeStyle(saved?.themeStyle);
        this.config.clickOpenMode = parseHomeClickOpenMode(saved?.clickOpenMode);
        this.config.urlOpenMode = parseUrlOpenMode(saved?.urlOpenMode);
        this.config.dailyNotebookId = typeof saved?.dailyNotebookId === "string" ? saved.dailyNotebookId : "";
        this.config.weather = isWeatherMode(saved?.weather) ? saved.weather : "auto";
        this.config.legacyCoverCleaned = Boolean(saved?.legacyCoverCleaned);
        this.syncLiveGlobalSettings();
        if (saved?.snapshot && typeof saved.snapshot.kramdown === "string" && saved.snapshot.kramdown.trim()) {
            this.config.snapshot = {
                kramdown: saved.snapshot.kramdown,
                savedAt: Number(saved.snapshot.savedAt) || Date.now()
            };
            const cachedSearchCfg = parseHeroSearchConfigFromKramdown(saved.snapshot.kramdown);
            if (cachedSearchCfg) setLiveHeroSearchConfig(cachedSearchCfg);
        }

        if (!this.config.legacyCoverCleaned) {
            void cleanupLegacyHomeCoverAsset(this.config.homeDocId).then(() => {
                if (!this.active) return;
                this.config.legacyCoverCleaned = true;
                void this.saveConfig();
            });
        }

        if (!this.fileTreeClickHandler && typeof document !== "undefined") {
            this.fileTreeClickHandler = (ev: MouseEvent) => {
                const homeId = this.active ? this.config.homeDocId : "";
                if (!homeId || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
                const target = ev.target as HTMLElement | null;
                if (!target) return;
                const homeLi = target.closest<HTMLElement>(`.sy__file li[data-node-id="${homeId}"]`);
                if (homeLi) {
                    if (target.closest(".b3-list-item__toggle, [data-pin-toggle], .b3-list-item__action, [data-pin-more], [data-pin-new], .b3-list-item__icon")) return;
                    ev.preventDefault();
                    ev.stopPropagation();
                    this.showHomeOverlay(homeId);
                    return;
                }
                // 在主页展示期间，若用户主动点击侧边栏文档树/反链/大纲/标签等列表项跳转文档，解除底层同页签保护以正常离开主页
                if (
                    this.homeOverlayVisible &&
                    target.closest(".layout__dockl, .layout__dockr, .layout__dockb") &&
                    target.closest(".b3-list-item") &&
                    !target.closest(".b3-list-item__toggle, [data-pin-toggle], .b3-list-item__action, [data-pin-more], [data-pin-new], .b3-list-item__icon")
                ) {
                    this.underlyingTabId = "";
                    this.underlyingRootId = "";
                }
            };
            document.addEventListener("click", this.fileTreeClickHandler, true);
        }

        if (this.config.homeDocId) {
            if (!this.config.snapshot) this.scheduleSnapshotBackup();
            void this.ensureBoundHomeIcon(this.config.homeDocId);
            this.closeHomeTabs(false);
        }
        registerLeaveHomepageHandler((opts) => this.leaveForNavigation(opts));

        if (!this.topBarEl) {
            this.topBarEl = this.plugin.addTopBar({
                icon: INDEX_HOME_ICON_ID,
                title: ht("主页", "Homepage"),
                position: "left",
                callback: () => { if (this.active) void this.handleHomeAction(); }
            });
            this.topBarEl.classList.add("index-home-topbar-btn");
            pinTopBarLeftmost(this.topBarEl);
        }
        this.attachTopBarObserver();
        this.attachEmptyCenterObserver();
        if (!this.pomodoroIslandMount && typeof document !== "undefined") {
            const host = document.createElement("div");
            document.body.appendChild(host);
            this.pomodoroIslandMount = {
                instance: new HomePomodoroIsland({ target: host }),
                host
            };
        }
        if (!this.topBarSyncHandler && typeof window !== "undefined") {
            this.topBarSyncHandler = () => queueMicrotask(() => pinTopBarLeftmost(this.topBarEl));
            window.addEventListener("siyuan-entry-visibility", this.topBarSyncHandler);
            window.addEventListener("siyuan-topbar-change", this.topBarSyncHandler);
        }

        this.removeRegisteredCommands();
        this.plugin.addCommand({
            langKey: "openIndexOmniSearch",
            langText: ht("呼出快速搜索", "Open Quick Search"),
            hotkey: "⌥⌘S",
            callback: () => { if (this.active) this.toggleFloatingOmniSearch(); }
        });
        this.plugin.addCommand({
            langKey: "openIndexHome",
            langText: ht("打开主页", "Open Homepage"),
            hotkey: "⌥⌘H",
            callback: () => { if (this.active) void this.handleHomeAction(); }
        });
        this.plugin.addCommand({
            langKey: "bindCurrentDocAsIndexHome",
            langText: ht("将当前空白文档设为主页", "Bind Current Empty Document as Homepage"),
            hotkey: "",
            callback: () => { if (this.active) void this.bindCurrentDocAsHome(); }
        });

        this.syncHomeThemeMark();

        if (this.config.homeDocId && (this.config.openOnStartup || Boolean(document.querySelector(".layout__center .layout__empty")))) {
            this.startupTimer = setTimeout(() => {
                this.startupTimer = null;
                if (!this.active || !this.config.homeDocId || this.isHomeCurrentlyActive()) return;
                void docExists(this.config.homeDocId).then((exists) => {
                    if (!exists || !this.active || this.isHomeCurrentlyActive()) return;
                    this.showHomeOverlay(this.config.homeDocId);
                });
            }, 450);
        }
    }

    private async ensureBoundHomeIcon(docId: string): Promise<void> {
        if (!(await ensureHomeDocIconFile())) return;
        const attrRes = await fetchSyncPost("/api/attr/getBlockAttrs", { id: docId });
        if (!attrRes?.data?.icon) {
            await fetchSyncPost("/api/attr/setBlockAttrs", {
                id: docId,
                attrs: { icon: HOME_DOC_ICON_FILE }
            });
        }
    }

    public destroy(): void {
        this.active = false;
        if (this.fileTreeClickHandler) {
            document.removeEventListener("click", this.fileTreeClickHandler, true);
            this.fileTreeClickHandler = null;
        }
        registerLeaveHomepageHandler(null);
        setLiveHomeGlobalSettings({ themeStyle: "crystal", clickOpenMode: "smart", urlOpenMode: "external", dailyNotebookId: "" });
        this.destroyHomeOverlay();
        closeHomeGlance();
        closeFloatingFlashcardReview();
        this.closeFloatingOmniSearch();
        this.closeWidgetPicker();
        this.closePageSettings();
        if (this.pomodoroIslandMount) {
            this.pomodoroIslandMount.instance.$destroy();
            this.pomodoroIslandMount.host.remove();
            this.pomodoroIslandMount = null;
        }
        this.onHomeActiveChange?.(false);
        if (this.snapshotTimer) { clearTimeout(this.snapshotTimer); this.snapshotTimer = null; }
        if (this.startupTimer) { clearTimeout(this.startupTimer); this.startupTimer = null; }
        this.removeRegisteredCommands();
        for (const obs of this.readonlyObservers.values()) obs.disconnect();
        this.readonlyObservers.clear();
        for (const surface of this.waterSurfaces.values()) surface.destroy();
        this.waterSurfaces.clear();
        if (typeof document !== "undefined") {
            document.querySelectorAll<HTMLElement>(`[${HOME_ATTR}]`).forEach(el => this.cleanupHomeDecorations(el));
            document.getElementById(HOME_NAV_STYLE_ID)?.remove();
        }
        this.topBarObserver?.disconnect();
        this.topBarObserver = null;
        this.emptyCenterObserver?.disconnect();
        this.emptyCenterObserver = null;
        if (this.topBarSyncHandler && typeof window !== "undefined") {
            window.removeEventListener("siyuan-entry-visibility", this.topBarSyncHandler);
            window.removeEventListener("siyuan-topbar-change", this.topBarSyncHandler);
            this.topBarSyncHandler = null;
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

    public scheduleSnapshotBackup(): void {
        if (!this.active || !this.config.homeDocId) return;
        if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
        this.snapshotTimer = setTimeout(() => {
            this.snapshotTimer = null;
            void this.captureHomeSnapshot();
        }, 2200);
    }

    public async captureHomeSnapshot(): Promise<void> {
        const next = await captureHomepageSnapshot(this.config.homeDocId, this.config.snapshot);
        if (!next) return;
        this.config.snapshot = next;
        await this.saveConfig();
    }

    private closeFloatingOmniSearch(): void {
        if (!this.floatingSearchMount) return;
        this.floatingSearchMount.instance.$destroy();
        this.floatingSearchMount.host.remove();
        this.floatingSearchMount = null;
    }

    private closeWidgetPicker(): void {
        if (!this.widgetPickerMount) return;
        this.widgetPickerMount.instance.$destroy();
        this.widgetPickerMount.host.remove();
        this.widgetPickerMount = null;
    }

    private async openWidgetPicker(protyleEl: HTMLElement): Promise<void> {
        if (this.widgetPickerMount) {
            this.closeWidgetPicker();
            return;
        }
        if (!this.config.homeDocId) return;
        const inventory = await inspectHomepageWidgets(this.config.homeDocId, this.plugin.name);
        const host = document.createElement("div");
        document.body.appendChild(host);
        const instance = new WidgetPickerModal({
            target: host,
            props: {
                inventory,
                onCreateDefault: async (groupId) => this.createDefaultDeckCard(groupId, protyleEl),
                onToggleWidget: async (groupId, kind) => this.toggleDeckWidget(groupId, kind, protyleEl),
                onInsertHero: async () => this.insertHeroToHome()
            }
        });
        instance.$on("close", () => this.closeWidgetPicker());
        this.widgetPickerMount = { instance, host };
    }

    /**
     * 按标准四象限规则生成 Deck 区域 Markdown（不论用户按什么顺序创建，最终都收敛到同一优雅排版）：
     * - 1 张：单行全宽
     * - 2 张：两行全宽横排
     * - 3 张：第一行 2 列并排 + 第二行 1 张全宽
     * - 4 张：2×2 四象限（上排 红·今日焦点 | 黄·快速跳转，下排 蓝·知识回顾 | 粉·可视看板）
     */
    private buildCanonicalDecksMarkdown(
        decks: ReadonlyArray<Pick<HomepageDeckBlockInfo, "deckId" | "tabs" | "limit">>
    ): string {
        const orderIndex = (id: DeckId) => QUADRANT_DECK_ORDER.indexOf(id);
        const sorted = [...decks].sort((a, b) => orderIndex(a.deckId) - orderIndex(b.deckId));
        const render = (d: Pick<HomepageDeckBlockInfo, "deckId" | "tabs" | "limit">) =>
            this.buildDeckMarkdown(d.deckId, d.tabs, d.limit);

        if (sorted.length === 0) return "";
        if (sorted.length <= 2) {
            return sorted.map(render).join("\n\n");
        }
        if (sorted.length === 3) {
            if (sorted[0].deckId === "today-focus") {
                return [
                    render(sorted[0]),
                    ["{{{col", render(sorted[1]), "", render(sorted[2]), "}}}"].join("\n")
                ].join("\n\n");
            }
            return [
                ["{{{col", render(sorted[0]), "", render(sorted[1]), "}}}"].join("\n"),
                render(sorted[2])
            ].join("\n\n");
        }
        return [
            ["{{{col", render(sorted[0]), "", render(sorted[1]), "}}}"].join("\n"),
            ["{{{col", render(sorted[2]), "", render(sorted[3]), "}}}"].join("\n")
        ].join("\n\n");
    }

    /**
     * 仅在 Deck 区域构成可安全原地重排的连续区（isCanonical === true）时原地替换为新标准排版；
     * 文档上下任意用户内容（笔记、标题、数据库等）完全保留不受触碰。
     */
    private async applyCanonicalDeckLayout(
        prevInv: HomepageWidgetInventory,
        nextDecks: ReadonlyArray<Pick<HomepageDeckBlockInfo, "deckId" | "tabs" | "limit">>,
        activeTabOverrides?: Map<DeckId, string>
    ): Promise<HomepageWidgetInventory | null> {
        const docId = this.config.homeDocId;
        if (!docId) return null;

        // 保留每张既有卡片的当前激活页签记忆，避免重建超级块后跳回默认页签
        const savedTabsByDeckId = new Map<DeckId, string>();
        for (const d of prevInv.decks) {
            const remembered = loadRememberedActiveTab(d.blockId);
            if (remembered) savedTabsByDeckId.set(d.deckId, remembered);
            removeRememberedActiveTab(d.blockId);
        }
        if (activeTabOverrides) {
            for (const [did, tid] of activeTabOverrides) {
                savedTabsByDeckId.set(did, tid);
            }
        }

        const md = this.buildCanonicalDecksMarkdown(nextDecks);
        stageRebuiltDeckActiveTabs(savedTabsByDeckId);
        try {
            if (md) {
                // 原地锚点：优先插在现有连续 Deck 区末块之后（随后删掉旧 Deck 区），
                // 既保持在原位置、又绝不惊动上方或下方的用户内容；尚无 Deck 时优先紧接 Hero 之后，否则置顶。
                const anchorPrevId = prevInv.deckTopLevelBlockIds.length > 0
                    ? prevInv.deckTopLevelBlockIds[prevInv.deckTopLevelBlockIds.length - 1]
                    : prevInv.heroBlockId;
                const insertRes = anchorPrevId
                    ? await fetchSyncPost("/api/block/insertBlock", {
                        dataType: "markdown",
                        data: md,
                        previousID: anchorPrevId
                    })
                    : await fetchSyncPost("/api/block/prependBlock", {
                        dataType: "markdown",
                        data: md,
                        parentID: docId
                    });
                if (insertRes?.code !== 0) {
                    showMessage(`更新主页排版失败：${insertRes?.msg || "当前文档可能不可编辑"}`, 3000, "error");
                    return null;
                }
            }

            // 先插后删，避免文档瞬间变空导致思源额外生成空白占位段
            const idsToDelete = [
                ...prevInv.deckTopLevelBlockIds,
                ...(md ? prevInv.emptyPlaceholderIds : [])
            ];
            for (const oldId of idsToDelete) {
                await fetchSyncPost("/api/block/deleteBlock", { id: oldId });
            }

            this.scheduleSnapshotBackup();
            const nextInv = await inspectHomepageWidgets(docId, this.plugin.name);
            for (const d of nextInv.decks) {
                const tid = savedTabsByDeckId.get(d.deckId);
                if (tid && d.tabs.some(t => t.id === tid)) {
                    saveRememberedActiveTab(d.blockId, tid);
                }
            }
            return nextInv;
        } finally {
            clearRebuiltDeckActiveTabs();
        }
    }

    private async createDefaultDeckCard(
        groupId: DeckId,
        protyleEl: HTMLElement
    ): Promise<HomepageWidgetInventory | null> {
        const docId = this.config.homeDocId;
        if (!docId) return null;

        const inv = await inspectHomepageWidgets(docId, this.plugin.name);
        const defaultTabs = DECK_DEFINITIONS[groupId].defaultTabs.map(t => ({ ...t }));

        if (inv.isCanonical && !inv.decks.some(d => d.deckId === groupId)) {
            return this.applyCanonicalDeckLayout(inv, [
                ...inv.decks,
                { deckId: groupId, tabs: defaultTabs, limit: 16 }
            ]);
        }

        // 用户已手动自定义过排版：绝不重排现有卡片，仅在文末追加新卡
        const md = this.buildDeckMarkdown(groupId, defaultTabs, 16);
        const ok = await this.insertNewBlockToHome(md, protyleEl);
        if (!ok) return null;
        this.scheduleSnapshotBackup();
        return inspectHomepageWidgets(docId, this.plugin.name);
    }

    /** 存在多张同色专属卡时，优先并入页签最多的合集卡（平局取文档中最靠上的第一张），绝不硬塞入灰色混搭卡 */
    private pickTargetDeckForGroup(
        decks: readonly HomepageDeckBlockInfo[],
        groupId: DeckId
    ): HomepageDeckBlockInfo | null {
        let best: HomepageDeckBlockInfo | null = null;
        for (const deck of decks) {
            if (deck.tone !== groupId) continue;
            if (!best || deck.tabs.length > best.tabs.length) {
                best = deck;
            }
        }
        return best;
    }

    private buildDeckMarkdown(deckId: DeckId, tabs: HomepageDeckBlockInfo["tabs"], limit = 16): string {
        return `;;;${this.plugin.name}/${deckId}\n${JSON.stringify({ tabs, limit })}\n;;;`;
    }

    private async insertNewBlockToHome(
        md: string,
        protyleEl: HTMLElement | null,
        prepend = false
    ): Promise<boolean> {
        const docId = this.config.homeDocId;
        if (!docId) return false;

        const res = prepend
            ? await fetchSyncPost("/api/block/prependBlock", { dataType: "markdown", data: md, parentID: docId })
            : await fetchSyncPost("/api/block/appendBlock", { dataType: "markdown", data: md, parentID: docId });
        if (res?.code !== 0) {
            showMessage(`添加组件失败：${res?.msg || "当前文档可能不可编辑"}`, 3000, "error");
            return false;
        }
        if (!prepend && protyleEl) {
            const scrollEl = protyleEl.querySelector<HTMLElement>(":scope > .protyle-content");
            if (scrollEl) {
                setTimeout(() => scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: "smooth" }), 140);
            }
        }
        return true;
    }

    private async removeTabKindsFromDecks(
        decks: readonly HomepageDeckBlockInfo[],
        kindSet: ReadonlySet<DeckTabKind>
    ): Promise<boolean> {
        for (const deck of decks) {
            if (!deck.tabs.some(t => kindSet.has(t.kind))) continue;
            const remaining = deck.tabs.filter(t => !kindSet.has(t.kind));
            if (remaining.length === 0) {
                removeRememberedActiveTab(deck.blockId);
                const res = await fetchSyncPost("/api/block/deleteBlock", { id: deck.blockId });
                if (res?.code !== 0) {
                    showMessage(`移除组件失败：${res?.msg || "当前文档可能不可编辑"}`, 3000, "error");
                    return false;
                }
            } else {
                const md = this.buildDeckMarkdown(deck.deckId, remaining, deck.limit);
                const res = await fetchSyncPost("/api/block/updateBlock", {
                    id: deck.blockId,
                    dataType: "markdown",
                    data: md
                });
                if (res?.code !== 0) {
                    showMessage(`更新组件失败：${res?.msg || "当前文档可能不可编辑"}`, 3000, "error");
                    return false;
                }
            }
        }
        return true;
    }

    private async toggleDeckWidget(
        groupId: DeckId,
        kind: BuiltinWidgetKind,
        protyleEl: HTMLElement
    ): Promise<HomepageWidgetInventory | null> {
        const docId = this.config.homeDocId;
        if (!docId) return null;

        const meta = BUILTIN_TABS[kind];
        const inv = await inspectHomepageWidgets(docId, this.plugin.name);
        if (inv.presentTabKinds.has(kind)) {
            // 若在标准排版下移除该页签会删空整张卡，同步按剩余张数收口到标准排版（4→2+1 / 3→两行横 / 2→单行）
            if (inv.isCanonical) {
                const updatedDecks = inv.decks
                    .map(d => ({
                        deckId: d.deckId,
                        tabs: d.tabs.filter(t => t.kind !== kind),
                        limit: d.limit
                    }))
                    .filter(d => d.tabs.length > 0);
                if (updatedDecks.length < inv.decks.length) {
                    return this.applyCanonicalDeckLayout(inv, updatedDecks);
                }
            }
            const ok = await this.removeTabKindsFromDecks(inv.decks, new Set<DeckTabKind>([kind]));
            if (!ok) return null;
        } else {
            const target = this.pickTargetDeckForGroup(inv.decks, groupId);
            if (target) {
                const nextTabs = [...target.tabs, meta.tab];
                saveRememberedActiveTab(target.blockId, meta.tab.id);
                const md = this.buildDeckMarkdown(target.deckId, nextTabs, target.limit);
                const res = await fetchSyncPost("/api/block/updateBlock", {
                    id: target.blockId,
                    dataType: "markdown",
                    data: md
                });
                if (res?.code !== 0) {
                    showMessage(`更新组件失败：${res?.msg || "当前文档可能不可编辑"}`, 3000, "error");
                    return null;
                }
            } else if (inv.isCanonical && !inv.decks.some(d => d.deckId === groupId)) {
                return this.applyCanonicalDeckLayout(inv, [
                    ...inv.decks,
                    { deckId: groupId, tabs: [meta.tab], limit: 16 }
                ]);
            } else {
                const md = this.buildDeckMarkdown(groupId, [meta.tab]);
                const ok = await this.insertNewBlockToHome(md, protyleEl);
                if (!ok) return null;
            }
        }

        this.scheduleSnapshotBackup();
        return inspectHomepageWidgets(docId, this.plugin.name);
    }

    private async insertHeroToHome(): Promise<HomepageWidgetInventory | null> {
        const docId = this.config.homeDocId;
        if (!docId) return null;
        const md = `;;;${this.plugin.name}/${HOME_HERO_WIDGET_ID}\n${DEFAULT_HERO_WIDGET_CONTENT}\n;;;`;
        const ok = await this.insertNewBlockToHome(md, null, true);
        if (!ok) return null;
        this.scheduleSnapshotBackup();
        showMessage(ht("已添加「起始页头与搜索」", 'Added "Hero & OmniSearch"'), 1800);
        return inspectHomepageWidgets(docId, this.plugin.name);
    }

    public toggleFloatingOmniSearch(): void {
        if (this.floatingSearchMount) {
            this.closeFloatingOmniSearch();
            return;
        }
        const host = document.createElement("div");
        document.body.appendChild(host);
        const instance = new FloatingOmniSearch({
            target: host,
            props: { app: this.plugin.app }
        });
        instance.$on("close", () => this.closeFloatingOmniSearch());
        this.floatingSearchMount = { instance, host };
    }

    private focusHomepageSearchInput(attempt = 0): void {
        if (!this.active) return;
        const input = document.querySelector<HTMLInputElement>(
            `.protyle[${HOME_ATTR}="true"]:not(.fn__none) .index-home-omni-input`
        );
        if (input) { input.focus(); return; }
        if (attempt < 6) setTimeout(() => this.focusHomepageSearchInput(attempt + 1), 80);
    }

    public async handleHomeAction(): Promise<void> {
        if (this.homeOverlayVisible) {
            this.hideHomeOverlay();
            return;
        }
        let wasDeleted = false;
        if (this.config.homeDocId) {
            if (await docExists(this.config.homeDocId)) {
                this.showHomeOverlay(this.config.homeDocId);
                return;
            }
            wasDeleted = true;
            this.destroyHomeOverlay();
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

        openBindHomepageDialog(activeDoc.title, wasDeleted, this.config.snapshot, (useSnapshot) => {
            void this.bindEmptyDocAsHome(activeDoc, emptyCheck.emptyBlockId, useSnapshot);
        });
    }

    public async unbindHome(): Promise<void> {
        const docId = this.config.homeDocId;
        if (!docId) {
            showMessage("当前尚未绑定主页", 2000, "info");
            return;
        }
        await this.captureHomeSnapshot();
        this.destroyHomeOverlay();
        this.config.homeDocId = "";
        await this.saveConfig();
        this.syncHomeThemeMark();

        if (await docExists(docId)) {
            await fetchSyncPost("/api/attr/setBlockAttrs", {
                id: docId,
                attrs: { "custom-sy-readonly": "false" }
            });
            openTab({
                app: this.plugin.app,
                doc: { id: docId }
            });
        }
        showMessage("已解除主页绑定并保存配置快照", 2500);
    }

    private async bindEmptyDocAsHome(doc: ActiveDocInfo, emptyBlockId?: string, useSnapshot = false): Promise<void> {
        if (!(await docExists(doc.id))) {
            showMessage("绑定失败：当前文档不存在或无法访问", 3000, "error");
            return;
        }
        const restoreKramdown = useSnapshot ? this.config.snapshot?.kramdown : undefined;

        this.config.homeDocId = doc.id;
        await this.saveConfig();

        if (this.onSeedHome) {
            await this.onSeedHome(doc.id, emptyBlockId, restoreKramdown);
        }

        const iconReady = await ensureHomeDocIconFile();
        const attrs: Record<string, string> = {
            "custom-sy-readonly": "true",
            ...(iconReady ? { icon: HOME_DOC_ICON_FILE } : {})
        };
        await fetchSyncPost("/api/attr/setBlockAttrs", { id: doc.id, attrs });

        this.closeHomeTabs(true);
        this.scheduleSnapshotBackup();
        showMessage(
            restoreKramdown ? `已将「${doc.title}」设为主页并恢复上次配置` : `已将「${doc.title}」设为主页`,
            2500
        );
    }
}
