# 产品发版自动通知 QQ 群

通过官方小云（`el-bot-dsh`）将云乐坊产品（直接对齐官网 `www.yunle.fun/apps/<slug>`，如 `todo`、`saier`、`cook`、`pad`、`yunjian`）的用户端版本发布自动合并并发送到指定 QQ 群，同时保持 DSH Web 仅监听 `127.0.0.1:3080`、不开放入站管理端口。

## 架构概览

```mermaid
flowchart LR
  CI["GitHub Actions (notify-release)"] -->|"HMAC-SHA256 + Timestamp"| Traefik["Traefik (POST api.yunle.fun/webhooks/el-bot/release)"]
  Traefik --> Relay["el-bot-release-relay 容器"]
  Relay -->|"私有 Unix Socket + X-Release-Bridge-Token"| DSH["el-bot-dsh (@el-bot/dsh/qq)"]
  DSH -->|"短窗合并 / 配额 / 去重"| Groups["指定 QQ 群"]
  DSH -.->|"投递异常汇总"| Owner["主人私聊"]
```

- **发版端（`YunLeFun/ylf/.github/actions/notify-release`）**：零依赖 Composite Action，默认 fail-soft（通知失败不阻断发版），按确定性 `eventId` 和 HMAC-SHA256 签名推送。
- **隔离网关（`apps/dsh-cloud/release-relay`）**：独立容器，仅挂载单一 `release-bridge/` 目录（绝不挂载 DSH `home/` 或凭据），校验时间戳（±300s 防重放）、签名、Body 大小（≤32 KiB）与 JSON 结构后经私有 Unix Socket 转发。
- **投递协调（`packages/dsh/src/qq/release-notify.ts`）**：负责平台/预发布过滤、`eventId` 幂等去重、同产品短窗合并（默认 10 分钟）、外链与控制标记清洗、1200 字符截断、跟随 QQ 平台与 `QQPolicy` 既有限流（可选显式配置 `monthlyLimitPerGroup`）、离线/接管延迟重试与失败私聊告警。

## 默认策略与安全边界

- **默认通知平台**：`android`、`ios`（仅外部 TestFlight）、`macos`、`windows`、`web`。默认过滤 `cli`、`npm`、`server` 与预发布版本（`-alpha` / `-beta` / `-rc` / `-dev` / `-canary` / `-preview`）。
- **消息格式与三级降级**：默认优先发送 QQ 自定义 Markdown（`msg_type: 2`，含 `https://` 官网链接）；仅在平台明确返回格式或外链拒绝时自动降级（其余错误如 `40034105`、`40054005`、超时或无回执 ID 均不会重试）：
  1. **Markdown（含 HTTPS 链接）**：使用事件 `downloadUrl`、产品 `downloadUrl`，或从 `downloadHint` 识别的 `https://` 地址。
  2. **Markdown（无外链）**：当平台明确拒绝外链（如 `40054010`）时，去掉链接协议与超链接后重发 Markdown。
  3. **纯文本（`msg_type: 0`）**：当平台明确拒绝原生 Markdown（如 `40034012`、`40034127`、`50056`）或无外链 Markdown 仍被拒时，自动回退纯文本。
- **消息安全**：移除更新说明中的 HTML 注释、`<qqbot-*>` 控制标记、外部 URL 与未授权 Markdown 语法，将 `@` 转为 `＠` 防止群提及；常规群聊天回复与手动接管仍保持 `msg_type: 0` 纯文本边界。
- **防重与崩溃恢复**：严格采用 reserve-before-send 落盘机制；进程重启后遗留的 `pending` 投递会自动转为 `unknown`，绝不盲目重发刷群。
- **群绑定与主动发送权限**：目标群必须已入群且开启「允许主动发送」（否则 QQ 平台返回 `40034105`，并私聊通知主人）。
- **主人指令**：
  - **群内发起（仅主人有效，需私聊确认）**：在目标群发送 `@小云 绑定发版通知 todo` 或 `@小云 解绑发版通知 saier`（可选自定义显示名，如 `@小云 绑定发版通知 saier 云绘`）。未指定显示名时，小云会自动尝试从 `https://api.yunle.fun/v1/apps/public/<slug>` 拉取官方名称与 `https://www.yunle.fun/apps/<slug>` 链接（3 秒超时，失败则回退到内置离线默认表）。小云会向主人私聊发送确认卡，点击「同意绑定 / 同意解绑」后立即原子写回 `release-notify.json` 并热生效（无需重启或 SSH）；群消息本身绝不直接修改配置。
  - **主人私聊直接管理**：
    - `/releases` 或 `/releases status`：查看启用状态、产品、待发送批次、本月各群用量与最近投递结果（含实际投递格式与回退错误码）。
    - `/releases groups`：列出机器人已记录的 QQ 群名称、`group_openid` 及主动发送状态。
    - `/releases pending` / `/releases confirm <确认码>` / `/releases cancel <确认码>`：无按钮权限时通过文字确认待处理绑定。
    - `/releases bind <product> <group_openid> [显示名]` / `/releases unbind <product> <group_openid>`：直接绑定或解绑并热生效。
    - `/releases flush [product]`：立即触发待发送批次投递。
    - `/releases preview <product>`：在私聊以 Markdown（自动回退纯文本）预览待发送批次或示例模板（不发群）。
    - `/releases test <product> [group_openid]`：向指定群（或仅绑定单个群时的唯一群）发送一条带 `v0.0.0-test` 标记的测试发版通知，并返回实际生效格式与降级错误码。

## 云端配置 `release-notify.json`

在云端私有 `<profile>/el-bot-qq/release-notify.json`（权限必须为 `0600`，父目录 `0700`）写入：

```json
{
  "version": 1,
  "appId": "102275406",
  "owner": "主人私聊 OpenID",
  "bridgeToken": "至少 32 字符的随机令牌（与 Relay 一致）",
  "batchWindowSec": 600,
  "maxDeferSec": 1800,
  "notifyOwnerOnFailure": true,
  "products": {
    "todo": {
      "displayName": "云待办",
      "groups": ["目标群 group_openid"],
      "aliases": ["ylf-todo"],
      "downloadHint": "官网 www.yunle.fun/apps/todo",
      "downloadUrl": "https://www.yunle.fun/apps/todo"
    }
  }
}
```

可选全局字段：`monthlyLimitPerGroup`（`1–10000`；默认不设额外月度硬上限，直接复用 QQ 官方限制与 `QQPolicy` 既有限流）、`messageFormat`（`'markdown' | 'text'`，默认 `'markdown'`）。可选产品级覆盖字段：`aliases`（产品标识别名列表，用于平滑迁移旧标识，如 `["ylf-todo"]`，不得与主标识或其他产品别名冲突）、`messageFormat`（覆盖全局消息格式）、`downloadUrl`（`https://` 官网下载链接，用于 Markdown 按钮/链接兜底）、`platforms`（覆盖默认平台白名单）、`allowPrerelease`（布尔值）、`batchWindowSec`（覆盖全局合并窗口，设 `0` 表示立即发送）。

文件不存在时发版通知自动保持关闭；文件存在但权限不严或配置非法时，会记录警告并保持关闭（不影响机器人正常收发）。

状态持久化在同目录 `release-notify-state.json`（权限 `0600`），仅保留最近 256 条 `eventId` 去重记录、按群月度计数和最近 64 条已完成批次。

## 新产品接入示例

在目标仓库的发布 workflow 末尾追加（建议先用 `release-notes` Action 生成更新日志）：

```yaml
- name: Notify QQ release group
  if: success()
  continue-on-error: true
  uses: YunLeFun/ylf/.github/actions/notify-release@notify-release-v0.1.0
  env:
    RELEASE_NOTIFY_URL: ${{ secrets.RELEASE_NOTIFY_URL }}
    RELEASE_NOTIFY_SECRET: ${{ secrets.RELEASE_NOTIFY_SECRET }}
  with:
    product: pad
    product-name: 云板
    platform: macos
    tag: ${{ inputs.tag }}
    notes-file: ${{ runner.temp }}/release-notes.md
    download-url: https://www.yunle.fun/apps/pad
```

## 上线与运维顺序

1. 推送 `YunLeFun/ylf` 并打标签 `notify-release-v0.1.0`。
2. 构建并发布新版 `@el-bot/dsh` 至云端 `el-bot-dsh`（`pnpm dsh:deploy`）。
3. 私聊小云发送 `/releases groups`，获取目标群的 `group_openid` 并确认主动发送权限。
4. 在云端写入 `0600` 权限的 `release-notify.json` 并重启 `el-bot-dsh`（空闲时），确认 `runtime.json` 中 `releaseNotifyEnabled: true`。
5. 构建 `apps/dsh-cloud/release-relay` 镜像，在服务器 `/etc/yunlefun/el-bot-release-relay.env` 配置 `RELEASE_WEBHOOK_SECRET` 与 `RELEASE_BRIDGE_TOKEN`，用 `YunLeFun/infra/config/el-bot-release-relay.compose.yaml` 启动容器。
6. 在 GitHub 组织/仓库配置 Secrets：`RELEASE_NOTIFY_URL=https://api.yunle.fun/webhooks/el-bot/release` 与 `RELEASE_NOTIFY_SECRET`。
7. 推送 `YunLeFun/todo` 等产品仓库的 workflow 改动。

## 回滚与排障

- **临时停用**：停止 `el-bot-release-relay` 容器即可切断公网入口；或移走 `release-notify.json` 并重启 `el-bot-dsh`。
- **HTTP 401**：检查 `RELEASE_WEBHOOK_SECRET` 是否与 Relay 一致、Runner 时钟偏差是否超过 300s，或 `RELEASE_BRIDGE_TOKEN` 是否与 `release-notify.json` 一致。
- **HTTP 503 `upstream_unavailable`**：检查 `el-bot-dsh` 是否启动且 `release-bridge/notify.sock` 存在、权限为 `0600` 且属主为 UID `1000`。
- **群未收到但主人收到告警**：查看错误码——`40034105` 表示目标群未开启「允许主动发送」；`40054005` 表示消息被平台去重；`monthly_budget` 表示本月群配额已满；`offline_expired` / `takeover_expired` 表示在延迟窗口内未恢复在线或未结束接管。
- **回退为无外链 Markdown 或纯文本**：查看 `/releases status` 或 `/releases test` 返回的错误码——`40054010` 表示平台不允许发送 URL（会自动重试无外链 Markdown）；`40034012` / `40034127` / `50056` 表示无原生 Markdown 或模板权限（会自动回退纯文本）。
