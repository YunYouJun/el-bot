# el-bot

[![docs](https://img.shields.io/badge/docs-online-blue)](https://docs.bot.elpsy.cn/)
[![api](https://github.com/YunYouJun/el-bot/workflows/api/badge.svg)](https://docs.bot.elpsy.cn/api/)
[![npm](https://img.shields.io/npm/v/el-bot?logo=npm)](https://www.npmjs.com/package/el-bot)
![node-current](https://img.shields.io/node/v/el-bot)

官方 QQ / 企业微信机器人框架与本机 AI 程序遥控 CLI。非官方协议（Mirai、go-cqhttp、OneBot、NapCat）及历史旧插件已移除。

More info see [README.md](https://github.com/YunYouJun/el-bot#readme).

## QQ 遥控 Codex / CodeBuddy / dsh

Node.js 22.18+、已登录的 Codex CLI（或 CodeBuddy / dsh）和 QQ 官方机器人 AppID / AppSecret 准备好后：

```bash
el-bot codex init --project /absolute/path/to/project --name project
el-bot codex check --all
el-bot codex start
```

首次启动后，将终端显示的 `/pair ...` 绑定码私聊发送给自己的 QQ 机器人。
在 QQ 后台启用 WebSocket 并配置出口 IP 白名单。配置、凭据和状态默认保存在 `~/.el-bot`，不会覆盖已有绑定。

使用 `el-bot codex --help` 查看命令，`el-bot --version` 查看版本。
`el` 别名与 `el-bot dev [root]` 机器人入口保留。
完整文档：[QQ 遥控接入](https://docs.bot.elpsy.cn/development/codex-remote)。

### 使用 AI 接入

把 [AI 接入提示词](https://github.com/YunYouJun/el-bot/blob/main/docs/codex/ai-setup.md)和项目路径交给本机助手。
助手使用 `el-bot codex init --no-prompt` 创建配置，通过 `check` / `check --all` 检查登录与 QQ API；
你在本机填写 AppSecret，并在 QQ 私聊完成绑定。不要把密钥或完整状态发给 AI。
文档站部署后提供 [llms.txt](https://docs.bot.elpsy.cn/llms.txt) 与 [完整 Markdown](https://docs.bot.elpsy.cn/llms-full.txt)。
