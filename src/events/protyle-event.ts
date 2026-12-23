import { autoUpdateIndex } from "../features/insert-moc/index/action";
import { autoUpdateOutline } from "../features/insert-moc/outline/action";
import { autoUpdateListAVs } from "../features/av/list/auto-update";
import { isMobile } from "../shared/utils";
import { client, withDocWriteLock } from "../shared/api-client";
// import { settings } from "./settings";

const inFlightAutoUpdates = new Map<string, Promise<void>>();
const recentCompletedAt = new Map<string, number>();

export async function execAutoUpdate(parentId: string, notebookId: string, path: string) {
    if (!parentId) return;

    // 并发互斥锁 + 短时去重：防止 loaded-protyle-static 与 switch-protyle 同时触发导致重复建文档
    const existingTask = inFlightAutoUpdates.get(parentId);
    if (existingTask) {
        return existingTask;
    }
    const lastDone = recentCompletedAt.get(parentId) || 0;
    if (Date.now() - lastDone < 400) {
        return;
    }

    const task = withDocWriteLock(parentId, async () => {
        try {
            // Single query for Index, Outline, and bound List AVs
            let rs = await client.sql({
                stmt: `SELECT * FROM blocks WHERE root_id = '${parentId}' AND (ial like '%custom-index-create%' OR ial like '%custom-outline-create%' OR ial like '%custom-index-linked-av%') order by updated desc limit 50`
            });

            let indexBlock = null;
            let outlineBlock = null;
            let listBlocks = [];

            if (rs.data) {
                for (const block of rs.data) {
                    if (block.ial.includes("custom-index-create") && !indexBlock) {
                        indexBlock = block;
                    }
                    if (block.ial.includes("custom-outline-create") && !outlineBlock) {
                        outlineBlock = block;
                    }
                    if (block.ial.includes("custom-index-linked-av")) {
                        listBlocks.push(block);
                    }
                }
            }

            // 先执行目录/大纲双向更新（确保新敲入的行先建成真实子文档/标题块），再同步关联 AV，
            // 避免临时列表项被提前写入 AV 并把继承属性误写到即将被替换的列表项上
            const syncedAvListIds = new Set<string>();
            if (indexBlock) {
                const syncedAv = await autoUpdateIndex(notebookId, path, parentId, indexBlock);
                if (syncedAv && indexBlock.id) syncedAvListIds.add(indexBlock.id);
            }
            if (outlineBlock) {
                await autoUpdateOutline(parentId, outlineBlock);
            }

            if (listBlocks.length > 0) {
                for (const listBlock of listBlocks) {
                    if (syncedAvListIds.has(listBlock.id)) continue;
                    await autoUpdateListAVs(listBlock);
                }
            }
        } finally {
            inFlightAutoUpdates.delete(parentId);
            recentCompletedAt.set(parentId, Date.now());
        }
    });

    inFlightAutoUpdates.set(parentId, task);
    return task;
}

/**
 * 文档加载完成事件回调
 * @param param0 事件细节
 * @returns void
 */
export async function updateIndex({ detail }: any) {
    // console.log(detail);
    // console.log(detail.protyle.element.className);
    //如果不为手机端且为聚焦状态，就直接返回，否则查询更新
    if (!isMobile) {
        if (
            //为搜索界面
            detail.protyle.element.className.indexOf("search") != -1 ||
            // 为浮窗
            // detail.model == undefined || 
            detail.protyle.block.showAll) {
            // || !settings.get("autoUpdate")
            return;
        }
    }
    // console.log(detail);
    // 获取笔记本id
    let notebookId = detail.protyle.notebookId;
    // 获取文档块路径
    let path = detail.protyle.path;
    // 获取文档块id
    let parentId = detail.protyle.block.rootID;

    await execAutoUpdate(parentId, notebookId, path);
}