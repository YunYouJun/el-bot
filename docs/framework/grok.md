---
title: Grok Bot 自动问答
description: 通过 Grok Bot 官方例程 Webhook 与企微官方 SDK 实现单聊自动问答和一次性鉴权结果回调。
---

# Grok Bot 自动问答

该链路基于 Grok Bot 官方例程 Webhook 与 `@el-bot/plugin-wecom` 官方 SDK，不依赖非官方 SDK 或账号会话 Token。

```text
企微单聊 → @el-bot/plugin-wecom → Grok Bot 官方 Webhook
                                          ↓
企微 SDK 绑定回复 ← 一次性鉴权的结果回调 ← Grok Bot 最终答案
```

Webhook 返回 `200` 仅表示任务已接受；收到匹配 `requestId` 与一次性凭据的结果回调后，才调用企微 SDK 回复。协议参考 [Grok Bot 官方例程文档](https://docs.x.ai/grok-bot/skills-routines-and-automations)。

## 本机配置

先按[企微机器人](/framework/wecom)配置 `WECOM_BOT_ID` 和 `WECOM_BOT_SECRET`，并在根目录 `.env` 追加：

```dotenv
GROK_BOT_WEBHOOK_URL=https://example.invalid/official-routine-webhook
GROK_BOT_WEBHOOK_AUTH_VALUE="Bearer REPLACE_WITH_ROUTINE_KEY"
GROK_BOT_CALLBACK_URL=https://example.invalid/grok/reply
GROK_BOT_CALLBACK_PORT=8789
```

也兼容 `WECOM_FORWARD_WEBHOOK_*`，问答入口会接管转发以避免重复触发。

复制 `apps/wecom-grok/binding.example.json` 为 `.el-bot/wecom-grok/config.json`（建议权限 `0600`），填入企微 BotID 与经验证的长连接 `from.userid`。仅接受该身份单聊，同时处理一个问题；同一消息去重，默认最长等待 4 分钟，超时或失败不自动重放。

## 官方例程指令

在专用「企微问答」Bot 中创建仅由 Webhook 触发的「企微入站」例程，指令须包含：

1. 读取入站 JSON 的 `requestId`、`text`、`reply.url` 与 `reply.authorization`。
2. 仅回答 `text` 的问题，不执行外部写操作或向其他应用发消息。
3. 生成答案后向 `reply.url` POST `{"requestId":"原请求标识","answer":"最终答案"}`，携带 `Content-Type: application/json` 与 `Authorization: <reply.authorization>`。
4. `reply.url` 必须与配置的回调地址完全一致；凭据不得写入聊天或日志。仅收到 HTTP `204` 算回传成功。

回传凭据每请求随机生成、仅可使用一次，完成或超时后失效。

## 启动与验证

本地回调默认监听 `127.0.0.1:8789`。

```bash
pnpm --filter @el-bot/plugin-grok build
pnpm wecom:grok --check
pnpm wecom:grok
```

日志依次出现 `received`、`grok-accepted`、`answered`、`replied` 才代表完整链路成功。日志不输出正文、Webhook 密钥或回传凭据。同一 BotID 同时只能有一条企微长连接，勿并行启动 `pnpm wecom`。

## 可选：Traefik HTTPS 部署

`apps/wecom-grok/compose.yaml` 提供 Docker + Traefik 反代示例（默认路径 `/el-bot/grok/reply`，可根据域名调整并同步 `GROK_BOT_CALLBACK_URL` 与例程校验地址）。

```bash
pnpm --filter @el-bot/wecom-grok build
```

部署仅需上传 `dist/`、`Dockerfile`、`.dockerignore` 与 `compose.yaml`（基础镜像固定 `node:26.13.0-bookworm-slim`），凭据放在宿主私有目录（`service.env` `0600`、`binding.json` `0400`），容器设置 `GROK_BOT_CALLBACK_HOST=0.0.0.0` 并以非 root 运行，不映射宿主机端口。

```bash
# On the deployment server:
sudo docker compose -p el-bot -f /opt/el-bot/wecom-grok/compose.yaml run --rm --no-deps wecom-grok node dist/index.mjs --check
sudo docker compose -p el-bot -f /opt/el-bot/wecom-grok/compose.yaml up -d --build
sudo docker compose -p el-bot -f /opt/el-bot/wecom-grok/compose.yaml ps
sudo docker compose -p el-bot -f /opt/el-bot/wecom-grok/compose.yaml logs --tail 30
```

无凭据 POST 返回 `401`，GET 返回 `405`。

## 可选：Grok 云电脑同机回环模式（实验）

桥接程序与 Grok 例程位于同一云电脑时，可基于 `apps/wecom-grok/loopback.env.example` 配置 `GROK_BOT_CALLBACK_MODE=loopback`，允许监听并回传 `http://127.0.0.1:8789/grok/reply`（无需公网入站端口）。仍严格校验 `requestId` 与一次性鉴权值。

注意官方云电脑由同账号所有 Bot 共享文件与凭据，且重建会清理自行安装的内容，不适合作为无人值守生产托管；详见[官方云电脑说明](https://docs.x.ai/grok-bot/computer-and-apps)与[官方私网接入](https://docs.x.ai/grok-bot/private-networks)。

## 模块分工

- `@el-bot/plugin-grok`：请求与回调关联、超时、单聊绑定、去重与并发控制，导出 `grokPlugin()`。
- `apps/wecom-grok`：本机配置加载、HTTP 回调监听与企微适配器生命周期。

两个模块仅用于工作区，不随 `el-bot` npm 发布。
