/**
 * target-type-resolver.ts
 *
 * 统一多态目标实体判定与元数据解析器 (Polymorphic Entity Resolver)
 * 集中管理块 (Block) 与页面文档 (Doc) 的极速 DOM 探测与 SQL 离屏解析。
 * 供命令系统与执行器集中复用，杜绝各个命令中重复手写 SQL 和 DOM 探测。
 */

import { post } from "../../../shared/api-client/request";

export interface EntityMetadata {
    id: string;
    isDoc: boolean;
    type: string;
    subType: string;
    rootId: string;
    parentId: string;
    box: string;
    path: string;
}

/**
 * 快速判定目标实体是否为页面文档 (Doc)
 * @param id 目标实体 ID (14位时间戳-哈希格式)
 * @param element 可选的前台活动 DOM 节点，若存在则进入 <0.01ms 纯内存零延迟判定
 */
export async function isDocEntity(id: string, element?: HTMLElement | null): Promise<boolean> {
    if (!id) return false;

    // 0. Active Protyle 编辑器极速探针 (< 0.01ms)
    if (typeof window !== "undefined") {
        const activeProtyle = (window as any).activeProtyleInstance || (window as any).siyuan?.ws?.protyle;
        const activeRootId = activeProtyle?.block?.rootID || activeProtyle?.blockId;
        if (activeRootId && String(activeRootId) === id) {
            return true;
        }
    }

    // 1. DOM 极速通道 (排除 document.body 干扰)
    const el = (element && element !== document.body && element.getAttribute?.("data-node-id") === id)
        ? element
        : (typeof document !== "undefined" ? (document.querySelector(`[data-node-id="${id}"]`) as HTMLElement | null) : null);

    if (el) {
        if (el.classList?.contains("protyle-title") || el.closest?.(".protyle-title")) {
            return true;
        }
        if (el.getAttribute?.("data-type") === "NodeDocument" || el.getAttribute?.("data-doc-type") === "NodeDocument") {
            return true;
        }
        if (el.getAttribute?.("data-type")) {
            return false;
        }
    }

    // 2. SQL 离屏通道 (当节点离屏、未挂载或后台调度时)
    try {
        const sqlRes = await post("/api/query/sql", {
            stmt: `SELECT type FROM blocks WHERE id = '${id}' LIMIT 1`
        });
        const rows = Array.isArray(sqlRes) ? sqlRes : (sqlRes?.data || []);
        if (rows.length > 0) {
            return rows[0].type === "d";
        }
    } catch (_) {}

    // 3. API 快速探针通道：尝试获取文档 HPath (文档必定拥有路径，普通块非文档会报错或返回空)
    try {
        const hpathRes = await post("/api/filetree/getHPathByID", { id });
        const hpath = typeof hpathRes === "string" ? hpathRes : (hpathRes?.data || "");
        if (hpath) {
            return true;
        }
    } catch (_) {}

    return false;
}

/**
 * 解析目标实体的完整多态元数据 (id, isDoc, type, rootId, parentId, box, path)
 * @param id 目标实体 ID
 * @param element 可选的前台活动 DOM 节点
 */
export async function resolveEntityMetadata(id: string, element?: HTMLElement | null): Promise<EntityMetadata | null> {
    if (!id) return null;

    let domIsDoc = false;
    let domType = "";
    const el = element || document.querySelector(`[data-node-id="${id}"]`);
    if (el) {
        if (el.classList?.contains("protyle-title") || el.getAttribute?.("data-type") === "NodeDocument") {
            domIsDoc = true;
            domType = "d";
        } else {
            domType = el.getAttribute?.("data-type") || "";
        }
    }

    try {
        const sqlRes = await post("/api/query/sql", {
            stmt: `SELECT id, root_id, parent_id, box, path, type, subtype FROM blocks WHERE id = '${id}' LIMIT 1`
        });
        const rows = Array.isArray(sqlRes) ? sqlRes : (sqlRes?.data || []);
        if (rows.length > 0) {
            const row = rows[0];
            const type = String(row.type || domType || "");
            return {
                id: String(row.id || id),
                isDoc: type === "d",
                type,
                subType: String(row.subtype || ""),
                rootId: String(row.root_id || ""),
                parentId: String(row.parent_id || ""),
                box: String(row.box || ""),
                path: String(row.path || "")
            };
        }
    } catch (_) {}

    // Fallback: 离线文档探针 (getHPathByID)
    try {
        const hpathRes = await post("/api/filetree/getHPathByID", { id });
        const hpath = typeof hpathRes === "string" ? hpathRes : (hpathRes?.data || "");
        if (hpath) {
            return {
                id,
                isDoc: true,
                type: "d",
                subType: "doc",
                rootId: id,
                parentId: "",
                box: "",
                path: hpath
            };
        }
    } catch (_) {}

    if (domType) {
        return {
            id,
            isDoc: domIsDoc,
            type: domType,
            subType: "",
            rootId: "",
            parentId: "",
            box: "",
            path: ""
        };
    }

    return null;
}
