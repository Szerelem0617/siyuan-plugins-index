import { client } from "../../shared/api-client";
import { ListProcessor } from "./builder";
import { settings } from "../../core/settings";
import { buildDocsFromListFast } from "../insert-moc/index/action";
import { getOutermostList } from "../../shared/utils/dom-utils";
import { i18n } from "../../shared/utils";
import { addPluginMenuItem } from "../../shared/utils/menu-utils";
import { ATTR_LINKED_AV } from "../../shared/constants";
import { createDatabaseWithBlocks } from "../av/list/create-db";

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

    // 目录块与大纲块完全独立，禁止在其上触发构建器（防止互转或叠加冲突属性）
    if (
        blockElement.hasAttribute("custom-index-create") ||
        blockElement.hasAttribute("custom-outline-create")
    ) {
        return;
    }

    const wysiwyg = blockElement.closest(".protyle-wysiwyg");
    const hasIndex = Boolean(wysiwyg?.querySelector("[custom-index-create]"));
    const hasOutline = Boolean(wysiwyg?.querySelector("[custom-outline-create]"));

    if (hasIndex && hasOutline) return;

    menu.addSeparator();

    if (!hasIndex) {
        addPluginMenuItem(menu, {
            id: "indexos-build-doc",
            icon: "iconLeft",
            label: i18n.builderMenu.buildDoc,
            click: () => runBuildDocs(blockId)
        });
    }

    if (!hasOutline) {
        addPluginMenuItem(menu, {
            id: "indexos-build-heading",
            icon: "iconDown",
            label: i18n.builderMenu.buildHeading,
            click: () => runBuildHeadings(blockId, blockType)
        });
    }
}

async function runBuildDocs(sourceBlockId: string) {
    try {
        await buildDocsFromListFast(sourceBlockId);
        // @ts-ignore
        client.pushMsg({
            msg: i18n.builderMenu.syncSuccess,
            timeout: 3000
        });
    } catch (e: any) {
        console.error(e);
        // @ts-ignore
        client.pushErrMsg({
            msg: i18n.builderMenu.syncError.replace("{error}", e.message),
            timeout: 5000
        });
    }
}

async function runBuildHeadings(sourceBlockId: string, sourceType: string) {
    try {
        const processor = new ListProcessor();
        await processor.processRecursive(sourceBlockId, sourceType);

        // 统一纳入标准大纲自动更新体系（开启图标与双向更新）
        const attrsRes = await client.getBlockAttrs({ id: sourceBlockId });
        const attrs = attrsRes.data || {};
        if (!attrs["custom-outline-create"]) {
            await settings.load();
            const merged = settings.getMergedConfigForOutline({ iconOutline: true });
            await client.setBlockAttrs({
                id: sourceBlockId,
                attrs: { "custom-outline-create": JSON.stringify(merged) }
            });
        }

        // 若该列表此前已绑定数据库，自动将原列表项行原子换绑到新建的标题块
        if (attrs[ATTR_LINKED_AV]) {
            await createDatabaseWithBlocks([sourceBlockId], true);
        }

        if (processor.ibp.errors.length > 0) {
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
    } catch (e: any) {
        console.error(e);
        // @ts-ignore
        client.pushErrMsg({
            msg: i18n.builderMenu.syncError.replace("{error}", e.message),
            timeout: 5000
        });
    }
}
