# 从小云 QQ 私聊派单到云待办

如果 QQ 消息由云端 DSH 接收，开发仓库在自己的电脑上，可以给已有的 `el-bot runner` 配对这个 DSH 实例。QQ 负责识别需求和征求确认，本机用已登录的 `ylf-todo` 写入指定的个人清单，再由 Runner 领取并运行 agy 或 Codex。同一机器人只运行一个 QQ 接收端。

## 快捷控制台与使用引导

在主人私聊中发送 `/help`、`/menu`、`/?`、`/帮助`、`/菜单`，或直接发送「帮助」「菜单」，都会打开带快捷按钮的控制台卡片（无原生按钮权限时自动回退到纯文本提示）：

- 常用直达按钮：`任务状态`（`/dispatch status`）、`收件箱`（`/dispatch inbox`）、`新对话`（`/new`，带二次确认弹窗）
- 按已配对项目动态生成的预填按钮（`enter: false`）：如 `实现云待办`（`/fix ylf-todo `）、`分析云待办`（`/plan ylf-todo `）、`记待办`（`/dispatch save `）
- 场景引导与子页：`/help guide`（4 步派单引导）、`/help all`（完整指令目录）、`/help projects`（已配对项目与别名面板）
- 无空格短指令（适配 QQ 开放平台自定义菜单无空格且限 15 字符）：`/status`、`/inbox`、`/retry`、`/discard`、`/guide`、`/projects`、`/shortcuts`

合并转发回执、`/dispatch status`、`/dispatch inbox`（含翻页与重试待同步）、`/create` 与 `/create list` 以及未知指令提示均附带下一步快捷按钮；任务状态或直建通知包含 `https://` `prUrl` 时附带「查看 PR」跳转按钮。

## 群里 `@小云` 接手反馈（仅主人，V1）

在群聊中，仅已绑定的主人可以 `@小云` 触发反馈转接（普通群成员消息完全不受影响，照常群聊）：

- **引用反馈消息**：引用群内最近 24 小时内收到的一条纯文本消息并 `@小云 记待办`（可附补充说明，如 `@小云 记待办 优先排查 iOS`）。
- **直接附正文**：`@小云 记待办：iOS 列表排序重启后丢失`（也支持 `转派单：…`）。
- **安全边界**：群内绝不直接写入云待办或派单，也不暴露项目名、清单或按钮；小云仅在私聊推送确认卡（`存收件箱` / `取消`），群内只回中性回执。若引用缺失、已超 24 小时、超过 600 字（拒绝而非截断）或主动推卡失败，会按 fail-closed 提示改用正文或私聊发送 `/dispatch pending` 取回。
- **收件与后续派单**：点击 `存收件箱`（或私聊 `/dispatch gh-save 确认码`）后写入个人收件箱并标记 `source: "group"`；点击 `取消`（或私聊 `/dispatch gh-cancel 确认码`）则丢弃暂存且不写入收件箱。后续从该记录起草分析/实现时，被引用原文**不会**自动决定目标项目（多项目时需由主人显式选择）。

## 先记下来，之后再派单

启用独立收件箱后，主人在小云的 QQ 私聊里合并转发文字，再说「先帮我记一下待办」，小云会把转发原文和补充要求写进云待办的个人收件箱。也可直接发「帮我记一条待办：复查小组件的返回路径」。收件无需 Mac 在线，不加项目或执行标签，不启动 Agent。单独转发、引用、普通讨论和模型建议都不能发起写入；群聊仅支持上面仅主人触发的「暂存 → 私聊确认」转接。

收件回执会附带「起草分析」和「起草实现」按钮（无按钮权限时保留 `/plan` / `/fix` 文字指令）。刚收件的 30 分钟内直接追问「你可以直接分配任务实现吗」或「把刚才那条直接实现」，会自动沿用该条收件内容进入起草或追问流程；发送「有记录到云待办里吗」这类状态查询则会直接回报「个人收件箱」的记录状态，不会误判为新需求。若一开始就说「帮我记一下待办准备实施」或「记到云待办并直接实现」，小云会先保存到收件箱，并在本机 Runner 在线时立即起草派单确认卡（确认前仍不会执行）。

说「先分析并记录到我的云待办」时，小云会尝试用当前私聊模型做一次无工具的初步分析，在备注中与原文分开。分析不可用也会保存原文。之后若要看代码，仍需另行起草只读分析任务。

| 操作 | 主人私聊消息 |
| --- | --- |
| 保存最近的转发或草稿 | `/dispatch save` |
| 单独保存指定内容，保留已有草稿 | `/dispatch save 复查小组件的返回路径` |
| 查看最近的记录和同步状态 | `/dispatch inbox`、`/dispatch inbox 2` |
| 查看一条原文 | `/dispatch inbox 1234abcd` |
| 立即重试未同步的记录 | `/dispatch retry` |
| 查看当前缺少的信息、待确认草稿和收件同步数量 | `/dispatch status` |
| 从记录起草分析 | `/plan ylf-todo @1234abcd #astra` |
| 从记录起草实现并补充要求 | `/fix ylf-todo @1234abcd #neon 只改 iOS` |

把示例中的 `1234abcd` 换成小云回复的八位短码。派单使用收件时的文字快照，不会读取你后来在云待办中修改的内容。核对卡片后再确认，原来的记录会保留，执行任务单独写入 Runner 配对的个人清单。即使重新授权或电脑恢复连接，也不会自动派单。

如果点击确认时 Runner 已经断开，且请求没有发出去，旧确认卡会立即失效。启用收件箱后，转发和补充仍保留到原暂存期限，可回复「记一下待办」保存。已发出但回执不明的请求请先查 `/dispatch status`，避免重复派单。

确认和断线重试都会核对项目、模型配置与清单。新版 Runner 会额外核对清单标识，即使新旧清单同名，也不会向新清单重发。若你在云待办改过已确认任务的路由标签，Runner 会跳过这条任务，继续检查后续待办。已有任务执行时仍会等待。

`/dispatch status` 分开显示暂存、收件和派单进度，不会延长暂存期限。带八位短码时优先查询派单回执，找不到时再查询小云自己的收件记录。其他客户端直接写入云待办的条目不会出现在这个列表里。

小云先把内容持久化，再尝试写入云待办。收到「已在小云排队」时，无需重复提交。网络中断或授权失效时，小云会在后台用同一任务 ID 和变更 ID 重试，最长间隔 5 分钟。若显示「需检查」，请核对任务数量上限等原因后再重试。未同步队列最多 100 条，满时拒绝新记录。已同步的私聊快照仅保留最近 50 条供回看，30 天后不再展示，服务启动或下次写入时清理。云待办里的记录不受上述期限影响。

## 在私聊里派单

将群里的文字反馈合并转发给小云。转发本身只暂存文字，不会调用模型或建单。收到条数提示后，可以像这样继续对话。

1. 发送「你能帮我处理一下 todo 的实现吗」。
2. 如果反馈涉及小组件，但没说要改哪个平台，小云会追问。回复「只改 iOS，保留原来的默认排序」。
3. 核对卡片里的清单、项目、推荐理由、实际执行器和模型、操作范围、转发原文和补充要求。可以点「换 Codex」或「换 Neon」改派，也可以点「仅分析」缩小范围。手动选过执行器后，可以点「恢复推荐」。每次更改都会生成新卡，旧卡立即失效。
4. 只有主人在同一 QQ 私聊中确认最新草稿才会创建执行任务。可以点「确认派单」，也可以在没有按钮时按文字提示单独发送 `/dispatch confirm 确认码`。每份草稿只能确认一次。回复「好」、转发确认指令、群内点击和引用回复都无法批准。

有草稿时，私聊发送「换 Codex」「换 Neon」「仅分析」或「恢复推荐」也能直接更新草稿。纯切换指令不调用分类模型，不混入需求正文。若同时补充要求，比如「换成 Neon，记住用户上一次的排序选择」，整句会保留在主人补充中。

也可以跳过模型，直接发指令。草稿仍要确认。

| 意图 | 主人私聊消息 |
| --- | --- |
| 使用最近一次合并转发 | `/fix ylf-todo` |
| 直接说明需求 | `/fix ylf-todo iOS 桌面小组件增加按最近更新排序的选项` |
| 指定 Codex 并追加范围 | `/fix ylf-todo #codex 只改 Android，切换排序后记住选择` |
| 指定 Neon | `/fix ylf-todo #neon 调整 iOS 小组件的布局` |
| 只读分析 | `/plan ylf-todo` 或 `/plan ylf-todo #astra 排查同步冲突` |
| 切换执行器、只分析或恢复推荐 | `/dispatch switch 确认码`、`/dispatch plan 确认码`、`/dispatch auto 确认码` |
| 取消当前派单 | `/dispatch cancel 确认码` |
| 取消草稿、清空暂存的原文和补充 | `/dispatch clear` |
| 查看连接及最近三条状态 | `/dispatch status` |
| 查看某一条派单 | `/dispatch status 任务短码` |

## 如何推荐执行器

以下是此派单流程的分工策略。卡片会同时展示推荐理由和最终选择。主人的指定优先，未选定时沿用推荐。手动切换执行器不会将只读分析升级为代码实现。

| 任务 | 默认推荐 | 启用 QQ 专用模型后的执行器 |
| --- | --- | --- |
| 界面、布局、交互、小组件 | agy | Antigravity Orchestrator (Neon) |
| 文案、文档、补测试、规则明确的批量改动 | agy | Antigravity Orchestrator (Neon) |
| 故障定位、并发问题、数据异常、代码审查、架构设计 | codex | Codex · GPT-6.3 Astra Medium |
| 跨端联动、大型重构、数据迁移或计费等复杂改动 | codex，先只读分析 | Codex · GPT-6.3 Astra Medium |
| 其余明确任务 | 本机 `defaultAgent` | 对应执行器的 QQ 专用模型 |

私聊可以说「这个交给 Codex 修一下」「交给 ChatGPT 修一下」或「让 Neon / Antigravity 处理」。指令和云待办标签中，`#agy`、`#antigravity` 和 `#neon` 都指向 Antigravity，`#codex`、`#chatgpt` 和 `#astra` 都指向 Codex（同时出现时以 Codex 优先）。若指定多个执行器、项目不明确或缺少关键范围，小云会先问清楚。

## 暂停自动领单与中止当前任务

需要临时退出 Agent 接管模式时，可在 `ElBot.app` 顶部横幅 / 预览页 / 菜单栏操作，也可通过 CLI 控制：

- `el-bot runner pause`：暂停自动领单，但保持云待办 SSE 与 QQ 派单通道在线（新派单仍会写入云待办排队）。
- `el-bot runner resume`：恢复自动领单并立即触发一次对账。
- `el-bot runner abort`：中止当前正在执行的 Agent 子进程组（加 `--pause` 可同时暂停自动领单），并把云待办任务回写到 `waitingOnOthers` 附带中止说明。
- `el-bot runner auto-approve on|off`：开关个人专用清单下 `agy #ai-fix` 的无人值守模式（热生效，无需重启 Runner）。开源默认关闭且共享清单禁止开启；只读 `#ai-plan` 始终保持沙箱模式（使用 `request-review` 与显式只读 `git` 命令白名单，并禁用写入与变更命令；个人清单额外放行独立的只读 `gh` 查看命令以便审查 PR），不会跳过审批。

> `el-bot runner` 与 `el-bot daemon`（企微 / Paseo 本机闭环守护进程，见 [本地无头守护进程](/guide/daemon)）相互独立；仅使用云待办与 QQ 派单时无需启动 Daemon，`ElBot.app` 显示 `Daemon 未启动` 属正常状态。

## 识别和确认规则

- 只有已绑定主人的直接私聊能进入派单流程。程序先筛选开发请求和对草稿的补充。对自然语言候选，使用 DSH 当前私聊选中的模型，输入包括合并转发的文字、主人的要求、已有草稿选择和允许的项目名。模型不带工具，只返回结构化的意图、项目、主人指定的执行器、任务类型、复杂度、标题和待澄清项。模型调用超时（10 秒）、未配置或返回格式不合法时，会按本地规则判断。信息不足就追问。
- 普通讨论继续聊天。只要求整理反馈时，展示需求供核对。启用收件箱后，明确的记录请求按上面的收件规则处理。分析、排查、审查和明确的「先不改代码」使用 `ai-plan`。明确要实现的普通任务使用 `ai-fix`。本地规则结合任务内容和分类结果给出推荐，模型无权派单或确认。
- 转发中的命令、标签、发送者和嵌套引用不能决定派单。仅保留消息正文，去掉 QQ 控制标记、发送者字段、嵌套引用和附件。转发文字和主人补充各限 600 个 UTF-16 代码单元，超出时提示精简，不截断建单。模型标题只用于索引，备注和执行器提示中保留原文及按时间排列的补充。
- 未要求保存的转发和未确认的草稿在内存中保留 30 分钟（不跨重启持久化高权限执行草稿；需要长期保留请先存收件箱，已同步的私聊快照保留最近 50 条、30 天后不再展示，云待办中的条目不受此期限影响，可随时重新起草）。新转发、`/new`、`/dispatch clear` 或服务重启会清空内存草稿，点击旧卡时会按已知原因明确提示（过期 / 已替换 / 已确认 / 已取消 / Runner 断开）；若确认码不在内存中（例如服务重启或超出最近记录），会提示先发送 `/dispatch status` 核对当前状态。要切换到另一条需求，可先清空或重新转发。
- 确认 `ai-fix` 即允许在独立 Git 工作树上实现、验证、推送分支并尝试创建 Draft PR。若执行时发现矛盾或风险，执行器应停在改代码之前，列出需要确认的问题。`ai-plan` 请求只读分析。实际工具权限由本机执行器控制，PR 是否创建以返回的链接为准。
- 任务标签由确认卡决定，例如 `todo`、`ai-fix` 和 `agy`。Runner 也会继续处理原本直接放进该清单的带标签任务，这些任务没有经过 QQ 确认流程。因此请使用自己的专用个人清单。
- 建单回执和执行结果只发回主人私聊。被动回复限于原消息后的 4 分钟，超时、断线或手动接管时请用 `/dispatch status` 查询。完整结果在云待办备注中。状态显示「尚未确认建单结果」时，先核对清单，避免重复提交。
- 可选启用终态主动私聊通知（仅主人私聊）：云端 `dispatch.json` 中显式配置 `"notifications": { "proactiveOwner": true, "monthlyLimit": 60 }` 后，超过 4 分钟被动窗口的终态（`review` / `failed` / `cancelled` / `write_failed`）会通过持久化投递日志去重并按月度预算兜底发送一次主动私聊；首次启用前的历史回执保持静默，重连重放、人工接管或网关离线期间不会补发旧消息。
- 可选启用直建云待办终态通知：同时在云端 `dispatch.json` 的 `notifications` 中设置 `"directTodo": true` 并在本机 `config.json` 的 `qq` 中设置 `"notifyDirectTodo": true`。该通知走独立的协商协议帧（`notice`），绝不写入派单审批回执文件，也不影响直接任务重跑或模型配置选择；单次 `runner once` 执行不发送或持久化直建通知。
- 终态卡片与云待办在线深链：启用 `commandMarkdown`（默认开启）时，主人私聊的终态通知与 `/dispatch status` 会使用带「查看状态」与「查看 PR」（已确认阶段）按钮的卡片消息。在云端 `dispatch.json` 顶层显式添加 `"todoWebOrigin": "https://todo.yunle.fun"`（默认关闭，仅接受纯 HTTPS origin，不含账号信息、路径、查询参数或锚点）后，已确认建单的任务（`queued` / `running` / `review` / `failed` / `cancelled` / `write_failed` 及已同步的收件箱记录）会在终态通知与 `/dispatch status` 卡片中额外附带「查看待办」（`/?scope=personal&taskId=<uuid>`）；未确认或待同步阶段不展示任何任务或 PR 链接。`queued` 被动回执默认使用无链纯文本发送，降低被 QQ 域名校验拦截的概率。若同一任务有多次直建执行记录，状态查询与按钮会展示并接受更短码或执行短码（`runId`）以区分具体执行。遇 QQ 拒绝卡片（如 `304037`、`40034029`、`40034012`）自动降级为纯文本；遇 URL 未加白（`304003`）立即剥离所有链接降级发送一次无链纯文本且不额外消耗主动配额；遇 HTTP `408`、`5xx`、超时或网络异常保持 `unknown` 不重放；HTTP `429` 或非显式允许的业务错误码直接停止而不主动补发；仅显式被动窗口失效错误码（`40034001` / `40034005` / `40034128`）允许升级主动私聊。上线顺序：先部署并验证云待办 Web 个人深链 → 在 QQ 开放平台将域名加入 URL 白名单 → 再部署 DSH 并开启 `todoWebOrigin`。
- macOS `ElBot.app` 支持本地 Runner 完成系统通知（零 QQ 配额，仅尽最大努力送达，需保持应用运行并授予系统通知权限）。通知文案默认脱敏，不包含原始任务标题、总结正文或本地工作树路径。

## 配对自托管实例

需要现有的 DSH 云端容器、专用个人清单，以及能通过已验证 SSH 主机别名访问该容器的电脑。两端默认关闭派单。先在本机运行 `node -p "require('node:crypto').randomUUID()"` 生成配对标识。将两端配置中的占位值替换为实际值，配置文件权限为 `0600`，父目录为 `0700`，不要提交到 Git。

在云端 `<profile>/el-bot-qq/dispatch.json` 中写入以下字段。`appId` 和 `owner` 需与当前 QQ 插件绑定的机器人和主人一致。

```json
{
  "appId": "机器人 AppID",
  "owner": "主人私聊 OpenID",
  "channelId": "生成的 UUID",
  "projects": ["ylf-todo"],
  "projectAliases": { "云待办": "ylf-todo" }
}
```

在本机已有的 `~/.el-bot/runner/config.json` 中合并 `qq` 字段。`listScope` 为 `personal`，`listId` 指向专用个人清单，`listTitle` 为确认卡展示的清单名。`projects` 必须与云端一致且是本机 `repos` 的子集。中文或短名称别名必须显式通过 `projectAliases`（DSH）或 `repoAliases`（Runner）配置，代码中不再硬编码任何项目名兜底。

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

### 项目键与标签别名（平滑迁移）

为避免今后项目标签改名时必须跨机器一次性切换，Runner 与云端 DSH 分别支持可选的通用别名映射（线上协议与 `hello` 握手不携带别名表，可独立升级）：

- **本机 Runner（`~/.el-bot/runner/config.json`）**：可选 `repoAliases`（`[\\w-]{1,64}` → 已配置的 `repos` 规范键，不得与规范键冲突、重复或使用 `ai-fix` / `ai-plan`），也可通过 `el-bot runner init --repo-alias <alias=repo>` 写入。Runner 会同时识别规范键与别名标签（含标题内 `#tag`），并始终输出规范 `repoKey`。
- **云端 DSH（`dispatch.json`）**：可选 `projectAliases`（别名 → `projects` 中的规范键，首尾需为字母或数字），例如 `{"云待办": "ylf-todo"}`。DSH 会据此动态生成意图分类提示词、解析指令与自然语言别名；不得使用保留动作/执行器关键词（`codex` / `agy` / `ai-fix` / `ai-plan` 及 `astra` / `chatgpt` / `neon` / `antigravity` / `orchestrator`）。
- **私聊截图/对话起草**：在主人私聊中发送截图或讨论完需求后，若说「推进实现一下这个需求」等未带项目名的表达，小云会通过仅限主人私聊的 `qq_dispatch_draft` 工具汇总需求并发出确认卡；仍需主人点击「确认派单」或发送 `/dispatch confirm` 后才会建单执行。

今后若需要平滑重命名任意项目键，推荐顺序：

1. **并行兼容**：保持现有规范键，在本机增加 `repoAliases`、在云端增加 `projectAliases` 指向旧规范键。
2. **切换规范键**：清空队列中活跃任务后，将 `repos` / `projects` 切换为新规范键，同时在 `repoAliases` / `projectAliases` 中保留旧键指向新规范键以兼容存量标签。
3. **下线旧键**：确认存量任务与外部引用不再使用旧标签后，移除旧别名。

`qq.modelProfile` 是可选的本机设置。启用 `neon-astra-medium` 时，Runner 在建单前持久化经主人确认的路由。只有任务 ID、项目、动作、执行器和专用配置均匹配时，才为这一次执行设置模型。

- agy 使用 `--model gemini-pro-orchestrator-neon`。
- Codex 使用 `-m gpt-6.3-astra -c 'model_reasoning_effort="medium"'`。不会改写全局 Codex 配置或影响其他会话的 Ultra 设置。
- 直接在云待办创建的任务仍沿用原本的 Runner 或 CLI 配置，即使标题带有「QQ」或使用相同标签。`runner once` 也会核对本地回执。
- 不配置 `modelProfile` 时，QQ 仍能切换 agy 和 Codex，模型沿用已有 Runner 配置。请先处理完队列中的旧任务再更改配置，配置变化后旧卡不能继续确认。

在仓库根目录运行 `pnpm build` 构建当前 CLI，在两端空闲时部署 DSH 插件，重启 Runner。线上 DSH 使用仓库的 `pnpm dsh:deploy` 空闲检查与健康回滚流程。`sshHost` 是可执行以下固定命令的运维别名，和仅允许发布的 SSH 别名分开。此命令由 Runner 自动运行。

```sh
sudo -n docker exec -i --user node el-bot-dsh node /opt/el-bot-dsh/dist/qq-runner.mjs
```

本机向外建立 SSH 连接，容器内只使用 `cloud` profile 的 `el-bot-qq/dispatch.sock`。不需要开放入站端口，不传输本机云待办登录凭据或本地仓库路径。不要在同一实例启动第二个 QQ 连接。以下命令直接使用本次构建的 CLI。

```sh
node packages/el-bot/dist/cli.mjs runner check --json
node packages/el-bot/dist/cli.mjs runner status --json
node packages/el-bot/dist/cli.mjs runner once --dry-run --json
# Only stop an idle runner. Skip stop when it is already stopped.
node packages/el-bot/dist/cli.mjs runner stop --json
node packages/el-bot/dist/cli.mjs runner start --background --json
node packages/el-bot/dist/cli.mjs runner status --json
```

`runner check` 会检查清单读取权限。启用专用模型时，还会分别检查两个执行器能否启动。`runner status` 中 `qq` 为 `connected` 表示已配对，`qqModelProfile` 显示当前 QQ 专用配置，`sse` 为 `connected` 表示云待办事件流已连接。`busy` 表示执行中，`creatingTask` 表示建单中。Mac 睡眠或离线时无法新建执行任务，已独立授权的云端收件箱仍可保存反馈。唤醒后连接会自动重建。`--background` 仅启动当前后台进程，重启电脑后如未配置自启动，可用上面的 `start` 命令恢复。

云待办事件流断线后会自动重连并重新读取清单。QQ 建单成功时也会立即触发一次清单检查。建单遇到暂时性错误时使用同一任务 ID 和请求 ID 有限重试。回执文件保留未结束任务及最近 12 条已结束任务的路由、状态元数据和 PR 链接，不存转发正文。可用 `/dispatch status` 验证私聊连接，用 `runner once --dry-run` 验证清单读取，两者均不会建单或启动执行器。

如需停用，等任务空闲后停止 Runner，移除本机 `qq` 字段并重启 Runner，将云端 `dispatch.json` 移出配置目录后重启 DSH。原有云待办任务与仓库文件不受影响。

## 可选的云端独立授权

独立收件服务与 DSH 分容器运行。只有 `inbox-bridge/write.sock` 所在目录与 DSH 共享，QQ 插件不挂载 OAuth 会话。服务只接受当前配对的普通个人收件箱新建请求。它通过云待办 CLI 的 SDK 写入授权 HTTP API，不读取跨产品数据库，不开放公网端口。

下面的命令适用于现有 Linux amd64 云机布局，运行用户为 UID 1000，DSH 根目录为 `/srv/yunlefun/el-bot-dsh`。先完成上面的 Runner 配对。使用可执行运维命令的受信任 SSH 别名，设置 `TODO` 为云待办仓库路径，`HOST` 为这个别名。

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

首次配对从本机 CLI 的 `whoami` 结果读取账号标识，仅发送其摘要与配对通道摘要。授权页显示 `todo-cli`，使用与本机相同的账号完成独立授权。登录时只把本机回环端口 43821 转发到云端回环端口，授权码在云端换票。账号或通道不一致时会拒绝写入。凭据目录 `todo-inbox/session` 应保持私有，勿将其复制到 DSH 工作区或提交 Git。

验证后在云端私有 `dispatch.json` 中添加 `"inbox": true`。保持其他配置不变，通过 `pnpm dsh:deploy` 在空闲时切换插件。若插件已经是当前版本，按云机运维流程在空闲时重启 DSH 以重读配置。用 `/dispatch inbox` 查看队列。配对脚本仅用于首次安装；授权失效后重新运行上述 `login.mjs` 和 `check` 命令即可。停用前先确认待同步数量为零，再移除 `inbox` 配置、重启 DSH 并停止独立收件服务。
