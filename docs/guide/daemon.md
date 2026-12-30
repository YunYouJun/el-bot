# 本地无头守护进程（`el-bot daemon`）

`el-bot daemon` 提供了一条**完全在本机闭环**的任务接入流水线：

```text
企业微信智能机器人（wss://openws.work.weixin.qq.com 本地直连） / QQ 适配器 / 本地手动投递
  -> 本地入站归一化 + 附件 AES 解密落盘（0600）
  -> 本地 SQLite 状态机与去重（~/.el-bot/daemon/daemon.db）
  -> 本地分诊与项目路由（todo_only / require_approval / auto_dispatch）
  -> 本机 Paseo CLI（worktree 隔离 + Coding Agent 集中调度与观测）
  -> 进展 / 待确认 / 最终摘要回传原会话
```

## 数据合规与架构边界

- **严禁外网云端中转**：企业微信消息、引用内容与解密后的截图/附件仅保存在本机 `~/.el-bot/daemon/`（目录 `0700`、文件 `0600`），不会经过 `YunLeFun/bot`、云待办或任何外部 Webhook。
- **仅监听 `127.0.0.1`**：控制与 SSE API 强制校验绑定地址为 `127.0.0.1`，所有 `/api/*` 请求必须携带 `~/.el-bot/daemon/auth.token`（`Authorization: Bearer <token>` 或 `X-El-Bot-Token: <token>`），并拒绝跨站 `Origin`。
- **日志与子进程脱敏**：日志和错误信息会自动脱敏企微 `secret`、`aeskey`、`Bearer`、`Cookie` 与鉴权 Token；调用本机 `paseo` CLI 时会剔除 `WECOM_*`、`QQ_BOT_*` 与守护进程 Token 环境变量。
- **Paseo 负责工作区与 Agent 生命周期**：`el-bot daemon` 不重复实现 Agent 进程管理器，而是通过本机 `paseo` CLI 创建隔离 worktree、派发任务、监听状态并支持一键 `paseo agent open` 跳转查看。

## 与 `el-bot runner` 的关系

`ElBot.app` 同时管理本机两个相互独立、无依赖关系的无头后台进程：

| 组件 | 状态目录 | 负责渠道与任务流 | 适用场景 |
| --- | --- | --- | --- |
| `el-bot runner` | `~/.el-bot/runner/` | 监听云待办（SSE）与 QQ 派单，在本地 Git worktree 调用 `agy` / `codex` 执行（见 [从小云 QQ 私聊派单到云待办](/development/qq-dispatch)） | 云待办 / QQ 自动领单 |
| `el-bot daemon` | `~/.el-bot/daemon/` | 纯本机闭环（不经云端中转）：企业微信智能机器人或本地建单 → SQLite 审批/路由 → 本机 Paseo CLI 调度，并提供 `127.0.0.1` HTTP + SSE 接口 | 企业微信 / Paseo 流水线 / 本地审批与路由 |

二者按需独立启停。如果只使用云待办 / QQ 自动领单，只运行 Runner 即可；此时 `ElBot.app` 中 `Daemon` 显示「未启动」属于正常现象，不影响 Runner 任何功能。

## 快速开始

### 1. 初始化配置与本地凭据

```bash
# 自动发现本机 Paseo 已注册项目并写入 ~/.el-bot/daemon/config.json
el-bot daemon init --discover-paseo
```

配置企微智能机器人长连接凭据（推荐写入私有 `~/.el-bot/daemon/.env`，权限 `0600`，避免明文写入 JSON；`el-bot daemon start` / `ensure` / `dashboard` 与 `launchd` 都会自动读取）：

```dotenv
WECOM_BOT_ID="your-bot-id"
WECOM_BOT_SECRET="your-bot-secret"
```

也可以通过 shell 环境变量覆盖，或在 `~/.el-bot/daemon/config.json` 中配置 `wecom` 字段（包括可选的 `allowedSenderIds` / `allowedChatIds` 白名单）：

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

不会连接外网或启动模型任务，仅校验配置、Token 文件权限、`paseo status --json` 与企微凭据是否就绪。

### 3. 启动守护进程与 Dashboard

**人类一键打开本地控制台（自动拉起后台 + 自动带入 Token）**：

```bash
el-bot daemon dashboard
# 若当前以无头模式运行，可加 --restart 切换为控制台模式
el-bot daemon dashboard --restart
```

**AI / 脚本幂等确保后台运行（不输出 Token 明文）**：

```bash
el-bot daemon ensure --ui --discover-paseo --json
```

**纯无头模式（默认关闭 Web UI）**：

```bash
el-bot daemon start
# 或后台运行
el-bot daemon start --background
```

手动开启控制台后，可在浏览器打开 `http://127.0.0.1:8790/#token=<auth.token 内容>`。页面 HTML 本身**不包含** Token；前端会将其存入 `sessionStorage` 并立即清除地址栏 hash，通过 `Authorization` Header 访问 HTTP 与 SSE。

### 4. macOS `launchd` 无头常驻

```bash
el-bot daemon launchd > ~/Library/LaunchAgents/fun.elbot.daemon.plist
launchctl load ~/Library/LaunchAgents/fun.elbot.daemon.plist
```

## 执行策略说明

| 策略 | 行为 |
| --- | --- |
| `todo_only` | 仅整理并写入 SQLite 与 `~/.el-bot/daemon/todos/*.md`，不启动 Paseo Agent |
| `require_approval`（默认） | 整理后在企微发送按钮交互卡片（失败时降级为 Markdown 指令），等待批准后再派发 |
| `auto_dispatch` | 命中白名单规则后直接入队派发；若检测到高风险关键词或未匹配到项目，自动降级为 `require_approval` |

在企微会话中支持以下交互指令：

1. 点击审批模板卡片按钮：`批准派发` / `仅存待办` / `取消`；
2. 文本审批指令：`批准 <短ID>` / `归档 <短ID>` / `取消 <短ID>`；
3. 列表、状态与追问：`任务列表`（或 `/tasks`）、`状态 <短ID>`（或 `/status <短ID>`）、`追问 <短ID> <内容>`（或 `/send <短ID> <内容>`）。

## macOS 原生 SwiftUI 控制台（推荐日常使用）

除内置 Web Dashboard 外，仓库还提供纯本地、零云端依赖的原生 SwiftUI macOS 客户端 [apps/macos](https://github.com/YunYouJun/el-bot/tree/main/apps/macos)（`ElBot.app`），同时管理本机 `el-bot runner`（直连 `~/.el-bot/runner/` 本地状态与 socket）、`el-bot codex`（直连状态锁与控制 socket）与可选的 `el-bot daemon`（`127.0.0.1` HTTP + SSE），并内置本地人物卡管理、按需加载的云端 DSH 伴随视图（离开 Web 页签或关闭窗口自动释放内存）、常用工具快捷启动、原生设置与独立日志窗口。各后台进程相互独立，退出界面不会停止已运行的后台服务：

```bash
pnpm macos:dev    # 构建并打开 ElBot.app（兼容别名 pnpm daemon:app:dev）
pnpm macos:build  # 仅构建 release 版 .app（兼容别名 pnpm daemon:app:build）
pnpm macos:test   # 运行 Swift 单元测试（兼容别名 pnpm daemon:app:test）
```

特性：
- 菜单栏常驻状态与待审批角标，下拉即可一键批准 / 仅待办 / 取消 / 暂停派单或启停后台，以及打开日志与设置；
- 原生系统通知提醒待审批、`needs_input`、完成与失败；
- 原生设置窗口（`⌘,`）集中管理本机 CLI / Node / 后台目录 / 桌面应用路径与 `el-bot codex` 回复格式偏好，独立日志窗口（`⌘L`）按源切换查看 Runner / Daemon / Codex 实时日志；
- 键盘快捷键：`⌘0` 显示主控制台、`⌘N` 新建本地任务、`⌘↵` 批准当前任务、`⌘O` 跳转 Paseo、`⌘P` 暂停/恢复派单、`⌘R` 刷新、`⌘1–7` 切换视图（工作台：AI 执行预览 / 任务流水线 / 通道与健康；配置：路由与策略 / 人物卡；扩展：云端 DSH / AI / CLI 接入）；
- 任务详情内支持直接追问 Paseo Agent、在 Finder 中定位解密后的本地附件、以及同步 Paseo 项目与维护路由规则。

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
