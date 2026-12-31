# 配置讲解

在 `el-bot.config.ts` 中通过 `defineConfig()` 配置机器人名称、管理员、插件目录与官方平台适配器插件：

```ts
import { defineConfig } from 'el-bot'

export default defineConfig({
  bot: {
    name: '小云',
    master: [], // 填写平台账号 ID（字符串或数字）
    admin: [],
    autoloadPlugins: true,
    pluginDir: 'bot/plugins',
    plugins: [
      // 在此显式传入 qqPlugin / wecomPlugin 等官方平台插件
    ],
  },
  server: {
    port: 7777,
    webhooks: {
      enable: false,
      octokit: { secret: '' },
    },
  },
})
```

## 关键字段

- `bot.name`：群聊命令昵称前缀，如配置为「小云」时可通过「小云 命令」触发。
- `bot.master` / `bot.admin`：支持 `string | number`，兼容官方平台的 OpenID / UserID。
- `bot.plugins`：显式配置的插件数组，包含官方平台适配器插件。
- `bot.autoloadPlugins` / `bot.pluginDir`：是否自动扫描自定义插件目录。
- `qq`：可选的官方 QQ 频道 SDK 配置（`qq-guild-bot`）。

原 Mirai / NapCat / go-cqhttp 相关配置字段（`mirai`、`napcat`、`legacyQQ`）已移除，详见[平台插件说明](/development/platform-plugins)。
