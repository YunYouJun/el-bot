# 权限与状态

原依赖 Mirai 联系人类型的 `bot.status` / `isListening` 已移除。跨平台权限判断请直接使用 `bot.user` 或在业务插件内基于 `MessageContext`（`platform`、`accountId`、`sender.id`、`chat.id`）自行校验：

```ts
if (bot.user.isAllowed(session.sender.id)) {
  await session.reply('已通过管理员校验')
}
```

不同平台或账号下相同 ID 不应视为同一身份，建议将 `platform`、`accountId` 与 `sender.id` 联合校验。
