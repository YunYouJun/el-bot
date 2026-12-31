# CLI 命令参考

统一 CLI 为 `el-bot`，短别名为 `el`。查看当前安装版本的真实能力时，先运行 `el-bot --version` 与各子命令 `--help`。

## 顶层命令

```bash
el-bot --help
el-bot --version

# 遥控本机 Codex / CodeBuddy / dsh / Antigravity (agy)（agent 与 codex 等价）
el-bot agent --profile codebuddy init --agent codebuddy --project /absolute/path/to/my-project
el-bot agent --profile codebuddy check --all
el-bot agent --profile codebuddy start

# 默认 Codex 实例
el-bot codex init --project /absolute/path/to/my-project --name my-project
el-bot codex check --all
el-bot codex start

# 本地无头守护进程（企微直连 + SQLite + Paseo 调度，仅监听 127.0.0.1）
el-bot daemon init --discover-paseo
el-bot daemon start

# 云待办 / QQ 自动领单 Runner
el-bot runner --help

# 启动自定义机器人框架项目
el-bot dev /absolute/path/to/bot
```

| 子命令 | 用途 | 详细文档 |
| --- | --- | --- |
| `agent` / `codex` | 通过官方 QQ 私聊遥控本机 AI 程序；`--agent` 仅用于 `init` | [安装与接入](/agent/setup) · [选择任务程序](/agent/providers) |
| `daemon` | 纯本机闭环流水线（企业微信直连、SQLite 审批/路由与 Paseo CLI 调度） | [本地守护进程](/agent/daemon) |
| `runner` | 监听云待办 SSE 与 QQ 派单，在本地 Git worktree 中执行任务 | [QQ 派单到云待办](/dsh/dispatch) |
| `dev` | 从指定目录读取 `el-bot.config.ts` 并启动框架运行时（查帮助请传 `--help`） | [框架与配置](/framework/) |

## QQ 遥控常用命令

绑定完成后，在 QQ 官方私聊中直接发送任务文本，或使用以下常用命令：

| 命令 | 用途 |
| --- | --- |
| `/help` / `/menu` | 打开分组帮助与快捷按钮 |
| `/projects` / `/project 名称` | 浏览或切换当前授权项目 |
| `/status` / `/result` | 查看运行状态与分页结果 |
| `/stop [任务ID]` | 中止当前运行任务并等待确认 |
| `/approval ID`、`/approve ID`、`/reject ID` | 查看请求详情、单次批准或拒绝越权操作 |
| `/fix [项目] 反馈` | 派发带护栏的用户反馈修复任务（支持附图） |
| `/new [项目]` / `/diagnose [项目]` | 重置项目续聊索引（保留历史）或只读诊断会话状态 |

完整命令列表见 [QQ 命令](/agent/setup#qq-命令)。Codex 专用管理操作（`/api`、`/desktop`、`/inspect`、`/confirm`、`/cancel`）见 [Codex Desktop 管理](/agent/desktop)。自托管小云（DSH）另提供 [`/create`](/dsh/#qq-create)、[`/dispatch`](/dsh/dispatch) 与 [`/releases`](/dsh/release-notify)。

## 实例隔离、诊断与工具命令

```bash
el-bot agent --profile personal paths          # 查看配置、凭据与状态文件路径
el-bot agent --profile personal check --all --json
el-bot agent --profile personal recover --project my-project
el-bot agent --profile personal preferences --json
el-bot agent --profile personal preferences --message-format image --image-theme dark
el-bot agent --profile personal persona --json
el-bot agent render --card result --theme dark --output ./result.png
el-bot codex api --experimental
el-bot codex desktop-check
```

- 多实例通过 `--profile` 隔离配置、QQ 凭据、绑定与任务状态，详见[实例隔离与恢复](/agent/instances)。
- `check --all --json` 提供结构化只读预检，方便 AI 助手排查；见[AI 快速接入](/agent/ai-setup)。
- `preferences` 修改 `image` / `markdown` / `text` 展示模式及主题，保存后重启生效；也可在 macOS 控制台 [ElBot.app](/agent/daemon#macos-原生控制台-elbotapp) 中切换。
- `render` 在本机生成 Markdown PNG 卡片预览，详见[图片卡片与渲染模块](/agent/cards)。

## 框架插件用户命令

在接入官方 QQ（`@el-bot/plugin-qq`）或企业微信（`@el-bot/plugin-wecom`）的框架项目中，适配器通过平台无关的 `MessageContext` 调用同一套命令路由：

- 私聊直接发送 `帮助`、`help 命令名` 或已注册命令名。
- 群聊在官方 @ 事件（`session.addressed === true`）或以「机器人名 命令」开头时触发。
- `answerPlugin` 提供 `answer` 命令，展示已配置的应答规则帮助。

完整契约见[用户指令系统](/framework/commands)。
