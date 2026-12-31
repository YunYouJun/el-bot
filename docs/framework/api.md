---
title: 核心 API
description: el-bot 核心命令、插件钩子、AdapterRegistry、权限状态与 utils 辅助工具接口参考。
---

# 核心 API

`el-bot` 的公开 API 基于平台无关的 `AdapterRegistry`、`MessageContext` 与命令注册接口。完整类型签名以 `el-bot` 包内发布的 `.d.mts` 声明为准。

## 用户命令

| API | 用途 |
| --- | --- |
| `bot.command(name)` | 创建独立命令定义，使用 `.description()`、`.usage()`、`.example()` 填写帮助，`.action()` 注册回调 |
| `.action((args, context) => result)` | 参数为 `string[]`；支持同步或异步返回文本或 `void` |
| `context.reply(content)` | 回复本次会话消息；程序调用时拒绝发送 |
| `bot.executeCommand(text)` | 内部执行并返回 `{ matched, result? }`，不自动发送消息 |
| `bot.getCommandHelp(name?)` | 获取命令列表或单条帮助，不执行回调 |
| `command.dispose()` | 从共享 catalog、帮助和消息路由中注销本次命令 |

可从 `el-bot` 导入 `CommandContext`、`CommandExecution`、`CommandReply`、`CommandResult` 与 `CommandAction`。契约细节见[用户指令系统](/framework/commands)。

## 插件与消息 hooks

- `defineBotPlugin({ setup(bot) {} })` 返回插件对象。
- `defineBotPlugin<Options>(options => ({ setup(bot) {} }))` 返回带配置的工厂。

未命中用户命令的消息按顺序触发以下 hooks（参数均为 `MessageContext`）：

1. `onSession`
2. `onMessage`
3. `onGroupMessage`（`chat.type === 'group'`）或 `onPrivateMessage`（`chat.type === 'dm'`）

## Context 与适配器

`ctx` 即 `Bot` 实例本身：

- `ctx.registerAdapter(adapter)`：注册自定义或官方平台适配器（`@el-bot/plugin-qq`、`@el-bot/plugin-wecom`）。
- `ctx.send(adapterId, target, content)`：显式指定适配器 ID 主动发送消息。
- `ctx.reply(session, content)`：绑定原始会话上下文回复消息。

## 权限与状态 {#权限与状态}

跨平台权限判断使用 `bot.user` 或在插件内联合校验 `MessageContext`（`platform`、`accountId`、`sender.id`、`chat.id`）：

```ts
if (bot.user.isAllowed(session.sender.id))
  await session.reply('已通过管理员校验')
```

不同平台或账号下相同 ID 不应视为同一身份，敏感操作建议将 `platform`、`accountId` 与 `sender.id` 联合校验。

## 辅助工具 utils {#辅助工具-utils}

`utils` 提供通用辅助函数（如 `utils.isUrl`、`utils.config`、`utils.renderString` 与错误处理工具）。多轮会话状态建议在业务插件内使用复合键 `${session.platform}:${session.accountId}:${session.chat.type}:${session.chat.id}` 管理（`Map` 或持久化存储）。
