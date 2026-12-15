/**
 * Rendering strategies for MOC/Outline items
 * Shared across Index and Outline features
 */

export interface RenderContext {
    linkType: string;
    iconEnabled: boolean;
    listType: "unordered" | "ordered";
    col?: number; // For index column mode
    isOutline?: boolean; // For outline-specific behaviors
}

export interface RenderItem {
    id: string;
    text: string;
    icon?: string;
    anchor?: string; // Optional custom anchor override
    ial?: string; // Siyuan block attributes suffix
}

export interface MOCStrategy {
    render(item: RenderItem, context: RenderContext, indent: string): string;
}

/**
 * Standard Siyuan Markdown Link Strategy: [text](siyuan://blocks/id)
 */
export class LinkStrategy implements MOCStrategy {
    render(item: RenderItem, context: RenderContext, indent: string): string {
        const marker = context.listType === "unordered" ? "* " : "1. ";
        const ialStr = item.ial ? `\n${indent}   {: ${item.ial}}` : "";

        if (context.iconEnabled && item.text) {
            const anchor = item.anchor || "🔖";
            return `${indent}${marker}[${anchor}](siyuan://blocks/${item.id}) ${item.text}${ialStr}`;
        }

        const anchor = item.anchor || (context.iconEnabled ? "🔖" : item.text);
        return `${indent}${marker}[${anchor}](siyuan://blocks/${item.id})${ialStr}`;
    }
}

/**
 * Standard Siyuan Block Reference Strategy: ((id "text"))
 */
export class RefStrategy implements MOCStrategy {
    render(item: RenderItem, context: RenderContext, indent: string): string {
        const marker = context.listType === "unordered" ? "* " : "1. ";
        const ialStr = item.ial ? `\n${indent}   {: ${item.ial}}` : "";

        if (context.iconEnabled && item.text) {
            const icon = (item.anchor || "🔖").replace(/"/g, "&quot;");
            return `${indent}${marker}((${item.id} "${icon}")) ${item.text}${ialStr}`;
        }

        const display = (item.anchor || (context.iconEnabled ? "🔖" : item.text)).replace(/"/g, "&quot;");
        return `${indent}${marker}((${item.id} "${display}"))${ialStr}`;
    }
}

/**
 * Protyle Native Dynamic Reference Strategy: <span data-type="block-ref" ...>
 */
export class DynamicRefStrategy implements MOCStrategy {
    render(item: RenderItem, context: RenderContext, indent: string): string {
        const marker = context.listType === "unordered" ? "* " : "1. ";
        const span = `<span data-type="block-ref" data-id="${item.id}" data-subtype="d">${item.text}</span>`;
        const ialStr = item.ial ? `\n${indent}   {: ${item.ial}}` : "";

        if (context.iconEnabled) {
            const icon = item.anchor || "🔖";
            return `${indent}${marker}[${icon}](siyuan://blocks/${item.id}) ${item.text}${ialStr}`;
        }
        return `${indent}${marker}${span}${ialStr}`;
    }
}

export class StrategyRegistry {
    private static strategies: Record<string, MOCStrategy> = {
        "link": new LinkStrategy(),
        "reference": new RefStrategy(),
        "dynamic-ref": new DynamicRefStrategy()
    };

    static get(type: string): MOCStrategy {
        return this.strategies[type] || this.strategies["link"];
    }
}
