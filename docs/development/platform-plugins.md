# 平台插件

el-bot 仅维护面向**官方平台协议**的适配器插件，非官方的 Mirai、go-cqhttp、OneBot 与 NapCat 适配已全部移除。每个官方平台包内部保留客户端、配置、消息适配和插件注册，统一向框架注册 `BotAdapter` 并输出平台无关的 `MessageContext`。

| 包 | 职责 |
| --- | --- |
| `el-bot` | `AdapterRegistry` 注册与启停、统一消息分发（`MessageContext`）、命令与业务插件 |
| `@el-bot/plugin-wecom` | 官方企微 SDK、智能机器人收发与回复、群 Webhook、可选外部转发、独立 CLI |
| `@el-bot/plugin-qq` | 官方 QQ 私聊、群 @ 消息、全量群消息与频道 SDK 适配 |
| `@el-bot/plugin-grok` | Grok Bot 官方 Webhook 问答及鉴权结果回调，业务插件 |
| `qq-sdk` | QQ 官方底层 API 与回调验证工具，由 `@el-bot/plugin-qq` 复用 |

这些包目前在本仓库工作区内使用。发布策略仍只发布 `el-bot`；官方 QQ 适配与 `qq-sdk` 随主包构建和打包。

## 企微独立运行

```ts
import 'dotenv/config'
import { Bot } from 'el-bot'
import { loadWecomConfig, wecomPlugin } from '@el-bot/plugin-wecom'

const bot = new Bot({
  bot: {
    autoloadPlugins: false,
    plugins: [
      wecomPlugin({ ...await loadWecomConfig(), id: 'work' }),
      {
        setup(ctx) {
          ctx.command('ping').description('检查连接').action(() => 'pong')
          ctx.hooks.hook('onSession', async (message) => {
            if (message.text === '你好')
              await message.reply('你好！')
          })
        },
      },
    ],
  },
})

await bot.start()
await bot.send('work', { id: 'authorized-recipient', type: 'dm' }, '任务已完成')
```

群 Webhook 配置为 `wecomPlugin({ botType: 'webhook', id: 'alerts', groupWebhookUrl })`，随后调用 `bot.send('alerts', { id: 'bound', type: 'group' }, content)`。独立连接或本地校验可使用 `pnpm wecom` / `pnpm wecom --check`。

## 官方 QQ 插件

使用 `qqPlugin({ appId, secret })`（兼容显式传入 `type: 'official'`），支持 C2C 私聊文本、群 @ 消息和全量群消息。全量模式需要机器人加入目标群、具备平台权限，并在群内开启「接收所有消息」。完整配置见仓库的 `packages/plugin-qq/README.md`。

群消息使用 `group_openid` 标识群、`member_openid` 标识发送者，通过 `onSession` / `onMessage` / `onGroupMessage` 接收；附件和结构化内容保留在 `session.raw`。普通群消息不默认执行命令，专门的 @ 事件或以机器人名称开头的命令才进入命令处理。`reply()` 绑定原群和原消息，群内重复推送在进程内去重；`el-bot codex` 遥控仍仅接入私聊。

## 消息与生命周期

平台接口导出于 `el-bot/adapter`，插件只依赖接口类型，不导入整个框架运行时。`MessageContext` 包含平台、适配器身份、账号、发送者、会话、文本和绑定的 `reply()`。相同用户标识在不同平台或账号下不能视为同一个身份。

命令优先消费消息；未命中命令后依次分发 `onSession` → `onMessage` → `onGroupMessage` / `onPrivateMessage`。`bot.start()` 先完成插件注册，再启动适配器；`bot.stop()` 逆序关闭连接，解除监听。启动失败会回收已启动及部分启动的适配器；停止后的旧连接消息不会继续分发。主动发送必须指定适配器身份，不会隐式选择第一个平台。

## 演进路线

- **已下线**：Mirai（`mirai-ts`）、go-cqhttp / OneBot、Koishi 适配、NapCat（`node-napcat-ts`）以及隐式 `legacyQQ` 回退。
- **下一步**：补齐官方 QQ 主动发送与富媒体上传能力，持续增强企业微信与 `MessageContext` 插件生态。

## 验证

平台测试使用本地 WebSocket 或替代客户端，不连接真实机器人。重点验证企微独立启动、官方 QQ 私聊/全量群消息去重与回复作用域、命令消费、停止后消息隔离、重启无重复监听，以及发布安装包的框架与 CLI 导入。
