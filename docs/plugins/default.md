# 内置插件

非官方协议时代的旧内置插件（`admin`、`blacklist`、`counter`、`egg`、`forward`、`limit`、`memo`、`nbnhhsh`、`qrcode`、`rss`、`search`、`teach`、`tqfs`、`workflow` 等）已移除。当前仅保留平台无关的 `answerPlugin` 作为示例与基础文本应答插件。

## 应答 answer

`answerPlugin` 同时注册 `answer` 帮助命令，并通过 `onSession` 对官方平台收到的文本消息进行匹配回复：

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
            help: '群内 @机器人发送早安问候',
          },
        ],
      }),
    ],
  },
})
```

字段说明：

- `receivedText`：完全匹配的文本列表。
- `hit`：自定义匹配函数 `(text: string) => boolean`。
- `reply`：回复文本（`string`）。
- `at`：为 `true` 时，在群聊中仅当 `session.addressed === true` 才回复。
- `help`：在 `answer` 命令输出中展示的说明。
