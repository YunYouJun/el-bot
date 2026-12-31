# 关于 el-bot

## 演进历程

`el-bot` 从 2020 年基于 Mirai 的早期框架出发，历经 OneBot / NapCat 过渡、平台抽象与 AI 遥控探索，现已全面收口至官方协议与原生伴随端。完整时间轴与已退役能力去向见[演进历程与迁移对照](/guide/history)。

## 平台路线说明

后续演进聚焦三个方向：

1. **官方协议深度支持**：完善官方 QQ 的私聊、群 @、全量群消息与主动/富媒体能力，保持企业微信长连接与群 Webhook 稳定运行。
2. **统一插件抽象**：业务插件与命令只依赖 `el-bot/adapter` 的 `MessageContext` 与 `onSession` / `onMessage` / `onGroupMessage` / `onPrivateMessage` 钩子，跨平台复用。
3. **原生伴随端**：各平台客户端采用原生方案演进（本仓库保留 macOS SwiftUI 控制台 `apps/macos`，官方 iOS 客户端已在 `YunLeFun/bot` 独立演进）。

## 机关

本组织的名字取自「[命运石之门](https://zh.moegirl.org/命运石之门)」中男主[冈部伦太郎](https://zh.moegirl.org/zh-hans/冈部伦太郎)离别时的常用中二用语「El Psy Congroo」，由希腊语和拉丁语组成，大意为强化思路。

[未来道具研究所](http://futuregadget-lab.com/)也是作品中登场的一个架空组织，主要做一些有趣（能有用当然最好）的小工具。

## 设计

### 色彩

早期版本主题色取自 CSS3 自带色彩 `steelblue`（`#4682b4`）；切换为云朵小云形象后，当前站点与控制台采用云蓝配色（浅色 `#0066cc` / `#0a84ff`，深色 `#6eb8ff`）。
