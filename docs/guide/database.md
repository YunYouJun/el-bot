# 数据系统

`el-bot` 按使用场景区分两套相互独立的存储层，按需启用即可。

## 1. 本地守护进程（`el-bot daemon`）：内置 SQLite

`el-bot daemon` 默认使用本机 SQLite 文件 `~/.el-bot/daemon/daemon.db`（目录权限 `0700`、文件权限 `0600`），保存入站去重、任务状态机、审批记录和项目路由，**无需安装额外数据库服务，也不经过云端中转**。详见[本地守护进程](/guide/daemon)。

## 2. 机器人框架（`el-bot`）：可选 MongoDB

自定义框架插件需要跨主机共享数据时，可以按需开启 [MongoDB](https://www.mongodb.com/)（基于 [Mongoose](https://mongoosejs.com/)）。默认关闭（`enable: false`）。

先将连接字符串放入本机环境变量（勿提交到 Git）：

```bash
# .env
BOT_DB_URI=mongodb+srv://your-user:your-password@your-host/el-bot
```

再在 ESM 配置文件 `el-bot.config.ts` 中启用：

```ts
import process from 'node:process'
import { defineConfig } from 'el-bot'

export default defineConfig({
  db: {
    enable: true,
    uri: process.env.BOT_DB_URI,
    analytics: false,
  },
})
```

- `enable`：是否连接数据库。
- `uri`：完整的 MongoDB 连接 URI（含库名）。
- `analytics`：预留统计开关。

连接成功后，插件可通过 `ctx.db` 访问 `mongoose.Connection` 实例；模型定义与查询用法见 [Mongoose 文档](https://mongoosejs.com/docs/guide.html)。
