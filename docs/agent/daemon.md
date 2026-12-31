---
title: 本地守护进程与 macOS 控制台
description: 使用 el-bot daemon 在本机闭环处理企微消息、SQLite 审批与 Paseo 调度，并通过 SwiftUI 6 原生 ElBot.app 统一管理。
---

# 本地守护进程与 macOS 控制台

`el-bot daemon` 提供一条**完全在本机闭环**的任务接入流水线：

```text
企业微信智能机器人（wss://openws.work.weixin.qq.com 本地直连） / QQ 适配器 / 本地手动投递
  -> 本地入站归一化 + 附件 AES 解密落盘（0600）
  -> 本地 SQLite 状态机与去重（~/.el-bot/daemon/daemon.db）
  -> 本地分诊与项目路由（todo_only / require_approval / auto_dispatch）
  -> 本机 Paseo CLI（worktree 隔离 + Coding Agent 集中调度与观测）
  -> 进展 / 待确认 / 最终摘要回传原会话
```

## 数据合规与架构边界

- **纯本机闭环**：企业微信消息、引用内容与解密后的附件仅保存在 `~/.el-bot/daemon/`（目录 `0700`、文件 `0600`），不经过 `YunLeFun/bot`、云待办或任何外部 Webhook。
- **仅监听 `127.0.0.1`**：控制与 SSE API 强制绑定 `127.0.0.1`，所有 `/api/*` 请求必须携带 `~/.el-bot/daemon/auth.token`（`Authorization: Bearer <token>` 或 `X-El-Bot-Token: <token>`），并拒绝跨站 `Origin`。
- **日志与子进程脱敏**：日志自动脱敏企微 `secret`、`aeskey`、`Bearer`、`Cookie` 与鉴权 Token；调用本机 `paseo` CLI 时剔除 `WECOM_*`、`QQ_BOT_*` 与守护进程 Token 环境变量。
- **Paseo 负责 Agent 生命周期**：`el-bot daemon` 通过本机 `paseo` CLI 创建隔离 worktree、派发任务、监听状态并支持一键 `paseo agent open` 跳转查看。

## 与 `el-bot runner` 的关系

`ElBot.app` 同时管理本机两个相互独立、无依赖关系的无头后台进程：

| 组件 | 状态目录 | 渠道与任务流 | 适用场景 |
| --- | --- | --- | --- |
| `el-bot runner` | `~/.el-bot/runner/` | 监听云待办 SSE 与 QQ 派单，在本地 Git worktree 调用 `agy` / `codex`（见[QQ 派单到云待办](/dsh/dispatch)） | 云待办 / QQ 自动领单 |
| `el-bot daemon` | `~/.el-bot/daemon/` | 纯本机闭环：企业微信智能机器人或本地建单 → SQLite 审批/路由 → 本机 Paseo CLI 调度，提供 `127.0.0.1` HTTP + SSE 接口 | 企业微信 / Paseo 流水线 / 本地审批与路由 |

二者按需独立启停。仅使用云待办 / QQ 自动领单时无需启动 Daemon。

## 快速开始

### 1. 初始化配置与本地凭据

```bash
el-bot daemon init --discover-paseo
```

将企微智能机器人长连接凭据写入私有 `~/.el-bot/daemon/.env`（权限 `0600`；`start`、`ensure`、`dashboard` 与 `launchd` 均会自动读取）：

```dotenv
WECOM_BOT_ID="your-bot-id"
WECOM_BOT_SECRET="your-bot-secret"
```

也可通过 shell 环境变量覆盖，或在 `~/.el-bot/daemon/config.json` 配置 `wecom`（含可选的 `allowedSenderIds` / `allowedChatIds` 白名单）：

```json
{
  "version": 1,
  "server": { "host": "127.0.0.1", "port": 8790 },
  "ui": { "enabled": false },
  "paseo": {
    "executable": "paseo",
    "defaultProvider": "codex",
    "pollIntervalMs": 3000,
    "maxConcurrent": 2,
    "timeoutMs": 1200000
  },
  "wecom": {
    "enabled": true,
    "allowedSenderIds": ["zhangsan"]
  },
  "routing": {
    "defaultPolicy": "require_approval",
    "defaultProject": "my-app",
    "projects": [
      {
        "name": "my-app",
        "path": "/Users/you/repos/my-app",
        "paseoProjectId": "prj_xxx",
        "provider": "codex"
      }
    ],
    "rules": [
      {
        "id": "docs-auto",
        "name": "文档小改动自动派发",
        "enabled": true,
        "priority": 10,
        "project": "my-app",
        "policy": "auto_dispatch",
        "keywords": ["错别字", "文档"]
      },
      {
        "id": "idea-todo",
        "name": "想法仅归档待办",
        "enabled": true,
        "priority": 20,
        "project": "my-app",
        "policy": "todo_only",
        "prefixes": ["#todo"]
      }
    ]
  }
}
```

### 2. 只读预检

```bash
el-bot daemon check
```

仅校验配置、Token 文件权限、`paseo status --json` 与企微凭据是否就绪，不连接外网或启动模型任务。

### 3. 启动守护进程与 Dashboard

```bash
# 一键打开本地控制台（自动拉起后台并带入 Token）
el-bot daemon dashboard
el-bot daemon dashboard --restart

# AI / 脚本幂等确保后台运行（不输出 Token 明文）
el-bot daemon ensure --ui --discover-paseo --json

# 纯无头模式（默认关闭 Web UI）
el-bot daemon start
el-bot daemon start --background
```

手动开启控制台后可打开 `http://127.0.0.1:8790/#token=<auth.token 内容>`。页面 HTML 不包含 Token，前端将其存入 `sessionStorage` 并清除地址栏 hash，通过 `Authorization` Header 访问 HTTP 与 SSE。

### 4. macOS `launchd` 常驻

```bash
el-bot daemon launchd > ~/Library/LaunchAgents/fun.elbot.daemon.plist
launchctl load ~/Library/LaunchAgents/fun.elbot.daemon.plist
```

## 执行策略与企微指令

| 策略 | 行为 |
| --- | --- |
| `todo_only` | 仅写入 SQLite 与 `~/.el-bot/daemon/todos/*.md`，不启动 Paseo Agent |
| `require_approval`（默认） | 在企微发送审批交互卡片（失败降级 Markdown 指令），批准后再派发 |
| `auto_dispatch` | 命中规则后直接入队；检测到高风险关键词或未匹配项目时自动降级为 `require_approval` |

企微会话交互指令：

1. 模板卡片按钮：`批准派发` / `仅存待办` / `取消`；
2. 文本审批：`批准 <短ID>` / `归档 <短ID>` / `取消 <短ID>`；
3. 查询与追问：`任务列表`（`/tasks`）、`状态 <短ID>`（`/status <短ID>`）、`追问 <短ID> <内容>`（`/send <短ID> <内容>`）。

## 走查问题自动化（企微 / TAPD / 企微智能表格 → 内网远端 Paseo → MR / 回写）

除本机 Paseo 外，`el-bot daemon` 支持将**企微长连接、TAPD 缺陷单与企微智能表格**统一收敛到同一条内网闭环流水线：

- **远端 Paseo 主机**：在 `paseo.host`（或环境变量 `PASEO_HOST`）设置默认远端开发机地址，也可在 `routing.projects[].paseoHost` 为单个项目覆盖；所有 `paseo` 命令自动携带 `--host` 并剔除 `WECOM_*`、`WECOM_CLI_*`、`TAPD_*`、`QQ_BOT_*` 与守护进程 Token 环境变量。
- **MR/PR 交付模式**：项目配置 `delivery.mode: "create_pr_mr"` 后，Prompt 会指示 Agent 在隔离分支完成改动并执行 `verifyCommand`，推送后创建指向 `targetBranch` 的 Draft MR/PR（可使用自定义 `prCommand` 创建工蜂 MR），并输出 `MR_URL: <链接>` 供守护进程自动解析。
- **TAPD 轮询与回写**：配置 `tapd`（凭据放 `~/.el-bot/daemon/.env` 的 `TAPD_API_TOKEN` 或 `TAPD_API_USER` / `TAPD_API_PASSWORD`；也可配置 `tokenCommand` 动态获取并缓存/过期自动刷新 Bearer Token；私有部署可设 `apiBaseUrl` / `webBaseUrl` 与 `bugUrlTemplate`）。支持按 `workspaceId`、`owners`、`statuses`、`labels`、`createdAfter` 定时拉取并基于 SQLite 去重（可跳过 Craft Hub 已交接的同源工作项）；完成后自动回写评论（含分支、`MR_URL`、变更文件与摘要），若显式配置 `resolvedStatus` 则同步更新缺陷状态。
- **企微智能表格轮询与回写**：支持顶层 `smartsheet.targets`（多项目总表）**与项目级 `routing.projects[].smartsheets` 分别绑定**（单项目可绑多张表，填入 `docUrl` 自动提取 `docId`，保存路由后**热生效无需重启**，单表报错不影响其他项目）。支持三种一键快捷绑定方式（自动调用本机 `wecom-cli` 识别子表、列名、状态选项与 `whereSql`）：
  1. **`ElBot.app`**：路由页展开项目的「智能表格绑定」，粘贴链接点击「识别并绑定」（多子表弹出选择框）；
  2. **命令行**：`el-bot daemon bind-smartsheet <项目名> <链接> [--sheet <子表名>] [--dry-run]`；
  3. **企微会话**：向机器人发送 `绑定表格 <项目名> <链接> [子表名]`（或 `/bind-sheet`）。
  通过本机已授权的 `wecom-cli` 定时执行只读 SQL 查询（`launchd` `PATH` 已自动包含 `~/.npm-global/bin`）；完成后单次 `records update` 回写状态、MR 链接与结果摘要。若遇 `851003` / `no authority`（可见范围超限），会停止重试并在时间线提示改用 Webhook 兜底。
- **跨通道企微通知**：配置 `notifications.wecomChatId` 后，来自 TAPD / 智能表格的待审批、待确认、完成（含 MR 链接）与失败通知会同步推送至指定企微会话；直接回复 `批准 <短ID>` / `归档 <短ID>` / `取消 <短ID>` 即可跨通道审批。

配置片段示例（凭据务必放在 `~/.el-bot/daemon/.env`，勿写入 `config.json` 或提交 Git）：

```json
{
  "paseo": {
    "executable": "paseo",
    "host": "dev-host.internal:6767",
    "defaultProvider": "codex"
  },
  "notifications": {
    "wecomChatId": "your-wecom-chat-or-user-id"
  },
  "tapd": {
    "enabled": true,
    "pollIntervalMs": 60000,
    "writeback": true,
    "commentAuthor": "el-bot",
    "workspaces": [
      {
        "workspaceId": "12345678",
        "project": "my-app",
        "owners": ["zhangsan"],
        "statuses": ["new", "in_progress"]
      }
    ]
  },
  "smartsheet": {
    "enabled": true,
    "executable": "wecom-cli",
    "pollIntervalMs": 60000,
    "targets": [
      {
        "id": "qa-walkthrough",
        "docId": "s3_your_doc_id",
        "docUrl": "https://doc.weixin.qq.com/smartsheet/s3_your_doc_id",
        "sheetTitle": "走查问题",
        "defaultProject": "my-app",
        "whereSql": "`状态` = \"待处理\"",
        "writeback": true,
        "fields": {
          "title": "问题描述",
          "description": "补充说明",
          "project": "项目",
          "owner": "提单人",
          "status": "状态",
          "mrUrl": "MR链接",
          "result": "处理结果"
        },
        "statusValues": {
          "dispatched": "处理中",
          "running": "处理中",
          "completed": "待验收",
          "failed": "处理失败"
        }
      }
    ]
  },
  "routing": {
    "defaultPolicy": "require_approval",
    "defaultProject": "my-app",
    "projects": [
      {
        "name": "my-app",
        "path": "/data/repos/my-app",
        "paseoHost": "dev-host.internal:6767",
        "provider": "codex",
        "delivery": {
          "mode": "create_pr_mr",
          "verifyCommand": "pnpm lint && pnpm test",
          "targetBranch": "main"
        }
      }
    ],
    "rules": []
  }
}
```

### SSH 直连执行器（远端零常驻内存）

若远端开发机已具备免密 SSH 与 Coding Agent CLI（`codex`、`codebuddy`、`agy`、`opencode`、`claude`），可启用 `ssh` 直连执行器替代或并列于 Paseo：

- 远端**空闲 0 常驻内存**，每次任务在隔离的 `git worktree` 中通过 `nohup` / `setsid` 脱离 SSH 运行，Mac 休眠或断网不中断任务；
- 执行完成后自动记录 `git status --porcelain` 与摘要/MR 链接，并回写 TAPD 或企微智能表格；
- 若同时配置了默认 `ssh.defaultHost`，`el-bot daemon check` 会执行只读连通性与 CLI 探测；未指定 `executor` / `paseoHost` / `paseoProjectId` 的项目默认走 SSH。

### 本机直连执行器与 Craft Hub 双向打通

- **本机零常驻执行器（`executor: "local"`）**：无需启动常驻 Paseo 服务，直接在本地独立 `git worktree` 中以脱离进程调用 `codex` / `codebuddy` / `agy` / `opencode` / `claude`，并自动剔除 `WECOM_*`、`TAPD_*`、`QQ_BOT_*` 与守护进程 Token 环境变量。
- **Craft Hub 双向项目同步（零重复检测）**：
  - 自动探测本机 Craft Hub 的 `projects.json`（macOS 优先 `Craft Hub Native/runtime`）；
  - 导入方向默认仅导入 `trust: "trusted"` 项目，并按规范路径及 `/repos/` 仓库尾路径自动识别与 SSH 镜像重复的条目；
  - 反向导出在保存路由或手动执行同步时，将新绑定的本地目录以 `trust: "untrusted"` 安全追加写入 Craft Hub（绝不覆盖已有记录或信任状态）；
  - TAPD 轮询会只读检查 Craft Hub 的 `handoff-receipts.json`，跳过已交接过的同源工作项，避免重复触发。
- **`ElBot.app` 原生选择目录**：路由设置页提供「同步 Craft Hub」与「选择本地目录…」（`NSOpenPanel`），并支持在本地直连、SSH 直连与 Paseo 之间按项目切换。

```bash
el-bot daemon sync-craft-hub --direction both --json
```

```json
{
  "local": {
    "enabled": true,
    "defaultProvider": "codex",
    "defaultMode": "workspace-write"
  },
  "craftHub": {
    "enabled": true,
    "syncOnRoutingUpdate": true,
    "trustedOnly": true,
    "dedupHandoffs": true
  },
  "ssh": {
    "enabled": true,
    "defaultHost": "dev-box.internal",
    "defaultProvider": "codex",
    "defaultMode": "workspace-write"
  },
  "routing": {
    "projects": [
      {
        "name": "my-app",
        "path": "~/repos/my-app",
        "executor": "ssh",
        "sshHost": "dev-box.internal",
        "provider": "codex",
        "delivery": {
          "mode": "create_pr_mr",
          "verifyCommand": "pnpm lint && pnpm test",
          "targetBranch": "main"
        }
      }
    ]
  }
}
```

## 常用控制命令

```bash
el-bot daemon ensure --json
el-bot daemon dashboard
el-bot daemon status --json
el-bot daemon pause
el-bot daemon resume
el-bot daemon tasks --status pending_approval
el-bot daemon approve <taskId-or-shortId> [--project <name>]
el-bot daemon send <taskId-or-shortId> "补充测试并重新校验"
el-bot daemon cancel <taskId-or-shortId>
el-bot daemon logs --lines 80
el-bot daemon stop
el-bot daemon paths
```

## macOS 原生控制台（ElBot.app） {#macos-原生控制台-elbotapp}

仓库内置纯本地、零云端依赖的 SwiftUI 6 原生 macOS 控制台 [apps/macos](https://github.com/YunYouJun/el-bot/tree/main/apps/macos)（Bundle ID `fun.yunle.bot`，最低 macOS 14.0）。源码结构为 `apps/macos/Sources/ElBotConsole`（界面）与 `apps/macos/Sources/ElBotConsoleCore`（状态与本地进程控制器），复用 `packages/yun-apple` 的共享模型与组件。

```bash
pnpm macos:dev     # 构建并打开 ElBot.app
pnpm macos:build   # 构建 release 版 .app
pnpm macos:test    # 运行 Swift 单元测试
pnpm client:build  # 通过 scripts/build-apple.mjs 打包 macOS .app / DMG
```

主要能力：

- 同时管理本机 `el-bot runner`（直连 `~/.el-bot/runner/` 状态与 socket）、`el-bot agent` / `el-bot codex`（直连状态锁与控制 socket）与可选 `el-bot daemon`（`127.0.0.1` HTTP + SSE）；各进程相互独立，关闭窗口或退出控制台不会停止后台服务。
- 菜单栏常驻状态与待审批角标，下拉支持批准 / 仅待办 / 取消 / 暂停派单或启停后台，以及打开日志与设置。
- 原生系统通知提醒待审批、`needs_input`、完成与失败；内置本地人物卡管理与按需加载的云端 DSH 伴随视图（详见[自托管伴随客户端与接口](/dsh/companion)）。
- 原生设置窗口（`⌘,`）管理本机 CLI / Node / 后台目录 / 桌面应用路径与回复展示偏好；独立日志窗口（`⌘L`）按源查看 Runner / Daemon / Codex 实时日志。
- 快捷键：`⌘0` 主控制台、`⌘N` 新建本地任务、`⌘↵` 批准当前任务、`⌘O` 跳转 Paseo、`⌘P` 暂停/恢复派单、`⌘R` 刷新、`⌘1–7` 切换视图。

### 本机 CLI 后台控制与展示设置

`ElBot.app` 通过以下结构化 CLI 接口控制本机遥控实例（同样适用于 `el-bot agent` 与 `--profile` / `--config` / `--credentials` / `--state`）：

```bash
el-bot agent start --background --json
el-bot agent status --json
el-bot agent stop --json
el-bot agent stop --interrupt --json
el-bot agent restart --json
el-bot agent logs --json
el-bot agent preferences --json
el-bot agent preferences --message-format image --image-theme dark --json
el-bot agent preferences --message-format markdown --json
```

- 结构化输出为 `{ "ok": true, "result": ... }` 或 `{ "ok": false, "error": ... }`，失败退出码为 `1`。
- 主进程持有原状态锁并发布私有控制通道与随机令牌（macOS/Linux 为私有 Unix socket，Windows 为命名管道）。有任务或管理操作时普通 `stop` 会拒绝，需显式 `--interrupt` 中断。
- `preferences` 只修改 `messageFormat` 与 `image.theme`，保留其他配置、凭据与会话；修改后等待任务完成再重启生效。

### 图标与桌面打包

品牌图标源位于 `assets/brand/el-bot-mark.svg`（天线机器人 + 工程蓝 `#4B86C8` → `#3867A4`，与小云 Bot 云朵图标 `el-bot-cloud.svg` 区分），macOS 26+ 使用 `apps/macos/Icons/ElBot.icon` 分层图标，macOS 14/15 使用静态 `icon.icns` 回退。修改图标后运行：

```bash
pnpm icons:generate
pnpm icons:check
node scripts/check-macos-icon.mjs /path/to/ElBot.app
```

Apple 资产与双语资源校验使用 `node scripts/check-apple.mjs --test`（检查 `packages/yun-apple/Sources/YunCore/Resources/{en,zh-Hans}.json` 键集合一致性、Bundle ID 与 Swift 测试）。CI 中的 `.github/workflows/desktop.yml` 构建 macOS arm64 / x64 DMG（ad-hoc 签名预览包）。
