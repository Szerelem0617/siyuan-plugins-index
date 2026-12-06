/**
 * trigger/rule-query.ts
 *
 * 超级标签规则脚本查询器 (SQL-First 单一真理源 supertag-db 与 Seed 常量)
 */

import { getSqliteEngine } from "../../../sqlite/sqlite-manager";
import { getSeedConditionalScript } from "../../../command/indexos/seed-data";
import { initSystemTables } from "../../../command/indexos/command-sqlite";

export async function querySupertagRuleScript(cleanTag: string): Promise<string> {
    const clean = cleanTag.replace(/^#+/, "").trim().toLowerCase();
    if (!clean) return "";
    const rootTag = clean.split(/[\.\/]/)[0];
    const candidates = rootTag && rootTag !== clean ? [clean, rootTag] : [clean];

    try {
        await initSystemTables();
        const { db } = await getSqliteEngine();

        const sysCheck = db.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='supertag-db';`);
        if (sysCheck.length > 0 && sysCheck[0].values.length > 0) {
            for (const cand of candidates) {
                const rows = db.exec(
                    `SELECT "Auto" FROM "supertag-db" WHERE LOWER("主键") = ? OR LOWER("主键") = ?;`,
                    [cand, '#' + cand]
                );
                if (rows.length > 0 && rows[0].values.length > 0) {
                    const val = String(rows[0].values[0][0] || "").trim();
                    if (val && val !== "Conditional" && val !== "Auto") {
                        return val;
                    }
                }
            }
        }
    } catch (dbErr) {
        console.error("[Supertag-Trigger] 查询 supertag-db 规则脚本失败:", dbErr);
    }

    for (const cand of candidates) {
        const seedScript = getSeedConditionalScript(cand);
        if (seedScript) return seedScript;
    }
    return "";
}
