/**
 * supertag-diff.ts
 *
 * 标签解析与增量 Diff 对比模块 (Pure Calculations)
 */

export function parseSupertags(raw: any): string[] {
    if (!raw) return [];
    if (Array.isArray(raw)) {
        return raw.map((t: any) => String(t || "").trim()).filter(Boolean);
    }
    if (typeof raw === "string") {
        let trimmed = raw.trim();
        if (!trimmed) return [];
        // 解码常见 HTML 转义字符 (&quot;, &#34;, &amp; 等) 与转义引号
        trimmed = trimmed
            .replace(/&quot;/g, '"')
            .replace(/&#34;/g, '"')
            .replace(/&amp;/g, '&')
            .replace(/\\"/g, '"');
        try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
                return parsed.map((t: any) => String(t || "").trim()).filter(Boolean);
            }
        } catch (_) {}
        // 支持纯数组字符串解析 (如 ["tag1", "tag2"])
        const arrayMatch = trimmed.match(/^\[(.*)\]$/);
        if (arrayMatch) {
            return arrayMatch[1]
                .split(",")
                .map(t => t.replace(/["'\s]/g, "").trim())
                .filter(Boolean);
        }
        // Fallback for comma separated tags
        const sep = trimmed.includes(",") ? "," : " ";
        return trimmed.split(sep).map(t => t.trim().replace(/^#/g, "").replace(/["']/g, "")).filter(Boolean);
    }
    return [];
}

export function serializeSupertags(tags: string[]): string {
    const cleanTags = Array.from(new Set(tags.map(t => String(t || "").trim()).filter(Boolean)));
    return cleanTags.length > 0 ? JSON.stringify(cleanTags) : "";
}

/**
 * 同族互斥切换（同一个 rootTag 在同一块上单选）：
 * - 已有 `#source`，再打 `#source.paper` ➔ 原位替换为 `#source.paper`
 * - 已有 `#source.book`，再打 `#source.paper` ➔ 原位替换为 `#source.paper`
 * - 不同主族（如 `#task`）保持共存不受影响
 */
export function upsertSupertagInFamily(
    currentTags: string[],
    newTag: string
): { nextTags: string[]; replacedTags: string[] } {
    const cleanNew = cleanTagString(newTag);
    if (!cleanNew) return { nextTags: [...currentTags], replacedTags: [] };
    const newRoot = cleanNew.split(/[\.\/]/)[0];

    const nextTags: string[] = [];
    const replacedTags: string[] = [];
    let inserted = false;

    for (const t of currentTags) {
        const cleanExisting = cleanTagString(t);
        if (!cleanExisting) continue;
        const existingRoot = cleanExisting.split(/[\.\/]/)[0];
        if (existingRoot === newRoot) {
            if (cleanExisting !== cleanNew) {
                replacedTags.push(t);
            }
            if (!inserted) {
                nextTags.push(newTag.trim());
                inserted = true;
            }
        } else {
            nextTags.push(t);
        }
    }

    if (!inserted) {
        nextTags.push(newTag.trim());
    }
    return { nextTags, replacedTags };
}

export function diffSupertags(oldTagsSet: Set<string>, newTagsSet: Set<string>): { added: string[]; removed: string[] } {
    const added: string[] = [];
    const removed: string[] = [];

    for (const tag of newTagsSet) {
        if (!oldTagsSet.has(tag)) {
            added.push(tag);
        }
    }

    for (const tag of oldTagsSet) {
        if (!newTagsSet.has(tag)) {
            removed.push(tag);
        }
    }

    return { added, removed };
}

export function cleanTagString(tag: string): string {
    return tag.replace(/#/g, "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim().toLowerCase();
}
