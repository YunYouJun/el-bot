# @el-bot/dsh

el-bot 的 DSH 集成包：人物卡 Web 管理页、主人手动接管与定时群发、QQ 任务的人设快照注入，以及私聊／群聊工作区分组。通用人物卡逻辑复用 `@el-bot/persona`；桌面客户端只负责摘要、快捷切换与打开系统浏览器。

当前兼容 DSH `0.2.1-rc.5` / `0.2.2-rc.1`、`@tencent-connect/dsh-qqbot` `0.5.5`。尚未发布到 npm，请构建后使用打包产物安装。

```sh
pnpm --filter @el-bot/dsh build
pnpm --filter @el-bot/dsh pack --pack-destination /tmp/el-bot-dsh-artifacts
```

将本包安装到 DSH profile 可解析的 node_modules，并在 profile 的 `package.json` 的 `dsh.profile.bundles` 增加 `@el-bot/dsh`。插件通过 bundle patch 注册；profile 的 `cordis.patch.yml` 可覆盖实例配置：

```yaml
- id: el-bot-personas
  config:
    profileDirectory: /absolute/path/to/.dsh/profiles/cloud
    title: 小云 Bot
```

配置文件分三层：

- `packages/dsh/cordis.patch.yml`：包内 bundle patch，只负责插入默认插件；不要在这里写 AppID、OpenID 或密钥。
- `<profile>/cordis.patch.yml`：实际实例配置。完整可复制示例见 [`examples/profile-cordis.patch.yml`](examples/profile-cordis.patch.yml)。
- `<profile>/cordis.yml`：宿主合并后的运行配置，不要手改。

profile patch 里的 `- id: el-bot-personas` 用于覆盖 bundle patch 已插入条目的配置；`el-bot-qq-workspaces` 和 `el-bot-qq` 需要显式放进 `insert`。

不要把两台实例指向同一个 profile。库保存在 profile 的 `el-bot-personas/`。通过 DSH 登录后，在侧栏「机器人」→「人物卡」上传 Markdown 文件，从内置精选目录单卡导入 DSH 人设广场，或导入 HTTPS 原文／公开 Git 仓库；预览后显式启用。`#el-bot-personas` 可直接定位面板，认证仍使用 DSH 根路径登录入口。管理页和接口 `/el-bot/personas/` 均校验宿主连接身份，不能绕过登录。

人物卡、手动接管和定时群发页面遵循 DSH 的控件与间距规范。同源 iframe 会同步宿主实际生效的深浅色、语义颜色、字体和圆角，切换宿主主题或自定义配色时无需刷新；独立打开或无法读取宿主时跟随系统主题。主题适配仅用于 DSH Web 插件，小云客户端继续使用各平台原生 UI。

QQ 分组适配的插件路径是 `@el-bot/dsh/qq-workspaces`。沿用现有 `el-bot-qq-workspaces` 条目及 appId、私聊／群聊标题、profileDirectory；启用下文群聊防护时，QQ 插件必须额外依赖 `qqRuntime`。分组通过宿主工作区和会话 fork 接口接管既有会话，保留历史、原模型和私聊白名单；异步迁移等待会话空闲，跳过访问策略已禁止的旧会话。此适配针对已验证的 QQ 插件版本，找不到对应加载器或会话接口时失败，不覆盖原会话。

## QQ 集成

如需将主人的私聊反馈交给本机 agy 或 Codex，可按[从小云 QQ 私聊派单到云待办](../../docs/dsh/dispatch.md)配对已有 Runner。可另行授权云待办收件箱，主人明确要求记录时，Mac 离线也能收件。两项功能默认关闭，每次派单都需要主人在私聊确认。

如需在产品发版后自动合并并通知到指定 QQ 群，见[产品发版自动通知 QQ 群](../../docs/dsh/release-notify.md)。

如需在 QQ 群 `@小云` 时按群绑定的项目进行只读文档与源码答疑，见下文[群聊项目答疑（`/qa`）](#群聊项目答疑qa)。

`@el-bot/dsh/qq` 统一提供官方 QQ 的命令、准入策略、群目录、传输记录、成员印象、手动接管与定时群发。策略类为 `QQPolicy`，配额与会话状态存储为 `QQStateStore`；插件配置和宿主上下文分别使用 `QQSettings`、`QQContext`。所有模块状态保存在 `<profile>/el-bot-qq/`。

`qqRuntime` 是 Cordis 的就绪依赖：QQ 集成完成中间件和工具 guard 安装后才提供它，官方 QQ 插件依赖它来确定连接时机。它不创建另一套对话上下文，会话仍由 DSH 管理；自定义命令通过 `qqCommands` 直接回复。

已有部署升级前，停止唯一接收进程，在 profile 目录执行 `test ! -e el-bot-qq && mv el-bot-security el-bot-qq`，将配额、去重、会话绑定、群资料、接管租约、传输记录、成员印象和定时任务整体迁移。随后使用 `el-bot-qq` 条目和新导出路径更新私有 profile，再重建并启动。新版本仅读取新目录，不提供旧入口或自动回退。

## 群聊防护

`@el-bot/dsh/qq` 为固定版本的官方 QQ 入口提供程序级限制。需要 DSH `0.2.1-rc.5` / `0.2.2-rc.1`、QQ 插件 `0.5.5`、SDK `1.0.5`；缺少单调工具拦截接口或版本不符时停止加载，QQ 入口因缺少依赖而不能连接。此模块不用于 `apps/qq-codex` 的旧 C2C 遥控入口。

```yaml
- id: im-qqbot
  inject: [qqWorkspaceGrouping, qqRuntime]
  config:
    requireMention: true
    access:
      c2cMode: allowlist
      c2cAllow: [OWNER_C2C_OPENID]
      groupMode: open
- insert:
    - id: el-bot-qq
      name: '@el-bot/dsh/qq'
      config:
        appId: YOUR_APP_ID
        ownerOpenId: OWNER_C2C_OPENID
        profileDirectory: /absolute/path/to/.dsh/profiles/cloud
```

完整的 profile 配置（含 `im-qqbot`、分组适配、人物卡和定时群发）见 [`examples/profile-cordis.patch.yml`](examples/profile-cordis.patch.yml)。云端部署另需在 `im-qqbot.inject` 增加 `qqRuntimeHealth`。

使用真实 OpenID 的配置只保存在私有 profile。`ownerOpenId` 必须与现有私聊唯一白名单相同；群成员 OpenID 不用于认领主人。群聊天不设白名单，机器人加入的群均可聊天；接收范围仍由 QQ 群设置决定。云端另需保留 `qqRuntimeHealth` 依赖。

QQ 集成没有群白名单或群接入模式开关，并将官方 QQ 插件的 `access.groupMode` 固定为 `open`。升级时删除 `el-bot-qq` 条目的旧群接入配置及 QQ 插件的旧群列表配置。主人私聊认证、群聊工具禁用、按群隔离、限流与被动回复限制继续生效；`runtime.json` 的 `groupMode` 固定记录为 `open`。

群读图是独立权限。运维在 `<profile>/el-bot-qq/group-images.json` 设置版本 `1`、本实例的 `appId`、主人 C2C OpenID（`owner`）、已配置的视觉模型 `provider` 和 `model`，以及 `grants`（每项含 `group`、`member` 和可选的 `mode`）。文件权限为 `0600`，缺省时关闭。只有名单里的成员能在对应群触发读图。可以同一条消息里 @ 机器人并附图；如果 QQ 会向机器人投递未 @ 的群消息，也可以先单独发图，再在两分钟内用另一条消息 @ 机器人提问。单独发图不触发回复，后发的提问只会带上同一成员在本群最近发的一张图。也可以在 QQ 里引用自己在本群发的原图并 @ 机器人，程序会按引用查找那张图，可重复引用。只查在当前授权下收到、已建立索引且在配置时限内的原图，默认最多回查 24 小时。`mode: "group"` 会把图片加入当前群会话，回复在群里可见，群友可继续 @ 追问，直到会话换新。该会话使用已配置的视觉模型，单轮最多 1536 tokens。没有 `mode` 的已有授权沿用 `"private"`：群里只显示回执，主人私聊 `/group-images result` 看结果。两种模式都没有群内工具和审批。

机器人收到符合授权范围的群图时尝试下载原图，缓存于 `<profile>/el-bot-qq/group-image-cache/`（目录 `0700`、文件 `0600`），重启后可继续引用。缓存本身不会把图片送给模型。主人私聊发送「查看群图缓存」可查看当前值；发送「把群图缓存改成 48 小时」或「把群图缓存总容量改成 256 MiB」可申请修改。收到卡片后核对前后值，点击「同意修改」立即生效，无需重启。确认有效期 10 分钟；新申请会使旧卡片失效。QQ 不支持卡片时，可按私聊提示用确认码明确确认。群聊和其他账号不能查看、修改或确认。也可用 `/group-images cache show` 查看，或用 `/group-images cache set 参数 值` 修改任一项（开关值用 `on` 或 `off`）。

在私有 `<profile>/cordis.patch.yml` 的 `el-bot-qq.config.groupImageCache` 中可设置启动时的基础值。主人确认的字段单独存于 `<profile>/el-bot-qq/group-image-cache-settings.json`，优先于 YAML；未确认过的字段继续使用 YAML 或下面的默认值：

| 选项             | 默认值 | 作用及允许范围                                                                            |
| ---------------- | ------ | ----------------------------------------------------------------------------------------- |
| `enabled`        | `true` | 是否读取和保存群图缓存。设为 `false` 后仍可用有效的 QQ 链接读图，已有缓存按清理规则到期。 |
| `ttlHours`       | `24`   | 按原消息时间计算的缓存保留时长和引用回查窗口，1–168 小时。                                |
| `maxImageMiB`    | `4`    | 单张图片可缓存的大小，1–4 MiB。通过 QQ 链接直接读图仍最多 4 MiB。                         |
| `maxMiB`         | `128`  | 全实例图片缓存容量，1–1024 MiB。                                                          |
| `maxEntries`     | `512`  | 全实例可缓存的图片数量，1–2048 张。                                                       |
| `cleanupMinutes` | `5`    | 定期清理间隔，1–60 分钟。启动和写入时也会清理。                                           |

大小和时间选项必须是整数。达到容量或张数上限时先删最早的图片；收紧限制后立即按新限制清理。清理只处理缓存目录，不影响聊天记录、授权和已进入会话的图片。YAML 有误时记录原因，基础设置回退为停用缓存和默认清理规则；已保存的覆盖设置损坏时保留原文件，回退到基础配置并暂停修改。私聊和审批继续工作。缓存未命中时仍尝试原 QQ 链接，若链接也已失效则需重发。没有收到或链接已经失效的旧图无法补存。

主人可以在目标群用 QQ 的 @ 功能同时选择小云和一位群友，发「给他开读图」，小云会尝试向主人私聊发送确认卡。卡片正文显示 QQ 提供的群名和昵称。底部用引用样式显示 OpenID 尾号；没有名称时显示完整 OpenID，供核对。核对可见范围后，点击「同意授权」或「取消」。小云在私聊回复处理结果，只有授权保存后才显示「已同意」，群里不另发结果。如果 QQ 拒绝主动私聊，在私聊发一次 `/group-images pending` 就能打开确认卡；QQ 若也不支持按钮，会返回文字确认指令。只有 QQ 事件提供可核对的被 @ 成员身份时，才会生成待确认项；昵称、手打的 @ 和 @ 全体都不能用于授权。确认卡从发起起 10 分钟有效，只有主人私聊确认才会生效。

也可以在私聊用 `/group-images allow 群ID 成员ID` 或「请给群 群ID 的成员 成员ID 开放读图」准备群内授权。希望结果仅主人可见时，用 `/group-images allow 群ID 成员ID private`。QQ 没有带上目标身份时，私聊发送 `/group-images probe`，让目标群友在该群 @ 小云并发送采集指令，再私聊用 `/group-images pending` 核对。采集本身不授权。`/group-images list` 查看授权，`/group-images revoke 群ID 成员ID` 停止接收该成员之后发的图片。已经进入群会话的图片和回答随现有会话保留。

如果已绑定的主人在某群有群内读图权限，可以私聊发送 `/group-images quote-others 群ID on` 并确认，允许主人在该群引用其他成员发的新图并 @ 机器人读图，包括未获读图授权的成员发的图。原图必须是启用后机器人实际收到的群消息，可按上述规则缓存。只有主人实际引用时才会把其他成员发的图交给模型；其他授权成员仍只能引用自己发的图。结果和追问在该群可见。私聊发送 `/group-images quote-others 群ID off` 关闭；关闭后旧缓存不能绕过权限，也不会删除已经进入群会话的内容。

群里所有成员（包括主人）只能聊天。程序在历史缓存、附件下载、斜杠命令之前检查身份与目标，所有群管理命令和交互按钮都被拦截；主人仅在已绑定的 C2C 私聊中使用工具、管理与审批。群聊隐藏工具定义，同时通过宿主单调 guard 拒绝真实执行，不能用提示注入、PTC、未知工具、后续审批或新增插件放行。符合授权范围的图片可在收到时缓存；只有授权成员 @ 小云提问时，才会把当前或关联的图片交给模型。

主人私聊另注册 `qq_group_member_impression` 工具，用于按群名或群 OpenID、成员昵称或发送者 OpenID 列出、读取、记录和清除小云对群成员的短印象。工具执行时再次确认当前 agent 属于已认证主人私聊，群聊、其他 QQ 对象和普通会话一律拒绝；印象只进入客户端成员详情，参与不了群聊授权，也不会被注入群提示。成员身份以群事件的 `member_openid`（入站字段 `senderId`）为唯一键：同一 AppID 下按当前实测该值可跨群识别同一用户，因此群 A 记录的印象可被群 B 的成员详情读取；群历史、成员列表、会话绑定和权限仍按 `group_openid` 隔离，且该身份不跨机器人使用。记录保存于 `<profile>/el-bot-qq/member-impressions.json`，目录 `0700`、文件 `0600`，单条最多 280 字符；不随群历史清理或会话轮换删除。每次变更后同步生成 `member-impressions.md` 可读镜像，按群列出成员、发送者 OpenID、印象与更新时间；同一成员可出现在多个群，但 JSON 只保存一份全局印象。Markdown 只是 JSON 的投影，直接编辑不会回写。

群聊不读取宿主 AGENTS、技能和工作区提示，只保留群聊约束及已启用的人物卡；私聊沿用原有提示和工具。引用索引包含 AppID、会话类型和 peer 摘要，防止不同群或私聊相同编号串读。普通历史缓存按群保存，最多 6 条，每条截至 512 字符；当前 @ 消息最多 2000 字符。首次接管旧群会话会新建空会话，历史留档；每 12 次模型请求再次换新，限制长期上下文增长。认证 Web 直接恢复的群会话同样禁止工具，未准入 QQ 管理器前不允许模型请求。

默认限额：每人每群每分钟 4 次、每群每分钟 12 次、实例每分钟 40 次触发；每群 24 小时 200 次、实例 24 小时 1000 次触发。实际模型请求另计同样的 24 小时上限，每轮只允许一次，输出最多 512 tokens。窗口从首次计数起算。忙碌群不排队，限流静默丢弃；未 @ 的背景消息另限每群每分钟 30 条、实例 60 条。回复仅允许原群原消息的被动纯文本，4 分钟内最多 2 条，每条最多 1200 字符，不带按钮、群提及或文件。

配额、消息去重和安全会话绑定保存在 `<profile>/el-bot-qq/state.json`，目录 `0700`、文件 `0600`，原子提交后才执行。它只含摘要、计数和会话 ID，不保存正文与凭据；进程重启保留配额，损坏或写失败拒绝准入。同目录 `runtime.json` 在受保护的 SDK 开始连接时记录安装状态、PID 和时间，应与本轮 `cloud-boot.json` 及连接健康一起核对。每实例只运行一个接收进程，不能让多个进程共享该 journal。旧会话日志依旧属于 DSH 历史，背景缓冲的 24 小时有效期不代表历史日志自动删除。

小云、大肥鱼的群聊表达边界分别见 `packages/persona/examples/xiaoyun.md` 与 `dafeiyu.md` 的补充节；它们不替代程序权限。变更主人需通过已认证的管理端修改私有配置并重载，不能在群里自助授权。

## 群聊项目答疑（`/qa`）

`@el-bot/dsh/qq` 支持按 QQ 群绑定多个 Git 项目，群友 `@小云` 提问时自动检索只读文档（`README`、`FAQ`、`CHANGELOG`、`docs/`）并按需做有界源码分析（支持引用最近 24 小时内的群聊消息追问），全程不依赖本机 Mac 在线。

### 主人私聊管理指令与 AI 工具

主人私聊同时注册了 `qq_project_qa` 工具（群聊仍严格禁用全部工具）：可直接用自然语言让小云查询状态、列出已记录群、登记/修改/移除项目、绑定或解绑群、触发同步或干跑测试，也可使用下列确定性斜杠指令。

| 指令                                         | 说明                                                                               |
| -------------------------------------------- | ---------------------------------------------------------------------------------- |
| `/qa add <标识> <HTTPS仓库> [ref] [显示名]`  | 登记项目并立即拉取裸仓库建立文档与文件索引                                         |
| `/qa alias <标识> <别名1,别名2\|clear>`      | 配置项目别名（如 `todo,云待办`）辅助路由与群内绑定                                 |
| `/qa desc <标识> <简介\|clear>`              | 配置项目简短说明供多项目选择与规划器参考                                           |
| `/qa mode <标识> <docs\|hybrid\|code>`       | 设置答疑深度：`docs` 仅查文档、`hybrid` 分级文档/源码（默认）、`code` 始终结合源码 |
| `/qa bind <项目[,项目2]> <群OpenID>`         | 为指定群绑定一个或多个项目（单群最多 8 个）                                        |
| `/qa unbind <项目> <群OpenID>`               | 从指定群解绑项目                                                                   |
| `/qa sync [项目]`                            | 手动立即同步指定项目或全部项目                                                     |
| `/qa status` / `/qa projects` / `/qa groups` | 查看同步状态、项目清单与已记录群 ID                                                |
| `/qa test <群OpenID> <模拟提问>`             | 干跑诊断命中的层级、项目、文档片段与源码路径                                       |
| `/qa remove <标识>`                          | 移除项目并清理关联群绑定与裸仓库缓存                                               |

### 群内快捷发起绑定（仅主人）

已绑定的主人可在目标群发送 `@小云 绑定项目 ylf-todo`（支持别名，解绑为 `@小云 解绑项目 ylf-todo`）。程序不会在群里直接生效，而是向主人私聊推送确认卡（`同意绑定` / `取消`，10 分钟有效）；若主动推卡失败，可私聊发送 `/qa pending` 打开确认卡或 `/qa confirm <确认码>` 确认。普通群成员无法发起或确认绑定。

### 分级模式、同步与私有仓库

- **配置与缓存**：保存于 `<profile>/el-bot-qq/project-qa.json`（`0600`），裸仓库缓存于 `<profile>/el-bot-qq/project-qa-repos/<projectId>.git`（`0700`），GitHub HTTPS 仓库优先通过 `api.github.com` 同步并将只读索引缓存于 `<projectId>.gh-cache.json`（`0600`；直连 `github.com` 受限环境下同样可用，失败时自动回退裸仓库 `git fetch`），重启后无需联网即可立即复用缓存索引。默认每 60 分钟自动后台增量同步（可在项目配置中用 `syncIntervalMinutes` 设为 5–1440 分钟）。
- **私有 HTTPS 仓库**：在项目配置中设置 `tokenEnv`（仅允许 `GITHUB_TOKEN`、`GH_TOKEN` 或 `EL_BOT_QA_*` / `QA_GIT_*` 前缀环境变量），令牌仅通过 `git fetch` 子进程的 `GIT_CONFIG_COUNT` 请求头注入，不写入命令行参数、磁盘或日志。
- **安全边界**：群聊模型保持 `tools: []` 与单调工具拦截不变，所有 Git 拉取、检索与片段裁剪均由程序在无工作区检出的裸仓库上确定性完成；生产仓库仅允许公网 HTTPS（拦截本地与内网地址、凭据 URL、符号链接与子模块）；内置不可覆盖的敏感文件排除清单（`.env*`、`*.pem`、`*.key`、`secret*`、`credential*`、锁文件与二进制等）及令牌脱敏；Tier 2 源码检索受持久配额保护（每群每分钟 6 次、每群每天 60 次、全局每天 200 次），超限后自动降级为 Tier 1 文档答疑；引用上下文以 `<project_reference untrusted_data="true">` 隔离注入。

## QQ 指令

`@el-bot/dsh/qq` 在官方 QQ 插件和模型之前安装确定性指令路由。私聊里的 `/help`、`/ping`、`/restart` 以及 Cordis 插件注册的命令会直接回复，不经过模型；`/new`、`/compact`、`/model`、`/preset`、`/stop`、`/bot-help`、`/bot-ping`、`/bot-version`、`/bot-me`、`/bot-status` 继续交给 `dsh-qqbot` 处理。未知的 `/xxx` 会收到「未找到指令」，不会落入普通聊天或触发模型。

`/restart` 仅在容器或显式 `DSH_RESTART_SUPERVISED=1` 的受管进程中可用。它先确认没有运行中的会话；有任务时发送 `/restart force` 才会中断并重启。回复完成后通过 DSH `appExit` 优雅退出，由 `restart: unless-stopped` 拉起。

`/help` 默认使用 QQ 单聊自定义 Markdown（标题、粗体、列表、引用和分隔线）展示，不依赖模型；机器人没有 Markdown 权限、平台拒绝或旧客户端无法渲染时自动回退纯文本。可将 `el-bot-qq` 条目配置中的 `commandMarkdown` 设为 `false` 始终使用纯文本。自定义指令返回普通字符串时仍按纯文本发送，只有显式返回 `{ markdown, text }` 或调用 `replyMarkdown()` 才启用富文本，避免把外部内容意外变成链接或图片。

QQ 后台的指令面板只负责客户端展示和点击输入，`only_admin` 是界面标记，不是安全边界。真正的身份判断来自 QQ 传输层的 `user_openid`：当前只有已认证主人的 C2C 私聊能进入指令路由。群聊中的斜杠指令仍然全部拦截，`only_admin`、群名片、引用文本和消息里的自称都不能提升权限。发送 `/bot-me` 可以核对 OpenID。

主人可以用 [`/create` 创造模式](../../docs/dsh/index.md#qq-create) 起草快捷指令、固定回复和群图缓存设置。确认后立即生效。快捷指令以数据保存在 `<profile>/el-bot-qq/shortcuts.json`（权限 `0600`），只对主人私聊生效；系统和插件已有指令优先。创造模式不加载自定义代码。

其他 DSH 插件通过 `qqCommands` 服务注册命令，API 与 el-bot 的链式写法一致：

```ts
import type { QQCommandRegistry } from '@el-bot/dsh/qq'

export const name = 'example-command'
export const inject = ['qqCommands']

interface CommandContext {
  get: (name: 'qqCommands') => QQCommandRegistry
  effect: (install: () => () => void, label?: string) => unknown
}

export function apply(ctx: CommandContext) {
  ctx.effect(() => {
    const commands = ctx.get('qqCommands')
    const command = commands.command('echo')
      .description('原样返回参数')
      .usage('/echo <文本>')
      .example('/echo hello')
      .alias('repeat')
      .scope('c2c')
      .permission('owner')
      .action((args, command) => args.length
        ? args.join(' ')
        : command.replyMarkdown('### 用法\n\n发送 **/echo 文本**', '用法：/echo 文本'))
    return () => command.dispose()
  }, 'example-command.echo')
}
```

`ctx.effect()` 的清理函数绑定本次注册；插件卸载或重载时，`echo` 与别名 `repeat` 会同时从路由和帮助中消失，重新挂载后再恢复。不要只保存 builder 而不返回 `dispose()`，否则热重载会留下旧 action。也可以直接调用 `command.dispose()` 显式注销。

这与 `el-bot` 主框架绑定 `Bot` 实例的 `ctx.command()` 不同；DSH 运行时通过 `qqCommands` 提供同风格的链式注册。命令定义不接受 YAML 中的任意代码，避免把配置读取变成远程执行入口。

`commands.directory()` 返回一次性的结构化快照，每条命令只出现一次，包含 `source: 'local' | 'delegated'`、`scope`、`permission`、`hidden` 与公共帮助元数据；别名不会单独成项。`help()` 和 `helpMarkdown()` 使用同一份注册与查找结果，读取目录不会执行 action。当前只作为离线面板目录输入，不访问 QQ 后台接口。

命令默认 `scope('c2c')`、`permission('owner')`。`scope` 可选 `c2c`、`group`、`all`；当前群聊入口会在调用自定义命令前拦截，所以 `group` 和 `all` 尚不能在群里执行。`permission` 可选 `owner`、`group-admin`、`everyone`；在 C2C 私聊中 `group-admin` 会被拒绝，`everyone` 仍受主人 C2C 白名单限制。返回值可以是字符串、`{ markdown, text }`、它们的数组或 `Promise`，也可以调用 `context.reply()` / `context.replyMarkdown()` 分条回复；回复会移除 `<qqbot-*>` 控件标记和群提及，并限制为 1600 字符。异常只回复通用错误，不把上游原始错误或凭据发给 QQ。

指令消息按 `messageId` 持久去重，QQ 重投不会重复执行；主人正在手动接管时，自动指令、命令回复和模型输出都不会执行。后台建议只放实际可用的 10 个入口：`/help`、`/ping`、`/new`、`/compact`、`/model`、`/preset`、`/bot-status`、`/stop`、`/bot-help`、`/bot-version`。不要把 `apps/qq-codex` 的 `/run`、`/result`、`/projects`、`/review`、`/steer`、`/threads` 混入此实例面板，它们属于另一套 C2C 遥控入口。

## 主人手动接管

通过原有 DSH 登录入口进入，在侧栏「机器人」→「手动接管」（`#el-bot-manual` 可直接定位）打开。页面和 `/el-bot/manual/api` 沿用宿主的主人 Cookie、Host 与 Origin 校验，不开放 QQ 指令或模型工具入口。未加载 `@el-bot/dsh/qq` 时不会显示此视图。原生 App 通过已配对设备的受限接口复用同一接管服务，见[原生群聊与接管](../../docs/dsh/companion.md#qq-群聊视角与原生接管)。

1. 选择允许聊天的已绑定会话，点击「暂停自动回复并接管」。默认 10 分钟，可选 5、10、30 分钟；API 接受 30 秒至 30 分钟。
2. 等待当前任务取消、流式回复停止及在途请求结束。暂停仅作用于选中的群或主人私聊；该会话的新消息不进入模型、命令或审批处理，只在控制页内存中保留最近 10 条文本，每条最多 2000 字符。
3. 选择「主动发送」或「回复最近消息」，输入最多 1200 字符原文，点击「发送」直接发出，无须逐条预览或二次确认。正文不调用模型、不裁剪、不转换 Markdown，以 QQ `msg_type: 0` 发送；QQ 客户端的最终展示由平台决定。
4. 点击「结束接管」，或等待超时。关闭网页不会立即结束接管。之后的新消息恢复原有自动回复策略；暂停期间的消息不补发给模型，接管前的旧回复和没有新消息／互动事件依据的延迟主动输出会被拦截。已经提交给 QQ 的消息无法因结束接管而撤回。

手动发送始终检查当前会话权限、机器人连接、接管租约、会话绑定和配额。每会话每分钟最多 4 次手动发送，并共用每群每分钟 12 次、每群 24 小时 200 次、实例每分钟 40 次／24 小时 1000 次的配额；主人私聊另有每分钟 12 次／24 小时 200 次上限。被动发送只使用最近符合条件的消息，4 分钟内最多 2 次，不会因失效悄悄改成主动发送。

点击发送后，客户端自动取得绑定目标、会话、原文、发送方式和租约的发送凭据，2 分钟内有效，无须展示预览。同一凭据只提交一次；网络超时或缺少消息 ID 的回执标为「结果未知」，刷新及进程重启都不会自动重发。可重试同一次请求以读取回执；请先在 QQ 内确认结果，再点击「已核对 QQ，保留原文」解除待确认状态，决定是否新建发送。

租约与发送回执持久化到 `<profile>/el-bot-qq/manual.json`（目录 `0700`、文件 `0600`）。回执仅保留最近 24 小时的正文摘要、目标摘要、状态、时间和平台消息 ID，不保存正文；预览与最近消息只在内存中。重启继续执行尚未到期的接管，未完成发送改为结果未知；损坏或写失败会停止接管能力并拒绝相关自动输出。该功能仍要求每实例单一接收进程。

## 定时群发

### 主人私聊提醒

主人在私聊或原生客户端中创建的 DSH 原生 `schedule` 提醒，与下文的定时群发使用不同的调度器。原生任务的 `lastDelivery` 仅证明提醒进入 DSH 会话并完成持久化，不是 QQ 发送回执。

QQ 插件会在闲置 30 分钟后回收内存会话。`@el-bot/dsh/qq` 通过 `schedule/resolve-agent` 为当前绑定的主人私聊恢复 QQ 发送绑定，再交由原生调度器执行；恢复经过原有 QQ 身份准入，不复用过期的被动回复 ID。群聊、其他私聊和旧会话不获得此恢复能力。手动接管期间拒绝执行，绑定发生变化时明确失败。本轮 `runtime.json` 的 `ownerRemindersEnabled: true` 表示适配已安装，实际 QQ 发送仍受连接状态与平台权限约束。

### 群发任务

主人可以在「机器人」→「定时群发」（`#el-bot-schedule`，页面 `/el-bot/schedule/`）创建到点发送的任务。页面和 `/el-bot/schedule/api` 只接受通过 DSH 登录的主人 Cookie、Host 与 Origin 校验；任务不会注册为模型工具，群成员、群内提示注入和审批按钮都不能创建、修改或触发任务。每个实例最多 24 个任务，每个群最多 4 个。

任务支持三种内容：

- **固定文本**：主人输入的 1–1200 字符原文，原样发送，不调用模型。
- **AI 群聊总结**：读取最近 1–168 小时、最多 20–500 条群内文本，用 `ctx.llm` 生成 500 字以内的摘要。默认复用该群会话当前选择的模型；也可在安全插件配置中用 `summary.provider`、`summary.model` 指定兜底模型。模型不可用、生成失败或窗口内没有消息时，本次不发送，只在任务记录里留下错误。
- **规则统计**：不调用模型，只统计消息数、活跃成员和最近发言。

每个任务都可以先点「预览」生成这一次会发送的原文，预览不会提交给 QQ；确认后再点「立即执行」，或等待计划时间触发。AI 总结每次生成可能不同，预览结果不缓存。

AI 总结会把窗口内的群文本发送给该群当前选择的模型提供方。它不进入群会话历史，不向模型开放工具，也不会把摘要原文写入运行回执；如果群内容不适合发送给该提供方，请改用「规则统计」或固定文本。

```yaml
- id: el-bot-qq
  config:
    appId: YOUR_APP_ID
    ownerOpenId: OWNER_C2C_OPENID
    profileDirectory: /absolute/path/to/.dsh/profiles/cloud
    timezone: Asia/Shanghai
    summary:
      provider: deepseek-api
      model: deepseek-flash
      maxTokens: 800
      timeoutMs: 30000
```

`summary.provider` / `summary.model` 必须与宿主 `llm-pi-ai` 中已配置的 provider 和模型 ID 一致；不同实例可以使用 TokenLink、OpenAI 或其他提供方。完整 profile 示例见 [`examples/profile-cordis.patch.yml`](examples/profile-cordis.patch.yml)，其中 `summary` 以注释形式给出。

调度按 `timezone` 的墙上时间计算，默认 `Asia/Shanghai`。任务按本地时间中的星期和 HH:mm 触发，同一分钟只执行一次，重启后不会重复补发；机器人离线时记录「离线跳过」，恢复连接后不会在非计划时间补发。任务和 24 小时内的运行回执保存在 `<profile>/el-bot-qq/scheduled.json`（目录 `0700`、文件 `0600`），固定文本会随任务配置保存，回执只保存任务 ID、状态、时间、错误码和平台消息 ID，不保存正文。

定时发送复用主人手动接管的主动发送通道与配额：每会话每分钟最多 4 次，并共用每群每分钟 12 次、每群 24 小时 200 次、实例每分钟 40 次／24 小时 1000 次的限制。发送失败不会自动重试，也不会改发到其他群；QQ 群关闭「允许主动发送」时记录平台错误 `40034105`。主人正在手动接管某个群时，该群的自动输出仍处于暂停状态，定时发送会被拦截并记录失败；结束接管后按后续计划继续。

上线前检查：

1. `im-qqbot.inject` 包含 `qqRuntime`，且 `el-bot-qq` 已插入。
2. 目标群已选择模型，或 `summary.provider` / `summary.model` 已配置且可用。
3. `runtime.json` 包含 `scheduledEnabled: true`。
4. 目标群允许主动发送；否则回执记录 `40034105`。
5. 通过 DSH 登录能打开 `/el-bot/schedule/`，未登录访问 API 被拒绝。

### QQ 平台发送权限

官方 [消息 API 概述](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html) 支持主动消息；目标好友或群可关闭「允许主动发送」，此时发送失败。主动发送不是绕过平台授权的通道。[群聊发送接口](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_messages.post.html) 与 [私聊发送接口](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html) 均支持纯文本；群聊错误 `40034105` 表示没有主动发送权限。平台窗口与额度高于本模块限制时，仍使用本模块较小上限。

上线前应在 QQ 后台核对对应 AppID、认证和在线状态，并在目标会话核对其主动发送开关。控制页最初显示「主动发送权限待回执核验」，只根据真实发送回执显示最近成功或被拒；成功一次不代表权限永久有效。

## 模型与人物卡

Web 宿主通过 `sessionProjections` 的 `modelSelection` 同步模型选择：输入框模型菜单的选择优先于 QQ 恢复参数，并写回该 QQ 会话的持久偏好；QQ `/model` 分支也更新同一投影。适配监听器随 agent 释放，已替换的旧 agent 不再回写偏好。OpenAI Key 的添加和客户端切换步骤见 [`apps/dsh-cloud/README.md`](../../apps/dsh-cloud/README.md#openai-api-与客户端切换)。

人物卡仅在 QQ `getOrCreate` 任务准入时固定。切换后，空闲的旧角色会话按 QQ `/new` 方式创建新会话，旧历史保留；正在运行的任务保持原快照。选择和会话绑定都持久化，重启后仍能判断是否需要新会话。人设以普通上下文加入 `system-prompt/assemble`，不更改 AGENTS、工具、审批和普通 Web 会话。

精选目录静态打包自 [`huaizhuanghub/dsh-persona-repository`](https://github.com/huaizhuanghub/dsh-persona-repository)，审核基线为 commit `bf402d0`，当前 7 张卡。目录运行时不会请求上游 manifest；每张卡展示作者和自身许可证，单卡导入复用公开 Git 流程，默认引用 `main` 并记录实际 commit。导入后只进入预览，不自动启用。「检查更新」会重新读取来源。上游同名的 `dafeiyu` 未列入精选目录，以免覆盖内置的 whyever77 适配版本。

客户端通过已认证 SSH 执行随包构建的 `dist/cli.mjs --profile cloud` 读取摘要；仅开放 `--use <id> --revision <sha256>`、`--disable` 这两种修改，不接收任意远程命令。小云、大肥鱼示例及许可证见[人物卡指南](../../docs/dsh/personas.md)。
