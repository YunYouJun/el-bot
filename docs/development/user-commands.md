# 面向用户的指令系统

插件通过 `bot.command()` 注册平台无关的聊天命令，框架统一展示帮助、支持异步回复与程序调用，并直接运行在官方 QQ / 企业微信适配器产出的 `MessageContext` 上。

## 范围与设计决策

非官方协议（Mirai、NapCat）的旧消息解析入口已移除，所有平台适配器均通过 `handleSession(session)` 接入同一套命令路由。

| 决策 | 当前行为 |
| --- | --- |
| 注册 | 每个命令拥有独立定义，调用 `.action()` 后进入注册表 |
| 触发 | 私聊允许直接调用；群聊需要 `session.addressed === true`（如官方 @ 事件）或「机器人名 命令」前缀 |
| 语法 | 命令名为一个非空词，支持中文；其后按空白分割成 `string[]` |
| 帮助 | 内置 `帮助` 和 `help`；同一注册表生成列表与详情 |
| 回复 | 返回文本自动调用 `session.reply()`；返回 `void` 不自动回复 |
| 程序调用 | `executeCommand()` 返回命中状态和结果，不自动发送消息 |
| 消息分发 | 命中命令后结束本次框架 hooks 分发；未命中则依次触发 `onSession` → `onMessage` → `onGroupMessage` / `onPrivateMessage` |
| 冲突 | 重复名称、内置帮助名称冲突时抛错，保留先注册的命令 |
| 权限 | 插件执行敏感操作前自行检查权限 |
| 异常 | 聊天调用记录错误并回复简短提示；程序调用将错误抛给调用者 |

## 公共注册核心与生命周期

el-bot 与 DSH 的命令名称索引统一由私有工作区包 `@el-bot/commands` 的 `CommandCatalog<T>` 管理，两边各持有自己的实例和 payload。公共核心只负责规范名称与别名、保留名、冲突检查、注册顺序和注销；不执行 action、不发送消息、不保存会话，也不管理权限。

`children` 是同一 catalog 的实时 Map 视图；`dispose()` 会同时移除名称、帮助和消息路由中的可见性。插件重载按注册身份注销上一轮插件命令，并保留手动注册命令。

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

第二参数 `context` 包含当前 `bot`、调用来源 `source`（`'message'` / `'programmatic'`）、可选的 `session?: MessageContext`，以及绑定到当前会话的 `reply(content: string)`。

## 聊天触发与消息边界

假设 `bot.name` 配置为「小云」：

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
- 机器人自身发送的消息（`session.sender.id === session.accountId`）会被忽略。
- 私聊中若首词本身已是命令名或保留帮助名，即使与机器人名相同也优先按直接命令解析。
- 已注册命令和内置帮助消费消息，即使回调返回 `void` 或抛错也不会继续触发后续消息 hooks。

## 统一帮助

`bot.getCommandHelp()` 返回命令列表文本，`bot.getCommandHelp('回声')` 返回详情，不调用任何命令回调。列表、详情和消息路由读取同一份 catalog。
