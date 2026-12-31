# CLI 与机器人命令

## 本机统一 CLI

在本机终端中使用 `el-bot` 命令，`el` 为短别名：

```bash
el-bot --help
el-bot --version

# 遥控本机 Codex / CodeBuddy / dsh（agent 与 codex 入口等价）
el-bot agent --profile codebuddy init --agent codebuddy --project /absolute/path/to/my-project
el-bot agent --profile codebuddy check --all
el-bot agent --profile codebuddy start

# 默认 Codex 实例
el-bot codex init --project /absolute/path/to/my-project --name my-project
el-bot codex check --all
el-bot codex start

# 本地无头守护进程（企业微信直连 + SQLite + Paseo 调度，仅监听 127.0.0.1）
el-bot daemon init --discover-paseo
el-bot daemon start

# 云待办 / QQ 自动领单 Runner
el-bot runner --help

# 启动自定义机器人框架项目
el-bot dev /absolute/path/to/bot
```

- `agent` / `codex`：通过官方 QQ 私聊遥控本机 AI 程序。`--agent` 仅用于初始化，后续从配置读取；能力差异见[程序选择](/codex/agents)。
- `daemon`：纯本机闭环流水线（企业微信直连、本地 SQLite 审批/路由与 Paseo CLI 调度），详见[本地守护进程](/guide/daemon)。
- `runner`：监听云待办与 QQ 派单，在本地 Git worktree 中执行任务，详见[QQ 派单到云待办](/development/qq-dispatch)。
- `dev`：从指定目录读取 `el-bot.config.ts` 并启动框架运行时。查看帮助时显式传入 `--help`，避免直接启动服务。

## QQ 遥控命令

绑定完成后，在 QQ 官方私聊中直接发送任务文本，或使用以下常用命令：

| 命令 | 用途 |
| --- | --- |
| `/project` | 切换或查看当前授权项目 |
| `/status` / `/result` | 查看运行状态与最近结果 |
| `/stop` | 中止当前运行任务并确认终端退出 |
| `/approval ID`、`/approve ID`、`/reject ID` | 查看请求详情、单次批准或拒绝越权操作 |
| `/create` | 进入 QQ 私聊创造模式，创建快捷指令、固定回复或群图设置草稿 |
| `/dispatch` | 确认或查看派单到云待办的任务卡片 |

完整命令列表见 [QQ 遥控接入](/development/codex-remote#qq-命令)。Codex Desktop 的管理操作（`/inspect`、`/confirm`、`/cancel`）见 [Codex Desktop](/codex/desktop)。

## 框架插件用户命令

在接入官方 QQ（`@el-bot/plugin-qq`）或企业微信（`@el-bot/plugin-wecom`）的框架项目中，所有适配器通过平台无关的 `MessageContext` 调用同一套命令路由：

- 私聊直接发送 `帮助`、`help 命令名` 或已注册命令名。
- 群聊在官方 @ 事件（`session.addressed === true`）或以「机器人名 命令」开头时触发。
- `answerPlugin` 提供 `answer` 命令，展示已配置应答规则的帮助信息。

插件通过 `bot.command().description().usage().example().action()` 注册命令；回调返回文本会自动回复，也可调用 `context.reply()` 手动分条回复。`bot.executeCommand()` 支持程序内调用，`bot.getCommandHelp()` 返回帮助文本。完整契约见[面向用户的指令系统](/development/user-commands)。

原旧版 Commander QQ 文本终端（如 `el echo`、`el plugins`、`el run`）及 Mirai / NapCat 专用解析入口已移除。

## 实例隔离与常用诊断命令

```bash
el-bot codex --profile personal paths          # 查看配置、凭据与状态文件路径
el-bot codex --profile personal check --all --json
el-bot codex --profile personal recover --project my-project
el-bot codex preferences --json                # 查看展示模式（image / markdown / text）
el-bot codex preferences --message-format image --image-theme dark
el-bot codex persona --json                    # 查看人物卡库
el-bot codex render --card result --theme dark --output ./result.png
el-bot codex api --experimental
el-bot codex desktop-check
```

- 多实例通过 `--profile` 隔离配置、QQ 凭据、绑定与任务状态，详见[实例隔离与恢复](/codex/instances)。
- `check --all --json` 提供结构化只读预检，方便 AI 助手排查；见[AI 快速接入](/codex/ai-setup)。
- `preferences` 修改图片 / Markdown / 纯文本模式及主题，保存后重启实例生效；也可在原生 macOS 控制台 [ElBot.app](/development/client-tool) 中直接切换。
- `render` 在本机生成 Markdown PNG 卡片预览，详见[图片卡片](/development/codex-remote#图片卡片与本地预览)。
