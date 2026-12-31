---
title: 插件开发
description: 使用 defineBotPlugin、bot.command()、MessageContext hooks 与内置 answerPlugin 编写跨平台插件。
---

# 插件开发

`el-bot` 使用 `defineBotPlugin()` 与 `setup(bot)` 定义跨平台插件。用户命令通过 `bot.command()` 注册，普通消息统一通过 `MessageContext` 与 `onSession` / `onMessage` / `onGroupMessage` / `onPrivateMessage` 处理，同一份插件可直接运行在官方 QQ 与企业微信上。

## 编写插件

在自定义插件目录新建 `ping/index.ts`：

```ts
import { defineBotPlugin } from 'el-bot'

export default defineBotPlugin({
  pkg: { name: 'ping', description: '测试机器人是否在线' },
  setup(bot) {
    bot.command('ping')
      .description('测试机器人是否在线')
      .usage('ping')
      .example('ping')
      .action(() => 'pong')
  },
})
```

私聊发送 `ping`，群聊在 @ 机器人后发送 `ping` 或使用「机器人名 ping」。`help` / `帮助` 查看列表，`help ping` 查看详情。完整契约见[用户指令系统](/framework/commands)。

### 带配置的插件工厂

```ts
import { defineBotPlugin } from 'el-bot'

interface EchoOptions { prefix?: string }

export default defineBotPlugin<EchoOptions>(options => ({
  pkg: { name: 'echo' },
  setup(bot) {
    bot.command('echo')
      .description('回显输入的文本')
      .usage('echo <文本>')
      .example('echo 你好')
      .action(args => `${options.prefix ?? ''}${args.join(' ')}`)
  },
}))
```

## 加载方式

- 在 `bot.plugins` 数组中显式注册（官方平台插件与带配置的业务插件）。
- 通过 `autoloadPlugins: true` 与 `pluginDir` 自动扫描独立的 `.ts` / `.mts` / `.js` / `.mjs` / `.cts` / `.cjs` 文件或含 `index` 入口的目录。
- 单个插件初始化失败会记录诊断并隔离，不影响其余插件继续加载。

## 消息 hooks

未命中用户命令的消息按顺序分发给：

1. `onSession`
2. `onMessage`
3. `onGroupMessage`（群聊）或 `onPrivateMessage`（私聊）

```ts
import { defineBotPlugin, onSession } from 'el-bot'

export default defineBotPlugin({
  pkg: { name: 'greeter' },
  setup() {
    onSession(async (session) => {
      if (session.text === '你好')
        await session.reply('你好！')
    })
  },
})
```

## 内置插件：answerPlugin {#内置插件-answerplugin}

`answerPlugin` 是框架内置的平台无关基础应答插件，同时注册 `answer` 帮助命令并通过 `onSession` 匹配回复文本消息：

```ts
import { answerPlugin, defineConfig } from 'el-bot'

export default defineConfig({
  bot: {
    plugins: [
      answerPlugin({
        list: [
          {
            receivedText: ['ping'],
            reply: 'pong',
            help: '发送 ping，回复 pong',
          },
          {
            at: true,
            hit: text => text.startsWith('早'),
            reply: '早上好！',
            help: '群内 @ 机器人发送早安问候',
          },
        ],
      }),
    ],
  },
})
```

| 字段 | 说明 |
| --- | --- |
| `receivedText` | 完全匹配的文本列表 |
| `hit` | 自定义匹配函数 `(text: string) => boolean` |
| `reply` | 回复文本（`string`） |
| `at` | 为 `true` 时，群聊中仅当 `session.addressed === true` 才回复 |
| `help` | 在 `answer` 命令输出中展示的说明 |

## 仓库示例

- `packages/create-app/template-ts/plugins/test`：`test` 命令，回复 `Link Start!`。
- `examples/simple/bot/plugins/ping.ts`：`ping` 命令，回复 `pong`。
- `packages/el-bot/templates/plugin-example`：`login` 命令，返回当前平台与账号标识。
