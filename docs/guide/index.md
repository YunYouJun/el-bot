# 快捷指南

el-bot 提供面向官方平台（官方 QQ、企业微信）的机器人框架与统一 CLI。Mirai、go-cqhttp、OneBot 与 NapCat 等非官方协议已从本仓库移除，先根据用途选择入口：

| 需求 | 接入方式 |
| --- | --- |
| 用 QQ 遥控本机 Codex / CodeBuddy / dsh | [完整安装与接入](/development/codex-remote)，使用 QQ 官方机器人 |
| 让本机 AI 助手帮忙配置 | [AI 快速接入](/codex/ai-setup)，复制提示词后提供项目路径 |
| 编写跨平台机器人、加载自定义插件 | 使用 `el-bot` + 官方平台插件（`@el-bot/plugin-qq` / `@el-bot/plugin-wecom`） |
| 接入企微智能机器人或发送群通知 | [企微机器人](/guide/wecom)，BotID + Secret 长连接，或群 Webhook |

::: info 平台路线说明
`el-bot` 全面聚焦官方协议与平台无关的 `MessageContext` / `AdapterRegistry` 接口；非官方 QQ 协议栈（Mirai、go-cqhttp、OneBot、NapCat）及历史旧插件已下线清理，后续能力将围绕官方 QQ、企业微信和各端原生客户端演进。
:::

## QQ 遥控 Codex

安装包含新版 CLI 的 `el-bot` 后运行：

```bash
el-bot codex init --project /absolute/path/to/my-project --name my-project
el-bot codex check --all
el-bot codex start
```

需要 Node.js 22.18+、已登录的 Codex CLI，以及 QQ 官方机器人的 AppID / AppSecret。首次启动后，在 QQ 私聊发送终端显示的绑定码。

::: info 发布状态
使用 `pnpm add -g el-bot@next` 安装，或固定 `el-bot@1.0.0-rc.3`，见[安装文档](/development/codex-remote#安装-cli)。新实例使用 `--profile`，见[实例隔离与恢复](/codex/instances)。
预发布版发布后安装 `el-bot@next`，正式版安装 `el-bot@latest`。
:::

## 机器人框架

在 ESM 项目中安装框架并按需配置官方平台插件（详见[平台插件说明](/development/platform-plugins)）：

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
      // 在 bot.plugins 中显式注册官方平台插件，例如 qqPlugin / wecomPlugin
    ],
    pluginDir: 'plugins',
  },
})
```

从配置所在目录启动：

```bash
pnpm exec el-bot dev .
```

也可以在 TypeScript 入口中调用框架：

```ts
import { createBot } from 'el-bot'

const bot = await createBot()
await bot.start()
```

插件接入见[扩展功能](/guide/extend)与[插件开发](/plugins/)。

[CLI 命令](/guide/cli) · [版本发布](https://github.com/YunYouJun/el-bot/releases) · [参与开发](/development/monorepo)
