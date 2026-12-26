/**
 * home-protyle-ui.ts
 *
 * 主页 Protyle DOM 装饰、角标/面包屑控件、文档树蓝金高亮与观察器工厂。
 */

import { fetchSyncPost } from "siyuan";
import { ht } from "./home-ui";

export const INDEXOS_HOME_ICON_ID = "iconIndexOSHome";
export const HOME_ATTR = "data-indexos-home";
export const HOME_LOCKED_ATTR = "data-indexos-home-locked";
export const HOME_THEME_ATTR = "data-indexos-home-theme";
export const HOME_NAV_STYLE_ID = "indexos-home-nav-style";

const CORNER_BAR_CLASS = "indexos-home-corner-bar";
const BREADCRUMB_THEME_BTN_CLASS = "indexos-home-breadcrumb-theme-btn";
const BREADCRUMB_ADD_WIDGET_BTN_CLASS = "indexos-home-breadcrumb-add-btn";

export const INDEXOS_HOME_ICON_SVG = `<symbol id="${INDEXOS_HOME_ICON_ID}" viewBox="0 0 24 24">
    <path fill="var(--home-topbar-fill, rgba(122, 184, 245, 0.24))" d="M5.4 9.5 L12 3.9 L18.6 9.5 V18.4 A1.8 1.8 0 0 1 16.8 20.2 H7.2 A1.8 1.8 0 0 1 5.4 18.4 Z"/>
    <path fill="var(--home-topbar-door-bg, rgba(255, 255, 255, 0.72))" stroke="var(--home-topbar-stroke, #4A90D9)" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" d="M9.75 20.2 V15.4 A2.25 2.25 0 0 1 14.25 15.4 V20.2"/>
    <path fill="none" stroke="var(--home-topbar-stroke, #4A90D9)" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" d="M5.4 10 V18.4 A1.8 1.8 0 0 0 7.2 20.2 H16.8 A1.8 1.8 0 0 0 18.6 18.4 V10"/>
    <path fill="none" stroke="var(--home-topbar-stroke, #4A90D9)" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="M3 10.6 L11.15 3.65 A1.3 1.3 0 0 1 12.85 3.65 L21 10.6"/>
</symbol>`;

const LOCKED_SVG = `<svg><use xlink:href="#iconLock"></use></svg>`;
const SETTINGS_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>`;
const ADD_WIDGET_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><path d="M17 13.8v6.4M13.8 17h6.4"/></svg>`;

export interface ActiveDocInfo {
    id: string;
    title: string;
}

export function getActiveDocInfo(): ActiveDocInfo | null {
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

/** 读取思源原生文档只读锁状态（直接以思源原生 readonly 为唯一真相源） */
export function isNativeProtyleLocked(protyleEl: HTMLElement): boolean {
    const wysiwyg = protyleEl.querySelector<HTMLElement>(":scope > .protyle-content > .protyle-wysiwyg");
    if (wysiwyg?.getAttribute("data-readonly") === "true") return true;
    const nativeUse = protyleEl.querySelector<SVGUseElement>(':scope > .protyle-breadcrumb button[data-type="readonly"] use');
    return nativeUse?.getAttribute("xlink:href") === "#iconLock";
}

/**
 * 渲染主页设置与解锁入口（独立于任何自定义块）：
 * - 锁定态：右上角悬浮迷你胶囊（[设置 | 解锁]）；
 * - 解锁态：设置与添加组件按钮直接嵌入面包屑栏原生锁按钮左侧，零遮挡。
 */
export function ensureCornerControls(
    protyleEl: HTMLElement,
    homeDocId: string,
    callbacks: {
        onOpenSettings: () => void;
        onOpenWidgetPicker: (protyleEl: HTMLElement) => void;
    }
): void {
    const settingsTip = ht("主页设置（启动自动打开、风格、外链方式、默认日记本）", "Homepage Settings");
    let bar = protyleEl.querySelector<HTMLElement>(`:scope > .${CORNER_BAR_CLASS}`);
    if (!bar) {
        bar = document.createElement("div");
        bar.className = CORNER_BAR_CLASS;

        const settingsBtn = document.createElement("button");
        settingsBtn.type = "button";
        settingsBtn.className = "indexos-home-corner-btn indexos-home-theme-btn";
        settingsBtn.innerHTML = SETTINGS_SVG;
        settingsBtn.title = settingsTip;
        settingsBtn.setAttribute("aria-label", settingsTip);
        settingsBtn.addEventListener("click", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            callbacks.onOpenSettings();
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
            } else if (homeDocId) {
                void fetchSyncPost("/api/attr/setBlockAttrs", {
                    id: homeDocId,
                    attrs: { "custom-sy-readonly": "false" }
                });
            }
        });

        bar.append(settingsBtn, sep, lockBtn);
        protyleEl.appendChild(bar);
    }

    const readonlyBtn = protyleEl.querySelector<HTMLButtonElement>(':scope > .protyle-breadcrumb button[data-type="readonly"]');
    if (!readonlyBtn) return;

    let bcSettingsBtn = protyleEl.querySelector<HTMLButtonElement>(`:scope > .protyle-breadcrumb .${BREADCRUMB_THEME_BTN_CLASS}`);
    if (!bcSettingsBtn) {
        bcSettingsBtn = document.createElement("button");
        bcSettingsBtn.type = "button";
        bcSettingsBtn.className = `block__icon fn__flex-center ariaLabel ${BREADCRUMB_THEME_BTN_CLASS}`;
        bcSettingsBtn.innerHTML = SETTINGS_SVG;
        bcSettingsBtn.setAttribute("aria-label", settingsTip);
        bcSettingsBtn.addEventListener("click", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            callbacks.onOpenSettings();
        });
    }
    if (bcSettingsBtn.nextElementSibling !== readonlyBtn) {
        readonlyBtn.before(bcSettingsBtn);
    }

    let bcAddBtn = protyleEl.querySelector<HTMLButtonElement>(`:scope > .protyle-breadcrumb .${BREADCRUMB_ADD_WIDGET_BTN_CLASS}`);
    if (!bcAddBtn) {
        bcAddBtn = document.createElement("button");
        bcAddBtn.type = "button";
        bcAddBtn.className = `indexos-home-edit-only ${BREADCRUMB_ADD_WIDGET_BTN_CLASS}`;
        bcAddBtn.innerHTML = `${ADD_WIDGET_SVG}<span>${ht("添加组件", "Add Widget")}</span>`;
        bcAddBtn.title = ht("打开主页组件库，点击即可添加组件", "Open Homepage Widget Picker");
        bcAddBtn.addEventListener("click", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            callbacks.onOpenWidgetPicker(protyleEl);
        });
    }
    if (bcAddBtn.nextElementSibling !== bcSettingsBtn) {
        bcSettingsBtn.before(bcAddBtn);
    }
}

export function cleanupProtyleDomDecorations(protyleEl: HTMLElement): void {
    protyleEl.removeAttribute(HOME_ATTR);
    protyleEl.removeAttribute(HOME_LOCKED_ATTR);
    protyleEl.removeAttribute(HOME_THEME_ATTR);
    protyleEl.querySelector(`:scope > .${CORNER_BAR_CLASS}`)?.remove();
    protyleEl.querySelector(`:scope > .protyle-breadcrumb .${BREADCRUMB_THEME_BTN_CLASS}`)?.remove();
    protyleEl.querySelector(`:scope > .protyle-breadcrumb .${BREADCRUMB_ADD_WIDGET_BTN_CLASS}`)?.remove();
}

export function createReadonlyObserver(protyleEl: HTMLElement): MutationObserver | null {
    const wysiwyg = protyleEl.querySelector<HTMLElement>(":scope > .protyle-content > .protyle-wysiwyg");
    if (!wysiwyg) return null;
    const observer = new MutationObserver(() => {
        protyleEl.setAttribute(HOME_LOCKED_ATTR, isNativeProtyleLocked(protyleEl) ? "true" : "false");
    });
    observer.observe(wysiwyg, { attributes: true, attributeFilter: ["data-readonly"] });
    return observer;
}

/**
 * 在主页专属 .protyle-hint 上监听渲染，按 data-id 将本插件主页组件项原地置顶到最上方。
 */
export function createSlashHoistObserver(protyleEl: HTMLElement): MutationObserver | null {
    const hintEl = protyleEl.querySelector<HTMLElement>(":scope > .protyle-hint");
    if (!hintEl) return null;

    let hoisting = false;
    const observer = new MutationObserver(() => {
        if (hoisting) return;
        const listBox = hintEl.querySelector<HTMLElement>(":scope > div") ?? hintEl;
        const rawButtons = Array.from(
            listBox.querySelectorAll<HTMLButtonElement>(':scope > button[data-id^="indexos-home-widget-"]')
        );
        if (rawButtons.length === 0) return;

        // 思源 v3.9 会在顶部的「常用」区块与底部插件区块各渲染一份相同 data-id 的按钮，去重只保留一份
        const seen = new Set<string>();
        const uniqueButtons: HTMLButtonElement[] = [];
        const duplicateButtons: HTMLButtonElement[] = [];
        for (const btn of rawButtons) {
            const id = btn.getAttribute("data-id") || "";
            if (seen.has(id)) {
                duplicateButtons.push(btn);
            } else {
                seen.add(id);
                uniqueButtons.push(btn);
            }
        }
        if (duplicateButtons.length === 0 && listBox.firstElementChild === uniqueButtons[0]) return;

        hoisting = true;
        try {
            for (const dup of duplicateButtons) dup.remove();
            const frag = document.createDocumentFragment();
            for (const btn of uniqueButtons) frag.appendChild(btn);
            listBox.querySelector(".indexos-home-slash-sep")?.remove();
            if (listBox.children.length > uniqueButtons.length) {
                const sep = document.createElement("div");
                sep.className = "b3-menu__separator indexos-home-slash-sep";
                frag.appendChild(sep);
            }
            listBox.prepend(frag);
            listBox.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
            uniqueButtons[0].classList.add("b3-list-item--focus");
            listBox.scrollTop = 0;
        } finally {
            hoisting = false;
        }
    });
    observer.observe(hintEl, { childList: true, subtree: true });
    return observer;
}

/** 为左侧文档树中的主页节点注入蓝金色轮廓样式（纯 CSS 规则，树折叠/刷新自动保持） */
export function syncFileTreeHighlight(homeId: string): void {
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

/** 将主页图标固定在左上栏最左侧（紧挨工作空间主菜单 #barMainMenu 右侧） */
export function pinTopBarLeftmost(el: HTMLElement | null): void {
    if (!el || typeof document === "undefined") return;
    const toolbar = document.getElementById("toolbar");
    const mainMenuBtn = document.getElementById("barMainMenu");
    if (!toolbar || !mainMenuBtn || !toolbar.contains(el)) return;
    if (mainMenuBtn.nextElementSibling !== el) {
        mainMenuBtn.after(el);
    }
}
