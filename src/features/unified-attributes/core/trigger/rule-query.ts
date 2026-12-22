/**
 * trigger/rule-query.ts
 *
 * 超级标签统一规则查询器（直接从纯内存 SupertagStore O(1) 读取）
 */

import { supertagStore, normalizeTagName } from "../../store/supertag-store";
import { doesRuleMatchTags, type SupertagRule } from "../../../command/utils/supertag-rules";

export async function querySupertagRules(cleanTag: string): Promise<SupertagRule[]> {
    const clean = normalizeTagName(cleanTag);
    if (!clean) return [];
    await supertagStore.init();

    const rootTag = clean.split(/[\.\/]/)[0];
    const candidates = rootTag && rootTag !== clean ? [clean, rootTag] : [clean];

    for (const cand of candidates) {
        const entity = supertagStore.get(cand);
        if (entity) {
            return entity.rules.filter(r => doesRuleMatchTags(r, [clean]));
        }
    }
    return [];
}
