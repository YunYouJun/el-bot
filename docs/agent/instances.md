---
title: 实例隔离与恢复
description: 用 --profile 隔离 QQ 机器人配置与会话，区分 Codex 和 ACP 的账户布局，并执行只读诊断与无损恢复。
---

# 实例隔离与恢复

无需 YunLeFun 账户或额外控制台。QQ 官方 AppID / AppSecret 用于机器人鉴权，所选程序的本机账户或提供方配置用于模型访问；首次 `/pair` 将遥控权限限定到本人 QQ，绑定会在重启后保留。

## 创建独立实例

每个机器人、程序或环境使用一个独立名称，例如 `personal`、`codebuddy`、`dsh`、`agy`。名称只允许小写字母、数字、下划线和短横线，最长 64 个字符。先按[安装 CLI](/agent/setup#安装-cli)准备工具。

以下创建 Codex 实例：

```bash
el-bot codex --profile personal init --project /absolute/path/to/my-project --name my-project
el-bot codex --profile personal paths
```

| 内容 | `personal` 实例的默认路径 |
| --- | --- |
| 配置 | `~/.el-bot/codex/personal/config.json` |
| QQ 凭据 | `~/.el-bot/codex/personal/credentials.env` |
| 绑定、任务和会话索引 | `~/.el-bot/codex/personal/state.json` |
| Codex 账户配置与会话 | `~/.el-bot/codex/personal/codex/` |

新 Codex profile 使用独立 `CODEX_HOME`，需要在该目录登录 Codex。使用 `paths` 显示的绝对路径（macOS / Linux 示例）：

```bash
CODEX_HOME="$HOME/.el-bot/codex/personal/codex" codex login
el-bot codex --profile personal check --all
el-bot codex --profile personal check --all --json
el-bot codex --profile personal start
```

Windows PowerShell 先将 `$env:CODEX_HOME` 设为 `paths` 的 `codexHome`，再执行 `codex login`。不要复制或上传另一个实例的登录文件。初始化、检查、恢复和启动都应传入相同的 `--profile`。

Codex 子进程默认不继承宿主 `OPENAI_API_KEY` 等提供方密钥；需要自定义服务环境变量时，在配置中使用 `codexEnvAllowlist`（例如 `["OPENAI_API_KEY"]`），由运行服务的环境提供值。平台运行变量、语言和代理设置继续可用，`QQ_BOT_*` 始终不传给子进程。

::: note 隔离边界
profile 提供的是账户与文件布局隔离；同一操作系统用户仍可访问这些目录，它不是容器或操作系统级权限边界。
:::

### ACP 实例（CodeBuddy / dsh / agy）

```bash
el-bot agent --profile codebuddy init --agent codebuddy --project /absolute/path/to/my-project
el-bot agent --profile codebuddy paths
el-bot agent --profile codebuddy check --all --json
```

`dsh` 和 `agy` 分别使用独立的 `--profile` 与 `--agent`。ACP profile 将配置、凭据与状态保存在 `~/.el-bot/codex/<profile>/`，不创建或使用 Codex 账户目录；`paths` 为兼容显示的 `codexHome` 对 ACP 无效。

| 隔离内容 | Codex profile | ACP profile |
| --- | --- | --- |
| el-bot 配置、QQ 凭据、绑定与任务 | 独立 | 独立 |
| 本机程序账户与会话目录 | 独立 `CODEX_HOME` | 沿用程序自己的配置，需另按程序方式隔离 |
| 提供方环境变量 | `codexEnvAllowlist` | `agentEnvAllowlist` |

切换程序时创建新 profile，不把已有 Codex 会话交给 ACP。可执行文件、环境变量与权限差异见[选择任务程序](/agent/providers)。

## 自动校验机器人与环境

首次启动会将状态固定到 `AppID`、QQ 测试环境 `sandbox`、`profile` 名称及程序身份（Codex 记录账户目录，ACP 记录程序与可执行文件）。之后身份不匹配会在连接前报错，保留原绑定和历史。

旧版状态缺少 AppID 元数据时，首次启动会先生成 `state.json.before-instance.json` 私有备份，再使用当次本机凭据接管。升级前请用 `paths` 核对原文件并确认凭据属于原机器人，不要删除状态来绕过检查。

ACP 拒绝接管已有会话 / 任务却缺少程序标识的旧状态。切换程序时必须使用新实例，旧状态保留给原程序。

显式 `--credentials` 或 `--profile` 只读取指定实例的凭据文件，不接受环境变量覆盖，也不回退到当前目录 `.env`。AppID 和 AppSecret 必须来自同一来源，缺失其一即报错。默认模式按「完整进程环境 → 默认凭据文件 → 当前目录 `.env`」读取，不跨来源拼接。

未指定 profile 时，旧默认路径继续有效；仅更换 `--config` 不会自动隔离凭据和状态，建议新实例始终使用 `--profile`。不要让多个进程共享同一个状态文件。

## 归档检测与连接诊断

```bash
el-bot agent --profile personal check --all
el-bot agent --profile personal check --all --json
```

- Codex 检查会读取会话并分页查询归档列表，区分可续聊、已归档、丢失和项目路径变化。启动时提示不可续聊的项目，但保留 QQ 查询与恢复入口。
- 在 QQ 中发送 `/diagnose [项目]`，只读查询对应项目的会话状态，不调用模型。
- `check --all` 另验证 QQ 鉴权和网关访问；Codex 按账户类型预检模型，ACP 的账户与模型项标为 `SKIP`。
- 诊断汇总所有独立检查项：会话或本机程序失败不会遮住独立的 QQ 检查。任一失败退出码为 `1`。
- `--json` 输出 `version`、`ok` 与 `checks`（每项含 `id`、`status`、`summary`，失败时含 `actions`），不包含密钥、主人 ID、会话 ID 或原始服务端错误。

只有显式运行 `recover` 才修改续聊索引；诊断不会重置绑定、自动取消归档或重试任务。

## 明确恢复，不丢历史

失败卡片按原因提供「连接诊断」「新建会话」按钮。「新建会话」绑定失败任务所属的项目，避免切换项目后误改当前项目。

- 服务在线：发送 `/new my-project` 清除该项目的续聊索引；省略项目时使用当前项目。
- 服务不可用：先停止进程，再在本机运行 `el-bot agent --profile personal recover --project my-project`。
- Codex 手工绑定已有会话：核对原账户、目录和归档状态后，使用 `/thread use 会话ID`。ACP 暂不支持手工绑定。

`recover` 会先备份原状态并校验实例身份和状态锁，只清除指定项目的续聊绑定。本人绑定、其他项目、任务结果、消息去重记录与原程序中的会话全部保留。恢复命令不连接 QQ、不启动模型，也不自动重试失败任务。备份文件含私人会话信息，勿提交到 Git。

## 与 Desktop 连接的区别

本节仅适用于 Codex，ACP 程序不接受 Codex Desktop 配置。

`codexConnection: "desktop"` 连接桌面正在运行的共享后端，账户与会话目录由桌面决定，因此不支持 profile 的独立 `CODEX_HOME`。需要连接共享后端时，使用独立 `--config`、`--credentials`、`--state` 隔离机器人数据，并遵循 [Codex Desktop 管理](/agent/desktop)。默认 stdio 的 profile 可单独配置桌面宿主工具；宿主工具仍操作桌面自身账户与数据。
