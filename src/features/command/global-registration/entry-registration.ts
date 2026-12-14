/**
 * entry-registration.ts
 * 全局入口注册：从 entry-config（位置 → 命令）读取，注册到顶栏/底栏/侧栏/命令按钮/;;菜单/快捷键//菜单。
 */

import { commandRegistry } from "../registry/command-registry";
import { plugin } from "../../../shared/utils";
import { dispatchCommand } from "../command-dispatcher";
import { captureSelectionContext } from "../utils/context-extractor";
import { commandStore } from "../store/command-store";
import { updateInlineButtonList, InlineButtonCmd } from "./inline-button";
import { updateCommandPaletteList, PaletteCommand } from "./command-palette";
import { loadEntryConfig, positionCommands } from "../entry-config";
import { updateEntrySlashCommands } from "../../../core/slash";
import { FloatingPalette } from "../../../ui/components/floating-palette";
import { activeBlockTracker, attachPreserveEditorFocus } from "../../unified-attributes/inspector/active-block-tracker";
import { setTopbarFoldedCommands } from "../../../ui/topbar";

export interface EntryCommand {
    id: string;
    label: string;
    commandId: string;
    commandParam: string;
    requiresParams: string;
    position?: string;
    barSel?: string;
}

let registeredTopBars: { id: string, element: HTMLElement }[] = [];
let registeredStatusBars: { id: string, element: HTMLElement }[] = [];
const registeredNativeCommands = new Set<string>();
let currentStatusBarCommands: EntryCommand[] = [];
let currentTopLeftCommands: EntryCommand[] = [];

function createPersistentBarPalette(
    id: string,
    headerTitle: string,
    emptyText: string,
    sectionTitle: string,
    getCommands: () => EntryCommand[]
) {
    return new FloatingPalette({
        id,
        triggers: [],
        headerTitle,
        emptyText,
        gridCols: 4,
        persistent: true,
        onRender: () => [{
            title: sectionTitle,
            items: getCommands().map(tb => {
                const def = commandRegistry.getCommand(tb.commandId);
                return {
                    id: tb.id,
                    title: tb.label,
                    desc: def?.description || tb.commandId,
                    icon: "iconPlay",
                    meta: tb
                };
            })
        }],
        onSelect: (item) => {
            const tb = item.meta as EntryCommand | undefined;
            if (tb) void dispatchCommandById(tb.commandId, tb.commandParam);
        }
    });
}

const statusBarPalette = createPersistentBarPalette(
    "indexos-statusbar-cmd-palette",
    "STATUS BAR COMMANDS",
    "暂无底栏命令",
    "⚡ 底栏快捷命令",
    () => currentStatusBarCommands
);

const topLeftPalette = createPersistentBarPalette(
    "indexos-topbar-left-cmd-palette",
    "TOP BAR COMMANDS",
    "暂无顶栏命令",
    "⚡ 顶栏快捷命令",
    () => currentTopLeftCommands
);

async function toggleBarPalette(anchorEl: HTMLElement, palette: FloatingPalette) {
    if (palette.isOpened()) {
        palette.close();
        return;
    }
    activeBlockTracker.init();
    let unsub: (() => void) | null = null;
    await palette.openAtAnchor(anchorEl, () => {
        unsub?.();
        unsub = null;
    });
    if (!palette.isOpened()) return;
    unsub = activeBlockTracker.subscribe(() => {});
    activeBlockTracker.detectCurrentActiveBlock();
}

function isActiveEntryCommand(id: string): boolean {
    return Boolean(commandStore.get(id)?.enabled);
}

function commandMeta(id: string): { label: string; commandParam: string; requiresParams: string } {
    const entity = commandStore.get(id);
    const hasDefaultInput = entity?.defaultInput && Object.keys(entity.defaultInput).length > 0;
    return {
        label: entity?.name || id,
        commandParam: hasDefaultInput ? JSON.stringify(entity!.defaultInput) : "",
        requiresParams: entity && entity.params && entity.params.length > 0 ? "true" : "false"
    };
}

async function dispatchCommandById(id: string, param: string) {
    console.log(`[Entry Trace] 触发命令入口执行: ${id}`, param);
    try {
        const captured = captureSelectionContext();
        const ctx = {
            blockEl: captured.blockEl || document.body,
            protyleEl: captured.protyleEl,
            selection: { text: captured.text, range: captured.range }
        };
        await dispatchCommand(id, param, ctx as any);
    } catch (err) {
        console.error(`💥 [Entry Trace] 入口执行捕获异常:`, err);
    }
}

/** 顶栏/底栏 位置映射 */
function positionFor(position: string): { kind: "topbar"; position: "right" | "left" } | { kind: "status"; position: "right" } | null {
    switch (position) {
        case "顶栏右": return { kind: "topbar", position: "right" };
        case "顶栏左": return { kind: "topbar", position: "left" };
        case "底栏": return { kind: "status", position: "right" };
        default: return null;
    }
}

/** 注册原生命令面板命令（Ctrl+P + 可绑快捷键） */
function syncNativeCommands(ids: string[]) {
    for (const id of ids) {
        if (registeredNativeCommands.has(id)) continue;
        const meta = commandMeta(id);
        try {
            const callback = async () => {
                // 原生命令注册后无法在会话内注销（思源插件 API 无 removeCommand），
                // 执行前检查是否仍在配置中，避免执行已移除的过期命令
                const current = positionCommands(await loadEntryConfig(), "快捷键");
                if (!current.includes(id)) {
                    console.log(`[Entry] 命令 ${id} 已从『快捷键』位置移除，忽略执行`);
                    return;
                }
                dispatchCommandById(id, meta.commandParam);
            };
            plugin.addCommand({
                langKey: `indexos_${id.replace(/[^a-zA-Z0-9_.-]/g, "_")}`,
                langText: meta.label,
                hotkey: "",
                callback
            });
            registeredNativeCommands.add(id);
        } catch (e) {
            console.error(`[Entry] 原生命令面板注册失败 ${id}:`, e);
        }
    }
}

/** "/菜单" 位置命令 → slash 菜单项 */
function buildEntrySlashCommands(ids: string[]): any[] {
    return ids.map((id) => {
        const meta = commandMeta(id);
        return {
            filter: [id, meta.label],
            html: `<div class="b3-list-item__first"><span class="b3-list-item__text">${meta.label}</span><span class="b3-list-item__meta">命令</span></div>`,
            id: `entry-${id}`,
            callback: async (protyle: any) => {
                // 捕获当前块上下文（slash 触发后光标位于当前块内）
                const selection = window.getSelection();
                let blockEl: HTMLElement | null = null;
                if (selection && selection.anchorNode) {
                    let node = selection.anchorNode;
                    if (node.nodeType !== Node.ELEMENT_NODE) node = node.parentElement;
                    blockEl = (node as HTMLElement)?.closest("[data-node-id]") || null;
                }
                const protyleEl = protyle?.element || (window as any).activeProtyleInstance?.element || null;
                dispatchCommand(id, meta.commandParam, { blockEl: blockEl || document.body, protyleEl } as any);
            }
        };
    });
}

/** 从全局入口配置刷新所有注册面 */
export async function refreshEntryRegistrations() {
    if (!plugin) return;
    const cfg = await loadEntryConfig();

    const newTopBars: EntryCommand[] = [];
    const newStatusBars: EntryCommand[] = [];
    const newInlineBtns: InlineButtonCmd[] = [];
    const newPaletteCmds: PaletteCommand[] = [];

    syncNativeCommands(positionCommands(cfg, "快捷键").filter(isActiveEntryCommand));
    updateEntrySlashCommands(buildEntrySlashCommands(positionCommands(cfg, "/菜单").filter(isActiveEntryCommand)));

    for (const [posName, cmdIds] of Object.entries(cfg.positions)) {
        const pos = positionFor(posName);
        for (const id of cmdIds.map(e => typeof e === "string" ? e : e.id).filter(Boolean)) {
            if (!isActiveEntryCommand(id)) continue;
            const meta = commandMeta(id);
            if (pos?.kind === "topbar") {
                newTopBars.push({ id, label: meta.label, commandId: id, commandParam: meta.commandParam, requiresParams: meta.requiresParams, position: pos.position });
            } else if (pos?.kind === "status") {
                newStatusBars.push({ id, label: meta.label, commandId: id, commandParam: meta.commandParam, requiresParams: meta.requiresParams, position: pos.position });
            }
        }
    }

    for (const id of positionCommands(cfg, "命令按钮")) {
        if (!isActiveEntryCommand(id)) continue;
        const meta = commandMeta(id);
        newInlineBtns.push({ id, label: meta.label, commandId: id, commandParam: meta.commandParam, requiresParams: meta.requiresParams });
    }
    for (const id of positionCommands(cfg, ";;菜单")) {
        if (!isActiveEntryCommand(id)) continue;
        const meta = commandMeta(id);
        const def = commandRegistry.getCommand(id);
        newPaletteCmds.push({
            id,
            label: meta.label,
            description: def?.description || "",
            commandId: id,
            commandParam: meta.commandParam,
            requiresParams: meta.requiresParams
        });
    }

    applyEntryUpdates(newTopBars, newStatusBars, newInlineBtns, newPaletteCmds);
}

function removePluginBarElement(el: HTMLElement | undefined, list: Element[] | undefined) {
    if (!el) return;
    el.remove();
    if (Array.isArray(list)) {
        const idx = list.indexOf(el);
        if (idx !== -1) list.splice(idx, 1);
    }
}

function clearRegisteredBars() {
    for (const rem of registeredTopBars) removePluginBarElement(rem.element, plugin?.topBarIcons);
    registeredTopBars = [];
    for (const rem of registeredStatusBars) removePluginBarElement(rem.element, plugin?.statusBarIcons);
    registeredStatusBars = [];
}

function applyEntryUpdates(
    newTopBars: EntryCommand[],
    newStatusBars: EntryCommand[],
    newInlineBtns: InlineButtonCmd[],
    newPaletteCmds: PaletteCommand[]
) {
    if (!plugin) return;

    clearRegisteredBars();

    const leftTopBars = newTopBars.filter(tb => tb.position === "left");
    const rightTopBars = newTopBars.filter(tb => tb.position === "right");

    // 顶栏左：1~2 条直接显示按钮；≥3 条自动折叠为常驻快捷面板
    currentTopLeftCommands = leftTopBars;
    if (leftTopBars.length <= 2) {
        for (const tb of leftTopBars) {
            const el = plugin.addTopBar({
                icon: "iconPlay",
                title: tb.label,
                position: "left",
                callback: () => dispatchCommandById(tb.commandId, tb.commandParam)
            });
            attachPreserveEditorFocus(el);
            registeredTopBars.push({ id: tb.id, element: el });
        }
    } else {
        const el = plugin.addTopBar({
            icon: "iconPlay",
            title: `快捷命令 (${leftTopBars.length})`,
            position: "left",
            callback: () => { void toggleBarPalette(el, topLeftPalette); }
        });
        attachPreserveEditorFocus(el);
        registeredTopBars.push({ id: "__topbar_left_group__", element: el });
    }

    // 顶栏右：1~2 条直接显示按钮；≥3 条自动折叠进目录插件原有顶栏按钮菜单
    if (rightTopBars.length <= 2) {
        setTopbarFoldedCommands([]);
        for (const tb of rightTopBars) {
            const el = plugin.addTopBar({
                icon: "iconPlay",
                title: tb.label,
                position: "right",
                callback: () => dispatchCommandById(tb.commandId, tb.commandParam)
            });
            attachPreserveEditorFocus(el);
            registeredTopBars.push({ id: tb.id, element: el });
        }
    } else {
        setTopbarFoldedCommands(rightTopBars.map(tb => ({
            label: tb.label,
            run: () => { void dispatchCommandById(tb.commandId, tb.commandParam); }
        })));
    }

    // 底栏：1~2 条直接显示按钮；≥3 条自动折叠为常驻快捷面板
    currentStatusBarCommands = newStatusBars;
    if (newStatusBars.length <= 2) {
        for (const tb of newStatusBars) {
            const btn = document.createElement("button");
            btn.innerHTML = `<svg style="width:13px;height:13px;fill:currentColor;flex-shrink:0"><use xlink:href="#iconPlay"></use></svg><span style="font-size:11px;margin-left:3px;">${tb.label}</span>`;
            btn.style.cssText = "display:inline-flex;align-items:center;gap:3px;padding:0 6px;background:none;border:none;color:var(--b3-theme-on-surface);cursor:pointer;opacity:.85;";
            btn.title = tb.label;
            attachPreserveEditorFocus(btn);
            btn.addEventListener("click", () => dispatchCommandById(tb.commandId, tb.commandParam));
            plugin.addStatusBar({ element: btn, position: "right" });
            registeredStatusBars.push({ id: tb.id, element: btn });
        }
    } else {
        const btn = document.createElement("button");
        btn.innerHTML = `<svg style="width:13px;height:13px;fill:currentColor;flex-shrink:0"><use xlink:href="#iconPlay"></use></svg><span style="font-size:11px;margin-left:3px;">快捷命令 (${newStatusBars.length})</span>`;
        btn.style.cssText = "display:inline-flex;align-items:center;gap:3px;padding:0 6px;background:none;border:none;color:var(--b3-theme-on-surface);cursor:pointer;opacity:.85;";
        btn.title = "点击选择要执行的命令";
        attachPreserveEditorFocus(btn);
        btn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            void toggleBarPalette(btn, statusBarPalette);
        });
        plugin.addStatusBar({ element: btn, position: "right" });
        registeredStatusBars.push({ id: "__statusbar_group__", element: btn });
    }

    updateInlineButtonList(newInlineBtns);
    updateCommandPaletteList(newPaletteCmds);
}

export function destroyEntryRegistrations() {
    statusBarPalette.destroy();
    topLeftPalette.destroy();
    currentStatusBarCommands = [];
    currentTopLeftCommands = [];
    setTopbarFoldedCommands([]);
    clearRegisteredBars();
}
