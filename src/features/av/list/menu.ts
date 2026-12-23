import { focusDatabaseView } from "./focus-db";
import { createDatabaseWithBlocks, removeLinkedDatabase } from "./create-db";
import { ATTR_LINKED_AV } from "../../../shared/constants";
import { getOutermostList, getBlockAttribute } from "../../../shared/utils/dom-utils";
import { i18n, confirmDialog } from "../../../shared/utils";
import { addPluginMenuItem } from "../../../shared/utils/menu-utils";
import { withDocWriteLock } from "../../../shared/api-client";

/**
 * Data 功能的块菜单回调 (针对列表块)
 */
export function addDataMenuItems({ detail }: any) {
    const { menu, blockElements, protyle } = detail;
    if (!blockElements || blockElements.length === 0) return;

    const blockElement = blockElements[0];
    const blockType = blockElement.getAttribute("data-type");
    const blockId = blockElement.getAttribute("data-node-id");

    // 只有列表或列表项才继续
    if (blockType !== "NodeList" && blockType !== "NodeListItem") return;

    const outermostList = getOutermostList(blockElement);
    const outermostId = outermostList?.getAttribute("data-node-id");

    if (!outermostList || !outermostId) return;

    // 同步读取最外层列表是否已绑定数据库（异步 await 会导致菜单已打开而无法添加项）
    const linkedAv = getBlockAttribute(outermostList, ATTR_LINKED_AV);

    // 1. 创建 / 移除数据库 (仅当点击的就是最外层列表块时显示)
    if (blockType === "NodeList" && blockId === outermostId) {
        const rootDocId = protyle?.block?.rootID || "";
        if (linkedAv) {
            addPluginMenuItem(menu, {
                id: "indexos-remove-db",
                icon: "iconTrashcan",
                label: i18n.dataMenu.removeDatabase,
                click: () => confirmDialog(
                    i18n.dataMenu.removeDatabaseTitle,
                    i18n.dataMenu.removeDatabaseConfirm,
                    () => void withDocWriteLock(rootDocId, () => removeLinkedDatabase(blockId))
                )
            });
        } else {
            addPluginMenuItem(menu, {
                id: "indexos-create-db",
                icon: "iconDatabase",
                label: i18n.dataMenu.createDatabase,
                click: () => withDocWriteLock(rootDocId, () => createDatabaseWithBlocks([blockId]))
            });
        }
    }

    // 2. 聚焦层级 (只要最外层列表绑定了数据库，则在所有子项/子列表上显示)
    if (linkedAv) {
        addPluginMenuItem(menu, {
            id: "indexos-db-focus",
            icon: "iconFilter",
            label: i18n.dataMenu.dbFocus,
            submenu: [
                {
                    icon: "iconSort",
                    label: i18n.dataMenu.level,
                    click: () => focusDatabaseView(blockId, protyle, "level")
                },
                {
                    icon: "iconLink",
                    label: i18n.dataMenu.siblings,
                    click: () => focusDatabaseView(blockId, protyle, "siblings")
                },
                {
                    icon: "iconDown",
                    label: i18n.dataMenu.descendants,
                    click: () => focusDatabaseView(blockId, protyle, "descendants")
                }
            ]
        });
    }
}
