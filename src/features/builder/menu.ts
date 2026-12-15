import { client } from "../../shared/api-client";
import { ListProcessor } from "./builder";
import { settings } from "../../core/settings";
import { buildDocsFromListFast } from "../insert-moc/index/action";
import { getOutermostList } from "../../shared/utils/dom-utils";
import { i18n } from "../../shared/utils";
import { addPluginMenuItem } from "../../shared/utils/menu-utils";

/**
 * 块标菜单回调
 * @param detail 事件细节
 * @returns void
 */
export function buildDoc({ detail }: any) {
    const { menu, blockElements } = detail;
    if (!blockElements || blockElements.length === 0) return;

    const blockElement = blockElements[0];
    const blockId = blockElement.getAttribute("data-node-id");
    const blockType = blockElement.getAttribute("data-type");

    // 1. Only show for NodeList (the container), not individual items
    if (blockType !== "NodeList") return;

    // 2. Check if it is the outermost list (and not inside an embed)
    const outermostList = getOutermostList(blockElement);
    if (outermostList !== blockElement) return;

    const wysiwyg = blockElement.closest(".protyle-wysiwyg");
    const hasIndex = blockElement.hasAttribute("custom-index-create")
        || Boolean(wysiwyg?.querySelector("[custom-index-create]"));
    const hasOutline = blockElement.hasAttribute("custom-outline-create")
        || Boolean(wysiwyg?.querySelector("[custom-outline-create]"));

    if (hasIndex && hasOutline) return;

    menu.addSeparator();

    if (!hasIndex) {
        addPluginMenuItem(menu, {
            id: "indexos-build-doc",
            icon: "iconLeft",
            label: i18n.builderMenu.buildDoc,
            click: () => syncManager(blockId, blockType, "PUSH_TO_DOC")
        });
    }

    if (!hasOutline) {
        addPluginMenuItem(menu, {
            id: "indexos-build-heading",
            icon: "iconDown",
            label: i18n.builderMenu.buildHeading,
            click: () => syncManager(blockId, blockType, "PUSH_TO_BOTTOM")
        });
    }
}

async function syncManager(sourceBlockId: string, sourceType: string, actionType: string) {
    try {
        if (actionType === "PUSH_TO_DOC") {
            await buildDocsFromListFast(sourceBlockId);
            // @ts-ignore
            client.pushMsg({
                msg: i18n.builderMenu.syncSuccess,
                timeout: 3000
            });
            return;
        }

        const processor = new ListProcessor();
        await processor.processRecursive(sourceBlockId, sourceType, actionType);

        // 统一纳入标准大纲自动更新体系（开启图标与双向更新）
        const attrsRes = await client.getBlockAttrs({ id: sourceBlockId });
        const attrs = attrsRes.data || {};
        if (actionType === "PUSH_TO_BOTTOM" && !attrs["custom-outline-create"]) {
            await settings.load();
            const merged = settings.getMergedConfigForOutline({ iconOutline: true });
            await client.setBlockAttrs({
                id: sourceBlockId,
                attrs: { "custom-outline-create": JSON.stringify(merged) }
            });
        }

        if (processor.ibp.errors.length > 0) { // Access via ibp
            // @ts-ignore
            client.pushMsg({
                msg: i18n.builderMenu.syncPartial.replace("{n}", processor.ibp.errors.length.toString()),
                timeout: 5000
            });
        } else {
            // @ts-ignore
            client.pushMsg({
                msg: i18n.builderMenu.syncSuccess,
                timeout: 3000
            });
        }
    } catch (e) {
        console.error(e);
        // @ts-ignore
        client.pushErrMsg({
            msg: i18n.builderMenu.syncError.replace("{error}", e.message),
            timeout: 5000
        });
    }
}
