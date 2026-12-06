export interface InheritanceRule {
    colId: string;
    mode: "none" | "weak" | "strong"; // weak: fill if empty; strong: overwrite
}

export interface IDBTypeMapping {
    value: string;
    name: string;
    isSupertag?: boolean;
    viewId?: string;
}

export interface TagDefaultRule {
    /** "" 表示原标签默认属性；非空表示子标签名（如 "bug" 或 "task.bug"） */
    tagPattern: string;
    /** 命中时赋予/覆写的属性键值对（列名 -> 默认值） */
    defaults: Record<string, string>;
}

export interface DbConfig {
    avId?: string; // Add avId to config for easier lookup
    typeFieldId?: string; // Column ID used to determine type
    typeMappings?: IDBTypeMapping[]; // Mappings for values -> type names
    inheritanceRules?: InheritanceRule[];
    tagDefaults?: TagDefaultRule[];
    mode?: "single" | "multi"; // "single" is default: one table maps to one type
    singleClassName?: string; // Name of the single type
}

export interface TypeConfig {
    typeName: string;
    avId: string;
    blockId: string;
    typeFieldId?: string;
    mappedValue?: string;
    avName?: string;
}
