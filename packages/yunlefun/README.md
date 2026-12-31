# 云乐坊 AI 点数渠道

`@el-bot/yunlefun` 为小云云端 DSH 增加独立的「云乐坊 AI 点数」模型提供商和授权设置页。个人 API Key 继续由原有提供商管理，授权或余额不足不会自动切换渠道，也不会修改已有会话的模型选择。

## 授权与计费

在 DSH 侧栏打开「云乐坊 AI」，确认扣点范围，再到云乐坊完成设备授权。客户端为 `el-bot-cloud`、应用为 `el-bot`，必须显式授予 `ai:agent`；普通 SSO 和会员登录不代表已授权扣点。授权绑定当前云端实例，连接它的手机、Mac、QQ 共用此账户积分，不能把这个模式当成面向陌生用户的独立钱包。

云端生成 P-256 安装密钥，使用新鲜 DPoP 证明调用 `desktop-auth` 和 `/ai/v1/el-bot/agent`。本地验证发行方签名、受众、应用、scope、安装指纹与到期时间。模型服务每次在线复查账号、客户端登记和 grant 撤销状态。凭据只保存在 profile 下 `el-bot-yunlefun/account.json`（目录 `0700`、文件 `0600`），浏览器、手机和模型提示词不会收到它们；运行器与 profile 必须由可信实例所有者管理。

服务端复用现有 AI Runtime 积分账本、预算、任务引擎、Worker 和 Sweeper，以 `appId=el-bot`、`scope=agent` 预留和结算。1 AI 点 = 1,000 micro_point。目录返回完整服务端价格，客户端不能指定 UID、厂商密钥、价格或计费应用。AI Runtime 使用共享的 DeepSeek V4 分词器计算消息和工具定义的输入量，结合输出上限动态预留，最终按供应商返回的用量结算。工具调用仅由 DSH 执行，网关 `maxSteps=1`，每次模型请求独立结算。

首版只开放经核对的 DeepSeek 文本及工具调用，不声明图片、流式逐字输出或推理强度选择。结果完成结算后回传 DSH，保留工具调用 ID、参数及用量。每请求最多 96 KiB 输入和 8,192 输出 token；超限在扣点前拒绝。

## 超时、恢复和撤销

发送前将请求编号和输入原子保存到私有文件；收到任务编号后删除本地输入副本。断网、重启和重试继续使用同一请求编号。设置页可查询原请求的任务、恢复结果或取消；取消未知准入的请求不会新建付费任务。未确认账务的收据持续保留，已结算收据最多保留 500 条。服务端任务和账本的保留期限沿用 AI Runtime 配置。

刷新凭据在发送前标记为使用中。响应丢失后要求重新授权，不会重放可能已经轮换的 refresh token。重新授权必须使用同一账户；账务未确认时阻止本地断开，避免丢失恢复入口。设置页的「停止本实例使用积分」清除本地授权；完整在线撤销到云乐坊账户的设备管理进行。

## 安装

先完成下述服务端发布和客户端登记，再在目标实例使用构建产物：

```sh
pnpm --filter @el-bot/yunlefun build
pnpm --filter @el-bot/yunlefun pack --pack-destination /tmp/el-bot-artifacts
```

把包解压到部署目录的 `yunlefun/`，作为只读目录挂载至 `/opt/dsh-runtime/node_modules/@el-bot/yunlefun`；可合并 [Compose 覆盖文件](./deploy/compose.override.yaml)。使用既有 HOME 和 profile，先运行配置预览：

```sh
node yunlefun/deploy/configure.mjs --profile-directory "$HOME/.dsh/profiles/cloud"
```

核对目录与两个 HTTPS origin 后，以同一参数加 `--apply` 执行。脚本为原 manifest 和 patch 创建 `0600` 备份，仅追加新 bundle。默认公开 origin 为 `https://bot.yunle.fun`，模型 Runtime 默认使用 `https://api.yunle.fun`。已有配置需将插件的 `runtimeOrigin` 更新为该地址，重启服务后生效。

## 服务端发布依赖

配套服务端需与插件一同就绪：

1. `authorization-core` 增加只允许设备适配器且显式同意的 `ai:agent` scope，并按 SSO Registry 审批流程登记 `el-bot-cloud` 客户端。
2. `desktop-auth` 配置独立的 `/ai/v1/el-bot/agent` 授权映射及授权页范围说明。
3. AI Runtime、Worker 与 Sweeper 启用 agent 产品、工具结果桥接和原请求查询入口。
4. 控制集合中配置 `application:el-bot` 策略（显式启用 `enabled`、`modelEnabled` 与 `capabilities.agent`，并设置独立的 `applicationDailyProviderCapMicroCny`）。
5. 建议先用合成账号验证授权、文本与工具循环、余额不足、取消、重放与 grant 撤销，确认预留与结算一致后再接入实际账户。
