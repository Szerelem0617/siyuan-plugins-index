import { client } from "../../shared/api-client";
import { buildDocsFromListFast } from "./index/action";
import { buildHeadingsFromListFast } from "./outline/action";
import { getOutermostList } from "../../shared/utils/dom-utils";
import { i18n } from "../../shared/utils";
import { addPluginMenuItem } from "../../shared/utils/menu-utils";
import { findExistingMocBlock } from "./shared/moc-common";

/**
 * 块标菜单回调：仅在纯最外层列表且当前文档尚未插入目录/大纲时提供构建入口
 */
export function buildDoc({ detail }: any) {
    const { menu, blockElements } = detail;
    if (!blockElements || blockElements.length === 0) return;

    const blockElement = blockElements[0];
    const blockId = blockElement.getAttribute("data-node-id");
    const blockType = blockElement.getAttribute("data-type");

    if (blockType !== "NodeList") return;

    const outermostList = getOutermostList(blockElement);
    if (outermostList !== blockElement) return;

    if (
        blockElement.hasAttribute("custom-index-create") ||
        blockElement.hasAttribute("custom-outline-create")
    ) {
        return;
    }

    const wysiwyg = blockElement.closest(".protyle-wysiwyg");
    if (wysiwyg?.querySelector("[custom-index-create]") || wysiwyg?.querySelector("[custom-outline-create]")) {
        return;
    }

    menu.addSeparator();

    addPluginMenuItem(menu, {
        id: "indexos-build-doc",
        icon: "iconLeft",
        label: i18n.builderMenu.buildDoc,
        click: () => runBuild(blockId, buildDocsFromListFast)
    });

    addPluginMenuItem(menu, {
        id: "indexos-build-heading",
        icon: "iconDown",
        label: i18n.builderMenu.buildHeading,
        click: () => runBuild(blockId, buildHeadingsFromListFast)
    });
}

async function hasExistingMocInDoc(sourceBlockId: string): Promise<boolean> {
    const info = await client.getBlockInfo({ id: sourceBlockId });
    const rootDocId = info?.data?.rootID;
    if (!rootDocId) return false;
    const [existingIndex, existingOutline] = await Promise.all([
        findExistingMocBlock(rootDocId, "custom-index-create"),
        findExistingMocBlock(rootDocId, "custom-outline-create")
    ]);
    return Boolean(existingIndex || existingOutline);
}

async function runBuild(sourceBlockId: string, runner: (id: string) => Promise<{ createdCount: number }>) {
    try {
        if (await hasExistingMocInDoc(sourceBlockId)) {
            client.pushMsg({ msg: "当前页面已存在目录或大纲，请直接在现有目录/大纲中编辑", timeout: 3000 });
            return;
        }
        await runner(sourceBlockId);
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
