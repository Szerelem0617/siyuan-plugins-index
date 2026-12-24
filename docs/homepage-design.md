# IndexOS 原生主页与嵌入式组件设计规范

> 核心设计哲学：**初始为 Chrome 水滴清透起始页（零心智负担、开箱即用），客制化后自然演进为 Notion + Bento Grid 风格工作台。**
> 当前处于实验迭代期，严格随 `devMode`（开发者模式）统一启停，仅面向思源 **v3.9+** 原生 `NodeCustomBlock`，不打扰存量目录 / 大纲用户。

---

## 1. 页面级主题接管（Crystal Dew / 水滴清透风格）

* 绑定主页后，仅在承载主页文档的主编辑器 `.protyle` 上挂载 `data-indexos-home="true"`，**超越当前思源主题接管主页渲染**，其余所有普通文档保持 100% 原生主题无污染。
* 融合 **Index Blue (`#A1C4E6`) / 极浅冰蓝 (`#DCEEFA`)** 浅色清透冰雾与 **Dark Titanium Slate (`#0B1120` + `#38BDF8`)** 深色星露玻璃两套 1:1 镜面材质令牌（定义于 `src/ui/styles/homepage.css`）。
* 主页内的原生多栏超级块自动获得 Bento Grid 间距，原生引述/标注块自动融入水滴玻璃材质体系；解除主页绑定或关闭开发者模式后立即还原原主题。

---

## 2. 渐进式演进模型（Chrome 极简 → Notion Bento Grid）

### 阶段 1：开箱即用的 Chrome 清透起始页
点击左侧顶栏「主页」按钮并确认绑定空白文档时，可一键生成默认布局（或通过 `/` 随时插入）：
* **`home-hero`（起始页头与快捷方式）**：
  * 实时时钟与问候胶囊（支持行内自定义主/副标题）；
  * 悬浮清透 Omni-Search 胶囊（同步检索工作区全部文档、已固定快捷方式，支持直接输入 `https://...` 或思源块 ID 回车直达）；
  * Chrome 风格圆形水滴快捷方式行：支持添加**思源内部文档（带实时文档选择器）**与**外部网页链接**，支持自定义图标、编辑、左右排序与一键收起/展开。
* **`root-board`（`#root` 根空间聚合看板）**：
  * 自动聚合全部 `#root` / `#root.*` 根空间文档，展示状态指示灯、Subtag、领域与相对更新时间，支持按标签/笔记本/平铺切换。
* **`recent-focus`（最近编辑与书签焦点）**：
  * 一键切换「最近编辑文档」与「思源原生书签文档」，减少频繁翻文档树。

### 阶段 2：Notion + Bento Grid 自由拼装
依托**思源原生文档 + 超级块多栏 + `NodeCustomBlock.setContent` 块级持久化**：
* 每个 `root-board` 块内置独立配置（`⚙`）：可自定义看板标题、锁定特定 `#root.*` Subtag（如左栏只看 `#root.教研`，右栏只看 `#root.项目`）及紧凑卡片模式，所有配置随 `.sy` 多端同步。
* 自由混排思源原生标题、待办、数据库与多个自定义组件块，借助 `@container` 容器查询自适应多栏宽度。

---

## 3. 技术实现（`src/features/homepage/`）

```text
src/features/homepage/
├── index.ts                   # devMode 生命周期入口（#root 幂等注册 + 三组件注册 + 默认布局初始化）
├── widget-registry.ts         # 思源 3.9+ 原生 NodeCustomBlock 挂载底座
├── root-data-source.ts        # #root / 搜索 / 最近 / 书签 / 内外链跳转适配层（4.0 迁移隔离点）
├── native-home-controller.ts  # 主页绑定/解绑、二次确认、文档存活校验与主题接管同步
├── HomeHeroWidget.svelte      # Chrome 风格水滴起始页头、全局搜索与内外链快捷方式
├── RootBoardWidget.svelte     # #root 根空间水滴聚合看板（支持按块锁定 Subtag）
└── RecentFocusWidget.svelte   # 最近编辑与原生书签焦点组件
```
