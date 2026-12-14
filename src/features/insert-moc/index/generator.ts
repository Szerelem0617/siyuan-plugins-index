import { client } from "../../../shared/api-client";
import { escapeHtml } from "../../../shared/utils";
import { getProcessedDocIcon } from "../../../shared/utils/icon-utils";
import { getDocTitleInfo } from "../../../shared/utils/doc-title-utils";
import { IndexQueue, IndexQueueNode } from "../../../shared/utils/index-queue";
import { settings } from "../../../core/settings";
import { generateOutlineMarkdown } from "../outline/generator";
import { requestGetDocOutline, collectOutlineIds, getBlocksData } from "../../../shared/api-client/query";
import { StrategyRegistry, RenderContext } from "../../../shared/render/strategy";

export interface IndexConfig {
    depth?: number;
    listType?: string;
    linkType?: string;
    icon?: boolean;
    col?: number;
    fold?: number;
}

async function resolveDocTitleForRender(
    doc: any,
    allHaveSySuffix: boolean,
    linkType: string,
    syncMapOut?: Record<string, string>
): Promise<string> {
    const rawName = allHaveSySuffix ? doc.name.slice(0, -3) : doc.name;
    try {
        const info = await getDocTitleInfo(doc.id);
        if (info) {
            if (syncMapOut) syncMapOut[doc.id] = info.markdown;
            if (linkType === "link") {
                return info.markdown || escapeHtml(rawName);
            }
            return escapeHtml(info.text || rawName);
        }
    } catch (_) {}
    const fallback = escapeHtml(rawName);
    if (syncMapOut) syncMapOut[doc.id] = rawName;
    return fallback;
}

export async function generateIndex(
    notebookId: any,
    ppath: any,
    pitem: IndexQueue,
    tab = 0,
    config?: IndexConfig,
    syncMapOut?: Record<string, string>
) {
    const depth = config?.depth !== undefined ? config.depth : settings.get("depth");
    const listTypeSetting = config?.listType !== undefined ? config.listType : settings.get("listType");
    const linkTypeSetting = config?.linkType !== undefined ? config.linkType : settings.get("linkType");
    const iconEnabled = config?.icon !== undefined ? config.icon : (settings.get("icon") ?? false);

    if (depth !== 0 && tab >= depth) return;

    let docs;
    try {
        docs = await client.listDocsByPath({
            notebook: notebookId,
            path: ppath
        });
    } catch (err) {
        console.error(`Failed to list docs for path "${ppath}":`, err);
        return;
    }

    if (!docs?.data?.files) return;

    const renderContext: RenderContext = {
        linkType: linkTypeSetting,
        iconEnabled: iconEnabled,
        listType: listTypeSetting as "unordered" | "ordered",
        isOutline: false
    };

    const strategy = StrategyRegistry.get(linkTypeSetting);
    tab++;

    const allHaveSySuffix = docs.data.files.every((f: any) => f.name.endsWith(".sy"));
    const resolvedTitles = await Promise.all(
        docs.data.files.map((doc: any) => resolveDocTitleForRender(doc, allHaveSySuffix, linkTypeSetting, syncMapOut))
    );

    for (let i = 0; i < docs.data.files.length; i++) {
        const doc = docs.data.files[i];
        const id = doc.id;
        const name = resolvedTitles[i];
        const subFileCount = doc.subFileCount;
        const path = doc.path;

        let indent = "";
        for (let n = 1; n < tab; n++) {
            indent += '    ';
        }

        let iconStr = iconEnabled ? getProcessedDocIcon(doc.icon, subFileCount != 0) : "";

        const renderItem = {
            id: id,
            text: name,
            anchor: iconStr || undefined
        };

        const markdown = strategy.render(renderItem, renderContext, indent) + "\n";
        
        let item = new IndexQueueNode(tab, markdown);
        pitem.push(item);

        if (subFileCount > 0) {
            await generateIndex(notebookId, path, item.children, tab, config, syncMapOut);
        }
    }
}

export async function generateIndexAndOutline(notebookId: any, ppath: any, pitem: IndexQueue, tab = 0, config?: IndexConfig) {
    const depth = config?.depth !== undefined ? config.depth : settings.get("depth");
    const listTypeSetting = config?.listType !== undefined ? config.listType : settings.get("listType");
    const linkTypeSetting = config?.linkType !== undefined ? config.linkType : settings.get("linkType");
    const iconEnabled = config?.icon !== undefined ? config.icon : (settings.get("icon") ?? false);

    if (depth !== 0 && tab >= depth) return;

    let docs;
    try {
        docs = await client.listDocsByPath({
            notebook: notebookId,
            path: ppath
        });
    } catch (err) {
        console.error(`Failed to list docs for path "${ppath}":`, err);
        return;
    }

    if (!docs?.data?.files?.length) return;

    const renderContext: RenderContext = {
        linkType: linkTypeSetting,
        iconEnabled: iconEnabled,
        listType: listTypeSetting as "unordered" | "ordered",
        isOutline: false
    };

    const strategy = StrategyRegistry.get(linkTypeSetting);
    tab++;

    const allHaveSySuffix = docs.data.files.every((f: any) => f.name.endsWith(".sy"));
    const resolvedTitles = await Promise.all(
        docs.data.files.map((doc: any) => resolveDocTitleForRender(doc, allHaveSySuffix, linkTypeSetting))
    );

    for (let i = 0; i < docs.data.files.length; i++) {
        const doc = docs.data.files[i];
        try {
            const id = doc.id;
            const name = resolvedTitles[i];
            const subFileCount = doc.subFileCount;
            const path = doc.path;

            let indent = "";
            for (let n = 1; n < tab; n++) {
                indent += '    ';
            }

            let iconStr = iconEnabled ? getProcessedDocIcon(doc.icon, subFileCount != 0) : "";

            const renderItem = {
                id: id,
                text: name,
                anchor: iconStr || undefined
            };

            let markdown = strategy.render(renderItem, renderContext, indent) + "\n";

            const outlineData = await requestGetDocOutline(id);
            const outlineIds = collectOutlineIds(outlineData);
            const extraData = await getBlocksData(outlineIds);
            
            markdown += generateOutlineMarkdown(outlineData, tab, tab, extraData);

            let item = new IndexQueueNode(tab, markdown);
            pitem.push(item);

            if (subFileCount > 0) {
                await generateIndexAndOutline(notebookId, path, item.children, tab, config);
            }
        } catch (err) {
            console.error(`Failed to process document "${doc.id}"`, err);
        }
    }
}

export function queuePopAll(queue: IndexQueue, data: string, config?: IndexConfig) {
    if (queue.getFront()?.depth == undefined) {
        return "";
    }

    let item: IndexQueueNode;
    let num = 0;
    let temp = 0;
    let times = 0;
    let depth = queue.getFront().depth;

    const colSetting = config?.col !== undefined ? config.col : settings.get("col");
    const foldSetting = config?.fold !== undefined ? config.fold : settings.get("fold");
    const listTypeSetting = config?.listType !== undefined ? config.listType : settings.get("listType");

    if (depth == 1 && colSetting != 1) {
        data += "{{{col\n";
        temp = Math.trunc(queue.getSize() / colSetting);
        times = colSetting - 1;
    }

    while (!queue.isEmpty()) {
        num++;
        item = queue.pop();

        if (!item.children.isEmpty() && foldSetting != 0 && foldSetting <= item.depth) {
            let n = 0;
            let listType = listTypeSetting == "unordered" ? true : false;
            if (listType) {
                n = item.text.indexOf("*");
                if (n !== -1)
                    item.text = item.text.substring(0, n + 2) + '{: fold="1"}' + item.text.substring(n + 2);
            } else {
                n = item.text.indexOf("1");
                if (n !== -1)
                    item.text = item.text.substring(0, n + 3) + '{: fold="1"}' + item.text.substring(n + 3);
            }
        }
        data += item.text;

        if (!item.children.isEmpty()) {
            data = queuePopAll(item.children, data, config);
        }
        if (item.depth == 1 && num == temp && times > 0) {
            data += `\n{: id}\n`;
            num = 0;
            times--;
        }
    }
    if (depth == 1 && colSetting != 1) {
        data += "}}}";
    }
    return data;
}
