---
title: 框架与配置
description: el-bot 机器人框架的安装、defineConfig 配置、数据存储、日志系统与 Webhook 扩展。
---

# 框架与配置

`el-bot` 是基于 Node.js 与 TypeScript（ESM）的官方平台机器人框架，通过 `AdapterRegistry` 与 `MessageContext` 将官方 QQ、企业微信等适配器与插件、命令系统解耦。

## 安装与启动

```bash
pnpm add el-bot
```

在项目目录创建 `el-bot.config.ts`：

```ts
import process from 'node:process'
import { defineConfig } from 'el-bot'

export default defineConfig({
  bot: {
    name: '小云',
    master: [], // 平台账号 OpenID / UserID（string | number）
    admin: [],
    autoloadPlugins: true,
    pluginDir: 'bot/plugins',
    plugins: [
      // 在此显式传入 qqPlugin / wecomPlugin 等官方平台插件
    ],
  },
  server: {
    port: 7777,
    webhooks: {
      enable: false,
      octokit: { secret: process.env.GITHUB_WEBHOOK_SECRET || '' },
    },
  },
})
```

通过 CLI 或编程方式启动：

```bash
pnpm exec el-bot dev .
```

```ts
import { createBot } from 'el-bot'

const bot = await createBot()
await bot.start()
```

### 关键配置字段

- `bot.name`：群聊命令昵称前缀，如配置为「小云」时可通过「小云 命令」触发。
- `bot.master` / `bot.admin`：支持 `string | number`，兼容官方平台的 OpenID / UserID。
- `bot.plugins`：显式注册的插件数组（含官方平台适配器与带配置业务插件）。
- `bot.autoloadPlugins` / `bot.pluginDir`：是否自动扫描自定义插件目录。
- `qq`：可选的官方 QQ 频道 SDK 配置（`qq-guild-bot`）。
- `server`：可选的 Hono HTTP 与 GitHub Webhook 配置。

## 数据存储

`el-bot` 按运行场景区分两套独立存储层，按需启用：

1. **本地守护进程（`el-bot daemon`）——内置 SQLite**：默认写入 `~/.el-bot/daemon/daemon.db`（目录 `0700`、文件 `0600`），保存入站去重、任务状态机、审批记录与项目路由，无需外部数据库，见[本地守护进程](/agent/daemon)。
2. **机器人框架（`el-bot`）——可选 MongoDB**：需要跨主机共享数据时可开启 [MongoDB](https://www.mongodb.com/)（基于 [Mongoose](https://mongoosejs.com/)），默认关闭（`enable: false`）。

```bash
# .env（勿提交 Git）
BOT_DB_URI=mongodb+srv://your-user:your-password@your-host/el-bot
```

```ts
import process from 'node:process'
import { defineConfig } from 'el-bot'

export default defineConfig({
  db: {
    enable: true,
    uri: process.env.BOT_DB_URI,
    analytics: false,
  },
})
```

连接成功后插件可通过 `ctx.db` 访问 `mongoose.Connection` 实例。

## 日志系统

框架使用 [winston](https://github.com/winstonjs/winston)（搭配 consola 终端输出）提供分级日志。插件内可使用 `ctx.logger` 或带标签的 `pluginLogger`：

```ts
import { defineBotPlugin, pluginLogger } from 'el-bot'

export default defineBotPlugin({
  pkg: { name: 'hello' },
  setup(ctx) {
    ctx.logger.success('插件已就绪')
    pluginLogger.child({ plugin: 'hello' }).info('已绑定当前插件日志标签')
  },
})
```

日志等级：`success`、`info`、`warning`、`error`、`debug`。在 `el-bot daemon` 与 `el-bot agent` 中，日志与错误信息会自动脱敏密钥、Token、Cookie 与 `aeskey`。

## Webhook 与扩展

框架内置基于 Hono 与 `@octokit/webhooks` 的可选 Webhook 服务：

```ts
import process from 'node:process'
import { defineConfig } from 'el-bot'

export default defineConfig({
  server: {
    port: 7777,
    webhooks: {
      enable: true,
      octokit: {
        secret: process.env.GITHUB_WEBHOOK_SECRET || '',
        middlewareOptions: { path: '/webhook' },
      },
    },
  },
})
```

启用后可通过 `ctx.webhook` 注册事件处理器，并显式调用 `ctx.send(adapterId, target, content)` 向指定官方平台发送通知。

继续阅读：[官方平台插件](/framework/platforms) · [插件开发](/framework/plugins) · [用户指令系统](/framework/commands) · [核心 API](/framework/api)
