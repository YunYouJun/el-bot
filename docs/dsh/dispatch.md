---
title: QQ 派单到云待办
description: 将小云 QQ 私聊或主人群内 @ 反馈经确认后写入云待办个人清单，并配对本机 el-bot runner 自动执行。
---

# 从小云 QQ 私聊派单到云待办

当 QQ 消息由云端 DSH 接收、开发仓库在本机时，可将已有 `el-bot runner` 配对到该 DSH 实例。QQ 负责识别需求与征求确认，本机用已登录的 `ylf-todo` 写入专用个人清单，再由 Runner 领取并运行 `agy` 或 `codex`。同一机器人只运行一个 QQ 接收端。

## 快捷控制台与使用引导

主人私聊发送 `/help`、`/menu`、`/?`、`/帮助`、`/菜单`，或单独发送「帮助」「菜单」，都会打开带快捷按钮的控制台卡片（无按钮权限时回退纯文本）：

- 常用按钮：`任务状态`（`/dispatch status`）、`收件箱`（`/dispatch inbox`）、`新对话`（`/new`，带二次确认弹窗）
- 动态预填按钮（`enter: false`）：如 `实现云待办`（`/fix ylf-todo `）、`分析云待办`（`/plan ylf-todo `）、`记待办`（`/dispatch save `）
- 场景引导与子页：`/help guide`（4 步引导）、`/help all`（完整指令目录）、`/help projects`（已配对项目与别名）
- 无空格短指令（适配 QQ 自定义菜单）：`/status`、`/inbox`、`/retry`、`/discard`、`/guide`、`/projects`、`/shortcuts`

合并转发回执、`/dispatch status`、`/dispatch inbox`、`/create` 与未知指令提示均附带下一步快捷按钮；包含 `https://` `prUrl` 时附带「查看 PR」跳转按钮。连续转发多条聊天记录时，最多独立暂存 16 条（各自保留 30 分钟）；每张转发回执卡会显示 `#短码` 与首行摘要，并通过独立按钮绑定该条转发（`记入收件箱`、`起草分析`、`起草实现`、`放弃暂存` 为回调按钮，`补充后实现` 预填 `/fix <项目> @<短码> `）。

| 转发文本回退操作 | 主人私聊消息 |
| --- | --- |
| 保存指定转发（可附补充） | `/dispatch save @短码 [补充]` |
| 从指定转发起草分析 / 实现 | `/plan 项目 @短码 [补充]`、`/fix 项目 @短码 [补充]` |
| 放弃单条暂存转发 | `/dispatch clear @短码` |

## 群里 `@小云` 接手反馈（仅主人）

仅已绑定主人可在群聊 `@小云` 触发反馈转接（普通群成员消息不受影响）：

- **引用反馈消息**：引用群内最近 24 小时内的纯文本消息并 `@小云 记待办`（可附补充说明）。
- **直接附正文**：`@小云 记待办：...`（也支持 `转派单：…`）。
- **安全边界**：群内绝不直接写入云待办或派单，也不暴露项目名、清单或按钮；小云仅在私聊推送确认卡（`存收件箱` / `取消`），群内只回中性回执。引用缺失、超 24 小时、超过 600 字（拒绝而非截断）或主动推卡失败时，按 fail-closed 提示改用正文或私聊发送 `/dispatch pending` 取回。
- **收件与后续派单**：确认后写入个人收件箱并标记 `source: "group"`；后续从该记录起草时，被引用原文**不会**自动决定目标项目。

## 先记下来，之后再派单

启用独立收件箱后，主人在 QQ 私聊合并转发文字并说「先帮我记一下待办」，或直接发送「帮我记一条待办：…」，小云会把原文与补充写入云待办个人收件箱（无需 Mac 在线，不启动 Agent）。单独转发、引用、普通讨论和模型建议都不能发起写入。

收件回执附带「起草分析」「起草实现」按钮。收件后 30 分钟内追问「直接实现」会自动沿用该条记录进入起草流程；说「先分析并记录到我的云待办」时，小云会尝试做一次无工具初步分析并在备注中与原文分开。

| 操作 | 主人私聊消息 |
| --- | --- |
| 保存最近的转发或草稿 | `/dispatch save` |
| 单独保存指定内容，保留已有草稿 | `/dispatch save 复查小组件的返回路径` |
| 查看最近记录与同步状态 | `/dispatch inbox`、`/dispatch inbox 2` |
| 查看一条原文 | `/dispatch inbox 1234abcd` |
| 立即重试未同步记录 | `/dispatch retry` |
| 查看暂存、草稿与收件同步状态 | `/dispatch status` |
| 从记录起草分析 | `/plan ylf-todo @1234abcd #astra` |
| 从记录起草实现并补充要求 | `/fix ylf-todo @1234abcd #neon 只改 iOS` |

把 `1234abcd` 替换为回复中的八位短码。派单使用收件时的文字快照，不读取后来在云待办中修改的内容。未同步队列最多 100 条；已同步的私聊快照保留最近 50 条供回看、30 天后不再展示（云待办自身不受影响）。

## 在私聊里派单

1. 将群里的文字反馈合并转发给小云（仅暂存正文，不调用模型或建单）。
2. 发送需求（如「帮我处理一下 todo 的实现」）；范围不清时小云会先追问。
3. 核对确认卡里的清单、项目、推荐理由、执行器与模型、操作范围、转发原文与补充要求；可点「换 Codex」「换 Neon」「仅分析」「恢复推荐」（每次变更生成新卡，旧卡失效）。
4. 仅主人在同一私聊点击「确认派单」或发送 `/dispatch confirm 确认码` 才会创建执行任务。每份草稿仅可确认一次。

| 意图 | 主人私聊消息 |
| --- | --- |
| 使用最近一次合并转发 | `/fix ylf-todo` |
| 直接说明需求 | `/fix ylf-todo iOS 桌面小组件增加按最近更新排序的选项` |
| 指定执行器与范围 | `/fix ylf-todo #codex 只改 Android` 或 `/fix ylf-todo #neon 调整布局` |
| 只读分析 | `/plan ylf-todo` 或 `/plan ylf-todo #astra 排查同步冲突` |
| 切换执行器 / 只分析 / 恢复推荐 | `/dispatch switch 确认码`、`/dispatch plan 确认码`、`/dispatch auto 确认码` |
| 取消草稿 / 清空暂存 | `/dispatch cancel 确认码`、`/dispatch clear` |
| 查看连接与任务状态 | `/dispatch status`、`/dispatch status 任务短码` |

## 执行器推荐策略

| 任务 | 默认推荐 | 启用 QQ 专用模型后的执行器 |
| --- | --- | --- |
| 界面、布局、交互、小组件 | `agy` | Antigravity Orchestrator (Neon) |
| 文案、文档、补测试、规则明确的批量改动 | `agy` | Antigravity Orchestrator (Neon) |
| 故障定位、并发问题、数据异常、审查、架构设计 | `codex` | Codex · GPT-6.3 Astra Medium |
| 跨端联动、大型重构、迁移或计费等复杂改动 | `codex`（先只读分析） | Codex · GPT-6.3 Astra Medium |
| 其余明确任务 | 本机 `defaultAgent` | 对应执行器的 QQ 专用模型 |

标签别名：`#agy`、`#antigravity`、`#neon` 指向 Antigravity；`#codex`、`#chatgpt`、`#astra` 指向 Codex（同时出现时以 Codex 优先）。

## 暂停自动领单与中止当前任务

可通过 `ElBot.app` 或 CLI 控制本机 Runner：

- `el-bot runner pause`：暂停自动领单，保持云待办 SSE 与 QQ 派单通道在线。
- `el-bot runner resume`：恢复自动领单并立即对账一次。
- `el-bot runner abort`：中止当前 Agent 子进程组（加 `--pause` 同时暂停领单），并将任务回写到 `waitingOnOthers`。
- `el-bot runner auto-approve on|off`：热切换个人专用清单下 `agy #ai-fix` 的无人值守模式（默认关闭，共享清单禁止开启；只读 `#ai-plan` 始终保持沙箱）。

> `el-bot runner` 与 `el-bot daemon`（企微 / Paseo 本机闭环守护进程，见[本地守护进程](/agent/daemon)）相互独立，按需启用即可。

## 识别、确认与通知规则

- 仅已绑定主人的直接私聊可进入派单流程。自然语言候选使用 DSH 当前模型做无工具结构化分类（超时 10 秒或异常时回退本地规则）；模型无权派单或确认。
- 转发正文与主人补充各限 600 个 UTF-16 代码单元（超限拒绝，不截断）；去掉控制标记、发送者字段、嵌套引用与附件。
- 未确认的内存草稿保留 30 分钟，最多同时保留 16 张独立待确认卡；修改某张确认卡仅会使该卡的旧版本失效，不影响其他待确认卡。`/new`、`/dispatch clear`（无短码）、`/discard` 或重启会清空全部暂存转发和未确认草稿。
- 确认 `ai-fix` 允许在独立 Git worktree 上实现、验证、推送并尝试创建 Draft PR；`ai-plan` 为只读分析。
- 终态主动私聊通知（仅主人私聊）：云端 `dispatch.json` 显式开启 `"notifications": { "proactiveOwner": true, "monthlyLimit": 60 }` 后，超过 4 分钟被动窗口的终态会去重并按月度预算推送一次。直建任务通知需同时配置云端 `notifications.directTodo: true` 与本机 `qq.notifyDirectTodo: true`。
- 终态卡片与云待办深链：云端 `dispatch.json` 显式配置纯 HTTPS `"todoWebOrigin": "https://todo.yunle.fun"` 后，已确认阶段附带「查看待办」按钮。遇卡片拒绝（`304037` / `40034029` / `40034012`）降级纯文本；遇 URL 未加白（`304003`）剥离链接发送一次无链纯文本；遇超时或 `5xx` 保持 `unknown` 不重放；`429` 直接停止；仅显式被动窗口失效码（`40034001` / `40034005` / `40034128`）允许升级主动私聊。

## 配对自托管实例

两端默认关闭派单。先运行 `node -p "require('node:crypto').randomUUID()"` 生成配对 UUID。配置文件权限为 `0600`、父目录 `0700`，勿提交 Git。

云端 `<profile>/el-bot-qq/dispatch.json`：

```json
{
  "appId": "机器人 AppID",
  "owner": "主人私聊 OpenID",
  "channelId": "生成的 UUID",
  "projects": ["ylf-todo"],
  "projectAliases": { "云待办": "ylf-todo" }
}
```

本机 `~/.el-bot/runner/config.json`（合并 `qq` 字段；`projects` 须与云端一致且为本机 `repos` 子集）：

```json
{
  "qq": {
    "sshHost": "现有 SSH 别名",
    "channelId": "同一个 UUID",
    "projects": ["ylf-todo"],
    "modelProfile": "neon-astra-medium"
  }
}
```

### 项目键别名与专用模型

- 本机 `repoAliases`（可通过 `el-bot runner init --repo-alias <alias=repo>` 写入）与云端 `projectAliases` 用于标签平滑迁移；不得使用保留执行器/动作关键词（`codex` / `agy` / `ai-fix` / `ai-plan` / `astra` / `chatgpt` / `neon` / `antigravity` / `orchestrator`）。
- 启用 `qq.modelProfile: "neon-astra-medium"` 后，仅 QQ 确认派单任务按路由使用指定模型（`agy` → `--model gemini-pro-orchestrator-neon`，`codex` → `-m gpt-6.3-astra -c 'model_reasoning_effort="medium"'`）；直建任务沿用原配置。

Runner 通过 SSH 执行固定容器命令连接到 `cloud` profile 的 `el-bot-qq/dispatch.sock`：

```sh
sudo -n docker exec -i --user node el-bot-dsh node /opt/el-bot-dsh/dist/qq-runner.mjs
```

启动与检查：

```sh
node packages/el-bot/dist/cli.mjs runner check --json
node packages/el-bot/dist/cli.mjs runner status --json
node packages/el-bot/dist/cli.mjs runner once --dry-run --json
node packages/el-bot/dist/cli.mjs runner stop --json
node packages/el-bot/dist/cli.mjs runner start --background --json
```

## 可选的云端独立收件箱服务

独立收件服务（`apps/dsh-cloud/todo-inbox`）与 DSH 分容器运行，仅共享 `inbox-bridge/write.sock`，不将 OAuth 会话挂载给 QQ 插件。

```sh
pnpm -C "$TODO" cli:build
pnpm -C "$TODO" server:build
dir=apps/dsh-cloud/todo-inbox
node "$dir/smoke.mjs" "$TODO"
image="el-bot/todo-inbox:$(git rev-parse --short HEAD)-$(git -C "$TODO" rev-parse --short HEAD)"
sh "$dir/build.sh" "$TODO/packages/cli" "$image"
docker save "$image" | gzip -1 | ssh -T "$HOST" 'gunzip | sudo -n docker load'
id=$(ssh -T "$HOST" "sudo -n docker image inspect -f '{{.Id}}' '$image'")
python3 "$dir/prepare.py" "$HOST" "$id"
node "$dir/login.mjs" "$HOST"
ssh -T "$HOST" 'sudo -n /srv/yunlefun/el-bot-dsh/todo-inbox/run.sh check'
ssh -T "$HOST" 'sudo -n /srv/yunlefun/el-bot-dsh/todo-inbox/run.sh serve'
```

验证后在云端 `dispatch.json` 添加 `"inbox": true` 并在空闲时通过 `pnpm dsh:deploy` 切换插件。
