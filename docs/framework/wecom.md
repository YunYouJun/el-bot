---
title: 企微机器人
description: 配置 @el-bot/plugin-wecom 的智能机器人长连接或群 Webhook，接收文本、回复、主动发送与可选转发。
---

# 企微机器人

`packages/plugin-wecom`（`@el-bot/plugin-wecom`）将企微官方客户端、配置、消息适配、插件入口与 CLI 封装在同一包内，支持两种机器人类型：

| 选择值 | 机器人类型 | 必填配置 | 能力 |
| --- | --- | --- | --- |
| `smart`（默认） | 智能机器人，长连接 | BotID + Secret | 接收文本、回复与主动发送；可选转发外部服务 |
| `webhook` | 群 Webhook 机器人 | 群 Webhook URL | 向绑定群发送文本或 Markdown 通知 |

通过 `WECOM_BOT_TYPE`、JSON 的 `botType` 或 `--type` 选择（命令行优先）。智能机器人不需要 Webhook URL；群 Webhook 只能发送通知，不接收入站消息。

作为 el-bot 插件运行时，可通过命令或 `onSession` 回复，也可调用 `bot.send()` 主动发送，见[官方平台插件](/framework/platforms)。官方协议参考：[智能机器人长连接](https://developer.work.weixin.qq.com/document/path/101463)。

- 需要纯本机闭环将企微消息分诊并派发到 Paseo worktree Agent：见[本地守护进程（`el-bot daemon`）](/agent/daemon)。
- 需要结合 Grok Bot 官方例程做自动问答：见[Grok Bot 自动问答](/framework/grok)。

## 链路概览

```text
企业微信用户
  -> 智能机器人长连接 wss://openws.work.weixin.qq.com
  -> 本机 el-bot WeCom 桥
  -> 本地 onInbound 处理；如配置了转发，再 POST 到外部 Webhook
```

本机主动出站连接，无需公网 IP、回调 URL、Token 或 EncodingAESKey。同一 BotID 同时仅保持一条长连接，重复启动会踢掉旧连接。

## 1. 创建智能机器人

1. 用管理员账号登录[企业微信管理后台](https://work.weixin.qq.com/)。
2. 打开「智能机器人」配置页，开启「API 模式」，接入方式选择 **长连接**。
3. 复制 **BotID** 与长连接专用 **Secret**（与回调模式 Token / EncodingAESKey 不同），仅保存在本机。

## 2. 可选：转发到 Grok Bot

仅连接企微或使用本地处理时跳过此节。在 Grok Bot 例程面板复制 Webhook URL 与鉴权头，填写 `WECOM_FORWARD_WEBHOOK_URL`、`WECOM_FORWARD_WEBHOOK_AUTH_HEADER` 与完整 `WECOM_FORWARD_WEBHOOK_AUTH_VALUE`（含 `Bearer ` 前缀）。URL 与鉴权值同时配置后启用转发。

## 3. 本机配置

在仓库根目录复制示例并替换占位符（`.env` 与 `wecom.config.json` 已被 Git 忽略）：

```bash
cp packages/plugin-wecom/.env.example .env
```

```dotenv
WECOM_BOT_TYPE=smart
WECOM_BOT_ID=your-bot-id
WECOM_BOT_SECRET=your-bot-secret
```

可选转发配置：

```dotenv
WECOM_FORWARD_WEBHOOK_URL=https://example.invalid/grok/routines/wecom-inbound
WECOM_FORWARD_WEBHOOK_AUTH_HEADER=Authorization
WECOM_FORWARD_WEBHOOK_AUTH_VALUE=Bearer REPLACE_WITH_ROUTINE_KEY
```

也可复制 `packages/plugin-wecom/wecom.config.example.json` 为 `wecom.config.json`（字段 `botType`、`botId`、`secret` 及可选 `forwardWebhookUrl`、`forwardWebhookAuthHeader`、`forwardWebhookAuthValue`）。非空环境变量优先于文件。

可选参数：`WECOM_WS_URL`（私有化 WebSocket 地址，默认公有云 `wss://openws.work.weixin.qq.com`）、`WECOM_HEARTBEAT_MS`（默认 30000，最小 1000）。

## 4. 启动与验证

需要 Node.js 22.18+：

```bash
pnpm install
pnpm wecom --check
pnpm wecom
```

`--check` 仅校验本地配置，不连接企微或发送消息。连上后终端打印 `WeCom smart bot long connection subscribed`。

1. 给机器人发送单聊文本（如 `你好`）；未转发时打印 `Received <msgid> (dm)`，转发时打印 `Forwarded <msgid> (dm)` 并 POST JSON：

```json
{
  "source": "wecom",
  "text": "你好",
  "sender": { "id": "发送者 userid" },
  "chat": { "type": "dm" },
  "msg": { "id": "企微 msgid" }
}
```

2. 群聊需 **@ 机器人** 才会推送，`chat.type` 为 `group` 并包含 `chat.id`。
3. 不要假定 `wecom-cli identity whoami` 返回的标识与长连接 `from.userid` 相同。回复使用当前消息绑定的 `reply()`；主动发送使用同一长连接接口返回且经确认的 userid / chatid。
4. 插件发送与回复会等待服务器回执；被拒绝时抛出 `WecomApiError`（保留数字错误码如 `846607` 限流码，不打印响应体）。

## 群 Webhook 机器人

```dotenv
WECOM_BOT_TYPE=webhook
WECOM_GROUP_WEBHOOK_URL=https://example.invalid/wecom/send?key=REPLACE_WITH_GROUP_KEY
```

也可复制 `packages/plugin-wecom/wecom.webhook.config.example.json` 为 `wecom.config.json`。

```bash
pnpm wecom --check
pnpm wecom --message '部署完成'
pnpm wecom --message '**部署完成**' --format markdown
```

同时保留两类凭据时可传入 `--type webhook` 临时指定。群通知 URL 使用独立的 `WECOM_GROUP_WEBHOOK_URL`。

## 默认忽略的入站消息

| 类型 | 处理 |
| --- | --- |
| 文本 `text` | 处理 / 转发 |
| 图片 `image`、图文 `mixed`、文件 `file`、视频 `video`、语音 `voice` | 忽略 |
| 带 `compat_info` 的回调 | 忽略 |
| 空白文本或缺少 userid / msgid / chattype 的帧 | 忽略 |
| 进入会话、模板卡片点击、用户反馈、顶号断开事件 | 忽略，不 POST |

引用消息只转发可见 `text.content`。同一 `msgid` 只 POST 一次；Webhook 非 2xx 时本地有限重试，仅记录状态码。

## 测试

无需真实凭证：

```bash
pnpm exec vitest run packages/plugin-wecom
pnpm --filter @el-bot/plugin-wecom typecheck
```
