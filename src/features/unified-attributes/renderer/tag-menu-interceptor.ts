import { post } from "../../../shared/api-client/request";
import { TransactionBatcher } from "../../command/dispatcher/tx-batcher";
import { showMessage } from "siyuan";
import { supertagMonitor } from "../core/supertag-listener";
import { globalSupertagsCache, isDevInitSysEnabled } from "../../command/registration";
import { SupertagRenderer } from "./SupertagRenderer";
import { parseSupertags, serializeSupertags, upsertSupertagInFamily } from "../core/supertag-diff";
import { getUnifiedSupertagList } from "../core/supertag-entity";
import { findConflictingDescendantDocAncestor } from "../core/trigger/descendant-doc-guard";

interface DocContext {
    docId: string;
    editorContainer: HTMLElement;
    titleEl: HTMLElement | null;
}

function resolveCurrentDocContext(): DocContext | null {
    const menu = (window as any).siyuan?.menus?.menu;
    const anchor = (menu?.data || menu?.position?.target) as HTMLElement | null;
    let editorEl = anchor?.closest(".protyle") as HTMLElement | null;
    
    if (!editorEl) {
        editorEl = document.querySelector(".layout__wnd--active .protyle:not(.fn__none)") as HTMLElement | null
            || document.querySelector(".protyle:not(.fn__none)") as HTMLElement | null;
    }

    const titleEl = editorEl?.querySelector(".protyle-title") as HTMLElement | null
        || document.querySelector(".protyle:not(.fn__none) .protyle-title") as HTMLElement | null;

    const docId = titleEl?.getAttribute("data-node-id") 
        || (window as any).activeProtyleInstance?.block?.rootID
        || (window as any).activeProtyleInstance?.block?.id;

    if (!docId) {
        return null;
    }

    return {
        docId,
        editorContainer: editorEl || document.body,
        titleEl
    };
}

async function toggleDocumentSupertag(docId: string, tag: string, context?: DocContext | null): Promise<boolean> {
    try {
        const attrsRes = await post("/api/attr/getBlockAttrs", { id: docId });
        const attrs = attrsRes?.data || attrsRes || {};
        const rawTags = attrs["custom-supertags"];
        const currentCustom = parseSupertags(rawTags);
        const exists = currentCustom.some(t => t.toLowerCase() === tag.toLowerCase());

        let updatedCustom: string[];
        let replacedTags: string[] = [];
        if (exists) {
            updatedCustom = currentCustom.filter(t => t.toLowerCase() !== tag.toLowerCase());
        } else {
            const conflict = await findConflictingDescendantDocAncestor(docId, tag);
            if (conflict) {
                showMessage(`⚠️ 禁止添加 #${tag}：祖先文档已存在子孙文档监听根标签 #${conflict.ancestorTag}`, 4000, "error");
                return false;
            }
            const res = upsertSupertagInFamily(currentCustom, tag);
            updatedCustom = res.nextTags;
            replacedTags = res.replacedTags;
        }

        const updatedCustomJSON = serializeSupertags(updatedCustom);

        const batcher = new TransactionBatcher();
        batcher.addSetAttrs(docId, {
            "custom-supertags": updatedCustomJSON
        });
        await batcher.flush();

        globalSupertagsCache.set(docId, updatedCustom);

        const titleEl = context?.titleEl || document.querySelector(`.protyle-title[data-node-id="${docId}"]`) as HTMLElement | null;
        if (titleEl) {
            if (updatedCustomJSON) {
                titleEl.setAttribute("custom-supertags", updatedCustomJSON);
            } else {
                titleEl.removeAttribute("custom-supertags");
            }
        }

        const editorContainer = context?.editorContainer || (titleEl?.closest(".protyle") as HTMLElement) || document.body;
        await SupertagRenderer.renderDocumentTags(docId, editorContainer);

        if (!exists) {
            await supertagMonitor.processNewTag(docId, tag, { replacedTags });
            showMessage(
                replacedTags.length > 0
                    ? `✓ 已将页面标签切换为: #${tag}`
                    : `✓ 已为页面添加超级标签: #${tag}`,
                2000
            );
        } else {
            supertagMonitor.emit("tag_removed", { blockId: docId, removedTag: tag });
            showMessage(`已移除超级标签: #${tag}`, 2000, "info");
        }

        return !exists;
    } catch (err: any) {
        console.error("[TagMenuInterceptor] 页面更新超级标签失败:", err);
        showMessage(`更新超级标签失败: ${err?.message || err}`, 4000, "error");
        throw err;
    }
}

async function renderSupertagsInPanel(panel: HTMLElement, query: string, docContext?: DocContext | null) {
    panel.innerHTML = "";

    const allSupertags = await getUnifiedSupertagList();
    const queryLower = query.toLowerCase().trim();

    const matched = allSupertags.filter(t => {
        if (!t.enabled) return false;
        if (!queryLower) return true;
        return t.typeName.toLowerCase().includes(queryLower);
    });

    if (matched.length === 0) {
        const empty = document.createElement("div");
        empty.style.cssText = "font-size: 11px; opacity: 0.5; text-align: center; padding: 20px 0; font-style: italic; color: var(--b3-theme-on-surface-light);";
        empty.innerText = "无匹配的超级标签";
        panel.appendChild(empty);
        return;
    }

    const header = document.createElement("div");
    header.style.cssText = "font-size: 11px; font-weight: bold; color: var(--indexos-accent-primary); border-bottom: 1px solid var(--b3-border-color); padding-bottom: 2px; margin-bottom: 4px; display: flex; align-items: center; justify-content: space-between;";
    header.innerHTML = `<span>超级标签</span><span style="opacity: 0.6; font-size: 9px; background: var(--b3-theme-surface); padding: 1px 4px; border-radius: 4px;">${matched.length}</span>`;
    panel.appendChild(header);

    const list = document.createElement("div");
    list.style.cssText = "display: flex; flex-direction: column; gap: 2px;";

    const docId = docContext?.docId;
    const currentTags = docId 
        ? (globalSupertagsCache.get(docId) || parseSupertags(docContext?.titleEl?.getAttribute("custom-supertags") || ""))
        : [];

    const checkedSvg = '<svg class="b3-menu__checked" style="margin-left: auto;"><use xlink:href="#iconSelect"></use></svg>';

    matched.forEach(item => {
        const tagItem = document.createElement("div");
        tagItem.className = "b3-list-item b3-list-item--narrow";
        tagItem.style.cssText = "display: flex; align-items: center; padding: 4px 8px; border-radius: 4px; cursor: pointer; font-size: 12px; transition: background 0.15s ease-in-out;";
        
        const isChecked = currentTags.some(t => t.toLowerCase() === item.typeName.toLowerCase());

        let labelHtml = `<svg class="b3-list-item__graphic" style="width: 12px; height: 12px; color: var(--indexos-accent-primary); margin-right: 6px;"><use xlink:href="#iconTags"></use></svg><span class="b3-list-item__text" style="font-weight: 500; color: var(--b3-theme-on-background);">#${item.typeName}</span>`;
        if (item.hasDataSchema) {
            labelHtml += `<span style="font-size: 9px; opacity: 0.7; margin-left: 4px;">📊</span>`;
        }
        if (item.hasBehavior) {
            labelHtml += `<span style="font-size: 9px; opacity: 0.7; margin-left: 2px;">⚡</span>`;
        }
        if (isChecked) {
            labelHtml += checkedSvg;
        }
        tagItem.innerHTML = labelHtml;
        
        tagItem.addEventListener("click", async (e) => {
            e.stopPropagation();
            e.preventDefault();
            
            const ctx = resolveCurrentDocContext();
            if (!ctx?.docId) {
                showMessage("未找到当前文档上下文，无法添加超级标签", 3000, "error");
                return;
            }

            const isAdded = await toggleDocumentSupertag(ctx.docId, item.typeName, ctx);
            const existingCheck = tagItem.querySelector(".b3-menu__checked");
            if (isAdded) {
                if (!existingCheck) {
                    tagItem.insertAdjacentHTML("beforeend", checkedSvg);
                }
            } else {
                existingCheck?.remove();
            }
        });
        
        list.appendChild(tagItem);
    });

    panel.appendChild(list);
}

function transformTagMenu(menuFilter: HTMLElement, inputEl: HTMLInputElement) {
    if (menuFilter.classList.contains("indexos-transformed")) return;
    menuFilter.classList.add("indexos-transformed");

    const menuEl = menuFilter.closest(".b3-menu") as HTMLElement;
    if (menuEl) {
        menuEl.style.width = "540px";
        menuEl.style.maxWidth = "95vw";
    }

    const nativeList = menuFilter.querySelector(".b3-list--background") as HTMLElement;
    if (!nativeList) return;

    const rowContainer = document.createElement("div");
    rowContainer.style.cssText = "display: flex; flex-direction: row; height: 320px; overflow: hidden; border-top: 1px solid var(--b3-border-color);";

    nativeList.style.cssText = "flex: 1.1; overflow: auto; height: 100%; margin: 0; padding: 4px; box-sizing: border-box;";
    
    nativeList.parentNode?.insertBefore(rowContainer, nativeList);

    const supertagPanel = document.createElement("div");
    supertagPanel.className = "indexos-supertags-panel";
    supertagPanel.style.cssText = "flex: 0.9; overflow-y: auto; height: 100%; padding: 8px; display: flex; flex-direction: column; background: var(--b3-theme-background); border-right: 1px solid var(--b3-border-color); box-sizing: border-box;";
    
    rowContainer.appendChild(supertagPanel);
    rowContainer.appendChild(nativeList);

    const docContext = resolveCurrentDocContext();
    void renderSupertagsInPanel(supertagPanel, "", docContext);

    inputEl.addEventListener("input", () => {
        const query = inputEl.value.trim().toLowerCase();
        void renderSupertagsInPanel(supertagPanel, query, resolveCurrentDocContext());
    });
}

let tagMenuObserver: MutationObserver | null = null;

export function initTagMenuInterceptor() {
    if (!isDevInitSysEnabled()) {
        destroyTagMenuInterceptor();
        return;
    }
    if (tagMenuObserver) return;

    tagMenuObserver = new MutationObserver((mutations) => {
        if (!isDevInitSysEnabled()) {
            destroyTagMenuInterceptor();
            return;
        }
        for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
                if (node.nodeType === 1) {
                    const el = node as HTMLElement;
                    const menuFilter = el.querySelector(".b3-menu__filter") || (el.classList.contains("b3-menu__filter") ? el : null);
                    if (menuFilter) {
                        const input = menuFilter.querySelector("input");
                        if (input && input.placeholder === window.siyuan.languages.tag) {
                            transformTagMenu(menuFilter as HTMLElement, input);
                        }
                    }
                }
            }
        }
    });

    tagMenuObserver.observe(document.body, { childList: true, subtree: true });
}

export function destroyTagMenuInterceptor() {
    if (tagMenuObserver) {
        tagMenuObserver.disconnect();
        tagMenuObserver = null;
    }
    document.querySelectorAll(".indexos-supertags-panel").forEach(el => el.remove());
    document.querySelectorAll(".indexos-transformed").forEach(el => {
        el.classList.remove("indexos-transformed");
    });
}
