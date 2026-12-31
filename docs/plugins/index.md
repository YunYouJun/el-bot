# 插件开发

`el-bot` 使用 `defineBotPlugin()` 和 `setup(bot)` 定义跨平台插件。用户命令通过 `bot.command()` 注册，普通消息统一通过 `MessageContext` 与 `onSession` / `onMessage` / `onGroupMessage` / `onPrivateMessage` 处理。

非官方协议（Mirai、NapCat）的历史插件已移除，新插件只需面向平台无关的 `MessageContext` 编写，即可同时运行在官方 QQ 与企业微信上。

## 如何编写

在自定义插件目录中新建 `ping/index.ts`：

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

私聊发送 `ping`，群聊在 @机器人后发送 `ping` 或使用「机器人名 ping」。`help` / `帮助` 显示命令列表，`help ping` 显示单条帮助。完整契约见[面向用户的指令系统](/development/user-commands)。

### 带配置的插件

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

## 加载插件

- 通过 `bot.plugins` 数组显式加载（含官方平台插件与带配置的业务插件）。
- 通过 `autoloadPlugins: true` 与 `pluginDir` 自动扫描独立 `.ts` / `.mts` / `.js` / `.mjs` / `.cts` / `.cjs` 文件或含 `index` 入口的目录。
- 初始化失败会记录诊断并隔离，不影响其余插件继续加载。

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

## 示例

- `packages/create-app/template-ts/plugins/test`：`test` 命令，回复 `Link Start!`。
- `examples/simple/bot/plugins/ping.ts`：`ping` 命令，回复 `pong`。
- `packages/el-bot/templates/plugin-example`：`login` 命令，返回当前平台与账号标识。
