---
title: 用 AI 快速接入
description: 复制提示词，让本机 AI 助手接入 Codex、CodeBuddy、dsh 或 Antigravity (agy)，检查环境并引导 QQ 官方机器人绑定。
---

# 用 AI 快速接入

把下面的提示词交给能执行本机命令的 AI 助手（例如 Codex、Claude Code 或 Antigravity）。助手使用现有 CLI 完成环境检查、项目配置与只读诊断；任务程序沿用自己的账户或模型提供方配置。QQ 平台登录、AppSecret 填写与首次 `/pair` 绑定由你本人在自己的设备上完成。

::: info 版本与实例
先检查安装版本和 CLI 帮助。新增程序接入（`codebuddy`、`dsh`、`agy`）需确认安装包包含对应 `--agent` 选项，见[选择任务程序](/agent/providers)与[安装 CLI](/agent/setup#安装-cli)。新实例使用独立 `--profile`；AppID 校验与恢复见[实例隔离与恢复](/agent/instances)。无需 YunLeFun 账户。
:::

## 复制给你的 AI 助手

填写目标程序与真实项目路径。已有实例请说明正在使用的 profile 或自定义路径；切换程序使用新实例。

```text
请帮我把 QQ 官方机器人接入本机 AI 程序，实际完成环境检查、初始化和连接诊断。

目标程序：codex（可改为 codebuddy、dsh 或 agy；dsh 指 DeepSeek Harness，agy 指 Antigravity）
目标项目绝对路径：<替换为自己的项目目录>
项目名称：my-project
新实例名称：personal（不同程序使用不同名称；已有实例沿用原 profile 或路径）
可选的 el-bot 源码目录或本地 tgz：<有则填写>

先阅读当前版本的 docs/agent/ai-setup.md、docs/agent/providers.md、docs/agent/instances.md 和 docs/agent/setup.md。
源码不可用时，读取 https://bot.elpsy.cn/llms.txt 中的原始 Markdown 链接；
若在线文档尚未部署或与安装包版本不同，以对应 Git revision 的 docs Markdown 和实际 --help 输出为准。

请按以下步骤执行，并在缺少用户登录或凭据时明确说明需要我完成的操作：
1. 检查操作系统、Node.js（22.18+）、包管理器、目标项目是否存在，以及目标程序的 --version。
   Codex 检查 codex login status；CodeBuddy / dsh / agy 检查对应 CLI 与 ACP 启动模式（dsh 需要可用的 acp profile）。
2. 执行 el-bot --version、el-bot agent --help 和 el-bot agent init --help，确认目标程序的接入入口。
   默认 Codex 也可使用 el-bot codex；若安装包缺少目标 --agent 选项，使用我指定的本地 tgz 或源码构建
   （源码目录先 pnpm install、pnpm build，再用 pnpm cli agent），不要在目标项目里克隆 el-bot 仓库。
3. 用 el-bot agent --profile personal paths 核对配置、凭据和状态路径。
   已有实例保留绑定、会话和其他项目，跳过重复 init，保留已有状态文件，不启动第二个共享同一状态的实例。
   切换程序时创建新 profile，不复用原会话状态。
4. 未初始化时执行：
   el-bot agent --profile personal init --agent <目标程序> --project "目标项目绝对路径" --name my-project --no-prompt
   让我在本机交互终端或私有编辑器填写 QQ 凭据。
   禁止索要、读取、打印或上传 AppSecret、Token、完整凭据文件和状态内容；只报告路径与脱敏结果。
   - Codex profile 使用独立账户目录：按 paths 显示的 CODEX_HOME 让我自行执行 codex login，不复制已有登录文件。
   - ACP 程序（codebuddy / dsh / agy）沿用各自本机账户配置，不使用 paths 的 codexHome，也不写入 Codex Desktop / management 等专用字段。
   - GUI 环境找不到 CLI 时设置 agentExecutable；提供方需要环境变量时仅将变量名写入 agentEnvAllowlist，值由本机环境提供。
5. 执行 el-bot agent --profile personal check；凭据填写后执行 el-bot agent --profile personal check --all --json。
   读取所有 checks 的 id、status、summary 和 actions（退出码 1 表示至少一项失败，需逐项查看）。
   这些检查为只读操作，不会启动模型任务、建立 QQ 长连接或发送消息。
   ACP 的账户与模型检查会返回 skip，需提醒我握手通过不代表登录或模型额度已就绪。
6. 引导我在 https://q.qq.com/ 启用 WebSocket、配置本机出口 IP 白名单，并确认测试 QQ 可添加机器人。
   如果机器人原使用 Webhook，说明切换会影响旧服务，让我决定切换或使用另一机器人。
7. 本地与 QQ 必需检查通过后，在我可见的终端前台运行 el-bot agent --profile personal start。
   由我本人把终端显示的 /pair 绑定码私聊发给机器人，不设置开机自启动。
8. 给出 QQ 验收步骤：/help 或 /menu 打开快捷菜单、/projects 点选项目（或 /project my-project）、/status，
   随后由我发送「请只回复 QQ_AGENT_READY，不使用工具、不修改文件」，最后用 /result 查询，再发一个后续问题验证续聊。
   最终汇报已执行命令、脱敏检查结果、配置路径和仍待我完成的步骤。

以上 el-bot agent 命令在源码模式下替换为 pnpm cli agent；Codex 旧入口 el-bot codex 仍可使用。
每一步使用相同的 --profile；自定义 --config、--credentials、--state 时，参数放在 agent / codex 之后并保持一致。
若检查发现会话归档或目录变化，解释 /diagnose、/new 项目 与停机后 recover --project 项目的区别，保留历史且不自动重试任务。
```

## 助手的执行顺序

| 阶段 | 助手可以完成 | 用户完成 |
| --- | --- | --- |
| 检查环境 | 检测版本、项目路径、CLI 帮助与所选协议入口 | 在对应程序中登录或配置提供方 |
| 初始化 | 使用 `init --no-prompt` 创建项目配置与凭据模板 | 在本机填写 AppID / AppSecret |
| 检查连接 | 执行 `check`、`check --all --json` 并输出脱敏诊断 | QQ 开放平台设置与登录 |
| 绑定和验收 | 在可见终端启动，说明 QQ 命令与预期结果 | 私聊发送 `/pair` 绑定码与测试提示词 |

`init --no-prompt` 未读取到凭据时会生成空模板，此时属于「初始化完成、QQ 凭据待填写」。`check --all` 验证本机协议与 QQ AccessToken / 网关可达性；Codex 另按账户类型预检模型，ACP 的账户、模型及不可查询会话项会返回 `skip`。只有 QQ 私聊收到结果且 `/result` 可查询，才能确认端到端接通。

## 非交互初始化示例

以下创建独立 CodeBuddy 实例；`dsh` 或 `agy` 替换 profile 名与 `--agent` 值。Codex 独立登录步骤见[创建独立实例](/agent/instances#创建独立实例)。

```bash
el-bot agent --help
el-bot agent --profile codebuddy paths
el-bot agent --profile codebuddy init --agent codebuddy --project /absolute/path/to/my-project --name my-project --no-prompt
el-bot agent --profile codebuddy check
```

凭据填写与平台设置完成后：

```bash
el-bot agent --profile codebuddy check --all --json
el-bot agent --profile codebuddy start
```

已有配置时跳过 `init`。显式使用 `--config` 指定新配置时，须同时指定独立的 `--credentials` 与 `--state`，且不要把状态文件放在目标项目内。

## AI 可读的文档入口

文档构建从当前 Markdown 源文件自动生成以下产物：

- [llms.txt](/llms.txt)：全部活跃文档的分栏导航与原始 Markdown 链接。
- [llms-full.txt](/llms-full.txt)：全部活跃文档合并后的单一 Markdown 合集。
- <a href="/ai/agent/ai-setup.md">本页 Markdown</a>：AI 快速接入原始 Markdown。
- <a href="/ai/agent/providers.md">选择任务程序 Markdown</a>：Codex / CodeBuddy / dsh / Antigravity 对比与配置。
- <a href="/ai/agent/setup.md">完整安装与接入 Markdown</a>：配置、命令、卡片、权限与排错。

`llms.txt` 遵循 [llmstxt.org](https://llmstxt.org/) 约定，不会自动赋予助手账户权限或替代 QQ 平台授权。文档与安装版本不一致时，以对应 Git revision 的原始 Markdown 为准。
