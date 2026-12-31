# 关于与演进历程

`el-bot` 自 2020 年 6 月首次提交以来，随着 QQ 协议生态变化与本机 AI 工作流兴起，经历了四次主要的架构转向。本页仅面向人类读者记录历史节点、已退役能力的替代去向与项目背景。

<EvolutionTimeline />

## 四个关键阶段

### 2020–2022：Mirai 与插件生态起步（v0.x）

项目最初基于非官方 `mirai-api-http` 与自研 `mirai-ts` SDK 搭建，围绕单机 Node 进程提供指令热重载、MongoDB 持久化、GitHub Webhook、RSS 订阅、问答与定时提醒等插件能力。2021 年文档迁移至 VitePress，仓库也完成 pnpm monorepo 化，早期视觉标识采用 CSS3 `steelblue`（`#4682b4`）机器人配色。

### 2024–2025：协议分岔与平台抽象

非官方 QQ 协议环境持续收紧期间，仓库先后验证过 go-cqhttp、OneBot 11、Koishi 适配与 NapCat（`node-napcat-ts`）。同步在 2024 年 8 月启动自研 `qq-sdk`，于 9 月接入 Hono Webhook 与 QQ 频道能力，并在 2025 年 3 月启动面向官方 QQ 机器人 SDK 的重构，沉淀出与具体协议解耦的 `AdapterRegistry` 与 `MessageContext`。

### 2026 秋：遥控本机 AI 与多端探索（v1.0 RC）

2026 年 10 月推出统一 `el-bot agent` / `el-bot codex` CLI，通过官方 QQ 私聊与群 @ 遥控本机 Codex、CodeBuddy、dsh 与 agy，补齐隔离实例、审批确认、Markdown 图片卡片与企业微信接入。11 月启用交互式云朵小云形象，并同期验证过基于 Tauri、Go 与 `nsh`（TSX + Rust）的 `el-bot-client` 跨端控制器原型。

### 2026 年底：官方协议收口与全面原生化

2026 年 12 月底，本仓库正式下线并清理所有非官方 QQ 协议栈、历史旧插件与旧跨端原型，全面聚焦官方协议与原生方案：

- **框架与协议**：保留 `qq-sdk`、`@el-bot/plugin-qq` 与 `@el-bot/plugin-wecom`，插件与命令统一基于 `MessageContext`。
- **本机执行与控制台**：落地 `el-bot daemon`（SQLite + Paseo 任务调度）、`el-bot runner`、`@el-bot/persona` 以及原生 SwiftUI 6 macOS 控制台 `apps/macos`（`ElBot.app`）。
- **品牌与仓库边界**：视觉主题切换为云蓝配色（浅色 `#0066cc` / `#0a84ff`，深色 `#6eb8ff`）；官方 iOS 客户端与云端主动自动化独立至 `YunLeFun/bot` 演进。

## 退役能力与当前去向

| 已退役能力 | 退役原因 | 当前替代与去向 |
| --- | --- | --- |
| `mirai-ts` / `mirai-api-http` | 非官方 QQ 协议不再可用且维护成本高 | 官方 QQ 机器人：`qq-sdk` + `@el-bot/plugin-qq`（见[官方平台插件](/framework/platforms)） |
| `go-cqhttp` / OneBot 11 / Koishi / NapCat | 与官方协议路线分叉，避免继续保留脆弱适配层 | 官方 QQ 与企业微信官方通道（见[企微机器人](/framework/wecom)） |
| 历史内置旧插件与 `plugins/*` | 深度耦合旧 QQ 事件模型与第三方抓取依赖 | 精简核心并统一为基于 `MessageContext` 的自定义 ESM 插件（见[插件开发](/framework/plugins)） |
| `el-bot-client`（Tauri / Go / `nsh` / Android 原型） | 跨端胶水与双工具链成本过高 | 各端采用原生方案；本仓库保留 SwiftUI 6 `apps/macos`（`ElBot.app`，见[本地守护进程与控制台](/agent/daemon)） |
| `apps/ios` 与云端主动自动化 | 拆分开源框架与官方客户端/云服务边界 | 独立迁入 `YunLeFun/bot` 仓库维护（见[小云 / DSH 概览](/dsh/)） |

## 后续方向

1. **官方协议深度支持**：持续完善官方 QQ 私聊、群 @、全量群消息与主动/富媒体能力，保持企业微信长连接与群 Webhook 稳定运行。
2. **统一插件抽象**：业务插件与命令只依赖 `el-bot/adapter` 的 `MessageContext` 与 `onSession` / `onMessage` / `onGroupMessage` / `onPrivateMessage` 钩子，跨平台复用。
3. **原生伴随端分工**：本仓库持续维护开源机器人框架、本机 CLI、Daemon/Runner 与 macOS 原生控制台；iOS 与多端原生客户端在 `YunLeFun/bot` 独立演进。

## 关于项目与设计

### 机关

组织名称取自「[命运石之门](https://zh.moegirl.org/命运石之门)」中男主[冈部伦太郎](https://zh.moegirl.org/zh-hans/冈部伦太郎)离别时的常用语「El Psy Congroo」，由希腊语和拉丁语组成，大意为强化思路。[未来道具研究所](http://futuregadget-lab.com/)也是作品中登场的一个架空组织，主要做一些有趣（能有用当然最好）的小工具。

### 色彩

早期版本主题色取自 CSS3 自带色彩 `steelblue`（`#4682b4`）；切换为云朵小云形象后，当前站点与控制台采用云蓝配色（浅色 `#0066cc` / `#0a84ff`，深色 `#6eb8ff`）。
