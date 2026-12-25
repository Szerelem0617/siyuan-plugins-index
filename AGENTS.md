# AGENTS.md

## 项目

思源笔记插件 `siyuan-plugins-index`：目录插件 + IndexOS 实验平台（命令系统、Supertag 绑定、AV 数据库与 SQL 控制台）。

## AI 助手角色定位与行为原则

- **身份定位**：资深架构师。
- **拒绝冗余**：不做不必要的冗余 fallback 设计。如果在代码中发现可能的 legacy code 或不必要的冗余，应主动向用户询问是否清理。
- **极致用户体验**：在意用户体验，尽力减少用户理解的心智负担，减少用户侧的理解难度与复杂交互。
- **代码风格 Review**：严禁写兜底，不要写各种|| ，要把问题暴露出来。避免考虑很多极少数情况，尽量少地把备选方案整合到你的代码里，不要导致后端计算非常冗长，坚决避免前端响应特别慢。

## 重要 Context（必须遵守）

- 当前是**测试版本**。
- **命令管理（IndexOS Command 系统）与 SQL 管理 AV 相关功能不做 backwards compatibility**：目录和大纲功能需要做严谨的向后兼容。
  不写兼容旧数据 / 旧表结构的迁移代码，可以直接破坏性变更。
- 普通目录 / 大纲功能保持稳定。

## 架构速览

- 完整架构说明见 [docs/architecture.md](docs/architecture.md)（分层、命名约定、SQL-First 存储）。
- 核心状态机：采用 SQL-First 统一元数据底座（`src/features/command/indexos/command-sqlite.ts`），
  `command-db` 与 `supertag-db` 直接在内存 SQLite 初始化并持久化到插件私有存储，首次启动或种子更新时从 `seed-data.ts` 同步内置定义。
- 复合命令（Composite Command）实现位于 `src/features/command/composite/`（engine / manager / script-dsl / auto-context）。

## 本地环境

- 思源源码在本地可查（Dialog 等组件实现、样式均可直接读源码确认）：
  `/Users/feng/Desktop/Git-cloned/siyuan`
  - Dialog 组件实现：`app/src/dialog/index.ts`
  - Dialog 样式：`app/src/assets/scss/component/_dialog.scss`
- 插件视觉规范见 [info/visual-guide.md](info/visual-guide.md)，CSS 设计令牌（`--indexos-*`）定义在 `src/ui/styles/tokens.css`，弹窗类样式在 `src/ui/styles/utilities.css`。

## 主页 Bento 视觉规范（必须遵守）

所有主页卡片类 Widget（`src/features/homepage/*Widget.svelte`，挂载 `.indexos-glass-panel`）必须统一以下视觉标尺，保证多栏超级块左右并排时顶栏分割线与内容基线严格对齐：

- **容器与圆角阶梯**：外层卡片使用 `.indexos-glass-panel`（`border-radius: var(--home-bento-radius-panel)` `14px`，`overflow: hidden`，`display: flex; flex-direction: column`）；内层子卡片圆角 `var(--home-bento-radius-card)`（`9px`）；顶栏图标/操作按钮圆角 `var(--home-bento-radius-control)`（`7px`）。
- **统一顶栏（Header）**：所有 Bento 卡片必须具备独立顶栏（`min-height: var(--home-bento-header-height)` `46px`，`padding: 7px var(--home-bento-px)` `7px 16px`，`box-sizing: border-box`，`border-bottom: 1px solid var(--home-glass-divider)`）。标题统一 `font-size: 13px; font-weight: 700; color: var(--home-text-hero)`；顶栏操作按钮与页签统一 `height: 26px`。
- **统一内容区（Body）**：内边距统一 `padding: var(--home-bento-body-pad)`（`14px 16px 16px`），多列卡片网格间距统一 `gap: 9px`，并在 `@container (max-width: 480px)` 下自动收敛为单列。
- **克制动效**：页签切换仅使用 `120ms` 轻淡入位移（`translateY(3px) → 0`），并在 `prefers-reduced-motion: reduce` 下关闭；视觉主次强调（如最近编辑第 1 项近期更新高亮）保持低饱和冰蓝克制表达。
- **水面玻璃契约**：主页实体卡片（`.indexos-glass-panel`）与搜索框（`.omni-pill`）由 `water-canvas.ts` 提供悬停玻璃高光追踪并屏蔽内部点击涟漪，卡片浮于 3D 镜湖之上；新增主页卡片类组件时务必复用 `.indexos-glass-panel` 类名。

## 工程命令

- 不需要进行任何 npm 或者 git 或者npx 相关的命令，用户会自己处理。

