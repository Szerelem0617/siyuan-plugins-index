import { Menu, showMessage } from "siyuan";
import { syncAttribute } from "./sync/attribute-sync";
import { i18n, parseAVClickEvent } from "../../../shared/utils";
import {
    openEmojiDialog,
    openBuiltInImagesDialog,
    openAssetDialog,
    openTemplateDialog,
    updateCellValue,
    BGS
} from "./special/special-handlers";
import { batchUpdateCellValue } from "./special/batch-update";
import { openDbConfigDialog, setColumnWeakInheritance } from "../av-setting/db-config";
import { getColIDMap } from "../../../shared/utils/av-utils";
class AVEventHandler {
    private onContextMenuBound = this.onContextMenu.bind(this);
    private onMouseDownBound = this.onMouseDown.bind(this);
    private onClickBound = this.onClick.bind(this);
    private lastClickedAVCell: HTMLElement | null = null;
    private bodyObserver: MutationObserver | null = null;
    private panelObserver: MutationObserver | null = null;

    public init() {
        window.addEventListener("contextmenu", this.onContextMenuBound, true);
        window.addEventListener("mousedown", this.onMouseDownBound, true);
        window.addEventListener("click", this.onClickBound, true);
        this.initAvSettingsPanelObserver();
    }

    public destroy() {
        window.removeEventListener("contextmenu", this.onContextMenuBound, true);
        window.removeEventListener("mousedown", this.onMouseDownBound, true);
        window.removeEventListener("click", this.onClickBound, true);
        this.bodyObserver?.disconnect();
        this.bodyObserver = null;
        this.panelObserver?.disconnect();
        this.panelObserver = null;
        this.lastClickedAVCell = null;
    }

    /**
     * 监听思源原生 AV 设置弹窗 (.av__panel)，在「设置」主菜单中注入「数据库设置」入口
     */
    private initAvSettingsPanelObserver() {
        if (typeof document === "undefined" || this.bodyObserver) return;
        this.bodyObserver = new MutationObserver((mutations) => {
            for (const m of mutations) {
                for (const node of Array.from(m.addedNodes)) {
                    if (node instanceof HTMLElement && node.classList.contains("av__panel")) {
                        this.attachToAvSettingsPanel(node);
                    }
                }
            }
        });
        this.bodyObserver.observe(document.body, { childList: true });
    }

    private attachToAvSettingsPanel(panel: HTMLElement) {
        this.injectDbConfigButton(panel);
        this.panelObserver?.disconnect();
        const menuEl = panel.querySelector(".b3-menu");
        if (!menuEl) return;
        this.panelObserver = new MutationObserver(() => {
            this.injectDbConfigButton(panel);
        });
        this.panelObserver.observe(menuEl, { childList: true });
    }

    private injectDbConfigButton(panel: HTMLElement) {
        const menuItems = panel.querySelector(".b3-menu__items");
        if (!menuItems) return;
        // 仅在 AV「设置」主面板（含布局/创建副本项）注入，避免污染字段/筛选/排序子面板
        if (!menuItems.querySelector('button[data-type="go-layout"]')) return;
        if (menuItems.querySelector('[data-indexos-db-config="true"]')) return;

        const hostId = panel.getAttribute("data-av-block-id") || "";
        const avEl = (
            document.querySelector(`.av[data-node-id="${hostId}"]`) ||
            document.querySelector(`.av[data-av-host="${hostId}"]`)
        ) as HTMLElement | null;
        const avId = avEl?.getAttribute("data-av-id") || "";
        const avBlockId = avEl?.getAttribute("data-node-id") || hostId;
        if (!avId) return;

        const sep = document.createElement("button");
        sep.className = "b3-menu__separator";

        const btn = document.createElement("button");
        btn.className = "b3-menu__item indexos-menu-item";
        btn.setAttribute("data-id", "indexos-db-config");
        btn.setAttribute("data-indexos-db-config", "true");
        btn.innerHTML = `<svg class="b3-menu__icon indexos-menu-icon"><use xlink:href="#iconSettings"></use></svg><span class="b3-menu__label">${i18n.dbConfig.dialogTitle}</span>`;
        btn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            panel.remove();
            openDbConfigDialog(avId, avBlockId);
        });

        menuItems.appendChild(sep);
        menuItems.appendChild(btn);
    }

    private getAVCell(event: MouseEvent) {
        const ctx = parseAVClickEvent(event);
        if (!ctx || ctx.isPrimaryKeyCell) return null;
        return ctx.cell;
    }

    private onMouseDown(event: MouseEvent) {
        const cell = this.getAVCell(event);
        if (cell) {
            event.preventDefault();
            event.stopPropagation();
        }
    }

    private async onClick(event: MouseEvent) {
        const cell = this.getAVCell(event);
        if (!cell) return;

        event.preventDefault();
        event.stopPropagation();

        const menu = new Menu("av-sync-menu");
        this.showSyncMenu(menu, cell, event);

        const pos = {
            clientX: event.clientX || cell.getBoundingClientRect().left,
            clientY: event.clientY || cell.getBoundingClientRect().bottom
        };
        menu.open({ x: pos.clientX, y: pos.clientY });
    }

    private onContextMenu(event: MouseEvent) {
        const target = event.target as HTMLElement;
        const cell = target.closest(".av__cell") as HTMLElement;
        if (cell) {
            this.lastClickedAVCell = cell;
        } else {
            this.lastClickedAVCell = null;
        }
    }

    public getLastClickedCell() {
        return this.lastClickedAVCell;
    }

    public getProtyleByElement(element: Element): any {
        try {
            // @ts-ignore
            const root = window.siyuan.layout.layout;
            const find = (node: any): any => {
                if (!node) return null;
                if (node.model && node.model.editor && node.model.editor.protyle && node.model.editor.protyle.element) {
                    if (node.model.editor.protyle.element.contains(element)) {
                        return node.model.editor;
                    }
                }
                if (node.children) {
                    for (const child of node.children) {
                        const res = find(child);
                        if (res) return res;
                    }
                }
                return null;
            }
            return find(root);
        } catch (e) {
            console.error("Protyle lookup error", e);
            return null;
        }
    }

    public async showSyncMenu(menu: Menu, cell: HTMLElement, event?: MouseEvent) {
        const isHeader = !!cell.closest(".av__row--header");
        const row = cell.closest(".av__row") || cell.closest(".av__gallery-item") || cell.closest(".av__kanban-item");
        const avContainer = cell.closest(".av") as HTMLElement;
        if (!avContainer || (!row && !isHeader)) return;

        let protyleInstance: any = null;
        try {
            protyleInstance = this.getProtyleByElement(avContainer);
        } catch (e) {
            console.warn("[SyncPlugin] Protyle lookup failed:", e);
        }

        const avID = avContainer.getAttribute("data-av-id")!;
        const avBlockID = avContainer.getAttribute("data-node-id")!;
        const rowID = isHeader ? null : row?.getAttribute("data-id")!;
        let colID = cell.getAttribute("data-col-id") || cell.getAttribute("data-field-id")!;

        let colType = "";
        let colName = "";
        if (avContainer) {
            const headerCell = avContainer.querySelector(`.av__row--header .av__cell[data-col-id="${colID}"]`);
            if (headerCell) {
                colType = headerCell.getAttribute("data-dtype") || "";
                colName = headerCell.querySelector(".av__celltext")?.textContent?.trim() || "";
            }
        }

        // Add Separator to separate from native items
        menu.addSeparator();

        const updateValueHandler = (val: string) => {
            if (isHeader) {
                batchUpdateCellValue(protyleInstance, avID, colID, val, colType, avBlockID);
            } else {
                updateCellValue(protyleInstance, avID, rowID!, colID, val);
            }
        };

        if (cell) {
            // 1. 图标 (Icon)
            const isIconCol = (cell.querySelector(".b3-menu__avemoji")) || /^icon$/i.test(colName);
            if (isIconCol) {
                menu.addItem({
                    icon: "iconEmoji",
                    label: isHeader ? i18n.dataMenu.batchSetIcon : i18n.dataMenu.selectIcon,
                    click: () => openEmojiDialog(protyleInstance, avID, rowID || "", colID, isHeader, avBlockID, event)
                });
            }

            // 2. 题头图 (Title Image)
            const isTitleImgCol = (colType === "mAsset") || (colType === "text" && /^title-img$/i.test(colName));
            if (isTitleImgCol) {
                const titleImgMenu: any[] = [];

                titleImgMenu.push({
                    icon: "iconLayout",
                    label: i18n.dataMenu.builtinImages,
                    click: () => openBuiltInImagesDialog(protyleInstance, avID, rowID || "", colID, isHeader, avBlockID)
                });

                titleImgMenu.push({
                    icon: "iconImage",
                    label: i18n.dataMenu.assetImage,
                    click: () => openAssetDialog(protyleInstance, avID, rowID || "", colID, isHeader, avBlockID)
                });

                titleImgMenu.push({
                    icon: "iconRefresh",
                    label: i18n.dataMenu.randomImage,
                    click: () => {
                        const randomBg = BGS[Math.floor(Math.random() * BGS.length)];
                        updateValueHandler(randomBg);
                    }
                });

                menu.addItem({
                    icon: "iconImage",
                    label: isHeader ? i18n.dataMenu.batchSetTitleImg : i18n.dataMenu.selectTitleImg,
                    submenu: titleImgMenu
                });
            }

            // 3. 模板 (Template)
            const isTemplateCol = (colType === "template") || (colType === "text" && /^template$/i.test(colName));
            if (isTemplateCol) {
                menu.addItem({
                    icon: "iconMath",
                    label: isHeader ? i18n.dataMenu.batchSetTemplate : i18n.dataMenu.selectTemplate,
                    click: () => openTemplateDialog(protyleInstance, avID, rowID || "", colID, avBlockID, isHeader)
                });
            }

            if (isIconCol || isTitleImgCol || isTemplateCol) {
                menu.addSeparator();
            }
        }

        if (isHeader) {
            // Check if hierarchy columns exist to decide whether to show inheritance
            const { nameToID } = await getColIDMap(avID);
            const hierarchyKeys = ["level", "father", "path"];
            const hasHierarchy = Object.keys(nameToID).some(k => hierarchyKeys.includes(k.toLowerCase()));

            if (hasHierarchy) {
                menu.addItem({
                    icon: "iconSync",
                    label: i18n.dbConfig.setWeakInheritance,
                    click: async () => {
                        try {
                            showMessage(i18n.dbConfig.applyingWeakInheritance, 3000);
                            const updatedCount = await setColumnWeakInheritance(avID, colID, avBlockID);
                            if (updatedCount > 0) {
                                showMessage(`${i18n.dbConfig.saveSyncSuccess} ${updatedCount} ${i18n.dbConfig.saveSyncSuccessCells}`, 3000);
                            } else {
                                showMessage(i18n.dbConfig.saveNoChange, 3000);
                            }
                        } catch (e: any) {
                            showMessage(`${i18n.dbConfig.setWeakInheritanceError} ${e.message}`, 3000, "error");
                        }
                    }
                });
                menu.addSeparator();
            }

            menu.addItem({
                icon: "iconSettings",
                label: i18n.dbConfig.dialogTitle,
                click: () => openDbConfigDialog(avID, avBlockID)
            });
        } else {
            const { nameToID } = await getColIDMap(avID);
            const hierarchyKeys = ["level", "father", "path"];
            const hasHierarchy = Object.keys(nameToID).some(k => hierarchyKeys.includes(k.toLowerCase()));

            if (hasHierarchy) {
                const syncSubmenu = [
                    {
                        icon: "iconSort",
                        label: i18n.dataMenu.level,
                        click: () => syncAttribute(avID, rowID || "first", colID, "level", avBlockID)
                    },
                    {
                        icon: "iconLink",
                        label: i18n.dataMenu.siblings,
                        click: () => syncAttribute(avID, rowID || "first", colID, "siblings", avBlockID)
                    },
                    {
                        icon: "iconDown",
                        label: i18n.dataMenu.descendants,
                        click: () => syncAttribute(avID, rowID || "first", colID, "descendants", avBlockID)
                    },
                    {
                        icon: "iconFilter",
                        label: i18n.dataMenu.filtered,
                        click: () => syncAttribute(avID, rowID || "first", colID, "filtered", avBlockID)
                    }
                ];

                const syncLabel = i18n.dataMenu.syncTo;
                menu.addItem({
                    icon: "iconFilter",
                    label: syncLabel,
                    submenu: syncSubmenu
                });
            } else {
                // Unbound database: only show sync to filtered items
                menu.addItem({
                    icon: "iconFilter",
                    label: i18n.dataMenu.syncToFiltered,
                    click: () => syncAttribute(avID, rowID || "first", colID, "filtered", avBlockID)
                });
            }
        }
    }
}

export const avEventHandler = new AVEventHandler();

/**
 * AV 菜单回调 (open-menu-av)
 */
export function addAVMenuItems({ detail }: any) {
    const { menu } = detail;
    const cell = avEventHandler.getLastClickedCell();
    if (cell && menu) {
        avEventHandler.showSyncMenu(menu, cell);
    }
}