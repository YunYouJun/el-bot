# 核心 API

el-bot 的 API 已收口为平台无关的 `AdapterRegistry`、`MessageContext` 与命令注册接口。完整的类型签名以 `el-bot` 包内的类型声明为准。

## 用户命令

| API | 用途 |
| --- | --- |
| `bot.command(name)` | 创建独立命令定义，用 `.description()`、`.usage()`、`.example()` 填写帮助，`.action()` 注册回调 |
| `.action((args, context) => result)` | 参数为 `string[]`；支持同步或异步返回文本或 `void` |
| `context.reply(content)` | 回复本次收到的会话消息；程序调用时拒绝 |
| `bot.executeCommand(text)` | 内部执行并返回命中状态和结果，不自动发送消息 |
| `bot.getCommandHelp(name?)` | 获取全部命令列表或单条命令帮助，不执行回调 |
| `command.dispose()` | 从共享 catalog、帮助和消息路由中注销本次命令 |

`CommandContext`、`CommandExecution`、`CommandReply`、`CommandResult` 和 `CommandAction` 可从 `el-bot` 导入。详见[面向用户的指令系统](/development/user-commands)。

## 插件与消息 hooks

`defineBotPlugin({ setup(bot) {} })` 返回插件对象，`defineBotPlugin<Options>((options) => ({ setup(bot) {} }))` 返回带配置的工厂。

未命中用户命令的消息依次触发以下平台无关 hooks（参数均为 `MessageContext`）：

- `onSession`
- `onMessage`
- `onGroupMessage`（`chat.type === 'group'`）或 `onPrivateMessage`（`chat.type === 'dm'`）

## Context 与适配器

`ctx` 是 `Bot` 实例本身。通过 `ctx.registerAdapter(adapter)` 或官方平台插件（`@el-bot/plugin-qq`、`@el-bot/plugin-wecom`）接入平台，通过 `ctx.send(adapterId, target, content)` 主动发送消息，通过 `ctx.reply(session, content)` 回复当前消息。原非官方 `ctx.mirai`、`ctx.napcat` 与 `ctx.sender` 已移除。
