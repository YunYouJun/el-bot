---
title: Codex Desktop 管理
description: 接入桌面宿主项目、聊天、侧栏、工作树、插件与自动化，按本机版本发现 API 并确认管理写操作。
---

# Codex Desktop 管理

::: warning 实验功能（仅 Codex）
Desktop 宿主和共享后端管理属于显式启用的实验功能，仅适用于 Codex，ACP 程序不接受相关配置。首次接入以当前安装版本的 `desktop-check` 和真实只读列表为准。
:::

接入桌面适配器后，可以在 QQ 查看 Codex Desktop 的项目、聊天与工具目录，调用宿主提供的聊天、侧栏、工作树、插件和自动化工具。可用范围随本机安装版本变化，以 `/desktop tools` 返回为准。

## 两个接入层

| 接入层 | 用途 |
| --- | --- |
| `app-server` | 项目与会话协议、模型、Skills、MCP、插件、配置与事件 |
| Desktop 宿主 | 桌面项目、聊天、侧栏、工作树、插件与自动化等宿主工具 |

`app-server` 目录与协议功能使用 `management.enabled`、`experimentalApi`；Desktop 宿主使用 `desktop.server`、`pipePath`、`threadId`。

`/projects` 始终表示 el-bot 配置中的可执行项目白名单；`/desktop projects` 调用宿主的 `list_projects`，浏览桌面项目不会自动将其加入执行白名单。

## 本机准备

先完成[QQ 绑定与基础接入](/agent/setup)。桌面应用需要保持运行，并提供随应用分发的 `codex-app-tools/server.mjs` 与 `CODEX_APP_TOOLS_PIPE_PATH` 管道。选择一个已有桌面聊天作为专用上下文：

```bash
el-bot codex desktop-init \
  --thread-id <专用桌面聊天ID> \
  --pipe-path <运行中宿主提供的绝对管道路径>
el-bot codex desktop-check
el-bot codex start
```

`desktop-init` 保留已有项目、模型、凭据与绑定；已有 `desktop` 配置时拒绝覆盖。可用 `--server /absolute/path/to/server.mjs` 指定适配器路径，并支持 `--config`、`--credentials`、`--state`。

`desktop-check` 只调用工具目录与项目列表，不创建聊天、不启动模型任务、不发送 QQ 消息。若运行环境未提供宿主管道路径，应停在基础 app-server 接入；程序不会扫描或猜测管道。

## 共享 app-server

默认 `codexConnection: "stdio"` 启动独立 app-server。如需连接已有桌面后端：

```json
{
  "codexConnection": "desktop",
  "codexSocket": "/absolute/path/to/app-server-control.sock",
  "experimentalApi": true,
  "management": {
    "enabled": true,
    "allowedMethods": []
  }
}
```

`desktop` 模式运行 `codex app-server proxy`（省略 `codexSocket` 时使用 CLI 默认控制套接字），不会启动或重启共享 daemon，退出时仅终止自身代理进程。使用 `/threads` 浏览当前项目会话，`/thread use ID` 绑定已有会话。

## QQ 命令

| 命令 | 功能 |
| --- | --- |
| `/desktop projects` | 桌面宿主项目列表 |
| `/desktop chats` | 桌面聊天、固定项与侧栏信息 |
| `/desktop tools [页码]` | 当前宿主工具目录 |
| `/desktop schema 工具 [页码]` | 工具说明与输入 schema |
| `/desktop call 工具 JSON` | 校验参数后调用宿主工具；写操作生成待确认请求 |
| `/api [方法前缀] [页码]` | 当前 CLI 版本生成的 app-server 方法目录 |
| `/api schema 方法 [页码]` | 方法参数定义 |
| `/api type 类型名 [页码]` | 查看参数中 `$ref` 引用的类型 |
| `/rpc 方法 JSON` | 调用当前版本提供的协议方法 |
| `/models`、`/skills`、`/plugins`、`/mcp` | 浏览模型、技能、插件与 MCP 状态 |
| `/threads [游标]` / `/thread use ID` / `/thread fork` | 浏览、绑定或复制当前项目会话 |
| `/review [目标 JSON]` | 代码审查，默认审查未提交改动 |
| `/steer 提示词` | 向当前执行中的任务补充要求 |
| `/events [页码]` | 最近 50 条脱敏 app-server 通知 |
| `/inspect ID [页码]` | 查看待确认管理操作全部详情 |
| `/confirm ID` / `/cancel ID` | 执行一次管理操作或取消 |
| `/manage-result ID [页码]` | 查询最近管理结果 |

也可在本机直接生成当前版本协议目录：

```bash
el-bot codex api --experimental
el-bot codex api --experimental --method project/list
```

`experimentalApi: true` 仅开启协议协商，不安装插件或授予宿主权限。

## 管理操作示例

```text
/desktop projects
/desktop chats
/desktop schema set_thread_title
/desktop call set_thread_title {"threadId":"目标聊天ID","title":"新标题"}
/inspect 返回的请求ID
/confirm 返回的请求ID
```

app-server 管理写操作使用相同确认流程：

```text
/api schema thread/archive
/rpc thread/archive {"threadId":"当前项目会话ID"}
/inspect 返回的请求ID
/confirm 返回的请求ID
```

## 权限与执行边界

- 所有命令均经过本人绑定、消息去重与持久化校验。只读查询直接执行；写操作须全部详情页送达后才接受同 ID 确认，10 分钟过期、不跨进程恢复、不自动重放。
- 管理写操作与标准任务互斥。管理结果最多缓存最近 20 次（每次最多 100,000 字符），进程退出后不保留。
- `/rpc` 对线程 ID 核验工作目录，对文件路径执行绝对路径与符号链接校验；路径操作必须落在执行项目白名单内。
- 模型任务入口（`thread/start`、`thread/resume`、`thread/fork`、`turn/start`、`turn/steer`、`review/start`）及 `thread/realtime/start`、`thread/queue/start` 不通过通用 `/rpc` 旁路启动；请使用 `/run`、`/thread`、`/new`、`/review` 与 `/steer`。
- 账户登录/退出、配置写入、进程执行等特殊接口需在 `management.allowedMethods` 显式许可，许可后仍逐次确认。
- QQ 显示结果自动隐藏已识别的凭据、环境变量和本机路径。

协议参考：[OpenAI Docs：Codex App Server](https://learn.chatgpt.com/docs/app-server)。
