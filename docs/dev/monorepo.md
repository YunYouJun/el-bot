---
title: Monorepo 开发与发布
description: 工作区目录职责、开发与 CI 验证命令、依赖约定、npm OIDC 发布流程。
---

# Monorepo 开发与发布

工程约定参考 [starter-monorepo](https://github.com/YunYouJun/starter-monorepo)。开发环境使用 `.node-version` 指定的 LTS Node.js 26.13.0 与 `packageManager` 固定的 pnpm 11.24.0；发布兼容性验证覆盖最低支持版本 Node.js 22.18.0（tsdown 目标 `node22`）。

## 目录与职责

| 目录 | 用途 |
| --- | --- |
| `packages/el-bot` | 机器人框架、Nest 适配器与统一 CLI（`el-bot` / `el`），唯一发布到 npm 的包 |
| `packages/qq-sdk` | 官方 QQ API、WebSocket 网关与 Webhook 签名验证（随 `el-bot` 打包） |
| `packages/plugin-qq` | 官方 QQ 平台插件（C2C 私聊、群 @、全量群消息与频道 SDK），复用 `qq-sdk` |
| `packages/plugin-wecom` | 官方企业微信插件（智能机器人长连接、群 Webhook 与独立 CLI） |
| `packages/plugin-grok` | Grok Bot 官方 Webhook 问答及鉴权结果回调插件 |
| `packages/commands` | 私有公共命令注册核心 `@el-bot/commands`（`CommandCatalog<T>`） |
| `packages/codex` | Codex app-server / proxy、版本 schema 与 ACP v1 stdio 客户端 |
| `packages/daemon` | 本地无头守护进程（企业微信直连、SQLite 状态机与 Paseo 调度） |
| `packages/persona` | 便携式 Markdown 人物卡解析、校验与不可变快照库 |
| `packages/create-app` | 项目脚手架 `@el-bot/create-app`，随包携带 TS 模板 |
| `packages/dsh` | 自托管 DSH 运行时集成（人物卡、QQ 分组/防护、接管、派单与发版通知） |
| `packages/mobile` | 自托管 DSH 伴随网关 bundle（`/el-bot/mobile/v1/` 与 Web 网关） |
| `packages/yun-apple` | Apple 平台共享模型、协议客户端与 SwiftUI 组件（服务 `apps/macos`） |
| `packages/yunlefun` | 自托管 DSH 兼容的云乐坊账号与额度辅助包 |
| `apps/qq-codex` | 私有 QQ 遥控实现模块，向统一 CLI 注册 `codex` / `agent` 子命令 |
| `apps/macos` | 原生 SwiftUI 6 macOS 控制台（`ElBot.app`） |
| `apps/dsh-cloud` | 自托管 DSH 云端部署脚本、`release-relay` 与 `todo-inbox` |
| `apps/wecom-grok` | 企微 + Grok Bot 问答桥接应用 |
| `examples/*`、`demo` | 基于官方平台插件的示例（启动需真实机器人凭据） |
| `docs` | VitePress 文档站，配合 `scripts/build-ai-docs.mjs` 自动生成 AI 可读产物 |

## 开发命令

```bash
pnpm install
pnpm build                 # packages/* 与 apps/* 中声明了 build 的包
pnpm dev:lib               # 监听 qq-sdk 与 @el-bot/create-app 构建
pnpm test                  # 一次性运行 Vitest 测试
pnpm test:cli              # 打包后在隔离目录安装并验证 CLI 与导入
pnpm cli agent --help      # 统一 CLI 源码入口
pnpm lint                  # 全仓 ESLint
pnpm typecheck             # 全仓类型检查（含 docs）
pnpm typecheck:packages    # 各独立包类型检查
pnpm docs:dev              # 本地开发文档站
pnpm docs:build            # 生成卡片示例、AI 文档、构建站点与旧路由重定向
pnpm typecheck:docs        # 文档 Vue / TS 类型检查
pnpm macos:test            # 运行 Swift 单元测试
```

- `pnpm dev` / `pnpm dev:simple` / `demo` 依赖本机真实机器人凭据，不属于无凭证工程验证。
- CI 使用 `pnpm install --frozen-lockfile`：普通 CI 在 Linux 与 Windows 运行构建、Node 测试与 tarball 冒烟（浏览器卡片渲染与 `typecheck:packages` 仅在 Linux 执行）；macOS 构建、原生测试与 DMG 打包由 `.github/workflows/desktop.yml` 覆盖。

## 新增包约定

1. 在 `packages/<name>` 创建 `package.json`、`src/index.ts`、`tsconfig.json`、`tsdown.config.ts`。
2. 继承根 `tsconfig.base.json`，使用 ESM 与 strict TypeScript，生成类型声明并正确指向 `exports`。
3. 共享外部依赖版本写入 `pnpm-workspace.yaml` 并以 `catalog:` 引用；内部依赖使用 `workspace:*`。
4. 声明 `build`、`dev`、`typecheck` 脚本与完整直接依赖；新增测试放在包内 `test/` 或 `src/`。

## 依赖与打包说明

- `el-bot` 是 `el-bot` / `el` 可执行文件的唯一发布包；`apps/qq-codex`、`packages/commands`、`packages/daemon`、`packages/codex`、`packages/persona`、`packages/plugin-qq`、`qq-sdk` 等均按内部映射打包或通过 `pnpm` 的 `beforePacking` 钩子清理私有依赖，避免发布 `workspace:` / `catalog:` 清单。
- `pnpm test:cli` 在独立目录安装打包产物，校验 framework / Nest / adapter 导入、严格 TypeScript 消费端、CLI JSON 诊断与凭据脱敏；支持传入已有 tarball：`pnpm test:cli dist/el-bot-<版本>.tgz`。
- 文档站采用 VitePress 2 预览版以匹配 Vite 8；升级时需同步验证 `pnpm docs:build` 与 `pnpm typecheck:docs`。文档 AI 导出机制见[AI 文档系统](/dev/ai-docs)。
- 生产依赖安全状态以 `pnpm audit` 实时输出为准。

## npm OIDC 发布

`.github/workflows/release.yml` 通过 GitHub Actions 的 npm Trusted Publishing（OIDC）发布 `el-bot`，不依赖静态 `NPM_TOKEN`：

| 字段 | 值 |
| --- | --- |
| Organization or user | `YunYouJun` |
| Repository | `el-bot` |
| Workflow filename | `release.yml` |
| Environment | 留空 |
| Allowed actions | `npm publish` |

### 每次发布步骤

1. 推送代码到 `main` 并确认工作区干净、CI 全绿。
2. 运行 `pnpm release` 选择新版本号（只更新 `packages/el-bot/package.json`，生成 Conventional Commit 与 `v<版本>` 标签并推送）。切勿将 `pnpm release` 用作校验命令。
3. 标签触发工作流：校验标签与包版本一致且 npm 未发布过该版本 → 运行 lint、build、typecheck、test、docs:build、tarball 冒烟 → 在 Node.js 22.18.0 的 Linux / Windows / macOS 验证同一 tarball → 构建 macOS DMG → 通过 OIDC 发布 npm。
4. 预发布版本使用 `next` 标签，正式版本使用 `latest` 标签；随后生成 GitHub Release 并附 macOS DMG 与 SHA-256 校验文件。

本地预检命令（不能替代 GitHub OIDC 授权证明）：

```bash
pnpm --filter el-bot pack --pack-destination ./dist
pnpm test:cli dist/el-bot-<版本>.tgz
npm publish ./dist/el-bot-<版本>.tgz --dry-run --access public --tag next --ignore-scripts
```

macOS 控制台构建与图标校验见[macOS 原生控制台](/agent/daemon#macos-原生控制台-elbotapp)。参考：[npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)。
