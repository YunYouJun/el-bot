# 常见问题

[![GitHub issues](https://img.shields.io/github/issues/YunYouJun/el-bot)](https://github.com/YunYouJun/el-bot/issues)

遇到问题欢迎先查阅本页，或在 [YunYouJun/el-bot Issues](https://github.com/YunYouJun/el-bot/issues) 中反馈。

## 官方 QQ 机器人需要公网 IP 或内网穿透吗？

不需要。`@el-bot/plugin-qq` 与 `el-bot agent` / `el-bot codex` 均采用官方 WebSocket 主动出站连接，无需公网回调地址或端口映射。只需在 [QQ 开放平台](https://q.qq.com/) 启用 WebSocket 并配置运行机器的出口 IP 白名单。

## Codex、CodeBuddy、dsh 和 Antigravity (`agy`) 怎么选？

- **Codex**：通过 app-server stdio 接入，支持最完整的操作能力（`/steer`、`/review`、操作系统沙箱、Desktop 管理与独立 `CODEX_HOME` 账户目录）。
- **CodeBuddy / dsh / Antigravity (`agy`)**：通过 ACP v1 stdio 接入，沿用各自程序的本机账户配置。`dsh` 支持直连 DeepSeek；`agy` 支持图片输入与会话恢复。

完整能力矩阵与配置步骤见[选择任务程序](/agent/providers)。

## `el-bot daemon`、`el-bot runner` 和 `ElBot.app` 是什么关系？

- `el-bot daemon`：纯本机闭环守护进程（企业微信直连 + SQLite 状态机 + Paseo CLI 调度），仅监听 `127.0.0.1`，不经过云端中转。
- `el-bot runner`：监听云待办 SSE 与 QQ 派单，在本地 Git worktree 中执行任务。
- `ElBot.app`（`apps/macos`）：原生 SwiftUI 6 macOS 控制台，用于统一查看与启停本机 `runner`、`daemon`、`codex`，并管理人物卡与按需加载的云端 DSH。

两个后台进程相互独立，按需启用即可。详见[本地守护进程与 macOS 控制台](/agent/daemon)。

## `YunYouJun/el-bot` 与 `YunLeFun/bot` 有什么区别？

- **`YunYouJun/el-bot`**（本仓库）：开源、完全自托管的官方 QQ / 企业微信框架、`el-bot agent` / `daemon` / `runner` CLI、便携人物卡 `@el-bot/persona`、自托管 DSH 组件与原生 macOS 控制台 `apps/macos`。
- **`YunLeFun/bot`**：云乐坊官方主动自动化与云端服务，包含官方 iOS 原生客户端（`fun.yunle.bot`）、云端 Durable Execution 与点数预算体系。

## 历史非官方协议现在怎么迁移？

本仓库已全面聚焦官方 QQ 与企业微信协议，历史协议的退役原因与替代去向见[关于与演进历程](/guide/history)。

## 接入或启动失败怎么排查？

1. 运行 `el-bot agent --profile <name> paths` 确认配置文件、凭据与状态路径。
2. 运行 `el-bot agent --profile <name> check --all --json` 获取结构化只读诊断，核对 Node 版本、CLI 登录态与 QQ 凭据。
3. 若网关返回 `HTTP 401, code 11298`，将本机出口 IPv4 加入 QQ 开放平台白名单。
4. 若提示旧会话已归档，按诊断输出使用 `/new`，或在停机后执行 `el-bot agent --profile <name> recover --project <name>`。

更多排错见[实例隔离与恢复](/agent/instances)与[安装与接入](/agent/setup)。
