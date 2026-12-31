# 日志系统

`el-bot` 框架使用 [winston](https://github.com/winstonjs/winston)（搭配 consola 终端输出）提供分级日志。在插件内可以直接使用 `ctx.logger` 或为单个插件创建带标签的 `pluginLogger`：

```ts
import { defineBotPlugin, pluginLogger } from 'el-bot'

export default defineBotPlugin({
  pkg: { name: 'hello' },
  setup(ctx) {
    ctx.logger.success('插件已就绪')
    pluginLogger.child({ plugin: 'hello' }).info('已绑定当前插件日志标签')
  },
})
```

```text
[el-bot] [success] 插件已就绪
```

## 日志等级

- `success`：关键操作完成提示
- `info`：常规运行信息
- `warning`：可恢复警告
- `error`：错误与异常详情
- `debug`：调试细节

在 `el-bot daemon` 与 `el-bot codex` 中，日志和错误输出会自动脱敏密钥、Token、Cookie 与 `aeskey`；详见[本地守护进程](/guide/daemon)。
