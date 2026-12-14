import { dispatchCommand } from "../command-dispatcher";
import { executeSupertagCommand } from "../utils/supertag-rules";
import { commandRegistry } from "../registry/command-registry";
import { showMessage, Dialog } from "siyuan";
import { isDevInitSysEnabled, SUPERTAG_REGISTRY, COMMAND_BINDINGS, getLayer2CommandDisplayName } from "../registration";
import { refreshSupertagRegistry } from "../utils/sync-service";
import { openIndexDropdown } from "../../../ui/components/index-dropdown";
import { parseSupertags } from "../../unified-attributes/core/supertag-diff";

// ─────────────────────────────────────────────────────────────────────────────
// Protocol helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 思源 3.7.3 官方标准 Plugin Protocol 格式：
 *   siyuan://plugins/siyuan-plugins-index/exec/{commandIdOrName}?p={encodedParam}
 */
const PROTOCOL = "siyuan://plugins/siyuan-plugins-index/";

export interface BtnPayload {
    /** 命令 ID 或中文名 */
    command: string;
    /** 附加参数（可选） */
    param?: string;
    /** 按钮显示文本（写链接时原样存，读链接时只取 command） */
    label?: string;
}

/** 将 payload 序列化为思源 3.7.3 规范的 siyuan://plugins/siyuan-plugins-index/ URL */
export function encodeBtnHref(payload: BtnPayload): string {
    const cmdPart = encodeURIComponent(payload.command);
    const params = new URLSearchParams();
    if (payload.param) params.set("p", payload.param);
    const query = params.toString();
    return `${PROTOCOL}exec/${cmdPart}${query ? "?" + query : ""}`;
}

/** 从 siyuan://plugins/siyuan-plugins-index/ URL 解析 payload */
export function decodeBtnHref(href: string): BtnPayload | null {
    if (!href || !href.startsWith(PROTOCOL)) return null;
    const rest = href.slice(PROTOCOL.length);

    if (rest.startsWith("exec/")) {
        try {
            const withoutExec = rest.slice("exec/".length);
            const [cmdEncoded, queryStr] = withoutExec.split("?");
            const command = decodeURIComponent(cmdEncoded);
            const params = new URLSearchParams(queryStr || "");
            return { command, param: params.get("p") || undefined };
        } catch {
            return null;
        }
    }

    try {
        const json = JSON.parse(decodeURIComponent(atob(rest)));
        return { command: json.commandId || "", param: json.param || undefined };
    } catch {
        return null;
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Available inline commands registry (fed by entry-registration.ts scan)
// ─────────────────────────────────────────────────────────────────────────────

export interface InlineButtonCmd {
    id: string;
    label: string;
    commandId: string;
    commandParam: string;
    requiresParams: string;
}

let availableInlineCommands: InlineButtonCmd[] = [];

export function updateInlineButtonList(buttonCmds: InlineButtonCmd[]) {
    availableInlineCommands = buttonCmds;
}

export function getInlineButtonCommands(): InlineButtonCmd[] {
    return availableInlineCommands;
}

// ─────────────────────────────────────────────────────────────────────────────

export function getInlineButtonSlashCommand() {
    if (!isDevInitSysEnabled()) return null;

    return {
        filter: ["btn", "button", "按钮", "插入命令按钮"],
        html: `<div class="b3-list-item__first"><span class="b3-list-item__text">插入命令按钮</span><span class="b3-list-item__meta">Index</span></div>`,
        id: "insertSmartButton",
        callback: (protyle: any) => {
            if (typeof protyle.insert === "function") protyle.insert("");

            const href = encodeBtnHref({ command: "sys.configure" });
            const inlineDOM = `<span data-type="a" data-href="${href}">⚙️ 配置命令</span>&#8203;`;

            const selection = window.getSelection();
            let savedRange: Range | null = null;
            if (selection && selection.rangeCount > 0) {
                savedRange = selection.getRangeAt(0).cloneRange();
            }

            setTimeout(() => {
                try {
                    if (savedRange && selection) {
                        selection.removeAllRanges();
                        selection.addRange(savedRange);
                        if (!selection.isCollapsed) document.execCommand("delete");
                    }
                    if (typeof protyle.insert === "function") protyle.insert(inlineDOM, false);
                    else document.execCommand("insertHTML", false, inlineDOM);
                } catch (e) {
                    console.error("[InlineButton] Insert failed:", e);
                }
            }, 50);
        }
    };
}

// ─────────────────────────────────────────────────────────────────────────────
// Click handler
// ─────────────────────────────────────────────────────────────────────────────

export async function handleInlineButtonClick(event: MouseEvent) {
    const path = event.composedPath();
    const linkEl = path.find((el: any) =>
        el instanceof HTMLElement &&
        el.tagName === "SPAN" &&
        el.getAttribute("data-type")?.includes("a") &&
        el.getAttribute("data-href")?.startsWith(PROTOCOL)
    ) as HTMLElement | undefined;

    if (!linkEl) return;

    event.stopPropagation();
    event.preventDefault();

    const href = linkEl.getAttribute("data-href")!;
    const payload = decodeBtnHref(href);

    if (!payload) {
        showMessage("无法解析按钮链接", -1, "error");
        return;
    }

    // Alt+Click intercepting to open detached parameters dialog
    if (event.altKey && payload.command !== "sys.configure") {
        const { configureDetachedCommand } = await import("./detached-config");
        configureDetachedCommand(linkEl);
        return;
    }

    // ── 配置模式 ──────────────────────────────────────────────────────────
    if (payload.command === "sys.configure") {
        const range = document.createRange();
        range.selectNode(linkEl);
        const selection = window.getSelection();
        if (selection) { selection.removeAllRanges(); selection.addRange(range); }
        openButtonConfigurationDialog(range);
        return;
    }

    // ── 执行模式：优先检查 Supertag 规则动作，再查全局命令注册表 ──────────────
    const ruleEntry = SUPERTAG_REGISTRY.find(r => r.commandRef === payload.command && r.script);
    if (ruleEntry) {
        const parentBlock = linkEl.closest("[data-node-id]") as HTMLElement | null;
        await executeSupertagCommand(ruleEntry, {
            blockEl: parentBlock || document.body,
            protyleEl: null,
            supertag: ruleEntry.typeTag,
            triggerEl: linkEl
        } as any);
        return;
    }

    const def = commandRegistry.findByNameOrId(payload.command);
    if (!def) {
        showMessage(`找不到命令「${payload.command}」，请检查按钮链接`, -1, "error");
        return;
    }

    // 1. Force refresh registry to get latest database mapping details
    try {
        await refreshSupertagRegistry();
    } catch (e) {
        console.warn("[InlineButton] Failed to refresh registry:", e);
    }

    // Resolve Param Mapping dynamically with priority
    let paramMapping: any = null;
    const parentBlock = linkEl.closest("[data-node-id]") as HTMLElement | null;

    // 👑 Detached Command Highest Priority: 优先尊重脱钩按钮独立烘焙的硬参数
    if (payload.param !== undefined && payload.param !== null && payload.param !== "") {
        try {
            paramMapping = JSON.parse(payload.param);
        } catch (_) {
            paramMapping = payload.param;
        }
    } else {
        if (parentBlock) {
            // Priority 1: Check if the parent block has any supertags
            const blockTags = parseSupertags(parentBlock.getAttribute("custom-supertags") || "");
            
            for (const tag of blockTags) {
                const match = SUPERTAG_REGISTRY.find(item =>
                    item.commandRef === def.id && item.typeTag === tag
                );
                if (match) {
                    paramMapping = match.inputMapping ? JSON.stringify(match.inputMapping) : "";
                    break;
                }
            }
        }

        // Priority 2: Use mapping defined for the command globally in Command-DB
        if (paramMapping === null) {
            const cmdConfig = Object.values(COMMAND_BINDINGS).find(c => c.commandRef === payload.command || c.commandRef === def.id);
            if (cmdConfig) {
                paramMapping = cmdConfig.inputMapping;
            }
        }
    }

    const mockContext = {
        blockEl: parentBlock || document.body,
        protyleEl: null,
        triggerEl: linkEl
    };
    const sources = paramMapping !== null && paramMapping !== undefined ? { manual: paramMapping } : undefined;
    dispatchCommand(payload.command, paramMapping, mockContext as any, sources);
}

// ─────────────────────────────────────────────────────────────────────────────
// Paste hook：把 siyuan-btn:// 文本粘贴转换为思源行内链接
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 捕获页面标题行 (.protyle-title) 的粘贴事件：
 * 思源 Title.ts 不触发 plugin.eventBus("paste")，因此通过捕获阶段拦截 tag 链接，避免被当成纯文本粘贴进标题。
 */
export function handleTitleTagPaste(event: ClipboardEvent) {
    if (!isDevInitSysEnabled()) return;
    const target = event.target as HTMLElement | null;
    const titleEl = target?.closest?.(".protyle-title") as HTMLElement | null;
    if (!titleEl) return;

    const textPlain = event.clipboardData?.getData("text/plain")?.trim() || "";
    const tagPrefix = `${PROTOCOL}tag/`;
    if (!textPlain.startsWith(tagPrefix)) return;

    const rawTag = textPlain.slice(tagPrefix.length).split(/[?#]/)[0];
    const tagName = decodeURIComponent(rawTag).replace(/^#/, "").trim();
    if (!tagName) return;

    event.preventDefault();
    event.stopPropagation();

    const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
    const docId = titleEl.getAttribute("data-node-id") || activeProtyle?.block?.rootID || activeProtyle?.block?.id || "";
    if (!docId) {
        showMessage("未找到目标页面，无法粘贴打标", 2500, "info");
        return;
    }

    void dispatchCommand("index.toggleSupertag", { tag: tagName, id: docId, action: "add" }, {
        blockEl: titleEl,
        protyleEl: (titleEl.closest(".protyle") as HTMLElement | null) || activeProtyle?.element || null,
        targetBlockId: docId,
        vars: { target_id: docId, tag: tagName }
    });
}

/**
 * 注册到 SiYuan 的 paste 事件。
 * 当用户粘贴纯文本是 siyuan-btn:// 链接时，自动转为带友好名称的行内按钮。
 */
export function handleBtnPaste(event: CustomEvent) {
    const { textPlain, resolve, protyle } = event.detail;

    if (!textPlain?.startsWith(PROTOCOL)) {
        // 与本功能无关，不调用 resolve，让思源循原生流程继续
        return;
    }

    const trimmed = textPlain.trim();
    const tagPrefix = `${PROTOCOL}tag/`;
    if (trimmed.startsWith(tagPrefix)) {
        const rawTag = trimmed.slice(tagPrefix.length).split(/[?#]/)[0];
        const tagName = decodeURIComponent(rawTag).replace(/^#/, "").trim();
        if (!tagName) {
            resolve(undefined);
            return;
        }

        event.preventDefault();
        resolve({ siyuanHTML: "" });

        const sel = window.getSelection();
        const anchorNode = sel?.anchorNode;
        const anchorEl = anchorNode instanceof HTMLElement ? anchorNode : anchorNode?.parentElement;
        const blockEl = (anchorEl?.closest("[data-node-id]") as HTMLElement | null)
            || (protyle?.wysiwyg?.element?.querySelector(".protyle-wysiwyg--select") as HTMLElement | null);
        const blockId = blockEl?.getAttribute("data-node-id") || protyle?.block?.id || protyle?.block?.rootID || "";

        if (!blockId) {
            showMessage("未找到目标块，无法粘贴打标", 2500, "info");
            return;
        }

        void dispatchCommand("index.toggleSupertag", { tag: tagName, id: blockId, action: "add" }, {
            blockEl: blockEl || document.body,
            protyleEl: protyle?.element || blockEl?.closest(".protyle") || null,
            targetBlockId: blockId,
            vars: { target_id: blockId, tag: tagName }
        });
        return;
    }

    event.preventDefault();
    const payload = decodeBtnHref(trimmed);

    if (!payload) {
        console.warn("[BtnPaste] decode failed, fallback");
        resolve(undefined);
        return;
    }

    // 查找命令，决定显示名称（优先从 Command-DB / COMMAND_BINDINGS 匹配精准别名）
    let displayName = payload.command;
    if (payload.command !== "sys.configure") {
        const binding = Object.values(COMMAND_BINDINGS).find(b => b.commandRef === payload.command);
        if (binding?.methodName) {
            displayName = binding.methodName;
        } else {
            const def = commandRegistry.findByNameOrId(payload.command);
            if (def) displayName = def.name;
        }
    }

    const href = encodeBtnHref({ command: payload.command, param: payload.param });
    const siyuanHTML = `<span data-type="a" data-href="${href}">${displayName}</span>`;
    resolve({ siyuanHTML });
}

// ─────────────────────────────────────────────────────────────────────────────
// Configuration dialog
// ─────────────────────────────────────────────────────────────────────────────

async function openButtonConfigurationDialog(targetRange: Range) {
    const dialog = new Dialog({
        title: "配置命令",
        content: `<div id="inline-btn-config-container" style="height: 100%;"></div>`,
        width: "580px",
        height: "540px"
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector('.b3-dialog__header')?.remove();

    const InlineButtonConfigDialog = (await import("./InlineButtonConfigDialog.svelte")).default;
    new InlineButtonConfigDialog({
        target: dialog.element.querySelector("#inline-btn-config-container")!,
        props: {
            dialog,
            targetRange
        }
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// Hover tooltip：悬浮时显示命令名
// ─────────────────────────────────────────────────────────────────────────────

function handleInlineButtonHover(event: MouseEvent) {
    const path = event.composedPath();
    const linkEl = path.find((el: any) =>
        el instanceof HTMLElement &&
        el.tagName === "SPAN" &&
        el.getAttribute("data-type")?.includes("a") &&
        el.getAttribute("data-href")?.startsWith(PROTOCOL)
    ) as HTMLElement | undefined;

    if (!linkEl) return;

    // 已计算过则跳过（缓存在属性上）
    if (linkEl.hasAttribute("data-btn-label")) return;

    const href = linkEl.getAttribute("data-href")!;
    const payload = decodeBtnHref(href);
    if (!payload) return;

    let label = payload.command; // 兜底显示 command 字段
    if (payload.command === "sys.configure") {
        label = "配置命令";
    } else {
        const def = commandRegistry.findByNameOrId(payload.command);
        label = getLayer2CommandDisplayName(payload.command, def?.name || payload.command);
    }

    // data-btn-label → CSS ::before tooltip
    linkEl.setAttribute("data-btn-label", label);
    // aria-label → 覆盖思源原生 popover.ts 的 href tooltip（它优先读 aria-label）
    linkEl.setAttribute("aria-label", label);
}

// ─────────────────────────────────────────────────────────────────────────────
// Lifecycle
// ─────────────────────────────────────────────────────────────────────────────

let listenerAttached = false;

export function initInlineButtonListener() {
    if (!listenerAttached) {
        window.addEventListener("click", handleInlineButtonClick, true);
        window.addEventListener("mouseover", handleInlineButtonHover, true);
        listenerAttached = true;
    }
}

export function destroyInlineButtonListener() {
    if (listenerAttached) {
        window.removeEventListener("click", handleInlineButtonClick, true);
        window.removeEventListener("mouseover", handleInlineButtonHover, true);
        listenerAttached = false;
    }
}
