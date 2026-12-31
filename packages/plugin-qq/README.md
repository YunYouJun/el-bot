# @el-bot/plugin-qq

el-bot 的官方 QQ 平台插件，仅接入 QQ 开放平台官方协议（C2C 私聊、群 @ 消息、全量群消息与频道 SDK）。底层 API 复用工作区 `qq-sdk`，非官方的 NapCat、Mirai 与 OneBot 协议适配已移除。

## 使用官方 QQ 私聊与群聊

使用 `qqPlugin({ appId, secret })`（兼容显式传入 `type: 'official'`），凭据从本机环境变量或忽略的配置读取：

```ts
import { qqPlugin } from '@el-bot/plugin-qq'
import { Bot } from 'el-bot'
import 'dotenv/config'

const appId = process.env.QQ_BOT_APP_ID
const secret = process.env.QQ_BOT_SECRET
if (!appId || !secret)
  throw new Error('QQ_BOT_APP_ID and QQ_BOT_SECRET are required')

const bot = new Bot({
  bot: {
    name: '小云',
    autoloadPlugins: false,
    plugins: [
      qqPlugin({ appId, secret }),
      {
        setup(ctx) {
          ctx.command('ping').action(() => 'pong')
          ctx.hooks.hook('onSession', (session) => {
            if (session.platform !== 'qq' || session.chat.type !== 'group')
              return
            console.info(session.chat.id, session.sender.id, session.text)
          })
        },
      },
    ],
  },
})
await bot.start()
```

接收全量群消息需要先在 QQ 开放平台开通对应群聊事件权限，将机器人加入目标群，并在群内的机器人设置中开启「接收所有消息」。适配器已订阅 `GROUP_AND_C2C_EVENT (1 << 25)`。协议参考：

- [全量群消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_message_create.html)
- [群 @ 消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_at_message_create.html)

## 消息边界

- 群消息使用 `group_openid` 标识群、`member_openid` 标识发送者，附件与结构化内容保留在 `session.raw`。
- 普通全量群消息的 `addressed` 为 `false`，仅进入消息钩子，不默认执行同名命令；群 @ 事件标记为 `true`，或通过「机器人名 命令」触发。
- `session.reply(text)` 绑定原群 / 原私聊、原消息 ID 与递增序号进行被动回复；群聊被动回复受官方 5 分钟与每条 5 次限制。
- 适配器在进程内按群和消息 ID 去重（最多保留 10000 条记录），停止后清空；长期持久化与跨重启去重由业务负责。
- 跨平台业务统一使用 `onSession` / `onMessage` / `onGroupMessage` / `onPrivateMessage` 或命令上下文的 `session` / `reply()`。

详见[平台插件说明](../../docs/development/platform-plugins.md)。
