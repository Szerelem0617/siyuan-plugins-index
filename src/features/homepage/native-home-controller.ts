/**
 * native-home-controller.ts
 *
 * 原生主页绑定、一键跳转、页面级清透主题接管与锁定/解锁编辑控制：
 * - 仅允许将空白文档设为主页，确认绑定后直接生成默认双组件布局（起始页头 + 最近编辑/核心空间）；
 * - 主页默认处于锁定态，自动隐藏文档图标、标题、添加标签提示与块标，仅在右上角展示悬浮锁按钮；
 * - 点击右上角锁按钮切换解锁态后恢复完整思源编辑器控件，便于编辑布局或调整题头图；
 * - 原主页被删除时自动清理失效绑定并提示重新绑定；关闭开发者模式时彻底还原主题与命令。
 */

import { Dialog, fetchSyncPost, openTab, showMessage, type Plugin } from "siyuan";
import { confirmDialog, escapeHtml } from "../../shared/utils";
import {
    ht,
    parseHeroSearchConfigFromKramdown,
    setLiveHeroSearchConfig,
    setLiveHomeThemeStyle,
    type HomeThemeStyle
} from "./home-ui";
import FloatingOmniSearch from "./FloatingOmniSearch.svelte";

export const HOME_HERO_WIDGET_ID = "home-hero";
export const RECENT_FOCUS_WIDGET_ID = "recent-focus";
export const ACTIVITY_HEATMAP_WIDGET_ID = "activity-heatmap";
export const COUNTDOWN_WIDGET_ID = "countdown";
export const TIME_PROGRESS_WIDGET_ID = "time-progress";
export const SERENDIPITY_WIDGET_ID = "serendipity";
export const HABIT_STRIP_WIDGET_ID = "habit-strip";
export const INDEXOS_HOME_ICON_ID = "iconIndexOSHome";

const HOME_CONFIG_STORAGE = "indexos-home.json";
const HOME_COVER_ASSET_NAME = "indexos-home-cover.webp";
const HOME_ATTR = "data-indexos-home";
const HOME_LOCKED_ATTR = "data-indexos-home-locked";
const HOME_THEME_ATTR = "data-indexos-home-theme";
const HOME_NAV_STYLE_ID = "indexos-home-nav-style";
const CORNER_BAR_CLASS = "indexos-home-corner-bar";
const BREADCRUMB_THEME_BTN_CLASS = "indexos-home-breadcrumb-theme-btn";
const WATER_RIPPLE_CLASS = "indexos-water-ripple";
const MESH_CSS_VARS = [
    "--home-bg-angle",
    "--home-m1-x", "--home-m1-y",
    "--home-m2-x", "--home-m2-y",
    "--home-m3-x", "--home-m3-y",
    "--home-m4-x", "--home-m4-y",
    "--home-m5-x", "--home-m5-y"
];
const HOME_COMMAND_KEYS = new Set([
    "openIndexOSHome",
    "openIndexOSOmniSearch",
    "bindCurrentDocAsIndexOSHome",
    "unbindIndexOSHome"
]);

const INDEXOS_HOME_ICON_SVG = `<symbol id="${INDEXOS_HOME_ICON_ID}" viewBox="0 0 24 24">
    <path fill="var(--home-topbar-fill, rgba(122, 184, 245, 0.24))" d="M5.4 9.5 L12 3.9 L18.6 9.5 V18.4 A1.8 1.8 0 0 1 16.8 20.2 H7.2 A1.8 1.8 0 0 1 5.4 18.4 Z"/>
    <path fill="var(--home-topbar-door-bg, rgba(255, 255, 255, 0.72))" stroke="var(--home-topbar-stroke, #4A90D9)" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" d="M9.75 20.2 V15.4 A2.25 2.25 0 0 1 14.25 15.4 V20.2"/>
    <path fill="none" stroke="var(--home-topbar-stroke, #4A90D9)" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" d="M5.4 10 V18.4 A1.8 1.8 0 0 0 7.2 20.2 H16.8 A1.8 1.8 0 0 0 18.6 18.4 V10"/>
    <path fill="none" stroke="var(--home-topbar-stroke, #4A90D9)" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="M3 10.6 L11.15 3.65 A1.3 1.3 0 0 1 12.85 3.65 L21 10.6"/>
</symbol>`;

const LOCKED_SVG = `<svg><use xlink:href="#iconLock"></use></svg>`;
const CRYSTAL_THEME_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.8C9.2 7 6 10.6 6 14.3a6 6 0 1 0 12 0C18 10.6 14.8 7 12 2.8Z"/><path d="M9.5 14.8a2.6 2.6 0 0 0 2.5 2.5"/></svg>`;
const NATIVE_THEME_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.2"/><path d="M12 3.8v16.4"/><path d="M12 7.5l5.4 5.4"/><path d="M12 12.2l4.3 4.3"/></svg>`;

interface HomeSnapshot {
    kramdown: string;
    coverStyle?: string;
    savedAt: number;
}

interface HomeConfig {
    homeDocId: string;
    themeStyle?: HomeThemeStyle;
    snapshot?: HomeSnapshot;
}

/**
 * 清理 Kramdown 中的旧块 ID 与文档级属性，保留全部自定义块 JSON 与多栏超级块宽幅 style，
 * 以便无冲突地还原到新空白主页文档中。
 */
function stripBlockIdsForRestore(kramdown: string): string {
    const lines = kramdown.split(/\r?\n/);
    const out: string[] = [];
    let inCustomBlock = false;
    for (const line of lines) {
        if (line.trimStart().startsWith(";;;")) {
            inCustomBlock = !inCustomBlock;
            out.push(line);
            continue;
        }
        if (!inCustomBlock && /^\{:\s+.+\}\s*$/.test(line)) {
            const cleaned = line
                .replace(/\s+(?:id|updated|title|type|title-img|custom-sy-readonly)="[^"]*"/g, "")
                .replace(/^\{:\s+/, "{: ")
                .trim();
            if (cleaned !== "{: }" && cleaned !== "{:}") {
                out.push(cleaned);
            }
            continue;
        }
        out.push(line);
    }
    return out.join("\n").trim();
}

function formatSnapshotTime(ts: number): string {
    const d = new Date(ts);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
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
    private rippleHandlers = new Map<HTMLElement, (ev: PointerEvent) => void>();
    private snapshotTimer: ReturnType<typeof setTimeout> | null = null;
    private topBarObserver: MutationObserver | null = null;
    private topBarSyncHandler: (() => void) | null = null;
    private floatingSearchMount: { instance: FloatingOmniSearch; host: HTMLElement } | null = null;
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

    public isHomeCurrentlyActive(): boolean {
        if (!this.active || !this.config.homeDocId) return false;
        return getActiveDocInfo()?.id === this.config.homeDocId;
    }

    private pruneDisconnectedObservers(): void {
        for (const [el, obs] of this.hintObservers) {
            if (!el.isConnected) {
                obs.disconnect();
                this.hintObservers.delete(el);
            }
        }
        for (const [el, obs] of this.readonlyObservers) {
            if (!el.isConnected) {
                obs.disconnect();
                this.readonlyObservers.delete(el);
            }
        }
        for (const [el, handler] of this.rippleHandlers) {
            if (!el.isConnected) {
                el.removeEventListener("pointerdown", handler);
                this.rippleHandlers.delete(el);
            }
        }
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

    private getThemeStyle(): HomeThemeStyle {
        return this.config.themeStyle === "native" ? "native" : "crystal";
    }

    private syncThemeButtonAppearance(themeBtn: HTMLButtonElement | null): void {
        if (!themeBtn) return;
        const isNative = this.getThemeStyle() === "native";
        themeBtn.innerHTML = isNative ? NATIVE_THEME_SVG : CRYSTAL_THEME_SVG;
        const tip = isNative
            ? ht("当前：跟随思源主题（点击切换为水滴清透风格）", "Style: Native SiYuan Theme (click for Crystal Dew)")
            : ht("当前：水滴清透风格（点击切换为跟随思源主题）", "Style: Crystal Dew (click for Native SiYuan Theme)");
        themeBtn.setAttribute("aria-label", tip);
        if (!themeBtn.classList.contains("ariaLabel")) {
            themeBtn.title = tip;
        }
    }

    private toggleHomeThemeStyle(): void {
        const next: HomeThemeStyle = this.getThemeStyle() === "native" ? "crystal" : "native";
        this.config.themeStyle = next;
        setLiveHomeThemeStyle(next);
        void this.saveConfig();
        this.syncHomeThemeMark();
        showMessage(
            next === "native"
                ? ht("主页风格已切换：跟随思源主题", "Homepage style: Native SiYuan Theme")
                : ht("主页风格已切换：水滴清透", "Homepage style: Crystal Dew"),
            1800
        );
    }

    /**
     * 渲染主页风格切换与解锁入口（独立于任何自定义块）：
     * - 锁定态：右上角悬浮迷你胶囊（[风格切换 | 解锁]）；
     * - 解锁态：风格切换按钮直接嵌入面包屑栏原生锁按钮左侧，零遮挡。
     */
    private ensureCornerControls(protyleEl: HTMLElement): void {
        let bar = protyleEl.querySelector<HTMLElement>(`:scope > .${CORNER_BAR_CLASS}`);
        if (!bar) {
            bar = document.createElement("div");
            bar.className = CORNER_BAR_CLASS;

            const themeBtn = document.createElement("button");
            themeBtn.type = "button";
            themeBtn.className = "indexos-home-corner-btn indexos-home-theme-btn";
            themeBtn.addEventListener("click", (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                this.toggleHomeThemeStyle();
            });

            const sep = document.createElement("span");
            sep.className = "indexos-home-corner-sep";

            const lockBtn = document.createElement("button");
            lockBtn.type = "button";
            lockBtn.className = "indexos-home-corner-btn indexos-home-lock-btn";
            lockBtn.innerHTML = LOCKED_SVG;
            lockBtn.title = ht("主页已只读锁定（点击解锁以编辑布局、快捷方式与页签）", "Homepage locked (click to unlock editing)");
            lockBtn.setAttribute("aria-label", ht("解锁主页编辑", "Unlock homepage editing"));
            lockBtn.addEventListener("click", (ev) => {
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

            bar.append(themeBtn, sep, lockBtn);
            protyleEl.appendChild(bar);
        }
        this.syncThemeButtonAppearance(bar.querySelector<HTMLButtonElement>(".indexos-home-theme-btn"));

        const readonlyBtn = protyleEl.querySelector<HTMLButtonElement>(':scope > .protyle-breadcrumb button[data-type="readonly"]');
        if (readonlyBtn) {
            let bcThemeBtn = protyleEl.querySelector<HTMLButtonElement>(`:scope > .protyle-breadcrumb .${BREADCRUMB_THEME_BTN_CLASS}`);
            if (!bcThemeBtn) {
                bcThemeBtn = document.createElement("button");
                bcThemeBtn.type = "button";
                bcThemeBtn.className = `block__icon fn__flex-center ariaLabel ${BREADCRUMB_THEME_BTN_CLASS}`;
                bcThemeBtn.addEventListener("click", (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    this.toggleHomeThemeStyle();
                });
            }
            if (bcThemeBtn.nextElementSibling !== readonlyBtn) {
                readonlyBtn.before(bcThemeBtn);
            }
            this.syncThemeButtonAppearance(bcThemeBtn);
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

    /**
     * 为每个主页画布生成错落有致的随机光团坐标（打破机械上下渐变，每次打开主页都有微妙而和谐的空气流动感）。
     */
    private applyOrganicMeshSeeds(protyleEl: HTMLElement): void {
        if (protyleEl.dataset.indexosMeshSeeded === "1") return;
        const rand = (min: number, max: number) => Math.round(min + Math.random() * (max - min));
        const flip = Math.random() < 0.5;
        const m1x = flip ? rand(10, 34) : rand(66, 90);
        const m2x = flip ? rand(64, 90) : rand(10, 36);
        const m3x = flip ? rand(18, 46) : rand(54, 82);
        const m4x = flip ? rand(62, 86) : rand(14, 38);

        protyleEl.style.setProperty("--home-bg-angle", `${rand(136, 214)}deg`);
        protyleEl.style.setProperty("--home-m1-x", `${m1x}%`);
        protyleEl.style.setProperty("--home-m1-y", `${rand(14, 40)}%`);
        protyleEl.style.setProperty("--home-m2-x", `${m2x}%`);
        protyleEl.style.setProperty("--home-m2-y", `${rand(46, 76)}%`);
        protyleEl.style.setProperty("--home-m3-x", `${m3x}%`);
        protyleEl.style.setProperty("--home-m3-y", `${rand(76, 98)}%`);
        protyleEl.style.setProperty("--home-m4-x", `${m4x}%`);
        protyleEl.style.setProperty("--home-m4-y", `${rand(22, 66)}%`);
        protyleEl.style.setProperty("--home-m5-x", `${rand(28, 72)}%`);
        protyleEl.style.setProperty("--home-m5-y", `${rand(30, 62)}%`);
        protyleEl.dataset.indexosMeshSeeded = "1";
    }

    /**
     * 水滴清透态下的点击涟漪特效（双层折射水波 + 中心水珠高光，仅作用于 crystal 风格主页）。
     */
    private attachWaterRippleListener(protyleEl: HTMLElement): void {
        if (this.rippleHandlers.has(protyleEl)) return;
        const handler = (ev: PointerEvent) => {
            if (!this.active || ev.button !== 0) return;
            if (protyleEl.getAttribute(HOME_THEME_ATTR) !== "crystal") return;
            if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
            const target = ev.target as HTMLElement | null;
            if (target?.closest("input, textarea, select")) return;

            const rect = protyleEl.getBoundingClientRect();
            const x = ev.clientX - rect.left;
            const y = ev.clientY - rect.top;
            if (x < 0 || y < 0 || x > rect.width || y > rect.height) return;

            const activeRipples = protyleEl.querySelectorAll<HTMLElement>(`:scope > .${WATER_RIPPLE_CLASS}`);
            if (activeRipples.length >= 8) {
                activeRipples[0].remove();
            }

            const size = Math.round(78 + Math.random() * 30);
            const ripple = document.createElement("span");
            ripple.className = WATER_RIPPLE_CLASS;
            ripple.style.left = `${x}px`;
            ripple.style.top = `${y}px`;
            ripple.style.setProperty("--ripple-size", `${size}px`);
            ripple.style.setProperty("--ripple-rot", `${Math.round(Math.random() * 360)}deg`);
            ripple.innerHTML = `<span class="indexos-water-core"></span><span class="indexos-water-ring outer"></span><span class="indexos-water-ring inner"></span>`;
            protyleEl.appendChild(ripple);
            setTimeout(() => ripple.remove(), 880);
        };
        protyleEl.addEventListener("pointerdown", handler, { passive: true });
        this.rippleHandlers.set(protyleEl, handler);
    }

    private detachWaterRippleListener(protyleEl: HTMLElement): void {
        const handler = this.rippleHandlers.get(protyleEl);
        if (handler) {
            protyleEl.removeEventListener("pointerdown", handler);
            this.rippleHandlers.delete(protyleEl);
        }
        protyleEl.querySelectorAll(`:scope > .${WATER_RIPPLE_CLASS}`).forEach(el => el.remove());
    }

    private cleanupHomeDecorations(protyleEl: HTMLElement): void {
        if (protyleEl.hasAttribute(HOME_ATTR)) protyleEl.removeAttribute(HOME_ATTR);
        if (protyleEl.hasAttribute(HOME_LOCKED_ATTR)) protyleEl.removeAttribute(HOME_LOCKED_ATTR);
        if (protyleEl.hasAttribute(HOME_THEME_ATTR)) protyleEl.removeAttribute(HOME_THEME_ATTR);
        delete protyleEl.dataset.indexosMeshSeeded;
        for (const prop of MESH_CSS_VARS) {
            protyleEl.style.removeProperty(prop);
        }
        protyleEl.querySelector(`:scope > .${CORNER_BAR_CLASS}`)?.remove();
        protyleEl.querySelector(`:scope > .protyle-breadcrumb .${BREADCRUMB_THEME_BTN_CLASS}`)?.remove();
        this.detachReadonlyObserver(protyleEl);
        this.detachSlashHoistObserver(protyleEl);
        this.detachWaterRippleListener(protyleEl);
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
        this.pruneDisconnectedObservers();
        const homeId = this.active ? this.config.homeDocId : "";
        const themeStyle = this.getThemeStyle();
        const protyles = document.querySelectorAll<HTMLElement>(".protyle.fn__flex-1");
        protyles.forEach((protyleEl) => {
            const docId = protyleEl.querySelector<HTMLElement>(".protyle-background, .protyle-title")?.getAttribute("data-node-id") || "";
            if (homeId && docId === homeId) {
                const locked = this.isNativeProtyleLocked(protyleEl);
                protyleEl.setAttribute(HOME_ATTR, "true");
                protyleEl.setAttribute(HOME_LOCKED_ATTR, locked ? "true" : "false");
                protyleEl.setAttribute(HOME_THEME_ATTR, themeStyle);
                this.applyOrganicMeshSeeds(protyleEl);
                this.ensureCornerControls(protyleEl);
                this.attachReadonlyObserver(protyleEl);
                this.attachSlashHoistObserver(protyleEl);
                this.attachWaterRippleListener(protyleEl);
            } else {
                this.cleanupHomeDecorations(protyleEl);
            }
        });

        this.syncFileTreeHighlight(homeId);
        this.pinTopBarLeftmost();

        const activeDoc = getActiveDocInfo();
        const isHomeActive = Boolean(homeId && activeDoc?.id === homeId);
        if (this.topBarEl) {
            this.topBarEl.setAttribute("data-indexos-home-active", isHomeActive ? "true" : "false");
        }
        this.onHomeActiveChange?.(isHomeActive);
    }

    /**
     * 将主页图标固定在左上栏最左侧（紧挨工作空间主菜单 #barMainMenu 右侧）。
     */
    private pinTopBarLeftmost(): void {
        const el = this.topBarEl;
        if (!el || typeof document === "undefined") return;
        const toolbar = document.getElementById("toolbar");
        const mainMenuBtn = document.getElementById("barMainMenu");
        if (!toolbar || !mainMenuBtn || !toolbar.contains(el)) return;
        if (mainMenuBtn.nextElementSibling !== el) {
            mainMenuBtn.after(el);
        }
    }

    private attachTopBarObserver(): void {
        if (this.topBarObserver || typeof document === "undefined") return;
        const toolbar = document.getElementById("toolbar");
        if (!toolbar) return;
        let pinning = false;
        this.topBarObserver = new MutationObserver(() => {
            if (pinning || !this.active) return;
            pinning = true;
            try {
                this.pinTopBarLeftmost();
            } finally {
                pinning = false;
            }
        });
        this.topBarObserver.observe(toolbar, { childList: true });
    }

    public async init(): Promise<void> {
        this.active = true;
        this.plugin.addIcons(INDEXOS_HOME_ICON_SVG);

        const saved = await this.plugin.loadData(HOME_CONFIG_STORAGE);
        if (saved && typeof saved.homeDocId === "string") {
            this.config.homeDocId = saved.homeDocId;
        }
        this.config.themeStyle = saved?.themeStyle === "native" ? "native" : "crystal";
        setLiveHomeThemeStyle(this.config.themeStyle);
        if (saved?.snapshot && typeof saved.snapshot.kramdown === "string" && saved.snapshot.kramdown.trim()) {
            this.config.snapshot = {
                kramdown: saved.snapshot.kramdown,
                ...(typeof saved.snapshot.coverStyle === "string" ? { coverStyle: saved.snapshot.coverStyle } : {}),
                savedAt: Number(saved.snapshot.savedAt) || Date.now()
            };
            const cachedSearchCfg = parseHeroSearchConfigFromKramdown(saved.snapshot.kramdown);
            if (cachedSearchCfg) setLiveHeroSearchConfig(cachedSearchCfg);
        }

        // 首次升级时若已有绑定主页但尚无快照，后台自动补采一次
        if (this.config.homeDocId && !this.config.snapshot) {
            this.scheduleSnapshotBackup();
        }

        if (!this.topBarEl) {
            this.topBarEl = this.plugin.addTopBar({
                icon: INDEXOS_HOME_ICON_ID,
                title: ht("主页", "Homepage"),
                position: "left",
                callback: () => {
                    if (!this.active) return;
                    void this.handleHomeAction();
                }
            });
            this.topBarEl.classList.add("indexos-home-topbar-btn");
            this.pinTopBarLeftmost();
        }
        this.attachTopBarObserver();
        if (!this.topBarSyncHandler && typeof window !== "undefined") {
            this.topBarSyncHandler = () => queueMicrotask(() => this.pinTopBarLeftmost());
            window.addEventListener("siyuan-entry-visibility", this.topBarSyncHandler);
            window.addEventListener("siyuan-topbar-change", this.topBarSyncHandler);
        }

        this.removeRegisteredCommands();
        this.plugin.addCommand({
            langKey: "openIndexOSOmniSearch",
            langText: ht("呼出快速搜索", "Open Quick Search"),
            hotkey: "⌥⇧ ",
            callback: () => {
                if (!this.active) return;
                this.toggleFloatingOmniSearch();
            }
        });
        this.plugin.addCommand({
            langKey: "openIndexOSHome",
            langText: ht("打开主页", "Open Homepage"),
            hotkey: "",
            callback: () => {
                if (!this.active) return;
                void this.handleHomeAction();
            }
        });
        this.plugin.addCommand({
            langKey: "bindCurrentDocAsIndexOSHome",
            langText: ht("将当前空白文档设为主页", "Bind Current Empty Document as Homepage"),
            hotkey: "",
            callback: () => {
                if (!this.active) return;
                void this.bindCurrentDocAsHome();
            }
        });
        this.plugin.addCommand({
            langKey: "unbindIndexOSHome",
            langText: ht("解除主页绑定", "Unbind Homepage"),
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
        setLiveHomeThemeStyle("crystal");
        this.closeFloatingOmniSearch();
        this.onHomeActiveChange?.(false);
        if (this.snapshotTimer) {
            clearTimeout(this.snapshotTimer);
            this.snapshotTimer = null;
        }
        this.removeRegisteredCommands();
        for (const obs of this.hintObservers.values()) {
            obs.disconnect();
        }
        this.hintObservers.clear();
        for (const obs of this.readonlyObservers.values()) {
            obs.disconnect();
        }
        this.readonlyObservers.clear();
        for (const [el, handler] of this.rippleHandlers) {
            el.removeEventListener("pointerdown", handler);
        }
        this.rippleHandlers.clear();
        if (typeof document !== "undefined") {
            document.querySelectorAll<HTMLElement>(`[${HOME_ATTR}]`).forEach(el => this.cleanupHomeDecorations(el));
            document.getElementById(HOME_NAV_STYLE_ID)?.remove();
        }
        if (this.topBarObserver) {
            this.topBarObserver.disconnect();
            this.topBarObserver = null;
        }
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

    /**
     * 轻量防抖采集当前已绑定主页的 Kramdown 布局与封面快照（运行时仍严格以 .sy 块为唯一真理源，
     * 快照仅在删页/换页重建主页时作为可选恢复源）。
     */
    public scheduleSnapshotBackup(): void {
        if (!this.active || !this.config.homeDocId) return;
        if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
        this.snapshotTimer = setTimeout(() => {
            this.snapshotTimer = null;
            void this.captureHomeSnapshot();
        }, 2200);
    }

    public async captureHomeSnapshot(): Promise<void> {
        const docId = this.config.homeDocId;
        if (!docId) return;
        try {
            const [kramRes, attrRes] = await Promise.all([
                fetchSyncPost("/api/block/getBlockKramdown", { id: docId }),
                fetchSyncPost("/api/attr/getBlockAttrs", { id: docId })
            ]);
            const rawKramdown = String(kramRes?.data?.kramdown || "");
            if (!rawKramdown.includes(";;;")) return;

            const cleaned = stripBlockIdsForRestore(rawKramdown);
            if (!cleaned) return;

            const coverStyle = typeof attrRes?.data?.["title-img"] === "string"
                ? attrRes.data["title-img"].trim()
                : "";

            const prev = this.config.snapshot;
            if (prev && prev.kramdown === cleaned && (prev.coverStyle || "") === coverStyle) {
                return;
            }

            this.config.snapshot = {
                kramdown: cleaned,
                ...(coverStyle ? { coverStyle } : {}),
                savedAt: Date.now()
            };
            await this.saveConfig();
        } catch {
            // snapshot backup is best-effort and must never interrupt editing
        }
    }

    private closeFloatingOmniSearch(): void {
        if (!this.floatingSearchMount) return;
        this.floatingSearchMount.instance.$destroy();
        this.floatingSearchMount.host.remove();
        this.floatingSearchMount = null;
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
            `.protyle[${HOME_ATTR}="true"]:not(.fn__none) .indexos-home-omni-input`
        );
        if (input) {
            input.focus();
            return;
        }
        if (attempt < 6) {
            setTimeout(() => this.focusHomepageSearchInput(attempt + 1), 80);
        }
    }

    public async handleHomeAction(): Promise<void> {
        let wasDeleted = false;
        if (this.config.homeDocId) {
            if (await docExists(this.config.homeDocId)) {
                openTab({
                    app: this.plugin.app,
                    doc: { id: this.config.homeDocId }
                });
                setTimeout(() => {
                    if (!this.active) return;
                    this.syncHomeThemeMark();
                    this.focusHomepageSearchInput();
                }, 120);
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
        const snapshot = this.config.snapshot;

        if (snapshot?.kramdown) {
            const timeLabel = formatSnapshotTime(snapshot.savedAt);
            const lead = wasDeleted
                ? ht("原绑定的主页文档已不存在。", "The previously bound homepage document no longer exists.")
                : ht("当前尚未绑定主页。", "No homepage is bound yet.");
            const dialog = new Dialog({
                title: ht("绑定主页", "Bind Homepage"),
                content: `<div class="b3-dialog__content">
                    <div class="ft__breakword">
                        ${lead}<br>
                        ${ht(`是否将空白文档 <strong>「${safeTitle}」</strong> 设为主页？`, `Set empty document <strong>"${safeTitle}"</strong> as your homepage?`)}<br>
                        <span class="indexos-home-restore-hint">${ht(`检测到上次主页配置快照（保存于 ${timeLabel}），可一键恢复快捷方式、组件配置与多栏排版。`, `Found a previous homepage snapshot (${timeLabel}) with your shortcuts, widgets, and layout.`)}</span>
                    </div>
                </div>
                <div class="b3-dialog__action">
                    <button class="b3-button b3-button--cancel" data-act="cancel">${ht("取消", "Cancel")}</button>
                    <div class="fn__space"></div>
                    <button class="b3-button b3-button--cancel" data-act="default">${ht("使用默认模板", "Default Template")}</button>
                    <div class="fn__space"></div>
                    <button class="b3-button b3-button--text" data-act="restore">${ht("恢复上次配置", "Restore Snapshot")}</button>
                </div>`,
                width: "540px"
            });
            dialog.element.classList.add("indexos-dialog");
            dialog.element.querySelector('[data-act="cancel"]')?.addEventListener("click", () => dialog.destroy());
            dialog.element.querySelector('[data-act="default"]')?.addEventListener("click", () => {
                dialog.destroy();
                void this.bindEmptyDocAsHome(activeDoc, emptyCheck.emptyBlockId, false);
            });
            dialog.element.querySelector('[data-act="restore"]')?.addEventListener("click", () => {
                dialog.destroy();
                void this.bindEmptyDocAsHome(activeDoc, emptyCheck.emptyBlockId, true);
            });
            return;
        }

        const promptText = wasDeleted
            ? `原绑定的主页文档已不存在。<br>是否将空白文档 <strong>「${safeTitle}」</strong> 设为主页？确认后将自动启用清透样式并生成起始页组件。`
            : `当前尚未绑定主页。<br>是否将空白文档 <strong>「${safeTitle}」</strong> 设为主页？确认后将自动启用清透样式并生成起始页组件。`;

        confirmDialog(
            "绑定主页",
            promptText,
            () => {
                void this.bindEmptyDocAsHome(activeDoc, emptyCheck.emptyBlockId, false);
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
        // 解除绑定前立即落盘一份最新快照，便于后续换页一键搬家恢复
        await this.captureHomeSnapshot();
        this.config.homeDocId = "";
        await this.saveConfig();
        this.syncHomeThemeMark();
        showMessage("已解除主页绑定并保存配置快照", 2500);
    }

    /**
     * 将插件内置题头图写入思源原生工作区 assets/ 目录（与思源内置题头图同机制）：
     * - 跨端同步（手机/网页/多电脑）100% 稳定，不依赖插件安装目录或是否卸载插件；
     * - 固定文件名覆盖写入，重复绑定不产生垃圾副本。
     */
    private async ensureHomeCoverAsset(): Promise<string> {
        const pluginAssetUrl = `/plugins/${this.plugin.name}/assets/home-cover.webp`;
        const resp = await fetch(pluginAssetUrl);
        if (!resp.ok) {
            throw new Error(`无法读取插件内置题头图 (${pluginAssetUrl}, HTTP ${resp.status})`);
        }
        const blob = await resp.blob();
        const formData = new FormData();
        formData.append("path", `/data/assets/${HOME_COVER_ASSET_NAME}`);
        formData.append("isDir", "false");
        formData.append("file", blob, HOME_COVER_ASSET_NAME);
        const putRes = await fetchSyncPost("/api/file/putFile", formData);
        if (putRes?.code !== 0) {
            throw new Error(putRes?.msg || "写入思源 assets 目录失败");
        }
        return `assets/${HOME_COVER_ASSET_NAME}`;
    }

    private async bindEmptyDocAsHome(doc: ActiveDocInfo, emptyBlockId?: string, useSnapshot = false): Promise<void> {
        if (!(await docExists(doc.id))) {
            showMessage("绑定失败：当前文档不存在或无法访问", 3000, "error");
            return;
        }
        const restoreKramdown = useSnapshot ? this.config.snapshot?.kramdown : undefined;
        const restoreCoverStyle = useSnapshot ? this.config.snapshot?.coverStyle : undefined;

        this.config.homeDocId = doc.id;
        await this.saveConfig();

        if (this.onSeedHome) {
            await this.onSeedHome(doc.id, emptyBlockId, restoreKramdown);
        }

        const attrs: Record<string, string> = { "custom-sy-readonly": "true" };
        if (restoreCoverStyle) {
            attrs["title-img"] = restoreCoverStyle;
        } else {
            try {
                const coverRelPath = await this.ensureHomeCoverAsset();
                attrs["title-img"] = `background-image:url("${coverRelPath}");`;
            } catch (err: any) {
                console.error("[Homepage] 默认题头图写入失败:", err);
                showMessage(`主页已绑定，但默认题头图写入失败：${err?.message || err}`, 4000, "error");
            }
        }

        await fetchSyncPost("/api/attr/setBlockAttrs", {
            id: doc.id,
            attrs
        });
        this.syncHomeThemeMark();
        this.scheduleSnapshotBackup();
        showMessage(
            restoreKramdown ? `已将「${doc.title}」设为主页并恢复上次配置` : `已将「${doc.title}」设为主页`,
            2500
        );
    }
}
