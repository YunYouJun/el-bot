---
title: 安装与接入
description: 通过 QQ 官方机器人私聊遥控本机 Codex、CodeBuddy、dsh 或 Antigravity (agy) 的完整安装、配置、命令、卡片、审批与排错手册。
---

# 安装与接入

通过 QQ 官方机器人的私聊，在自己电脑上启动 **Codex、CodeBuddy、DeepSeek Harness（dsh）或 Antigravity（`agy`）** 任务、继续项目会话、处理审批和查询结果。Codex 使用 app-server，CodeBuddy / dsh / Antigravity 使用 ACP v1 stdio；QQ 接入使用官方 API，无需公网入站端口。

Codex 另支持按本机版本生成 API 目录、连接共享 app-server，并通过随应用提供的 MCP 适配器管理桌面项目、聊天、侧栏和工具，见 [Codex Desktop 管理](/agent/desktop)。

## 选择任务程序

`el-bot agent` 是 `el-bot codex` 的通用别名。`init --agent codex|codebuddy|dsh|agy` 为新实例选择程序；后续命令读取配置中的 `agent`，旧配置默认 Codex。能力差异与 ACP 专有配置见[选择任务程序](/agent/providers)。

## 环境要求

- Node.js 22.18+；推荐使用仓库 `.node-version` 指定的 LTS Node.js 26。
- 本机已安装所选程序的 CLI，并完成账户登录或模型提供方配置。Codex 需要 `codex app-server`；CodeBuddy / dsh / `agy` 需要 ACP 模式。
- 在 [QQ 开放平台](https://q.qq.com/) 创建机器人，取得 AppID 和 **AppSecret**。
- 在后台「开发设置 → 事件订阅与回调」选择 **WebSocket**，配置运行机器的出口 IP 白名单。
- 在服务范围或开发体验用户设置中允许自己的 QQ 添加机器人并私聊。

新实例推荐使用 `--profile` 隔离配置、QQ 凭据与会话，见[实例隔离与恢复](/agent/instances)。无需 YunLeFun 账户；QQ 鉴权与本人 `/pair` 绑定必需。

## 安装 CLI

安装包为 `el-bot`，遥控功能位于 `el-bot agent` / `el-bot codex` 子命令下，`el` 为短别名。安装包内置所需的工作区协议实现，运行时不依赖源码仓库或 `tsx`。

预发布版使用 `next` 标签，安装后先核对实际版本与帮助：

```bash
pnpm add -g el-bot@next
el-bot --version
el-bot agent --help
el-bot agent init --help
# 或无需全局安装：pnpm dlx el-bot@next agent <命令>
```

使用 CodeBuddy / dsh / `agy` 时，先确认 `el-bot agent init --help` 包含目标 `--agent` 选项；缺少入口时从源码构建并打包：

```bash
git clone https://github.com/YunYouJun/el-bot
cd el-bot
pnpm install
pnpm build
pnpm --filter el-bot pack --pack-destination ./dist
pnpm add -g ./dist/el-bot-<版本>.tgz
el-bot agent --help
```

也可不安装 tarball，直接在源码目录使用 `pnpm cli agent` / `pnpm cli codex`。

## 三步开始

以下以默认 Codex 实例为例；CodeBuddy / dsh / `agy` 请使用[选择任务程序](/agent/providers)中的 `--profile` 与 `--agent` 命令，QQ 平台配置与本人绑定步骤相同。

### 1. 初始化

```bash
el-bot agent init --project /absolute/path/to/my-project --name my-project
```

不传 `--project` 时使用当前目录。终端会询问 AppID 和 AppSecret（隐藏输入），配置与凭据默认写入用户目录（权限 `0600`），不会覆盖已有文件或清除绑定。已有配置时直接编辑增加项目即可。

| 文件 | 默认路径（未使用 `--profile` 时） | 用途 |
| --- | --- | --- |
| 配置 | `~/.el-bot/qq-codex.json` | 项目白名单、模型和接入方式 |
| 凭据 | `~/.el-bot/qq-codex.env` | AppID、AppSecret |
| 状态 | `~/.el-bot/qq-codex-state.json` | 本人绑定、项目会话、任务和消息去重 |

非交互环境使用 `init --no-prompt`：已有 `QQ_BOT_APP_ID`、`QQ_BOT_APP_SECRET` 环境变量时写入凭据，否则生成空白模板供手动填写。不要将密钥作为命令行参数传入。

### 2. 检查

```bash
el-bot agent check --all
```

`check` 默认检查项目目录与本机协议（Codex 另刷新登录信息并核对 ChatGPT 模型目录，ACP 账户与模型项返回 `SKIP`）；`check --qq` 仅验证 QQ AccessToken 与网关地址；`check --all` 检查两者。检查不会启动模型任务、建立 QQ 长连接或发送消息，失败返回非零退出码。

模型目录检查通过不代表实际请求一定成功；网络、额度与服务端权限仍需真实任务验证。

### 3. 启动与绑定

```bash
el-bot agent start
```

首次启动时，在 QQ 私聊官方机器人并发送终端显示的绑定码：

```text
/pair 终端显示的绑定码
```

绑定码 10 分钟有效。绑定后仅该 `user_openid` 可以提交任务；默认不处理群聊消息，可为主人单独开启[群聊图片识别](#群聊图片识别)。服务需持续运行，Ctrl+C 正常退出。

## CLI 命令与配置

AI 助手可使用 `init --no-prompt`、`paths`、`check --all --json` 完成接入，详见[AI 快速接入](/agent/ai-setup)。

| 命令 | 作用 |
| --- | --- |
| `el-bot agent init` | 创建配置和凭据，支持 `--agent`、`--project`、`--name`、`--no-prompt` |
| `el-bot agent check` | 验证项目与本机程序，支持 `--qq`、`--all`、`--json` |
| `el-bot agent start` | 启动 QQ 遥控服务；支持 `--background --json` |
| `el-bot agent status` / `stop` / `restart` / `logs` | 后台实例控制与日志查看，支持 `--json` 与 `stop --interrupt` |
| `el-bot agent preferences` | 读写展示模式（`image` / `markdown` / `text`）与主题 |
| `el-bot agent persona` | 管理当前实例的人物卡库 |
| `el-bot agent paths` | 查看实际配置、凭据与状态路径（不输出密钥） |
| `el-bot agent recover --project 名称` | 停机后备份状态并重置指定项目续聊绑定，保留主人与历史 |
| `el-bot agent browser-install` / `render` | 安装渲染浏览器或本机预览 PNG 卡片 |
| `el-bot codex api` | 仅 Codex：从本机版本生成方法目录，支持 `--experimental`、`--method` |
| `el-bot codex desktop-init` / `desktop-check` | 仅 Codex：配置与只读校验桌面宿主管道 |

以上通用命令支持 `--profile <name>`、`--config <path>`、`--credentials <path>`、`--state <path>`（参数放在 `agent` / `codex` 之后）。仅更换 `--config` 不会自动隔离状态文件，多实例推荐始终使用 `--profile`。

配置文件示例：

```json
{
  "projects": {
    "el-bot": "/absolute/path/to/el-bot",
    "my-project": "/absolute/path/to/my-project"
  },
  "defaultProject": "el-bot",
  "transport": "websocket",
  "sandbox": false,
  "messageFormat": "markdown"
}
```

- 项目目录必须存在；相对路径相对于配置文件，QQ 只能通过项目名称选择。
- `sandbox` 指 **QQ 平台测试环境**，与 Codex 执行沙箱无关。
- `agent` 默认 `codex`；ACP 字段（`agentExecutable`、`agentEnvAllowlist`）见[配置可执行文件与环境](/agent/providers#配置可执行文件与环境)。
- Codex 若不在 PATH，设置 `codexExecutable`；`model` 可覆盖本机默认模型（自定义服务及 API Key 账户不套用 ChatGPT 模型目录）。
- `messageFormat` 默认 `markdown`，设为 `text` 可固定纯文本，设为 `image` 开启[图片卡片与本地预览](#图片卡片与本地预览)。

凭据文件格式：

```dotenv
QQ_BOT_APP_ID="你的 AppID"
QQ_BOT_APP_SECRET="你的 AppSecret"
```

显式使用 `--credentials` 或 `--profile` 时只读取对应凭据文件，环境变量不覆盖该文件。默认模式按「完整进程环境 → 默认凭据文件 → 当前目录 `.env`」读取；AppID 和 AppSecret 必须来自同一来源。`QQ_BOT_APP_TOKEN` 不能替代 AppSecret。

已知本人 `user_openid` 时可配置 `ownerOpenId`；更换绑定人需停止服务，备份并移走旧状态后重新 `/pair`。

### 常见连接问题

- AccessToken 成功但网关返回 `HTTP 401, code 11298`：将运行机器的出口 IPv4 加入 QQ 开放平台白名单。
- 后台显示「查看 AppSecret」可能触发重置并使旧密钥失效，优先复用已保存密钥。
- 网关已连接但收不到私聊事件：确认后台订阅模式已切换为 WebSocket、测试 QQ 有权限且绑定码未过期。

### 任务失败的诊断与恢复

任务失败后，QQ 会显示错误类型和处理步骤；`/status` 与 `/result 任务ID` 可复查历史与失败类型。失败卡片提供「连接诊断」及绑定任务项目的「新建会话」。停机时可用 `el-bot agent --profile <name> recover --project <name>` 恢复。

| 错误类型 | 处理方式 |
| --- | --- |
| `authentication` | 在所选程序中重新登录或配置提供方（Codex profile 需对应 `CODEX_HOME`），重启服务 |
| `model` | Codex 按 `check` 建议调整 `model`；ACP 在对应程序中核对提供方与模型 |
| `session-archived` | 发送 `/new` 创建新会话；原会话与历史结果保留 |
| `session-missing` / `project-changed` | 核对原机器、账户与目录；需要时发送 `/new` |
| `quota` / `rate-limit` | 检查额度与重置时间，稍后重试 |
| `context` | 保留必要背景后发送 `/new`，用较短提示开始 |
| `network` | 检查本机网络、代理与模型服务 |
| `timeout` / `connection` | 检查所选程序进程与配置，重启遥控服务 |
| `stop-unconfirmed` | 服务已暂停接收新任务；在本机确认任务进程状态后重启 |
| `unknown` | 运行 `el-bot agent check --all`，核对账户、模型与项目配置 |

服务不会自动重试失败任务、切换模型或取消会话归档。QQ 报告使用固定诊断文案，不转发上游原始错误、令牌或本机路径。

## QQ 命令

基础任务、项目选择、状态 / 结果、帮助和单次审批适用于全部四个程序。标注「仅 Codex」的接口不适用于 ACP，差异见[能力对比](/agent/providers#能力对比)。

| 命令 | 作用 |
| --- | --- |
| 直接发送文字 | 在当前项目提交任务，继续上一次会话 |
| `/run 提示词` | 明确提交提示词；适合以 `/` 开头的内容 |
| `/fix [项目] 反馈内容` | 在新会话派发带安全护栏的反馈修复任务（支持附图） |
| `/review [目标 JSON]` | 仅 Codex：审查代码，默认检查未提交改动 |
| `/steer 提示词` | 仅 Codex：向当前执行中的任务补充要求 |
| `/projects [页码]` / `/project 名称` | 分页查看或切换授权项目（各项目会话独立） |
| `/new [项目]` | 清除指定项目的续聊绑定，保留历史，下次新建会话 |
| `/diagnose [项目]` | 只读检查会话元数据，不调用模型 |
| `/status [页码]` | 查看当前任务、状态与待审批/待回答编号 |
| `/stop [任务ID]` | 请求停止任务，并用 `/status` 确认最终状态 |
| `/result [任务ID] [页码]` | 分页查看结果；省略任务 ID 时查看最近任务 |
| `/approval ID [页码]` | 查看审批命令、文件变更或问题的完整详情 |
| `/approve ID` / `/reject ID` | 单次批准或拒绝请求（批准前需查看全部详情页） |
| `/answer ID {"问题ID":"回答"}` | 仅 Codex：一次回答全部结构化问题 |
| `/group-images` | 在私聊查看、登记或撤销本人的群聊读图权限 |
| `/help [分类] [页码]` / `/menu` | 打开五类分组帮助；`/?`、`/帮助`、`/菜单` 同样可用 |
| `/threads [游标]` / `/thread use ID` / `/thread fork` | 仅 Codex：浏览、绑定或复制当前项目会话 |
| `/models` / `/skills` / `/plugins` / `/mcp` | 仅 Codex：浏览本机能力 |
| `/api [前缀] [页码]` / `/rpc 方法 JSON` | 仅 Codex：查阅本机版本目录并调用协议 |
| `/desktop projects` / `chats` / `tools` / `schema` / `call` | 仅 Codex：浏览或调用桌面宿主工具 |
| `/inspect ID [页码]` / `/confirm ID` / `/cancel ID` | 仅 Codex：查看详情后确认一次管理写操作或取消 |
| `/manage-result ID [页码]` / `/events [页码]` | 仅 Codex：查询管理结果与最近脱敏事件 |

### 帮助与快捷入口

帮助分为五类：`/help 1` 任务与结果、`/help 2` 项目与会话、`/help 3` 审批与回答、`/help 4` API 与能力管理、`/help 5` Codex Desktop 管理。图片模式每页最多 4 条命令（如 `/help 1 2` 查看第一类第二页）；Markdown / 纯文本模式展示完整分类列表。

前三类帮助卡片提供「文档站点」「使用帮助」跳转按钮（对应 [文档首页](https://bot.elpsy.cn/) 与 [QQ 命令](https://bot.elpsy.cn/agent/setup#qq-%E5%91%BD%E4%BB%A4)），正文另附 [AI 接入指南](https://bot.elpsy.cn/agent/ai-setup)。跳转按钮不附带用户、项目或任务信息；模型输出中的网址仍按原文转义，不生成链接按钮。

## Markdown 卡片与操作按钮

默认使用官方 C2C 自定义 Markdown 与内联键盘。单聊按钮使用 `action.permission.type: 2`，由服务端依据事件中的 `author.user_openid` 校验绑定人。

- 指令按钮发送与手动输入相同的 QQ 指令，继续经过本人校验、去重与单次审批。
- 停止按钮绑定具体任务 ID，旧卡片不会误停新任务；审批批准按钮仅在全部详情页成功送达后出现。
- 输出与审批参数以转义引用正文显示，避免注入伪造链接、图片或按钮。
- 平台明确拒绝富文本格式时，按「无按钮 Markdown → 纯文本」逐级回退，每次使用新的 `msg_seq`，总发送尝试不超过 4 次被动回复预算。超时、限流、审核或未知错误不自动重发。

### 色彩与高亮

按钮按官方 `render_data.style` 区分主次：蓝色线框（`1`）用于主操作，灰色线框（`0`）用于辅助查询，白底红字（`3`）用于停止或拒绝。官方 Markdown 未提供正文 RGB 颜色或代码语法高亮接口，因此正文采用标题、加粗、引用、分隔线与语义状态符号（⏳ / 🔵 / ✅ / ⏹️ / 🔴 / 🟡）并保留文字说明。

### 图片卡片与本地预览

通过 `el-bot agent preferences --message-format image --image-theme dark` 或在 macOS 控制台 [ElBot.app](/agent/daemon#macos-原生控制台-elbotapp) 中开启图片卡片。四类任务程序共用展示设置，修改后重启实例生效。

- 图片模式使用 `card-renderer`（markdown-it + Shiki + `@yunlefun/ui` + Playwright）在本机渲染 PNG，首次启用前运行 `el-bot agent browser-install`（Linux 可加 `--with-deps`）。
- 支持浅色 / 深色主题、中文无衬线排版、表格与常见语言语法高亮；审批详情、结构化问题与管理 API 结果继续保留原生 Markdown 以便核对和复制。
- 本地预览（无需 QQ 凭据或模型登录）：

```bash
el-bot agent render --card result --theme dark --output ./result.png
el-bot agent render --card help --page 1 --part 2 --theme dark --output ./help-next.png
el-bot agent render --card result --text-file ./result.md --output ./result-preview.png
```

默认上传模式配置（无需公网入口）：

```json
{
  "messageFormat": "image",
  "image": {
    "transport": "upload",
    "theme": "dark"
  }
}
```

上传模式调用官方 `upload_prepare` → 分片 PUT → `upload_part_finish` → `files`，发送 `msg_type: 7` 图片后再发一条带原生按钮的简短 Markdown 操作卡片（全程 `srv_send_msg: false`）。每张占用两次被动回复；剩余预算不足两次时直接回退原生 Markdown。每张 PNG 上限 2 MiB、高度上限 4000 像素；`file_info` 与预签名 URL 不写入日志或状态。

如需自行托管图片，可将 `image.transport` 设为 `"public"` 并提供 `webhookPort` 与 `image.publicBaseUrl`（HTTPS 反向代理转发 `/qq-codex/images/<随机编号>.png`）；图片仅在内存保存 10 分钟，最多 64 张 / 16 MiB。

渲染模块接口与限制见 [图片卡片与渲染模块](/agent/cards)。

### 可以在频道使用吗？

**当前 `el-bot agent` 遥控仅接入本人 C2C 私聊，不接入频道。** 频道自定义 Markdown 需内邀开通，用户使用 `author.id` 而非 C2C `user_openid`，按钮 `enter` 自动发送仅适用于单聊，且被动回复窗口与可见范围均与私聊不同。

## 执行与审批

以下沙箱与终端控制针对 Codex；ACP 程序的权限与取消确认见[在 QQ 中验证](/agent/providers#在-qq-中验证)。

- Codex 使用 `workspace-write` 沙箱、`on-request` 审批策略，默认禁止工具联网。项目白名单约束工作目录。
- 审批参数与文件变更详情支持多页浏览，全部页送达后才能 `/approve`。审批 10 分钟有效，仅批准单次请求，不写入长期规则。
- 额外权限请求、MCP elicitation 和未知工具请求默认拒绝。
- `/stop` 在任务启动阶段也有效；中断轮次后，会通过 `thread/backgroundTerminals/list` 与 `thread/backgroundTerminals/terminate` 逐一终止当前任务跟踪的终端，确认完成后才报告「已中断」。无法确认时标记 `stop-unconfirmed` 并暂停接收新任务。

## 群聊图片识别

私聊完成 `/pair` 后，主人可直接在私聊登记目标群读图权限：

1. 私聊发送 `/group-images probe`，获得 5 分钟有效的采集码。
2. 到目标群 `@机器人 /group-images capture 采集码`（群内不回复，仅采集候选 ID）。
3. 回私聊发送 `/group-images pending`，核对候选 ID 来自本人后执行 `/group-images allow 群OpenID 成员OpenID`。

用 `/group-images list [页码]` 查看、`/group-images revoke 群OpenID` 撤销。也可在本机配置写入 `groupImages`（含 `ownerOpenId` 与 `members: { "<group_openid>": "<member_openid>" }`）并重启生效。

在目标群 `@机器人` 并附 1–3 张 PNG/JPEG/WebP（每张 ≤ 4 MiB）即可识别；模型需支持图片输入（ACP 程序另需声明图片能力）。群内只发送接收提示，结果与审批始终仅在私聊处理。

## 反馈修复与群聊上下文（`/fix`）

- **私聊转发（推荐）**：将群反馈与 1–3 张截图转发给私聊机器人，发送 `/fix [项目名] 反馈内容`。任务在目标项目的新会话运行，反馈与附图被包裹在不可信数据边界内，默认要求先读 `AGENTS.md`、在独立 `git worktree` / 分支修改并创建 Draft PR（模糊需求或大改动先停在方案阶段）。
- **已授权群内 `@机器人 /fix`**：已通过 `/group-images` 登记的群与本人成员身份可直接 `@机器人 /fix [项目名] [反馈内容]`。若机器人订阅 `GROUP_MESSAGE_CREATE`，仅对已登记群在纯内存中缓冲最近消息（最多 20 条、10 分钟过期、不落盘），支持引用反馈或附带 `<group_context>`。审批与结果仍仅走私聊。
- **群内产品答疑**：建议与开发者遥控分离，面向用户群的只读解答交给群聊小云并导入 `packages/persona/examples/xiaoyun-todo-support.md` 人格卡（无工具权限）。

## 消息、状态与重启

- 回复使用 `msg_id + msg_seq`，同一输入最多回复 4 次；不逐 token 刷屏。
- 输出按 UTF-8 字节分页，保存最近 20 个任务、每个最多保留最后 100,000 字符。
- 状态文件权限 `0600`，使用原子替换与单实例锁；勿放入公开目录或目标项目。
- 执行前持久化去重记录；超过 5 分钟的历史输入不作为新任务提交。
- 进程重启将未结束任务标为中断，**绝不自动重放提示词**。
- 异常崩溃残留 `.lock` 时，先读取 PID 确认进程已退出，再手动移除锁文件。

## WebSocket 与 Webhook

默认 `websocket` 通过 `/gateway` 获取网关地址并订阅 `GROUP_AND_C2C_EVENT`，包含心跳确认、退避重连、会话恢复与重鉴权，无需公网入站端口。个人电脑遥控推荐使用 WebSocket，并同步在 QQ 开放平台将事件订阅切换为 WebSocket。

如后台要求使用 Webhook，可配置 `"transport": "webhook"` 与 `"webhookPort": 8788`。服务仅监听 `127.0.0.1:8788/qq/events`，需由自有 HTTPS 反向代理暴露，并校验 AppID、时间戳与 Ed25519 签名；状态落盘后即返回确认，任务在后台继续执行。

## 包结构与验证

```text
QQ 官方 API / Gateway / Webhook
  → packages/qq-sdk
  → apps/qq-codex（绑定、命令、状态、审批）
  → packages/codex（Codex app-server / ACP v1 stdio）
  → 本机 Codex / CodeBuddy / dsh / Antigravity 与选定项目
```

```bash
pnpm build
pnpm typecheck
pnpm typecheck:packages
pnpm test
pnpm lint
pnpm docs:build
```

自动化测试使用本地 HTTP/WebSocket 桩与模拟 JSONL 子进程，不连接真实机器人或消耗模型额度。

协议参考：[Codex app-server](https://learn.chatgpt.com/docs/app-server) · [QQ API 调用](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/api-use.html) · [事件订阅](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/event-emit.html) · [单聊发送](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html) · [回调签名](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/sign.html) · [官方 Markdown](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/type/markdown.html) · [官方消息按钮](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/trans/msg-btn.html)
