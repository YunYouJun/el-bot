# 快速开始

el-bot 是面向官方平台（官方 QQ、企业微信）的开源、可自托管机器人框架与本机 AI 遥控工具。根据目标选择对应入口：

| 需求 | 入口 |
| --- | --- |
| 用 QQ 私聊遥控本机 Codex / CodeBuddy / dsh / Antigravity（`agy`） | [安装与接入](/agent/setup) |
| 让本机 AI 助手协助完成环境检查与初始化 | [AI 快速接入](/agent/ai-setup) |
| 本机闭环处理企微消息、SQLite 审批与 Paseo 调度 | [本地守护进程与 macOS 控制台](/agent/daemon) |
| 编写跨平台机器人、配置官方 QQ / 企业微信插件 | [框架与配置](/framework/) · [官方平台插件](/framework/platforms) |
| 接入企微智能机器人长连接、群 Webhook 或 Grok 问答 | [企微机器人](/framework/wecom) · [Grok Bot 自动问答](/framework/grok) |
| 部署自托管小云（DSH）助理、人物卡与派单到云待办 | [小云 / DSH 概览](/dsh/) |

::: tip 让 AI 阅读同版本文档
文档站自动生成面向 AI 的 [/llms.txt](/llms.txt)、[/llms-full.txt](/llms-full.txt) 与 `/ai/*.md` 原始 Markdown，不包含仅面向人类的演进历史页面。将任务交给 AI 助手时，可直接提供 [AI 快速接入提示词](/agent/ai-setup)。
:::

## QQ 遥控本机 AI 程序

需要 Node.js 22.18+（推荐仓库 `.node-version` 指定的 LTS Node.js 26）、已配置的本机任务程序 CLI，以及 QQ 官方机器人的 AppID / AppSecret：

```bash
pnpm add -g el-bot@next
el-bot agent --profile personal init --agent codex --project /absolute/path/to/my-project --name my-project
el-bot agent --profile personal check --all
el-bot agent --profile personal start
```

首次启动后，在 QQ 私聊发送终端显示的 `/pair ...` 绑定码。`el-bot agent` 与 `el-bot codex` 入口等价；切换其他程序（`codebuddy`、`dsh`、`agy`）时使用独立 `--profile`，详见[选择任务程序](/agent/providers)与[实例隔离与恢复](/agent/instances)。

## 机器人框架

在 ESM 项目中安装 `el-bot`，并在 `bot.plugins` 中显式注册官方平台插件（详见[官方平台插件](/framework/platforms)）：

```bash
pnpm add el-bot
```

在项目目录创建 `el-bot.config.ts`：

```ts
import { defineConfig } from 'el-bot'

export default defineConfig({
  bot: {
    name: '小云',
    master: [],
    plugins: [
      // 注册 qqPlugin / wecomPlugin 等官方平台插件
    ],
    pluginDir: 'plugins',
  },
})
```

从配置所在目录启动：

```bash
pnpm exec el-bot dev .
```

也可以在 TypeScript 入口中以编程方式启动：

```ts
import { createBot } from 'el-bot'

const bot = await createBot()
await bot.start()
```

继续阅读：[CLI 命令参考](/guide/cli) · [插件开发](/framework/plugins) · [常见问题](/guide/faq) · [版本发布](https://github.com/YunYouJun/el-bot/releases)
