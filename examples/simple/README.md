# 官方平台命令示例

在 `el-bot.config.ts` 中配置官方 QQ（`@el-bot/plugin-qq`）或企业微信（`@el-bot/plugin-wecom`）平台插件，使用 Node.js 22.18 或更高版本。
在仓库根目录执行 `pnpm install`、`pnpm build`，然后执行 `pnpm example:simple` 启动。
启动需要已配置的官方机器人凭据；构建和测试不需要连接机器人。

`bot/plugins/ping.ts` 使用 `defineBotPlugin()` 和 `bot.command()` 注册命令。
私聊发送 `ping` 收到 `pong`；群聊 @机器人后再发送 `ping`，或使用「机器人名字 ping」。
`help` / `帮助` 查看列表，`help ping` 查看单条说明。命中命令后不再执行普通消息 hooks。

完整接口与加载规则见[插件开发](https://bot.elpsy.cn/framework/plugins)。
