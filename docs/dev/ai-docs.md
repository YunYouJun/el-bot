---
title: AI 文档系统
description: 了解 el-bot 文档的五栏信息架构、llms.txt 与 /ai/*.md 生成规则、旧路由重定向及面向 AI 的写作规范。
---

# AI 文档系统

`el-bot` 文档站将人类阅读的 VitePress 页面与 AI 助手消费的纯 Markdown 产物同源维护，由 `scripts/build-ai-docs.mjs` 作为唯一清单驱动生成，避免维护两份内容。

## 五栏信息架构

每个顶部导航对应一个独立目录和独立侧边栏，避免跨侧栏跳转：

| 目录 | 定位 | 是否进入 AI 索引 |
| --- | --- | --- |
| `docs/guide/` | 快速开始、统一 CLI 参考、常见问题、演进历史 | 除 `history.md` 外全部进入 |
| `docs/agent/` | AI 遥控（Codex / CodeBuddy / dsh / `agy`）、`el-bot daemon` 与 `ElBot.app` | 全部进入 |
| `docs/framework/` | 框架配置、官方 QQ / 企微插件、Grok 问答、插件与命令系统、核心 API | 全部进入 |
| `docs/dsh/` | 自托管小云 / DSH 助理、人物卡、派单到云待办、发版通知、伴随接口 | 全部进入 |
| `docs/dev/` | Monorepo 开发发布与 AI 文档系统自身规范 | 全部进入 |

`docs/guide/history.md` 仅面向人类记录历史演进与已退役能力，被刻意排除在 `llms.txt`、`llms-full.txt` 与 `/ai/` 之外，避免旧协议与已移除原型干扰 AI 判断。

## 生成产物与自动转换

执行 `pnpm docs:build` 时按顺序执行：

1. `pnpm -w docs:examples`：生成图片卡片静态 HTML 示例到 `docs/public/card-renderer/`。
2. `node ../scripts/build-ai-docs.mjs`：
   - 清空并重建 `docs/public/ai/`，避免残留已删除页面。
   - 剥离 YAML frontmatter、`<script>` 块与独立 Vue 组件标签。
   - 将 VitePress `:::` 提示容器转换为标准 Markdown 引用块。
   - 将指向 AI 索引内文档的站内链接重写为 `https://bot.elpsy.cn/ai/<path>.md`，使 AI 全程留在纯 Markdown 语境。
   - 输出分栏索引 `docs/public/llms.txt` 与合并合集 `docs/public/llms-full.txt`。
3. `vitepress build`：构建 HTML 站点；`transformHead` 自动为每篇 AI 索引页注入 `<link rel="alternate" type="text/markdown" href="/ai/<path>.md">`。
4. `node ../scripts/build-ai-docs.mjs --redirects`：校验目标 HTML 存在后，向 `docs/.vitepress/dist/` 写入旧路径静态 HTML 重定向页（零仓库文件冗余，不影响本地搜索）。

生成产物均已在 `.gitignore` 中忽略，不提交到 Git。

## 面向 AI 的文档写作规范

- **正向描述当前事实**：只写当前支持的协议、包与命令，不反复罗列已退役方案；历史演进统一归入 `docs/guide/history.md`。
- **单一事实源**：新增或移动文档时，同步更新 `scripts/build-ai-docs.mjs`、`docs/.vitepress/config.ts`、`AGENTS.md`（若涉及顶层入口）以及引用它的代码/README。
- **高信息密度与可触发描述**：`llms.txt` 每条链接只写触发该文档的明确场景分支，避免同义词堆砌。
- **无一次性计划与验证流水账**：阶段性实施计划、测试记录和临时调研不放在 `docs/` 中；技术文档只保留稳定契约、配置、命令与排错边界。
- **验证门禁**：改动文档或脚本后必须运行 `pnpm docs:build` 与 `pnpm typecheck:docs`，确认零死链、重定向目标有效且生成产物无残留 Vue / `<script>` 标签。
