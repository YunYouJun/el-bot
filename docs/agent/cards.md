---
title: 图片卡片与渲染模块
description: 预览结果、代码高亮、表格和帮助卡片的浅色与深色样式，并说明 card-renderer 模块接口与运行限制。
---

<script setup lang="ts">
import CardRendererDemo from '../.vitepress/components/card-renderer/CardRendererDemo.vue'
</script>

# 图片卡片与渲染模块

选择内容类型并切换浅色或深色主题，查看回复在图片中的排版效果。展开源码可对照 Markdown 输入与渲染结果。

<CardRendererDemo />

示例与机器人截图共用同一份 HTML/CSS 模板（由 `scripts/build-card-examples.ts` 生成）。实际字体随运行主机的已安装字体或指定字体文件变化。

## 在本机生成 PNG

图片模式基于 **markdown-it + Shiki + `@yunlefun/ui` CSS token + Playwright**。首次使用前安装当前 CLI 匹配的 Chromium（Linux 可加 `--with-deps`）：

```bash
el-bot agent browser-install
el-bot agent render --card result --theme dark --text-file ./result.md --output ./result.png
el-bot agent render --card help --page 1 --part 2 --theme dark --output ./help-next.png
```

源码环境将 `el-bot` 替换为 `pnpm cli`。在 QQ 中启用图片模式、字体配置和回退规则见[图片卡片与本地预览](/agent/setup#图片卡片与本地预览)。

## 模块结构与设计

模块位于 `apps/qq-codex/src/card-renderer/`，独立于 QQ SDK、机器人配置与任务状态：

| 文件 | 职责 |
| --- | --- |
| `index.ts`、`types.ts` | 显示内容类型、主题 / 字体选项与 HTML / PNG 导出接口 |
| `html.ts`、`styles.ts` | 固定卡片模板、内联 `@yunlefun/ui/css` 设计变量与共用 CSS |
| `markdown.ts` | Markdown 转为受控 HTML（链接、图片保持为文字，转义原始 HTML） |
| `highlight.ts` | 使用随程序打包的 Shiki 语法与主题着色代码围栏 |
| `browser.ts` | Playwright 浏览器复用、隔离上下文、本地字体加载、尺寸校验与 PNG 截图 |
| `examples.ts` | 站点示例数据；由 `pnpm docs:examples` 生成静态 HTML |

设计 token 通过 `.ylf-theme-light` / `.ylf-theme-dark` 与 `--ylf-c-*`、`--ylf-font-*` 直接从 `@yunlefun/ui` 读取，适配 `YlfCard` 的 `accent / blue` 顶部强调样式（20px 圆角、1px 边框、3px 晴空蓝顶边）。

## 调用接口

在 `apps/qq-codex/src/` 内调用：

```ts
import type { ImageCard } from './card-renderer'
import { writeFile } from 'node:fs/promises'
import { closeCardRenderer, renderCardHtml, renderCardImage } from './card-renderer'

const content: ImageCard = {
  title: '任务已完成',
  tone: 'success',
  details: {
    fields: [{ label: '项目', value: 'el-bot' }],
    body: '**完成**\n\n```ts\nconst answer = 42\n```',
    bodyFormat: 'markdown',
    footnote: '/help 帮助',
  },
}

const html = renderCardHtml(content, { theme: 'dark' })
await writeFile('/tmp/card.html', html)

try {
  const image = await renderCardImage(content, { theme: 'dark' })
  await writeFile('/tmp/card.png', image.png)
}
finally {
  await closeCardRenderer()
}
```

- `renderCardHtml` 同步返回完整 HTML 文档；`renderCardImage` 异步返回 `{ png: Buffer, width, height }`。
- 连续渲染复用单个浏览器并以有上限串行队列处理，空闲 30 秒后释放；退出时调用 `closeCardRenderer()`。
- `fontFiles` 最多接受 8 个本地 TTF / OTF / WOFF / WOFF2 文件，每个不超过 32 MiB。

## 内容与运行限制

- 显式设置 `bodyFormat: 'markdown'` 才解析正文，支持加粗、斜体、删除线、行内代码、代码块、标题、列表、引用、分隔线与表格。
- 常见代码围栏语言（`ts`、`js`、`tsx`、`jsx`、`json`、`jsonc`、`bash`、`python`、`yaml`、`html`、`css`、`vue`、`sql`、`go`、`rust`、`java`、`csharp`、`cpp` 及常用别名）自动着色；未知语言或高亮失败保留等宽原文。
- HTML 原始标签转义显示，链接仅绘制文字，图片仅显示说明；截图上下文禁用脚本、Service Worker 与外部网络请求。
- PNG 宽 720px、最高 4000px、最大 2 MiB；显示内容最多 12,000 个 UTF-16 代码单元，最多排队 8 张卡片。
- 模块只渲染单页；分页拆分与原生 Markdown / 纯文本回退由 QQ 应用发送层负责。
