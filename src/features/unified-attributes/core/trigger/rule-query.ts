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

    try {
        await initSystemTables();
        const { db } = await getSqliteEngine();

        // 优先从单一真理源 supertag-db 系统表查询用户配置的 Auto 触发规则脚本
        const sysCheck = db.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='supertag-db';`);
        if (sysCheck.length > 0 && sysCheck[0].values.length > 0) {
            const rows = db.exec(
                `SELECT "Auto" FROM "supertag-db" WHERE LOWER("主键") = ? OR LOWER("主键") = ?;`,
                [clean, '#' + clean]
            );
            if (rows.length > 0 && rows[0].values.length > 0) {
                const val = String(rows[0].values[0][0] || "").trim();
                if (val && val !== "Conditional" && val !== "Auto") {
                    return val;
                }
            }
        }
    } catch (dbErr) {
        console.error("[Supertag-Trigger] 查询 supertag-db 规则脚本失败:", dbErr);
    }

    return getSeedConditionalScript(clean);
}
