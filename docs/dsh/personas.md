---
title: 人物卡
description: 使用 @el-bot/persona 导入、预览、启用和回滚 Markdown 人物卡，支持 DSH 精选目录与 CLI。
---

# 人物卡

人物卡为助手提供角色背景与说话方式，支持本地 UTF-8 Markdown、公开 HTTPS 原文链接与公开 Git 仓库。完整 Web 管理页由 `@el-bot/dsh` 提供，通用解析、来源导入、不可变快照与选择持久化由 `@el-bot/persona` 复用。

- macOS 控制台 `ElBot.app` 的「人物卡」页提供已连接实例的摘要、快捷切换与恢复默认；导入与完整预览在 DSH Web「人物卡」面板完成，两者操作同一份库。
- `xiaoyun` 与 `dafeiyu` 人物卡内置离线头像（按连字符 / 下划线分隔后的词元匹配 ID，如 `dsh-persona-dafeiyu`）。
- 本机 Codex、CodeBuddy、dsh、`agy` 的 QQ 遥控也可通过下文 `el-bot agent persona` CLI 独立管理各自实例的人设库。

## 使用流程

1. 预览内置小云 / 大肥鱼示例、从 DSH 精选目录单卡导入，或导入本地文件 / HTTPS 链接 / 公开 Git 仓库（需填仓库地址、相对路径与 ref）。
2. 阅读设定与来源后，显式点击「启用此版本」；导入与检查更新不会自动启用。
3. 人设变更后，下一次 QQ 任务准入创建新会话，避免混用旧角色上下文；执行中的任务继续完成。普通 DSH Web 会话不会被注入 QQ 人设。
4. 切换为「默认助手 → 使用默认人设」停用；主人绑定、项目白名单与历史任务记录保留。

历史快照通过「预览版本 → 启用此版本」随时回滚。上传文件和内置示例保存为离线文本，更新时需重新导入。

## DSH 精选目录

管理页内置「精选人设 · DSH 人设广场」，静态打包自 [huaizhuanghub/dsh-persona-repository](https://github.com/huaizhuanghub/dsh-persona-repository)（审核基线 [`bf402d0`](https://github.com/huaizhuanghub/dsh-persona-repository/commit/bf402d0f0e879f7407d20291b628a5f2af6ace13)）的 7 张卡片，运行时不抓取上游站点脚本。

每张卡片单独显示作者与 `license` 字段（MIT / CC-BY-4.0）；仓库脚本许可不自动覆盖 `personas/` 正文。精选目录不含同名 `dafeiyu`，以避免覆盖本地内置的 `dafeiyu` 卡片。

## CLI

源码仓库中可将 `el-bot` 替换为 `pnpm cli`：

```sh
# 本地文件
el-bot agent --profile personal persona --file /absolute/path/to/xiaoyun.md

# 在线原文
el-bot agent --profile personal persona --url https://raw.githubusercontent.com/YunYouJun/yun/main/persona/xiaoyun.md

# Git 指定文件
el-bot agent --profile personal persona --repo https://github.com/YunYouJun/yun.git --path persona/xiaoyun.md --ref main

# 列表、预览、启用
el-bot agent --profile personal persona --json
el-bot agent --profile personal persona --preview xiaoyun
el-bot agent --profile personal persona --use xiaoyun

# 检查更新并启用指定历史版本
el-bot agent --profile personal persona --update xiaoyun
el-bot agent --profile personal persona --use xiaoyun --revision <完整SHA256>
el-bot agent --profile personal persona --disable
```

支持显式 `--config` / `--credentials` / `--state` 与 `--id`。同一 ID 重复导入保存为新版本，不自动启用。

## 卡片格式

纯 Markdown 可直接导入，也可添加 YAML frontmatter（仅识别以下 7 个字段，其他字段不会成为程序配置）：

```md
---
id: my-cloud
name: 我的小云
description: 元气、爱代码、擅长休眠
author: your-name
version: "1.0.0"
license: CC-BY-NC-SA-4.0
homepage: https://example.com/persona
---

# 身份
你是诞生于互联网的虚拟角色。

# 说话方式
使用中文短句，认真处理任务。
```

`id` 为 1–64 个小写字母、数字、下划线或连字符，以字母或数字开头；文件最大 32 KiB。

## AI 辅助编写

可下载[基础模板](https://github.com/YunYouJun/el-bot/blob/main/packages/persona/examples/template.md)交给 AI 生成完整 UTF-8 Markdown，填写角色身份、说话方式、能力边界与群聊边界后再上传预览。生成时不要粘贴真实姓名、聊天记录、凭据或私有项目地址；导入前补全作者、来源与许可证。

## 存储与安全边界

- DSH 数据保存在 `<DSH profile>/el-bot-personas/`（`sessions.json` 记录会话与人设版本绑定）；本机 CLI 保存在 `<配置文件完整路径>.personas/`。
- `index.json`（上限 1 MiB）保存来源、commit、SHA-256、历史版本与启用项；最多保存 100 张卡、每张保留最近 20 个版本（始终保留当前启用版本）。
- DSH 管理接口沿用宿主 owner cookie、Host 与 Origin 校验，写请求另需显式 JSON 请求头。网页端支持文件上传、公开 HTTPS 链接与公开 HTTPS Git 仓库。
- 运行任务只读取校验本地快照，不联网。启用快照损坏或丢失时阻止新模型任务并保留原记录，重新导入可修复。
- HTTPS 拒绝 URL 凭据、明文 HTTP 及跳转至 HTTP。Git 导入不读取登录凭据、不运行钩子、不检出工作区，拒绝符号链接与路径穿越。
- **人物卡只是任务上下文，不构成授权**：不覆盖 `AGENTS.md`，不改变工具白名单、项目范围、审批或主人绑定。群聊防护由 [`@el-bot/dsh/qq`](https://github.com/YunYouJun/el-bot/blob/main/packages/dsh/README.md#群聊防护) 执行。

## 内置示例来源与许可

- `xiaoyun`：源自 [YunYouJun/yun 人物卡](https://github.com/YunYouJun/yun/blob/49620e465500a384070cb6c8a71b0cabc006a636/persona/xiaoyun.md)，遵循 **CC BY-NC-SA 4.0** 许可。
- `dafeiyu`：改写自 [whyever77/dafeiyu-astrbot](https://github.com/whyever77/dafeiyu-astrbot/blob/f18eef4af0a19bf68ad17c8596b33193f106350b/persona/%E5%A4%A7%E8%82%A5%E9%B1%BC-%E4%BA%BA%E6%A0%BC.md)（v2.1），遵循 **MIT** 许可（全文见 [`dafeiyu.LICENSE`](https://github.com/YunYouJun/el-bot/blob/main/packages/persona/examples/dafeiyu.LICENSE)）。
