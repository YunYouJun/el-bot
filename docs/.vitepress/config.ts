import { defineConfig } from 'vitepress'

const EXCLUDED_AI_PAGES = new Set(['index.md', 'guide/history.md'])

export default defineConfig({
  lang: 'zh-CN',
  title: '小云 · El Bot',
  description: '开源官方 QQ 与企业微信机器人框架、本机 AI 遥控 CLI（Codex / CodeBuddy / dsh / agy）、本地 Daemon 与原生 macOS 控制台。',
  lastUpdated: true,
  head: [
    ['link', { rel: 'icon', href: '/favicon.svg' }],
    ['link', { rel: 'describedby', href: '/llms.txt' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:title', content: '小云 · El Bot' }],
    ['meta', { property: 'og:description', content: '开源官方 QQ 与企业微信机器人框架、本机 AI 遥控 CLI、本地 Daemon 与原生 macOS 控制台。' }],
    ['meta', { property: 'og:url', content: 'https://bot.elpsy.cn/' }],
    ['meta', { property: 'og:image', content: 'https://bot.elpsy.cn/og.png' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    ['meta', { name: 'twitter:image', content: 'https://bot.elpsy.cn/og.png' }],
  ],
  transformHead({ pageData }) {
    if (!pageData.relativePath || EXCLUDED_AI_PAGES.has(pageData.relativePath))
      return []
    return [
      ['link', { rel: 'alternate', type: 'text/markdown', href: `/ai/${pageData.relativePath}` }],
    ]
  },
  themeConfig: {
    logo: {
      light: '/brand/el-bot-cloud.svg',
      dark: '/brand/el-bot-cloud-dark.svg',
      alt: '小云',
    },
    socialLinks: [{ icon: 'github', link: 'https://github.com/YunYouJun/el-bot' }],
    editLink: { pattern: 'https://github.com/YunYouJun/el-bot/edit/main/docs/:path', text: '编辑此页' },
    search: { provider: 'local' },
    outline: { label: '本页目录' },
    footer: { message: 'AGPL-3.0 Licensed', copyright: 'Copyright © 2020-present YunYouJun' },
    nav: [
      { text: '开始使用', link: '/guide/', activeMatch: '^/guide/' },
      { text: 'AI 遥控', link: '/agent/', activeMatch: '^/agent/' },
      { text: '平台与框架', link: '/framework/', activeMatch: '^/framework/' },
      { text: '自托管 DSH', link: '/dsh/', activeMatch: '^/dsh/' },
      { text: '开发与维护', link: '/dev/monorepo', activeMatch: '^/dev/' },
    ],
    sidebar: {
      '/guide/': [
        {
          text: '开始使用',
          items: [
            { text: '快速开始', link: '/guide/' },
            { text: 'CLI 命令参考', link: '/guide/cli' },
            { text: '常见问题', link: '/guide/faq' },
            { text: '关于与演进历程', link: '/guide/history' },
          ],
        },
      ],
      '/agent/': [
        {
          text: 'AI 遥控与本地执行',
          items: [
            { text: '概览', link: '/agent/' },
            { text: 'AI 快速接入', link: '/agent/ai-setup' },
            { text: '选择任务程序', link: '/agent/providers' },
            { text: '安装与接入', link: '/agent/setup' },
            { text: '实例隔离与恢复', link: '/agent/instances' },
            { text: '本地守护进程与 macOS 控制台', link: '/agent/daemon' },
            { text: 'Codex Desktop 管理', link: '/agent/desktop' },
            { text: '图片卡片与渲染模块', link: '/agent/cards' },
          ],
        },
      ],
      '/framework/': [
        {
          text: '平台与框架',
          items: [
            { text: '框架与配置', link: '/framework/' },
            { text: '官方平台插件', link: '/framework/platforms' },
            { text: '企微机器人', link: '/framework/wecom' },
            { text: 'Grok Bot 自动问答', link: '/framework/grok' },
            { text: '插件开发', link: '/framework/plugins' },
            { text: '用户指令系统', link: '/framework/commands' },
            { text: '核心 API', link: '/framework/api' },
          ],
        },
      ],
      '/dsh/': [
        {
          text: '自托管助理（小云 / DSH）',
          items: [
            { text: '小云 / DSH 概览', link: '/dsh/' },
            { text: '人物卡', link: '/dsh/personas' },
            { text: 'QQ 派单到云待办', link: '/dsh/dispatch' },
            { text: '产品发版自动通知 QQ 群', link: '/dsh/release-notify' },
            { text: '自托管伴随客户端与接口', link: '/dsh/companion' },
          ],
        },
      ],
      '/dev/': [
        {
          text: '开发与维护',
          items: [
            { text: 'Monorepo 开发与发布', link: '/dev/monorepo' },
            { text: 'AI 文档系统', link: '/dev/ai-docs' },
          ],
        },
      ],
      '/': [],
    },
  },
})
