---
title: 用户指令系统
description: bot.command() 与 @el-bot/commands CommandCatalog 的注册、触发、帮助、生命周期与消息边界。
---

# 用户指令系统

插件通过 `bot.command()` 注册平台无关的聊天命令，框架统一展示帮助、支持异步回复与程序调用，直接运行在官方 QQ / 企业微信适配器产出的 `MessageContext` 上。

## 设计决策

| 决策 | 行为 |
| --- | --- |
| 注册 | 每个命令拥有独立定义，调用 `.action()` 后进入注册表 |
| 触发 | 私聊允许直接调用；群聊需 `session.addressed === true`（官方 @ 事件）或「机器人名 命令」前缀 |
| 语法 | 命令名为单个非空词，支持中文；其后按空白分割成 `string[]` |
| 帮助 | 内置 `帮助` 与 `help`；与路由共享同一注册表 |
| 回复 | 返回文本自动调用 `session.reply()`；返回 `void` 不自动回复 |
| 程序调用 | `executeCommand()` 返回命中状态与结果，不自动发送消息 |
| 消息分发 | 命中命令后终止本次 hooks 分发；未命中则触发 `onSession` → `onMessage` → `onGroupMessage` / `onPrivateMessage` |
| 冲突 | 重复名称或与保留帮助名冲突时抛错，保留先注册的命令 |
| 权限 | 插件执行敏感操作前自行校验权限 |
| 异常 | 聊天调用记录错误并回复简短提示；程序调用将错误抛给调用者 |

## 公共注册核心与生命周期

el-bot 与 `@el-bot/dsh` 的命令索引统一由私有工作区包 `@el-bot/commands` 的 `CommandCatalog<T>` 管理，双方各持有独立实例和 payload。公共核心只负责名称/别名规范化、保留名、冲突检查、注册顺序与按注册身份幂等注销；不执行 action、不发送消息、不保存会话、不管理权限。

`children` 是同一 catalog 的实时 Map 视图；`dispose()` 会同步移除名称、帮助与消息路由中的可见性。插件重载时按注册身份注销上一轮插件命令，保留手动注册命令。

## 注册与自动回复

```ts
import { defineBotPlugin } from 'el-bot'

export default defineBotPlugin({
  pkg: { name: 'echo', description: '回声示例' },
  setup(bot) {
    bot.command('回声')
      .description('返回输入的文本')
      .usage('回声 <文本>')
      .example('回声 早上好')
      .action(async (args, context) => {
        if (!args.length)
          return bot.getCommandHelp('回声')
        if (context.source === 'message')
          await context.reply(args.join(' '))
      })
  },
})
```

第二参数 `context` 包含当前 `bot`、调用来源 `source`（`'message'` / `'programmatic'`）、可选的 `session?: MessageContext`，以及绑定当前会话的 `reply(content: string)`。

## 聊天触发与消息边界

假设 `bot.name` 为「小云」：

```text
# 私聊
回声 早上好
帮助
help 回声

# 群聊
小云 回声 早上好
@小云 帮助 回声
```

- 群聊中未 @ 且不以「机器人名 + 空白」开头的普通消息不会触发命令。
- 机器人自身消息（`session.sender.id === session.accountId`）会被忽略。
- 私聊中若首词已是命令名或保留帮助名，即使与机器人名相同也优先按直接命令解析。
- 已注册命令和内置帮助消费消息，即使回调返回 `void` 或抛错也不会继续触发后续消息 hooks。

## 统一帮助

`bot.getCommandHelp()` 返回命令列表文本，`bot.getCommandHelp('回声')` 返回详情，不调用任何命令回调。列表、详情与消息路由共用同一份 catalog。
