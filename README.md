# el-bot

[![api](https://github.com/YunYouJun/el-bot/workflows/api/badge.svg)](https://docs.bot.elpsy.cn/api/)
[![npm](https://img.shields.io/npm/v/el-bot?logo=npm)](https://www.npmjs.com/package/el-bot)
[![GitHub package.json dependency version (subfolder of monorepo)](https://img.shields.io/github/package-json/dependency-version/YunYouJun/el-bot/mirai-ts?filename=packages%2Fel-bot%2Fpackage.json&logo=typescript)](https://github.com/YunYouJun/mirai-ts)
[![QQ Group](https://img.shields.io/badge/QQ%20Group-707408530-12B7F5?logo=tencent-qq)](https://shang.qq.com/wpa/qunwpa?idkey=5b0eef3e3256ce23981f3b0aa2457175c66ca9194efd266fd0e9a7dbe43ed653)
[![Telegram](https://img.shields.io/badge/Telegram-elpsy__cn-blue?logo=telegram)](https://t.me/elpsy_cn)
[![GitHub](https://img.shields.io/github/license/YunYouJun/el-bot)](https://github.com/YunYouJun/el-bot/blob/main/LICENSE)
![node-current](https://img.shields.io/node/v/el-bot)

一个基于 Node.js、使用 TypeScript 编写的开源、可自托管 QQ / 企业微信机器人框架与本机 AI 遥控 CLI，采用 pnpm monorepo 管理，并保留面向自托管 DSH 的 macOS 原生伴随客户端。

> el-bot 是一个非盈利的开源项目，仅供交流学习使用。请勿用于商业或非法用途。
> 本项目为个人学习项目，与腾讯公司并无关联。

- 使用文档：<https://docs.bot.elpsy.cn>
- API 文档：<https://docs.bot.elpsy.cn/api/>

## 与云乐坊 Bot（`YunLeFun/bot`）的关系与权责划分

| 仓库                                       | 定位                                 | 负责范围                                                                                                                                                                                                                                                        |
| ------------------------------------------ | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`YunYouJun/el-bot`**（本仓库）           | 开源、完全自托管的机器人框架与工具箱 | QQ / 企业微信协议适配、`qq-sdk`、平台插件、`el-bot agent` / `el-bot codex` 本机 AI 遥控 CLI（Codex / CodeBuddy / DSH，无需云乐坊账号）、便携人物卡 `@el-bot/persona`，以及自托管 DSH macOS 伴随客户端                                                           |
| **`YunLeFun/bot`**（云乐坊 Bot，独立维护） | 云乐坊官方 AI 个人自动化与主动助理   | 官方 iOS 原生客户端（`fun.yunle.bot`）及后续多端原生客户端、双模式主动自动化引擎与 Temporal/PostgreSQL Durable Execution、云乐坊账号与点数预算授权、多通道投递、Web 管理台（`bot.yunle.fun` / `bot-api.yunle.fun`）与云乐坊生态联动（如云待办 `YunLeFun/todo`） |

- 官方 iOS 客户端（`fun.yunle.bot`）已迁入 `YunLeFun/bot`（`apps/ios` + `packages/bot-apple`），本仓库已移除重复的 `apps/ios` 目录及构建/CI 入口，避免两仓重复开发与 Bundle ID 冲突。
- 现有 `apps/macos`、`packages/yun-apple`、`packages/mobile`、`packages/dsh`、`packages/yunlefun` 与 `apps/dsh-cloud` 仅保留用于兼容既有自托管 DSH 运行时；新的云乐坊产品能力、iOS 客户端、点数计费与主动自动化统一在 `YunLeFun/bot` 演进。

## 小云自托管伴随客户端

本仓库保留面向自托管 DSH 的 macOS 原生伴随客户端（`apps/macos`）与相关协议文档，支持原生会话列表、模型切换、人物卡与 QQ 群聊记录，并在 App 内打开 DSH Web 工作区。官方 iOS 客户端（`fun.yunle.bot`）已迁移至 `YunLeFun/bot` 独立维护。QQ 侧不需要公网 IP 或内网穿透；模型可选 DeepSeek 国内直连。

- [桌面与自托管伴随客户端](docs/development/client-tool.md)
- [自托管会话接口与历史 iOS 协议参考](docs/development/ios-companion.md)
- [人物卡](docs/development/personas.md)
- [连接方案与安全边界](docs/development/native-connectivity-research.md)

## QQ 遥控 Codex、CodeBuddy 与 dsh

通过 `el-bot agent` 遥控本机 Codex、CodeBuddy 或 DeepSeek Harness（dsh），支持 QQ 官方私聊绑定、项目续聊、任务停止、单次审批和结果查询。原有 `el-bot codex` 入口继续兼容，旧配置默认使用 Codex。

源码中可以直接运行：

```bash
pnpm install
pnpm build
# 以 CodeBuddy 为例；dsh 使用独立 profile，并改为 --agent dsh
pnpm cli agent --profile codebuddy init --agent codebuddy --project /absolute/path/to/project
pnpm cli agent --profile codebuddy check --all
pnpm cli agent --profile codebuddy start
```

需要 Node.js 22.18+、所选程序的 CLI 与账户 / 模型配置，以及 QQ 官方机器人。`init` 在本机交互填写 AppID / AppSecret，密钥隐藏输入；启动后在 QQ 私聊发送终端的 `/pair ...`。
不同程序使用独立 profile，配置、凭据和状态位于 `~/.el-bot/codex/<profile>/`。Codex profile 还隔离账户目录，ACP 程序沿用自己的本机账户配置。
可通过 `pnpm --filter el-bot pack --pack-destination ./dist` 生成独立安装包；
安装后将示例中的 `pnpm cli` 替换为 `el-bot`，无需克隆仓库。新增 ACP 功能需要当前源码构建或包含该功能的安装包；当前改动不代表新包已发布到 npm。

先看[程序选择与能力对比](docs/codex/agents.md)，完整安装、迁移和命令说明见[QQ 遥控接入](docs/development/codex-remote.md)。

在 QQ 中的使用示例：

```text
/project my-project
检查 README 的安装步骤，修正文档里的过期命令
/status
/result
继续补充 Windows 用户的安装说明
```

每个项目保留独立会话，需要升级权限时使用 `/approval` 查看请求，再逐次 `/approve` 或 `/reject`。
CodeBuddy / dsh 使用 ACP，不提供 Codex 专用的 `/steer`、`/review`、API / Desktop 管理和操作系统沙箱；账户、续聊与停止能力见[对比说明](docs/codex/agents.md#能力对比)。
查看[功能展示](docs/codex/index.md)了解任务、审批和续聊流程。

### 让 AI 帮你接入

复制 [AI 快速接入提示词](docs/codex/ai-setup.md#复制给你的-ai-助手)，提供自己的项目路径，
让本机 Codex、Claude Code 等助手检查环境、执行 `init --no-prompt` 和连接检查。
AppSecret 在本机填写，QQ 登录与绑定由本人完成。先核对版本、`el-bot agent --help` 与 `init --help`，使用与当前功能匹配的构建。
实例与账户布局见[实例隔离与恢复](docs/codex/instances.md)。无需 YunLeFun 账户。

文档构建自动生成 `llms.txt`、`llms-full.txt` 和原始 Markdown，方便 AI 读取同版本接入说明。

## ⚠️ BREAKING CHANGES (REFACTORING)

**正在重构开发中，因此它的很多代码可能已经失效，并将被移除。**

- QQ
  - 迁移 [mirai](https://github.com/mamoe/mirai) 至 [NapCatQQ](https://github.com/NapNeko/NapCatQQ)
  - 迁移 [mirai-ts](https://github.com/YunYouJun/mirai-ts) 至 [node-napcat-ts](https://github.com/huankong-team/node-napcat-ts)
- 使用 Node.js 与 TypeScript，pnpm 统一管理工作区和依赖目录。
- 工程约定参考 [starter-monorepo](https://github.com/YunYouJun/starter-monorepo)：共享依赖 catalog、tsdown、Vitest 和 ESLint。
- QQ 官方机器人遥控本机 AI 程序随统一 CLI 提供；私有 `apps/qq-codex` 模块不单独发布，使用步骤与社区参考见[接入文档](./docs/development/codex-remote.md)。

## 开始

参考以下文档，启动 QQ 协议端。

- [NapCatQQ](https://github.com/NapNeko/NapCatQQ)

### 环境与安装

仓库开发使用当前 LTS Node.js 26.13.0（见 `.node-version`）和 pnpm 11.24.0（见 `packageManager`）。

```sh
pnpm add el-bot
```

### 初始化文件

> 你也可以直接参考 [el-bot-template](https://github.com/ElpsyCN/el-bot-template)。

```ts
import { createBot } from 'el-bot'

// Load el-bot.config.ts from the current directory.
const bot = await createBot()
await bot.start()
```

So easy! Right?

详细使用说明请参见 [el-bot 文档](https://docs.bot.elpsy.cn/)。

### 编写插件

- [node-napcat-ts](https://github.com/huankong-team/node-napcat-ts)

### 启动

```bash
pnpm exec el-bot
```

### 升级

```sh
pnpm add el-bot@latest
```

相关变动请参见 [Releases](https://github.com/YunYouJun/el-bot/releases)。

## 反馈

有问题和建议欢迎提 Issue，谢谢！（在此之前，请确保您已仔细阅读文档。）

## 说明

### [与 koishi 的区别](https://docs.bot.elpsy.cn/guide/about#与-koishi-的区别)

## 相关项目

- [el-bot](https://github.com/YunYouJun/el-bot)：机器人主体
- [el-bot-api](https://github.com/ElpsyCN/el-bot-api): 提供一些插件的默认 API
- [el-bot-plugins](https://github.com/ElpsyCN/el-bot-plugins): el-bot 的官方插件集中地（你也可以提交 PR 或一些自己的插件链接到 README 里打广告）
- [el-bot 文档](https://docs.bot.elpsy.cn/)：使用文档与 API 参考
- [el-bot-template](https://github.com/ElpsyCN/el-bot-template)：机器人模版（你可以直接使用它来生成你的机器人）
- [el-bot-web](https://github.com/ElpsyCN/el-bot-web)：机器人前端（通过网页监控与控制你的机器人）（但是还在咕咕咕）

## Thanks

- [NapCatQQ](https://github.com/NapNeko/NapCatQQ)
- [node-napcat-ts](https://github.com/huankong-team/node-napcat-ts)
- [go-cqhttp](https://github.com/Mrs4s/go-cqhttp)
- [mirai](https://github.com/mamoe/mirai)
- [mirai-console](https://github.com/mamoe/mirai-console)
- [mirai-api-http](https://github.com/mamoe/mirai-api-http)
- [mirai-ts](https://github.com/YunYouJun/mirai-ts)
- [koishi](https://github.com/koishijs/koishi)

## 参与开发

```sh
git clone https://github.com/YunYouJun/el-bot
cd el-bot
pnpm install
pnpm build
pnpm test
pnpm lint
pnpm typecheck:packages
```

- `pnpm dev`：启动需要本地机器人配置的 demo。
- `pnpm dev:lib`：监听 QQ SDK 与脚手架构建。
- `pnpm typecheck`：完整检查，包括仍在迁移的旧插件和示例，保持完整覆盖。
- `pnpm docs:dev` / `pnpm docs:build`：开发 / 构建文档站。

目录职责、新增包和迁移范围见 [Monorepo 开发](./docs/development/monorepo.md)。

## CHANGELOG

See [CHANGELOG.md](./CHANGELOG.md).
