---
title: 自托管伴随客户端与接口
description: packages/mobile 与 packages/yun-apple 的设备配对、/el-bot/mobile/v1 接口、QQ 群聊接管与内嵌 DSH Web 直连协议。
---

# 自托管伴随客户端与接口

::: info 仓库边界
本仓库保留面向自托管 DSH 的 `packages/mobile`、`packages/yun-apple` 与 macOS 控制台 `apps/macos`（`ElBot.app`）。官方 iOS 原生客户端（`fun.yunle.bot`）与云端账号计费体系由独立仓库 `YunLeFun/bot` 维护。
:::

自托管移动/伴随网关默认 HTTPS 入口为 `https://dsh.yunle.fun`（与小云 Bot 主站解耦），适配 DSH `0.2.1-rc.5` / `0.2.2-rc.1` 与官方 QQ 插件 `0.5.5`。

## 入口与架构分工

| 入口 | 用途 | 连接方式 |
| --- | --- | --- |
| 原生会话页（`apps/macos` / 兼容客户端） | 会话列表、文本聊天、QQ 群聊、人物卡与状态 | `/el-bot/mobile/v1/` + 独立设备配对 + 前台轮询 |
| 内嵌 DSH Web | 完整 DSH 工作区、流式交互、工具审批与管理 | 一次性网页票据 + `127.0.0.1` `DSHLoopbackProxy` |
| SSH 浏览器入口 | 备用访问与排障 | SSH 隧道 + DSH 原生 Web 认证 |

三者共享同一云端实例与会话 ID；进入完整网页需独立网页票据，不会将设备 Bearer 或云端 Cookie 暴露给页面脚本。

## 配对与撤销

管理员通过私有 SSH 通道或容器内 CLI 生成 5 分钟有效、一次性使用的配对码：

```sh
sudo -n docker exec --user node el-bot-dsh node /opt/dsh-runtime/node_modules/@el-bot/mobile/dist/cli.mjs --profile cloud --pair
sudo -n docker exec --user node el-bot-dsh node /opt/dsh-runtime/node_modules/@el-bot/mobile/dist/cli.mjs --devices
sudo -n docker exec --user node el-bot-dsh node /opt/dsh-runtime/node_modules/@el-bot/mobile/dist/cli.mjs --revoke <device-id>
```

- 每台设备取得独立 256 bit 随机 Bearer（有效期 30 天），服务端仅存 SHA-256 摘要并逐请求核对到期与撤销；客户端存于 Keychain（`WhenUnlockedThisDeviceOnly`）。
- 管理员 Unix socket 位于 `<profile>/el-bot-mobile/admin.sock`，不对外网公开。
- 兑换限流为全局每分钟 20 次、最多 20 台有效设备；所有响应禁止缓存。

## 限定 REST API（`/el-bot/mobile/v1`）

除配对、Web 票据兑换与可选账号发现/入会外，其余接口均要求 `Authorization: Bearer <device-token>` 与 Origin 校验。普通 JSON 上限 20 KiB（人物卡接口 256 KiB，原文仍限 32 KiB），新消息上限 4,000 个 UTF-16 单元。

| 接口 | 用途 |
| --- | --- |
| `POST /pair` | 一次性配对码（或可选入会票据）兑换设备凭据 |
| `GET /device`、`DELETE /device` | 查看或撤销当前设备 |
| `GET /sessions`、`POST /sessions` | 会话列表（含可选 `source` / `blank` / `archived` / `readOnly`）、创建会话 |
| `GET /sessions/:id?before=seq` | 文本历史投影（仅 `source.kind === 'user'` 与助手文本，含 `requestId`） |
| `POST /sessions/:id/messages` | 提交新消息与稳定 `requestId`，沿用宿主去重 |
| `GET /sessions/:id/models`、`PUT /sessions/:id/model` | 读取模型目录、切换会话下一次请求的 provider/model |
| `GET /sessions/:id/info` | 会话信息与压缩策略（读取原生 `contextPressure` 与预设策略） |
| `PUT /sessions/:id/archive` | 归档或恢复（运行中或含后台活动的会话拒绝） |
| `POST /sessions/:id/deletion`、`DELETE /sessions/:id` | 获取 60 秒一次性确认凭据并执行永久删除 |
| `GET /groups`、`POST /groups/:id/conversation` | 读取独立群目录（`<profile>/el-bot-qq/groups.json`）与打开群会话 |
| `GET /status` | QQ 连接状态、容器运行环境与可选宿主机指标（`host`） |
| `POST /system/restart` | 优雅退出并由容器拉起；`{"force":true}` 允许中断运行中任务 |
| `GET /personas`、`POST /personas` | 人物卡列表、预览、导入、启用、恢复默认与检查更新 |
| `POST /web/ticket`、`POST /web/launch` | 申请 60 秒一次性网页票据并兑换独立网页会话 Cookie |
| `GET/PUT/DELETE /notifications` | 可选：当前设备的 APNs 注册与回执状态（不返回令牌） |
| `GET/PUT/DELETE /account`、`POST /account/*` | 可选：云乐坊 SSO 账号关联与发现（默认关闭，返回 503） |

### 会话生命周期与安全边界

- 新建会话采用惰性创建，首次发送才调用 `POST /sessions`。
- 发送前将待确认文本与 `requestId` 写入本机私有 outbox（`0700` / `0600`），超时后不自动换 ID 重发。
- 永久删除要求绑定设备、会话与活动时间的 60 秒一次性确认凭据，拒绝根目录外路径与符号链接，先建立归档屏障再移除 JSONL 目录与缓存；消息去重与安全配额保留不变。

## QQ 群聊视角与原生接管 {#qq-群聊视角与原生接管}

群聊视角独立记录真实入站消息（左侧）与机器人实际发送记录（右侧）；历史仅从接入后收集，单条上限 4,000 字符、每会话保留最近 1,000 条（上限 2 MiB）。

- 传输记录位于 `<profile>/el-bot-qq/qq-transcript/`，移动预览授权位于 `<profile>/el-bot-mobile/qq-previews.json`。
- 接口：`GET /sessions/:id/qq`（支持 `before` 游标）、`POST /sessions/:id/qq`（`begin` / `end` / `preview` / `send`）、`GET /sessions/:id/qq/members/:senderId`。
- 接管发言沿用 DSH Web 的租约、限流与去重（默认 10 分钟），超时或重启不自动重发；手动发送在 App 内标记「主人接管」。
- 成员长期印象以 `member_openid`（`senderId`）为唯一键保存在 `<profile>/el-bot-qq/member-impressions.json`（`0600`），并自动生成可读镜像 `member-impressions.md`；仅已认证主人私聊工具 `qq_group_member_impression` 可读写。

## 内嵌 DSH Web 直连 {#内嵌-dsh-web-直连}

`apps/macos`（`ElBot.app`）按需加载 WKWebView，离开 Web 页签或关窗时自动释放 WebView 与本机代理内存。

```text
客户端
  → 已配对设备 Bearer 请求 POST /web/ticket（60 秒一次性票据）
  → 原生网络层 POST /web/launch 兑换 __Host-yun-dsh-web Cookie
  → 启动仅监听 127.0.0.1 的 DSHLoopbackProxy
  → WKWebView 加载本机入口（不注入脚本桥，不暴露 Bearer 或云端 Cookie）
  → 代理经 TLS / WebSocket 连接 dsh.yunle.fun
```

- `__Host-yun-dsh-web` 为 `Secure` / `HttpOnly` / `SameSite=Strict` / `Path=/`，最长 7 天且不超过设备有效期；设备撤销后 1 秒内关闭已有长连接。
- 顶层导航限制在当前本机代理 origin，外链交由系统浏览器；DeepSeek 官方 OAuth 仅放行精确回调 `/oauth/callback`（state 与 PKCE 由上游 DSH 处理）。
- 服务端默认关闭 Web 网关，启用需在 `el-bot-mobile` 配置 `web: { enabled: true, port: 3082 }` 并配合 `packages/mobile/deploy/compose.override.yaml` 的 `DSH_WEB_GATEWAY=http://dsh:3082`（未认证 `/` 与 `/api/remote.mux` 返回 `404`）。

## 可选宿主机指标与提醒通知

- **宿主机指标**：在 Linux 宿主运行 `packages/mobile/deploy/install-host-metrics.sh`，将快照原子写入 `/var/lib/el-bot-host-metrics/host.json`；附加 `host-metrics.override.yaml` 只读挂载并设置 `YUN_HOST_METRICS_FILE`（不挂载宿主 `/proc` 或 Docker socket）。
- **APNs 提醒通知**：使用 `packages/mobile/deploy/notifications.override.yaml` 挂载独立 Production / Sandbox P-256 `.p8` 密钥（只读，UID 1000 可读）。仅观察宿主 `source.kind: schedule` 事件并按设备持久去重，超时记为 `unknown` 不自动重发。
