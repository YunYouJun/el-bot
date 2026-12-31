# 常见问题

[![GitHub issues](https://img.shields.io/github/issues/YunYouJun/el-bot)](https://github.com/YunYouJun/el-bot/issues)

遇到问题欢迎先查阅本页，或在 [YunYouJun/el-bot Issues](https://github.com/YunYouJun/el-bot/issues) 中反馈。

## 官方 QQ 机器人需要公网 IP 或内网穿透吗？

不需要。`@el-bot/plugin-qq` 和 `el-bot agent` / `el-bot codex` 均采用官方 WebSocket 主动出站连接，无需公网回调地址或端口映射。你只需在 QQ 开放平台后台启用 WebSocket 并按提示配置本机出口 IP 白名单。

## 为什么移除了 Mirai、go-cqhttp、OneBot 与 NapCat？

非官方协议长期受风控和上游变动影响，且维护双轨消息模型增加了插件与类型复杂度。从 `1.0` 起，`el-bot` 全面聚焦**官方 QQ 机器人**与**官方企业微信机器人**，统一收口到平台无关的 `MessageContext` 与 `AdapterRegistry`，详见[关于 el-bot](/guide/about) 与[平台插件说明](/development/platform-plugins)。

## Codex、CodeBuddy、dsh 怎么选？

- **Codex**：通过 app-server stdio 接入，支持最完整的操作能力（`/steer`、`/review`、操作系统沙箱、Desktop 管理与独立账户目录）。
- **CodeBuddy / dsh**：通过 ACP stdio 接入，沿用程序自身的本机账户配置；选择 dsh 时模型可直接配置 DeepSeek 国内直连。

完整能力矩阵与配置步骤见[程序接入指南](/codex/agents)。

## `el-bot daemon`、`el-bot runner` 和 `ElBot.app` 是什么关系？

- `el-bot daemon`：纯本机闭环守护进程（企业微信直连 + SQLite 状态机 + Paseo CLI 调度），仅监听 `127.0.0.1`，不经过云端中转。
- `el-bot runner`：监听云待办与 QQ 派单，在本地 Git worktree 中执行任务。
- `ElBot.app`（`apps/macos`）：原生 SwiftUI 6 macOS 控制台，用于统一查看与启停本机 `runner`、`daemon`、管理人物卡与云端 DSH。二者相互独立，按需启用即可。详见[本地守护进程](/guide/daemon)。

## `YunYouJun/el-bot` 与 `YunLeFun/bot` 有什么区别？

- **`YunYouJun/el-bot`**（本仓库）：开源、完全自托管的 QQ / 企业微信框架、`el-bot agent` / `daemon` / `runner` CLI、便携人物卡 `@el-bot/persona` 以及原生 macOS 控制台 `apps/macos`。
- **`YunLeFun/bot`**：云乐坊官方主动自动化与云端服务，包含官方 iOS 原生客户端（`fun.yunle.bot`）、云端 Durable Execution 与点数预算体系。

## 接入或启动失败怎么排查？

1. 运行 `el-bot agent --profile <name> paths` 确认配置文件、凭据与状态路径。
2. 运行 `el-bot agent --profile <name> check --all --json` 获取结构化只读诊断，核对 Node 版本、CLI 登录态与 QQ 凭据。
3. 若提示旧会话已归档，按诊断输出使用 `/new` 或在停机后执行 `el-bot agent --profile <name> recover --project <name>`。

更多排错见[实例隔离与恢复](/codex/instances)与[完整接入指南](/development/codex-remote)。
