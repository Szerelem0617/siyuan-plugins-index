export interface InheritanceRule {
    colId: string;
    mode: "none" | "weak" | "strong"; // weak: fill if empty; strong: overwrite
}

export interface TagDefaultRule {
    /** "" 表示原标签默认属性；非空表示子标签名（如 "bug" 或 "task.bug"） */
    tagPattern: string;
    /** 命中时赋予/覆写的属性键值对（列名 -> 默认值） */
    defaults: Record<string, string>;
    /** 可选：该子标签对应的过滤视图 ID */
    viewId?: string;
}

export interface AvConfig {
    avId: string;
    inheritanceRules: InheritanceRule[];
    linkedListIds: string[];
}

export interface DbConfig {
    avId?: string;
    inheritanceRules?: InheritanceRule[];
    linkedListIds?: string[];
    tagDefaults?: TagDefaultRule[];
}

export interface TypeConfig {
    typeName: string;
    avId: string;
    blockId: string;
    avName?: string;
}
