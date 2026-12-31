---
title: 官方平台插件
description: 官方 QQ 与企业微信适配器包职责、独立运行示例、MessageContext 与 AdapterRegistry 生命周期。
---

# 官方平台插件

el-bot 通过面向**官方平台协议**的适配器插件统一向框架注册 `BotAdapter`，并产出平台无关的 `MessageContext`。

| 包 | 职责 |
| --- | --- |
| `el-bot` | `AdapterRegistry` 注册与启停、统一消息分发（`MessageContext`）、命令与业务插件 |
| `@el-bot/plugin-wecom` | 官方企微 SDK、智能机器人长连接收发、群 Webhook、可选外部转发与独立 CLI |
| `@el-bot/plugin-qq` | 官方 QQ 私聊、群 @ 消息、全量群消息与频道 SDK 适配 |
| `@el-bot/plugin-grok` | Grok Bot 官方 Webhook 问答及鉴权结果回调业务插件 |
| `qq-sdk` | QQ 官方底层 API 与回调签名验证工具，由 `@el-bot/plugin-qq` 复用 |

发布策略统一只发布 `el-bot`；官方 QQ 适配与 `qq-sdk` 随主包构建和打包。

## 企微独立运行

```ts
import 'dotenv/config'
import { loadWecomConfig, wecomPlugin } from '@el-bot/plugin-wecom'
import { Bot } from 'el-bot'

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

群 Webhook 使用 `wecomPlugin({ botType: 'webhook', id: 'alerts', groupWebhookUrl })`，再调用 `bot.send('alerts', { id: 'bound', type: 'group' }, content)`。完整配置与排错见[企微机器人](/framework/wecom)。

## 官方 QQ 插件

使用 `qqPlugin({ appId, secret })`（兼容显式传入 `type: 'official'`），支持 C2C 私聊文本、群 @ 消息和全量群消息。全量模式需机器人入群、具备平台权限，并在群内开启「接收所有消息」。

- 群消息以 `group_openid` 标识群、`member_openid` 标识发送者，通过 `onSession` / `onMessage` / `onGroupMessage` 接收；附件与结构化字段保留在 `session.raw`。
- 普通群消息不默认执行命令，仅官方 @ 事件或以机器人名称开头的消息进入命令处理。
- `reply()` 绑定原群与原消息，群内重复推送在进程内去重。

## 消息与生命周期

平台接口导出于 `el-bot/adapter`，插件可只依赖类型接口而无需导入完整运行时。`MessageContext` 包含平台、适配器 ID、账号、发送者、会话、文本与绑定的 `reply()`。同一用户标识在不同平台或账号下不能视为同一身份。

- 命令优先消费消息；未命中命令依次分发 `onSession` → `onMessage` → `onGroupMessage` / `onPrivateMessage`。
- `bot.start()` 先完成插件注册再启动适配器；`bot.stop()` 逆序关闭连接并解除监听。
- 启动失败会自动回收已启动与部分启动的适配器；停止后的旧连接消息不会继续分发。
- 主动发送必须显式指定 `adapterId`，不会隐式挑选默认平台。

## 离线验证

平台测试使用本地 WebSocket 或替代客户端，无需真实机器人凭据。重点覆盖企微独立启动、官方 QQ 私聊 / 全量群消息去重与回复作用域、命令消费、停止后消息隔离、重启无重复监听以及发布安装包导入。
