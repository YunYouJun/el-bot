# 小云 Bot 云端运行

DSH Web、官方 QQ 插件和自动分组适配放在同一个独立容器中。当前固定 DSH `0.2.2-rc.1`、QQ 插件 `0.5.5`，复用个人云机的 Docker，不修改其他站点。

## 桌面与 Web 的分工

| 桌面客户端                                | 云端 DSH Web                       |
| ----------------------------------------- | ---------------------------------- |
| 菜单栏／托盘驻留、关窗与唤起              | 常驻 QQ 连接与模型执行             |
| 打开 QQ、Codex、CodeBuddy、DSH 等本机程序 | 查看完整会话与历史、切换模型、分组 |
| 本机机器人的有限启停入口                  | 云端提供方、插件与运行配置         |
| 建立 SSH 连接并打开 Web                   | 云端工作目录与任务                 |
| 人设摘要与快捷切换                        | 人物卡导入、预览、更新与版本管理   |

桌面首页保留快捷操作，本机状态可展开；路径、展示设置和日志收进高级设置。远程页面在系统浏览器中打开，不加载到有 Tauri 权限的窗口中。客户端只保存 SSH 别名，不保存模型 Key 或 DSH 登录令牌，也不接受网页传入的 shell 命令。

## 准备与迁移

先构建 `@el-bot/dsh`（人物卡管理和 QQ 分组共用此包）。以下操作需要已绑定官方 QQ 插件的本机 DSH profile，以及本机已有的 TokenLink 和 DeepSeek 凭据。迁移前正常关闭本机 DSH，暂停本机 QQ 条目，保证只有一端接收。已有云端实例升级时不要重新迁移历史，先私下备份现有 profile 和部署目录，再替换插件。

```sh
pnpm --filter @el-bot/dsh build
pnpm --filter @el-bot/dsh pack --pack-destination /tmp/el-bot-dsh-artifacts
node apps/dsh-cloud/migrate.mjs .el-bot/dsh-cloud-staging
```

快照包含会话日志、标题缓存、工作区、QQ 会话偏好和工作目录。它不复制其他提供方的密钥、账号登录凭据或会话锁。容器内沿用原本的 HOME 路径，所以日志、会话 ID、cwd 和祖先关系无需改写；标题缓存也可以按原会话标识恢复。宿主上的数据实际位于部署目录的 `home/` 下。本机其他项目只保留历史和目录标识，项目源码需要另行迁移。

把 `Dockerfile`、`.dockerignore`、`entrypoint.sh`、`cutover.mjs`、`health.mjs`、`healthcheck.mjs`、`history.mjs`、`qq-smoke.mjs`、`tool-runtime.mjs`、`tool-runtime-smoke.mjs`、`compose.yaml` 放入部署目录，将打包产物解压到该目录的 `dsh/`（其中应直接包含 `package.json`、`cordis.patch.yml`、`dist/`）。profile 的 bundles 增加 `@el-bot/dsh`，原分组插件路径替换为 `@el-bot/dsh/qq-workspaces`，具体配置见 `packages/dsh/README.md`。镜像包含 Git，以支持公开仓库导入。`home/` 必须由容器 UID 1000 读写，目录权限 `700`、凭据文件 `600`。快照、`.env` 与真实 profile 只保留在私有目录，不进入 Git，也不进入镜像。

```sh
docker compose build
docker compose up -d
docker compose ps
```

容器以非 root 用户运行，重启策略为 `unless-stopped`，配置内存、CPU 和日志上限。宿主只在 `127.0.0.1:3080` 发布 Web 端口；DSH 保留原生连接认证。客户端使用已有 SSH 配置建立 `127.0.0.1:13080 → 云机 127.0.0.1:3080`，读取该容器的原生认证入口，再打开系统浏览器。

云端默认使用 `DeepSeek API → deepseek-flash`。启动时 `cutover.mjs` 对现有 QQ 私聊和群聊调用宿主原生模型切换，检查历史前缀和分组，再记录 `~/.dsh-qqbot/cloud-cutover.json`。后续启动不再覆盖用户选择。TokenLink → Hy4 保留；使用它的机器仍需能正常访问 TokenLink 内网入口。

## OpenAI API 与客户端切换

从 el-bot 客户端点击「打开云端 DSH」，在账号菜单的「设置 → 模型 → 添加模型提供商」中选择内置 `openai`，填写专用 OpenAI API Key 并保存。DSH 将密钥写入云端 `~/.dsh/.credentials.yaml`（权限 `600`），提供方配置只记录 `apiKeyEnv: OPENAI_API_KEY`。桌面客户端不保存 Key。内置目录随 DSH 依赖更新，具体模型能否调用取决于 OpenAI 项目的权限和额度。

在「小云 Bot · 私聊」或「小云 Bot · 群聊」中打开要调整的会话，点击输入框下方的模型名称，即可在 OpenAI、DeepSeek 等已配置提供方间切换。选择应用于下一次请求，保留会话历史；正在执行的请求继续使用开始时的选择。QQ 分组适配读取宿主持久化的模型选择，并同步该会话的 QQ 模型偏好，使 QQ 后续消息、会话恢复及模型分支沿用同一选择。不同 QQ 会话分别保存偏好，无需为切换模型重启机器人。

验收需要同时检查界面选择和会话日志中实际请求的 `provider`／`model`。仅看模型按钮或回复内容不能证明已切换成功。还应重启后复查偏好和历史。云机必须能够通过 HTTPS 访问 `https://api.openai.com/v1`；连接超时、DNS 或地区访问问题需要先解决，已保存 Key 不代表真实调用已通过。网络未就绪时保留可用的原模型。

## SSH 发布

在含 `packages/dsh` 的工作树根目录运行（本机需要 pnpm、Python 3 和 OpenSSH）：

```sh
pnpm dsh:deploy
pnpm dsh:deploy status
pnpm dsh:deploy rollback
```

默认使用本机 SSH 别名 `el-bot-dsh-deploy`，其他环境可指定 `DSH_DEPLOY_HOST`。公钥通过可信的云终端安装；先从该终端读取 SSH 主机指纹并与网络端比对，再把它写进专用 `known_hosts`。部署密钥限制为服务端固定命令，禁止远程 Shell、转发和终端分配。私钥和主机配置留在本机，不进入 Git。

命令从当前工作树构建完整的 `@el-bot/dsh` 包，按 SHA-256 保存到独立的云端发布目录。服务端用现有镜像、无网络和无聊天数据挂载验证这份产物。发布复用当前容器记录的 Compose 文件，附加最后一份 `deploy/compose.release.json`，只切换代码挂载并加上部署控制挂载。聊天历史、QQ 授权、账号配置、APNs 密钥和其他插件挂载沿用原路径；不要用旧数据快照做应用回滚。

客户端上传前会显示操作和包摘要。云端接收 `stage` 和 `deploy` 时最多等待 120 秒，收到完整包并通过校验之后才会申请发布锁。若上传时 SSH 断线，先用 `pnpm dsh:deploy status` 核对当前摘要和健康状态，再决定是否重试。更新这项保护需要同步安装主机上的 `deploy-host.py`。

切换前通过容器内私有 Unix socket 检查活跃会话、会话的后台任务、正在处理的 QQ 请求和群发任务。忙碌时返回 `busy`（退出码 75），旧版继续运行；任务结束后可重试。无法确认空闲时同样不切换。候选容器通过本轮 QQ 连接和 Web 健康检查后才恢复正常接收；失败会重新启动上一个健康版本。服务器上的短时 systemd 任务负责完成切换或回滚，本机 SSH 断开后也可用 `status` 查看结果。

发布成功，或重新发布同一版本并通过健康检查后，会清理受管发布目录中不再使用的代码包，只保留当前版、上一版和首次部署的基线。忙碌、健康检查失败或自动回滚时不清理。输出的 `cleanup.removed` 列出已清理的摘要；清理失败会给出提示，健康的新版本继续运行。独立挂载的数据、配置、QQ 授权，以及接入此发布器以前的人工备份都不在清理范围内。

首次接入由服务器管理员安装仓库的 `deploy-host.py` 到 `/usr/local/libexec/el-bot-dsh-deploy.py`，安装 `deploy-ssh.sh` 到 `/usr/local/sbin/el-bot-dsh-ssh`，两者归 root 所有。先执行服务端的 `--init` 记录现有 Compose 基线，再为专用公钥配置 `restrict,command="/usr/local/sbin/el-bot-dsh-ssh"`。对于不含部署 socket 的旧版，先 `pnpm dsh:deploy --stage` 上传候选包，再由管理员执行 `--bootstrap <发布摘要>`，私聊小云发送一次不带 `force` 的 `/restart`。等 `status` 显示 `gate: ready` 后，日常发布只走 SSH。更新基础镜像、容器依赖或部署脚本时，由管理员在单独的维护窗口处理。

## 运维与恢复

个人云机部署位置为 `/srv/yunlefun/el-bot-dsh`，容器名 `el-bot-dsh`。服务器的固定公网出口需要加入 QQ 开放平台白名单。检查 `home/.dsh-qqbot/workspace-grouping-status.json`、`cloud-cutover.json` 和容器健康状态，再通过真实私聊与群聊验证收发。

健康检查同时要求本轮启动的 QQ SDK 已收到 `ready`／`resumed`、分组模块就绪、进程存活和 Web 可访问。每次启动生成新的 `cloud-boot.json`，旧启动留下的状态不能冒充在线；`disconnected`／`stop` 会立即清除连接就绪状态。已有 profile 升级时添加 `el-bot-cloud-health`（入口 `file:///opt/dsh-runtime/health.mjs`，配置机器人 `appId`），并让 QQ 条目依赖 `qqRuntimeHealth`，见迁移程序生成的配置。Web 页面能打开不能单独证明机器人在线。

镜像内公共模块目录必须可遍历（`0755`），模块文件可读（`0644`）。`COPY --chmod=0644` 可能同时创建不可遍历的父目录，因此 Dockerfile 会显式修正目录权限。数据目录继续保持私有权限。验证时先检查 QQ 后台在线，再发送真实私聊和群内未 @ 背景消息；等待模型空闲后重启容器，复查上线及上下文回复。

Web 恢复与 QQ 恢复同一会话时，持久化写锁可能先于 live agent 发布。分组适配只针对 `SessionAlreadyOwnedError` 短暂重试（最多 30 次、间隔 100ms），让官方 SessionManager 复用已发布的 agent；持续占用或其他持久化错误仍会使初始化失败。不会为绕过写锁删除历史或创建替代会话。

迁移后以云端会话为准，本地桌面历史不自动双向同步。恢复时先停止全部 QQ 接收端，恢复部署文件和 `home/`，使用同版本镜像启动；沿用目录映射和文件权限。回退到本机前先停止云端容器，再恢复本机 profile 的 QQ 启用状态。

在已有云乐坊基础设施上，需要把部署配置和数据登记到 `/etc/yunlefun/workloads.json` 的文件备份清单。该应用没有独立数据库；不要把 DSH 登录 URL、Key、QQ 凭据或聊天记录写入公开验收文档。

## 2026-11-09 主人提醒修复

云端已部署 `releases/reminders-20261109`，保留 `el-bot/dsh-cloud:qq-roles-20261107` 镜像，只替换 DSH 集成与 mobile 包挂载。运维命令必须在原有十份 Compose 配置后追加 `compose.reminders.yaml`，否则重建容器会回到旧插件产物。

本次将私有 profile 的 `el-bot-qq-security`／`@el-bot/dsh/qq-security`／`qqRuntimeSecurity` 改为 `el-bot-qq`／`@el-bot/dsh/qq`／`qqRuntime`，并停机将 `el-bot-security` 状态目录整体迁到 `el-bot-qq`。完整备份在 `releases/reminders-20261109/backup/before-cutover.tgz`，旧 Compose 路径清单在同目录 `baseline.json`；备份包含凭据与历史，必须保持私有。回退时先停机、另存新增数据，再恢复旧插件挂载和 profile 引用，并将状态目录改回旧名；不要用旧快照覆盖新增会话历史。

上线已核对本轮容器健康、QQ ready、`ownerRemindersEnabled: true` 与安全标记。提供方凭据、设备配对、人物卡索引和 QQ 会话偏好的哈希与切换前一致。服务器内离线验收使用真实 QQ 出站路由器与闲置回收器，验证恢复前跳过、恢复后仅发送一次，并保留原有工具与身份限制；没有发送真实 QQ 测试消息或执行模型任务。

随后已部署 `releases/apns-20261109/mobile`，为 `fun.yunle.bot` 配置独立的 Production、Sandbox Topic Specific APNs 密钥。两把密钥只保存在服务器 `secrets/apns/`，以只读文件挂载；父目录 `0700`、密钥 `0600`，容器 UID 1000 可读。原 `.env` 与切换前清单备份在该 release 的私有 `backup/` 下。运维命令还必须在上述配置后追加 `compose.apns.yaml`，保留两份密钥挂载及 mobile 包覆盖；不要将密钥内容写入 Compose 或公开文档。

APNs 配置已加载，两种环境的 TLS／HTTP2 握手通过，切换后容器健康、QQ ready，原提供方凭据、设备配对与 QQ 会话偏好保持一致。`fun.yunle.bot` 已开启 Push Notifications，并生成包含沙盒推送权限的新开发描述文件；Debug `0.1.0 (4)` 已安装并启动，手机授权后成功注册一个沙盒令牌。北京时间 21:35:16 触发一条给主人私聊的一次性原生提醒，21:35:18 获得 APNs `accepted` 回执，用户确认 QQ 私聊和手机通知均已收到。原生任务只投递一次，已结束；没有新增周期任务。

后续 Debug `0.1.0 (5)` 已覆盖安装，通知改用可关闭的持久化开关，设置页按账号、通用和机器人分组，通知与账号管理进入二级页面。签名构建、Swift 测试和 lint 通过。2026-11-10 通过 iPhone 镜像完成真机验收：账号二级页面可打开；关闭通知后云端注册数由 1 降至 0，回前台和终止进程后的冷启动均保持关闭，注册数仍为 0；重新开启后恢复为 1，最终让 App 回到后台。XCTest runner 初始化超时未运行用例，本次交互证据来自镜像操作与真实云端注册状态。没有上传 TestFlight，见[定时提醒通知](../../docs/development/ios-companion.md#定时提醒通知)。

## 入群防护与升级验收

新迁移要求已有唯一私聊主人，并加载 `@el-bot/dsh/qq`；QQ 条目依赖 `qqRuntime`。群聊天不设白名单，机器人加入的群均可聊天，QQ 集成将官方 QQ 插件的群接入固定为 `open`。已有实例升级时，在私有 profile 添加 `el-bot-qq` 条目、指定主人 C2C OpenID，并为 QQ 条目补上依赖，见 [`@el-bot/dsh` 群聊防护](../../packages/dsh/README.md#群聊防护)。从旧模块升级时，先按 [QQ 集成迁移说明](../../packages/dsh/README.md#qq-集成)停机重命名状态目录，再更新产物与 profile 并启动。群内自称主人、群管理命令或审批按钮均不能授权；主人通过绑定私聊使用工具。

升级前备份现用镜像、profile、人物卡、QQ 偏好和工作区索引，保留已有 Compose override。先构建新镜像，再运行下列离线验收；通过后停止旧接收端，原子替换配置与人物卡选择，再启动新镜像。不要把真实凭据打进镜像，也不要让新旧实例同时连接 QQ。新安全策略接管时群会话从空上下文开始，旧历史仍保留；人物卡变更沿用原有准入换新语义。

```sh
docker compose build dsh
docker compose run --rm --no-deps --entrypoint node dsh /opt/dsh-runtime/qq-smoke.mjs
docker compose up -d --no-deps dsh
```

`qq-smoke.mjs` 使用镜像内真实 Cordis、工具管线与 QQ SDK，在临时目录模拟身份、命令、引用与按钮事件，验证局部工具、嵌套调用及“允许”策略无法绕过群聊 guard，同时确认主人工具可用。同时验证主人手动接管的原文发送、预览去重、暂停／恢复隔离与流式取消。它不启动 QQ 连接，不读取真实凭据，不调用模型，不向真实用户或群发送消息。可进一步使用 `docker run --network none --entrypoint node <镜像> /opt/dsh-runtime/qq-smoke.mjs` 在无数据挂载和无网络环境验收。

上线后检查本轮健康状态、人物卡新版本和安全 journal 权限，再在机器人已加入的测试群验证真实 @ 收发。离线模拟通过和机器人在线不代表已经完成真实群消息的端到端验收。旧 DSH 会话日志保留原有历史；不能把背景缓冲有效期当成历史日志删除策略。

群聊天白名单功能及开关已移除。升级时删除 `el-bot-qq` 条目的旧群列表与模式配置，移除官方 QQ 插件的旧群列表，并将其 `access.groupMode` 设为 `open`。使用镜像内 `qq-smoke.mjs` 完成无网络验收，再重启唯一接收实例。核对本轮 `runtime.json` 的 `groupMode: open`、主人及工具 guard 标记和连接健康。迁移程序同样生成无需逐群授权的配置，并保留群聊工具禁用、数据隔离和限流。

未 @ 的待处理群消息存于 `home/.dsh-qqbot/group-history/<AppID>/`，文件名为群键摘要，目录 `700`、文件 `600`，原子替换。每组遵循现有 `historyLimit`，并设硬上限 100 条、单条 4000 字符、有效期 24 小时；模型回复后沿用官方插件的清空行为。只接管指定 AppID，不影响其他机器人。初始化需要固定 QQ 插件 `0.5.5`；持久化文件损坏会明确报错，不覆盖原数据。

## 手动接管部署验收

手动接管随 `@el-bot/dsh/qq` 加载，保留既有主人和人物卡选择。更新整个 `@el-bot/dsh` 构建产物（含共享 chunk、`dist/client.js` 与 `dist/web/`），保留 Mobile Compose override。使用镜像内真实 SDK 的 `qq-smoke.mjs` 完成无网络验收，再切换唯一接收实例。新版本 `runtime.json` 应有 `manualEnabled: true`，并与本轮连接健康同时检查。

通过已有 DSH 登录入口，在侧栏「机器人」→「手动接管」打开。检查未登录访问 `/el-bot/manual/api` 被拒绝，主人可查看已绑定会话；具体操作、限流、超时和平台权限核验见 [主人手动接管](../../packages/dsh/README.md#主人手动接管)。部署与界面离线验收不会代替目标 QQ 的主动发送权限确认。

## 定时群发部署验收

定时群发随 `@el-bot/dsh/qq` 加载，不需要单独的凭据或额外端口。完整 profile patch 示例见 [`packages/dsh/examples/profile-cordis.patch.yml`](../../packages/dsh/examples/profile-cordis.patch.yml)；云端实例还需保留 `qqRuntimeHealth` 依赖。更新完整 `@el-bot/dsh` 构建产物后，`runtime.json` 应同时包含 `manualEnabled: true` 和 `scheduledEnabled: true`，并与本轮连接健康一起核对。未登录访问 `/el-bot/schedule/api` 必须被拒绝；主人登录后可在「机器人」→「定时群发」创建固定文本、AI 群聊总结或规则统计任务。

产品发版自动通知 QQ 群使用独立的 `apps/dsh-cloud/release-relay` 容器通过私有 Unix Socket 桥接至 `el-bot-dsh`，配置与上线步骤见[产品发版自动通知 QQ 群](../../docs/development/qq-release-notify.md)。

AI 总结通过 DSH 的 `llm` 服务调用，默认使用目标群当前选择的模型；也可在安全插件配置中用 `summary.provider`、`summary.model` 指定兜底，取值必须是本实例 `llm-pi-ai` 中真实存在的 provider 和模型 ID（当前云端为 `deepseek-api` / `deepseek-flash`）。生成摘要不进入群会话历史，也不向模型开放工具。部署验收可创建一条停用任务、编辑并删除，确认页面和接口只由主人访问；离线验收不向真实 QQ 发送定时消息。真实发送前仍需在目标群确认 QQ 的「允许主动发送」开关，没有权限时会记录 `40034105`，不会自动重试或改发其他群。具体行为与配额见 [定时群发](../../packages/dsh/README.md#定时群发)。

## DSH 0.2.2-rc.1 升级

2026-11-07 已将云端升级至 `0.2.2-rc.1`，保留 QQ 插件 `0.5.5`、SDK `1.0.5` 和当日已经部署的群聊富媒体更新。DSH 原生 Web 在 768px 以下使用侧栏抽屉，展开不挤压主内容，点击遮罩关闭；无需注入移动布局补丁或重新安装原生 App。

新镜像在安装依赖前声明版本覆盖，避免旧 QQ peer 依赖和旧锁文件留下混合的 Cordis / DSH 树。QQ 安全与 mobile 插件仍使用明确的版本准入，仅支持已验证的 `0.2.1-rc.5` / `0.2.2-rc.1`。新版工具执行改为独立执行器，`tool-runtime.mjs` 只为旧版启用 scheduler Symbol 适配；离线验收同时覆盖新版原生执行器、嵌套调用、单调 guard、归档与实际文件删除。

本次镜像为 `el-bot/dsh-cloud:0.2.2-rc.1-upgrade-20261107`。正式切换前确认任务空闲，并备份到服务器 `backups/dsh-022-20261107.tgz`；旧镜像保留为 `el-bot/dsh-cloud:before-022-20261107`。新增 `compose.upgrade.yaml`，后续操作需要依次加载 `compose.yaml`、`compose.override.yaml`、`compose.phone.yaml`、`compose.native.yaml`、`compose.rich.yaml`、`compose.upgrade.yaml`，保留现有代理、富媒体与工具适配。原包与部署清单位于 `releases/dsh-022-20261107/baseline/`，升级覆盖使用该 release 中独立的插件目录。

正式环境已验证 QQ 本轮 ready 与容器健康、原生会话及历史、模型目录、上下文、人物卡、群目录、Web 票据登录及临时设备撤销。手机尺寸 Chromium / WebKit（390×844）与桌面 Chromium（1280×900）均通过抽屉和控制台检查。此验证未发送真实 QQ 消息或触发模型任务，也不替代 iPhone / Android 真机交互回归。

升级前的 32 份会话文件全部保留原始记录前缀，其中 3 份仅追加新版恢复所需的 `session/end-seed`。5 台设备的身份、令牌摘要与有效期保持不变，提供方凭据、人物卡选择、QQ 模型偏好和删除日志均一致。最终全仓 530 项测试、typecheck 和 lint 均通过，其中包含并行新增的 `packages/yunlefun` 包。

回退前先确认任务空闲并另存当前数据，再停止唯一接收实例，使用升级前五份 Compose 文件和旧镜像恢复。若新版已写入旧版不兼容的存储格式，应在保留升级后数据副本的前提下恢复完整备份；不得覆盖丢弃升级后新增的历史。
