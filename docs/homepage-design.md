# IndexOS 原生主页与嵌入式组件设计规范

> 核心设计哲学：**初始为 Chrome 极简起始页（零心智负担、开箱即用），客制化后自然演进为 Notion + Bento Grid 风格工作台。**
> 当前处于实验迭代期，随 `devMode`（开发者模式）统一启停，不打扰存量目录 / 大纲用户。

---

## 1. 渐进式演进模型（Chrome 极简 → Notion Bento Grid）

### 阶段 1：默认初始态（Chrome / Safari 极简起始页风格）
用户切到任意思源原生文档，点击左侧顶栏 IndexOS 主页图标绑定为主页，再通过斜杠命令 `/root-board` 插入 `root-board`：
* **极简顶栏**：紧凑搜索框（支持输入筛选 + 回车直达第一项）与刷新按钮。
* **清晰聚合网格**：自动展示全部 `#root` / `#root.*` 根空间文档，支持按 Subtag 筛选与按标签/笔记本/平铺切换。

### 阶段 2：用户客制化态（Notion Home + Bento Grid 风格）
依托**思源原生文档 + 全宽模式 + 超级块多栏 + 多个独立配置的 `NodeCustomBlock`**：
* **顶部自由区（原生块）**：1~3 行手写焦点 / 封面图 / 原生待办。
* **超级块多栏拼装（Bento Grid）**：结合 `NodeCustomBlock.setContent` 持久化块级配置，同一组件可在同一页面放多份（如左栏只看 `#root.教研`，右栏只看 `#root.项目`）。
* **后续组件扩展**：`quick-actions`（直连 IndexOS 命令系统的快捷操作台）、`active-focus`（横向最近编辑条）。

---

## 2. 技术实现（`src/features/homepage/`）

```text
src/features/homepage/
├── index.ts                   # devMode 生命周期入口（幂等确保 #root 存在 + 事件监听）
├── widget-registry.ts         # 通用嵌入式组件底座（3.9+ NodeCustomBlock / 3.x IAL 兼容）
├── root-data-source.ts        # #root / #root.* 查询适配层（思源 4.0 迁移隔离点）
├── RootBoardWidget.svelte     # 嵌入式 Root 根空间聚合看板（--indexos-* 令牌）
└── native-home-controller.ts  # 极简原生主页绑定与顶栏一键跳转
```

* **思源 3.9+**：通过 `plugin.customBlockRenders["root-board"]` 原生渲染 `;;;siyuan-plugins-index/root-board`。
* **思源 3.0–3.8**：自动降级为普通段落块 + `custom-indexos-widget="root-board"` IAL 属性挂载。
* **思源 4.0 平滑迁移**：所有 `#root` 查询收口于 `root-data-source.ts` 的 `fetchRootDocuments()`，未来可直接切换到原生 Type 数据源。
