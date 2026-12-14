import { Dialog, showMessage } from "siyuan";
import { commandRegistry } from "../registry/command-registry";
import { decodeBtnHref, encodeBtnHref } from "./inline-button";
import { TransactionBatcher } from "../dispatcher/tx-batcher";
import UnifiedCommandConfigDialog from "../av-interaction/dialogs/UnifiedCommandConfigDialog.svelte";

export function configureDetachedCommand(linkEl: HTMLElement) {
    const href = linkEl.getAttribute("data-href");
    if (!href) return;

    const payload = decodeBtnHref(href);
    if (!payload) {
        showMessage("无法解析按钮链接", -1, "error");
        return;
    }

    const cmdDef = commandRegistry.findByNameOrId(payload.command);
    if (!cmdDef) {
        showMessage(`未找到命令 "${payload.command}"`, -1, "error");
        return;
    }

    const paramsSchema = cmdDef.params || [];
    if (paramsSchema.length === 0) {
        showMessage(`命令 "${cmdDef.name || payload.command}" 不支持参数配置`);
        return;
    }

    let currentInputParams: Record<string, any> = {};
    if (payload.param) {
        try {
            currentInputParams = JSON.parse(payload.param);
        } catch (_) {
            currentInputParams = { param: payload.param };
        }
    } else {
        for (const p of paramsSchema) {
            if (p.default !== undefined) {
                currentInputParams[p.key] = p.default;
            }
        }
    }

    const dialog = new Dialog({
        title: "配置脱钩按钮独立参数 (Detached)",
        content: `<div class="b3-dialog__content" id="detached-param-config-container" style="height: 100%; display: flex; flex-direction: column;"></div>`,
        width: "520px",
        height: "520px"
    });
    dialog.element.classList.add("indexos-dialog");
    dialog.element.querySelector('.b3-dialog__header')?.remove();

    new UnifiedCommandConfigDialog({
        target: dialog.element.querySelector("#detached-param-config-container")!,
        props: {
            dialog,
            commandName: cmdDef.name || payload.command,
            commandId: cmdDef.id,
            paramsSchema,
            currentInputParams,
            inputOnly: true,
            onSave: async (updatedInput: Record<string, any>) => {
                // 生成携带最新独立参数的脱钩 url
                const newHref = encodeBtnHref({
                    command: cmdDef.id,
                    param: JSON.stringify(updatedInput)
                });

                // 直接更新 DOM 属性并通过思源事务持久化所属块，避免弹窗抢占焦点导致 execCommand 失效或退化为纯文本
                linkEl.setAttribute("data-href", newHref);

                const blockEl = linkEl.closest(".protyle-wysiwyg [data-node-id]") as HTMLElement | null;
                const blockId = blockEl?.getAttribute("data-node-id");
                if (blockEl && blockId) {
                    try {
                        const cleanClone = blockEl.cloneNode(true) as HTMLElement;
                        cleanClone.querySelectorAll(".index-block-meta-container").forEach(el => el.remove());
                        const batcher = new TransactionBatcher({ suppressEcho: true });
                        batcher.addOperation({
                            action: "update",
                            id: blockId,
                            data: cleanClone.outerHTML
                        }, blockId);
                        await batcher.flush();
                        showMessage("已成功更新并保存脱钩按钮独立参数 👑");
                        return;
                    } catch (e) {
                        console.error("[DetachedConfig] 持久化按钮参数失败:", e);
                        showMessage("按钮参数保存失败，请重试", 3000, "error");
                        return;
                    }
                }
                showMessage("已更新底层属性");
            }
        }
    });
}
