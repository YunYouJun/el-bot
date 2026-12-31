---
title: AI 遥控与本地执行
description: 从 QQ 私聊遥控本机 Codex、CodeBuddy、dsh 或 Antigravity (agy)，或通过 el-bot daemon 与 macOS 控制台在本机闭环执行任务。
---

# AI 遥控与本地执行

把 QQ 官方机器人作为自己电脑的任务入口。选择 Codex、CodeBuddy、DeepSeek Harness（dsh）或 Antigravity（`agy`），运行 `el-bot agent`（兼容 `el-bot codex`）后，即可在 QQ 私聊安排开发工作、续聊项目、处理单次审批并查询结果。

帮助、项目选择、任务状态、结果与审批默认以 Markdown 卡片展示，支持点选项目、刷新、翻页和操作按钮；文字指令始终可用。彩色状态符号与加粗字段便于扫读，蓝色主操作、灰色辅助操作、红色停止 / 拒绝按钮使用 QQ 官方预置样式。

<CodexShowcase />

## 常用 QQ 命令

| 场景 | 在 QQ 中发送 |
| --- | --- |
| 查看帮助与快捷操作 | `/help`、`/menu` 或单独发送「帮助」「菜单」 |
| 选择项目 | `/projects` 点选项目，或发送 `/project my-project` |
| 安排任务 | 直接发送任务文本，或 `/run 提示词` |
| 派发反馈修复 | `/fix [项目] 反馈内容`（可附 1–3 张截图） |
| 继续上次工作 | 直接发送后续要求，沿用当前项目的会话 |
| 查看进度或停止 | `/status`、`/stop` |
| 查看结果 | `/result`，长结果按页查询 |
| 处理审批 | `/approval ID` 查看全部详情后 `/approve ID` 或 `/reject ID` |
| 从新会话开始 | `/new [项目]` |
| 检查会话与恢复 | `/diagnose [项目]`，失败卡片点击「新建会话」 |

Codex 另提供以下专用管理能力：

| 场景 | 在 QQ 中发送 |
| --- | --- |
| 浏览模型、技能、插件与 MCP | `/models`、`/skills`、`/plugins`、`/mcp` |
| 浏览本机协议与调用 | `/api`、`/api schema 方法`、`/rpc 方法 JSON` |
| 浏览与管理桌面宿主 | `/desktop projects`、`/desktop chats`、`/desktop tools`、`/desktop call 工具 JSON` |
| 确认管理写操作 | `/inspect ID` 查看全部页后 `/confirm ID`；`/cancel ID` 取消 |

帮助卡片包含五类命令；前三类提供「文档站点」「使用帮助」跳转按钮与 AI 接入指南链接，管理类提供 API 与桌面入口。「输入任务」只填入草稿，「新建会话」先确认。无按钮权限时继续使用同页文字指令。

## 导航与接入路径

- [AI 快速接入](/agent/ai-setup)：复制提示词交给本机助手完成环境检查、非交互初始化与诊断
- [选择任务程序](/agent/providers)：Codex / CodeBuddy / dsh / Antigravity (`agy`) 能力对比与 ACP 配置
- [安装与接入](/agent/setup)：CLI 安装、QQ 平台配置、完整命令、图片卡片、群聊读图与排错
- [实例隔离与恢复](/agent/instances)：`--profile` 目录布局、AppID 校验、诊断与无损恢复
- [本地守护进程与 macOS 控制台](/agent/daemon)：企微直连 + SQLite + Paseo 调度与 `ElBot.app`
- [Codex Desktop 管理](/agent/desktop)：共享 app-server 与桌面宿主工具（实验功能，仅 Codex）
- [图片卡片与渲染模块](/agent/cards)：浅色 / 深色 PNG 预览、模块接口与运行限制

无需 YunLeFun 账户即可使用本机 AI 遥控与 `el-bot daemon`。

## 本地运行边界

- 默认 Codex 模式维护独立的本地 app-server；新 profile 使用独立 `CODEX_HOME`。ACP 程序（CodeBuddy / dsh / `agy`）沿用各自本机账户配置，通过 ACP v1 stdio 创建与恢复项目会话。
- 电脑、网络与遥控进程需持续保持可用；遥控入口仅接受已绑定主人的官方私聊（群聊 `/fix` 与读图需显式登记，且结果与审批仅走私聊），同一服务同时执行一个任务。
- 频道尚未接入遥控，原因与差异见[频道说明](/agent/setup#可以在频道使用吗)。
- 项目白名单约束工作目录；需要提权的请求会转发到 QQ，查看全部详情后逐次确认。Codex 使用操作系统沙箱，ACP 程序遵循各自工具与权限规则，详见[执行与审批](/agent/setup#执行与审批)与[能力对比](/agent/providers#能力对比)。
