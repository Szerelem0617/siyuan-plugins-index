/**
 * builtin/index.ts
 *
 * 模块化聚合导出所有内置命令
 * 每个命令独立维护单一 json 文件，具备明确的文件名与职责。
 */

import open from "./open.json";
import uiToast from "./ui-toast.json";
import toggleFlashcard from "./toggle-flashcard.json";
import duplicateContent from "./duplicate-content.json";
import deleteContent from "./delete-content.json";
import toggleSupertag from "./toggle-supertag.json";
import insertBlockBelow from "./insert-block-below.json";
import visualEffect from "./visual-effect.json";
import safeUpdateBlock from "./safe-update-block.json";
import setBlockAttribute from "./set-block-attribute.json";
import moveContent from "./move-content.json";
import createPage from "./create-page.json";
import insertIndex from "./insert-index.json";
import insertOutline from "./insert-outline.json";
import buildDocs from "./build-docs.json";
import createListDatabase from "./create-list-database.json";
import focusDatabaseView from "./focus-database-view.json";

export const BUILTIN_COMMANDS = [
    open,
    uiToast,
    toggleFlashcard,
    duplicateContent,
    deleteContent,
    toggleSupertag,
    insertBlockBelow,
    visualEffect,
    safeUpdateBlock,
    setBlockAttribute,
    moveContent,
    createPage,
    insertIndex,
    insertOutline,
    buildDocs,
    createListDatabase,
    focusDatabaseView
];

/** 单一真理源：获取所有标记为 core 的默认核心命令 ID */
export function getDefaultCoreCommandIds(): string[] {
    return BUILTIN_COMMANDS
        .filter((cmd: any) => cmd?.meta?.tier === "core")
        .map((cmd: any) => cmd.id);
}

export const commandsData = {
    version: "1.0.0",
    commands: BUILTIN_COMMANDS
};

export default commandsData;
