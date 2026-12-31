---
title: 小云 · 自托管 DSH 助理
description: 基于 el-bot 与 DeepSeek Harness (dsh) 的自托管 AI 助理实践，包含跨端会话、QQ 创造模式、人物卡与派单集成。
---

# 小云 · 自托管 DSH 助理

小云是 `el-bot` 的自托管 AI 助理实践：同一套会话可同时出现在官方 QQ、原生 macOS 控制台（`apps/macos`）与 DSH Web 工作区中。所有会话与任务都在你自己的机器上执行，QQ 侧无需公网 IP 或内网穿透，选择 DeepSeek 时可国内直连。

::: info 与云乐坊 `YunLeFun/bot` 的边界
本页描述 `YunYouJun/el-bot` 保留的自托管 DSH 组件（`packages/dsh`、`packages/mobile`、`packages/persona`、`packages/yun-apple`、`apps/macos`）。官方 iOS 原生客户端（`fun.yunle.bot`）、云端主动自动化引擎与点数预算计费由独立仓库 `YunLeFun/bot` 维护。
:::

## 核心入口

| 入口 | 能力 |
| --- | --- |
| QQ 私聊 | 派任务、逐次审批、查询结果、继续会话；用 [`/create` 创造模式](#qq-create) 添加快捷指令 |
| QQ 群聊 | 接收群消息、按群维护会话、查看引用与附件、主人手动接管 |
| macOS 控制台（`apps/macos`） | 原生 SwiftUI 6 控制台、人物卡管理、Runner / Daemon / Codex 启停与按需加载的云端 DSH |
| DSH Web | 完整工作区、流式交互、工具审批与模型管理 |
| 企业微信 | 通过 `el-bot` 接入智能机器人长连接或 Grok Bot 自动问答 |

## 什么时候直接用 Codex

- 在电脑前连续编码、需要完整 IDE / 终端、`/steer`、专用 `/review` 或 Desktop 管理：直接使用 Codex 客户端。
- 人不在电脑前，希望在手机上异步派任务、完成审批、在 QQ 群使用助理或自托管直连 DeepSeek：使用小云 + DeepSeek Harness。

## 连接 DeepSeek Harness

DeepSeek Harness（`dsh`）通过 ACP v1 stdio 接入：

```bash
dsh --version
el-bot agent --profile dsh init --agent dsh \
  --project /absolute/path/to/project --name my-project
el-bot agent --profile dsh check --all
el-bot agent --profile dsh start
```

`--profile dsh` 是 el-bot 实例名；子进程固定使用 `dsh --profile acp`。提供方密钥变量名写入 `agentEnvAllowlist`（如 `DEEPSEEK_API_KEY`、`DSH_HOME`），密钥值留在本机环境。完整参数见[选择任务程序](/agent/providers#接入-dsh)。

## 主要能力与模块

- **跨端会话**：QQ、macOS 与 DSH Web 共用同一服务端会话 ID，见[自托管伴随客户端与接口](/dsh/companion)。
- **人物卡**：导入、预览、切换与历史版本回滚，见[人物卡](/dsh/personas)。
- **私聊派单到云待办**：将主人私聊反馈经确认后交给本机 `el-bot runner`，见[QQ 派单到云待办](/dsh/dispatch)。
- **发版自动通知**：产品发版经隔离 Relay 容器合并推送到指定 QQ 群，见[产品发版自动通知 QQ 群](/dsh/release-notify)。
- **群聊项目答疑（`/qa`）**：支持按群绑定多个只读 Git 项目，在群内 `@小云` 时分级检索文档与源码并脱敏回答（保持零工具群聊边界）；可通过私聊 `/qa add` / `/qa bind` 或群内 `@小云 绑定项目 <项目>` + 私聊确认卡管理，详见 [`@el-bot/dsh` 群聊项目答疑](https://github.com/YunYouJun/el-bot/blob/main/packages/dsh/README.md#群聊项目答疑qa)。
- **群聊边界**：仅绑定主人的私聊拥有工具、管理与审批入口；群聊成员不会因自称「主人」获得权限。

## QQ 创造模式（`/create`） {#qq-create}

在官方 QQ 私聊中，已绑定的主人可发送 `/create`，通过自然语言添加快捷指令或起草群图缓存设置。小云会生成确认卡，点击「同意修改」后立即生效，无需编辑 YAML 或重启。

| 你想做什么 | 发送给小云 |
| --- | --- |
| 添加查看群图缓存的快捷指令 | 加个 /cache，查看群图缓存 |
| 添加固定回复 | 加个 /hello，固定回复「你好」 |
| 起草群图缓存设置 | 把群图缓存改成 48 小时 |
| 查看已启用的快捷指令 | `/create list` |
| 移除一条快捷指令 | 在创造模式发送 `/create remove /cache`，再确认 |
| 查看模式状态或退出 | `/create status` 或 `/create exit` |

- 创造模式闲置 15 分钟后自动退出，确认卡 10 分钟内有效；退出、过期或重启会让未确认草稿失效。
- 首版支持预设动作与固定文本，最多保存 12 条快捷指令，不能覆盖已有 QQ 指令或别名。
- 群聊与其他账号无法开启模式、调用快捷指令或批准变更；创造模式不运行自定义代码，也不扩大工具权限。

## 与 `el-bot` / Grok Bot 的关系

- `el-bot` 是开源框架与工具箱（官方 QQ / 企微插件、`el-bot agent` / `daemon` / `runner` CLI）；小云是基于它构建的持续会话助理实践。
- Grok Bot 官方例程擅长单次 Webhook 问答；小云关注多轮上下文、工具审批、群聊隔离与多端接力，二者可分别接入企微与 QQ，见[Grok Bot 自动问答](/framework/grok)。
