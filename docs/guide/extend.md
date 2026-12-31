# 扩展功能

## 全局安装与 CLI

安装 `el-bot` 后可直接使用统一 CLI：

```bash
pnpm add -g el-bot
el-bot --help
el-bot agent --help
el-bot dev .
```

原 Mirai 辅助命令（`el install mirai`、`el start mirai`）已移除。

## Webhook

`el-bot` 内置基于 Hono 与 `@octokit/webhooks` 的可选 Webhook 服务：

```ts
export default defineConfig({
  server: {
    port: 7777,
    webhooks: {
      enable: true,
      octokit: {
        secret: process.env.GITHUB_WEBHOOK_SECRET || '',
        middlewareOptions: { path: '/webhook' },
      },
    },
  },
})
```

启用后可通过 `ctx.webhook` 访问 Webhook 实例并注册事件处理器，向指定官方平台发送通知时请显式调用 `ctx.send(adapterId, target, content)`。
