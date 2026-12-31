# 辅助工具 utils

`utils` 提供通用辅助函数（例如 `utils.isUrl`、`utils.config`、`utils.renderString` 与错误处理工具）。

原依赖 Mirai 消息类型的 `utils.InnerMode` 已移除；多轮会话状态建议在业务插件内按 `${session.platform}:${session.accountId}:${session.chat.type}:${session.chat.id}` 为键使用 `Map` 或持久化存储管理。
