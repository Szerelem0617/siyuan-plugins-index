/**
 * trigger/rule-query.ts
 *
 * 超级标签统一规则查询器 (SQL-First 单一真理源 supertag-db.Rules 与 Seed 常量)
 */

import { getSqliteEngine } from "../../../sqlite/sqlite-manager";
import { getSeedSupertagRules } from "../../../command/indexos/seed-data";
import { initSystemTables } from "../../../command/indexos/command-sqlite";
import { parseSupertagRules, type SupertagRule } from "../../../command/utils/supertag-rules";

export async function querySupertagRules(cleanTag: string): Promise<SupertagRule[]> {
    const clean = cleanTag.replace(/^#+/, "").trim().toLowerCase();
    if (!clean) return [];
    const rootTag = clean.split(/[\.\/]/)[0];
    const candidates = rootTag && rootTag !== clean ? [clean, rootTag] : [clean];

    try {
        await initSystemTables();
        const { db } = await getSqliteEngine();

        const sysCheck = db.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='supertag-db';`);
        if (sysCheck.length > 0 && sysCheck[0].values.length > 0) {
            for (const cand of candidates) {
                const rows = db.exec(
                    `SELECT "Rules" FROM "supertag-db" WHERE LOWER("主键") = ? OR LOWER("主键") = ?;`,
                    [cand, "#" + cand]
                );
                if (rows.length > 0 && rows[0].values.length > 0) {
                    return parseSupertagRules(String(rows[0].values[0][0] || ""));
                }
            }
        }
    } catch (dbErr) {
        console.error("[Supertag-Trigger] 查询 supertag-db 规则失败:", dbErr);
    }

    for (const cand of candidates) {
        const seedRules = getSeedSupertagRules(cand);
        if (seedRules.length > 0) return seedRules;
    }
    return [];
}
