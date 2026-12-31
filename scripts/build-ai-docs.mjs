import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const docs = join(root, 'docs')
const publicDir = join(docs, 'public')
const distDir = join(docs, '.vitepress', 'dist')
const origin = 'https://bot.elpsy.cn'

const sections = [
  {
    title: '快速开始与 CLI',
    pages: [
      { source: 'guide/index.md', name: '快速开始', description: '按目标选择 QQ 遥控、Daemon、框架插件或自托管 DSH 入口' },
      { source: 'guide/cli.md', name: 'CLI 命令参考', description: 'el-bot / el 顶层命令、QQ 遥控命令、诊断与渲染命令速查' },
      { source: 'guide/faq.md', name: '常见问题', description: '出口 IP、程序选型、daemon/runner/ElBot.app 关系与仓库边界' },
    ],
  },
  {
    title: 'AI 遥控与本地执行',
    pages: [
      { source: 'agent/ai-setup.md', name: 'AI 快速接入', description: '可复制助手提示词、非交互初始化与首次验收步骤' },
      { source: 'agent/index.md', name: 'AI 遥控与本地执行', description: '能力总览、常用 QQ 命令与本地运行边界' },
      { source: 'agent/providers.md', name: '选择任务程序', description: 'Codex / CodeBuddy / dsh / Antigravity (agy) 能力对比、ACP 配置与排错' },
      { source: 'agent/setup.md', name: '安装与接入', description: 'CLI 安装、QQ 配置、完整命令、图片卡片、群聊读图、/fix 与排错' },
      { source: 'agent/instances.md', name: '实例隔离与恢复', description: '--profile 布局、AppID 与程序校验、只读诊断及无损恢复' },
      { source: 'agent/daemon.md', name: '本地守护进程与 macOS 控制台', description: 'el-bot daemon（企微直连/SQLite/Paseo）与 ElBot.app 控制台' },
      { source: 'agent/desktop.md', name: 'Codex Desktop 管理', description: '共享 app-server、桌面宿主工具与单次管理确认（仅 Codex）' },
      { source: 'agent/cards.md', name: '图片卡片与渲染模块', description: 'card-renderer 模块接口、browser-install、本地渲染与尺寸限制' },
    ],
  },
  {
    title: '平台与机器人框架',
    pages: [
      { source: 'framework/index.md', name: '框架与配置', description: 'el-bot.config.ts、SQLite/MongoDB 存储、日志脱敏与 Webhook' },
      { source: 'framework/platforms.md', name: '官方平台插件', description: 'qqPlugin / wecomPlugin / qq-sdk 职责、MessageContext 与生命周期' },
      { source: 'framework/wecom.md', name: '企微机器人', description: '智能机器人长连接、群 Webhook 与可选转发配置' },
      { source: 'framework/grok.md', name: 'Grok Bot 自动问答', description: '官方例程 Webhook、一次性回调鉴权与部署方式' },
      { source: 'framework/plugins.md', name: '插件开发', description: 'defineBotPlugin、消息 hooks、加载机制与内置 answerPlugin' },
      { source: 'framework/commands.md', name: '用户指令系统', description: 'bot.command()、CommandCatalog 生命周期、触发与帮助规则' },
      { source: 'framework/api.md', name: '核心 API', description: '命令、hooks、AdapterRegistry、权限校验与 utils 参考' },
    ],
  },
  {
    title: '自托管助理（小云 / DSH）',
    pages: [
      { source: 'dsh/index.md', name: '小云 / DSH 概览', description: '自托管助理入口、与 YunLeFun/bot 边界及 QQ /create 创造模式' },
      { source: 'dsh/personas.md', name: '人物卡', description: '@el-bot/persona 格式、导入、预览、精选目录、CLI 与安全边界' },
      { source: 'dsh/dispatch.md', name: 'QQ 派单到云待办', description: '私聊/群内 @ 反馈确认、el-bot runner 配对、别名与独立收件箱' },
      { source: 'dsh/release-notify.md', name: '产品发版自动通知 QQ 群', description: 'release-relay 容器、/releases 指令、降级策略与配置' },
      { source: 'dsh/companion.md', name: '自托管伴随客户端与接口', description: '/el-bot/mobile/v1 接口、群聊接管、内嵌 DSH Web 与宿主机指标' },
    ],
  },
  {
    title: '开发与维护',
    pages: [
      { source: 'dev/monorepo.md', name: 'Monorepo 开发与发布', description: '目录职责、开发与 CI 命令、打包约定与 npm OIDC 发布' },
      { source: 'dev/ai-docs.md', name: 'AI 文档系统', description: '五栏架构、llms.txt 与 /ai/*.md 生成规则及写作规范' },
    ],
  },
]

const legacyRedirects = [
  ['/codex/', '/agent/'],
  ['/codex/index', '/agent/'],
  ['/codex/agents', '/agent/providers'],
  ['/codex/ai-setup', '/agent/ai-setup'],
  ['/codex/instances', '/agent/instances'],
  ['/codex/desktop', '/agent/desktop'],
  ['/codex/card-renderer', '/agent/cards'],
  ['/codex/rc', '/agent/setup'],
  ['/guide/daemon', '/agent/daemon'],
  ['/guide/wecom', '/framework/wecom'],
  ['/guide/grok', '/framework/grok'],
  ['/guide/config', '/framework/'],
  ['/guide/database', '/framework/#数据存储'],
  ['/guide/logger', '/framework/#日志系统'],
  ['/guide/extend', '/framework/#webhook-与扩展'],
  ['/guide/about', '/guide/history'],
  ['/plugins/', '/framework/plugins'],
  ['/plugins/index', '/framework/plugins'],
  ['/plugins/default', '/framework/plugins#内置插件-answerplugin'],
  ['/api/', '/framework/api'],
  ['/api/index', '/framework/api'],
  ['/api/status', '/framework/api#权限与状态'],
  ['/api/utils', '/framework/api#辅助工具-utils'],
  ['/yun/', '/dsh/'],
  ['/yun/index', '/dsh/'],
  ['/development/codex-remote', '/agent/setup'],
  ['/development/platform-plugins', '/framework/platforms'],
  ['/development/user-commands', '/framework/commands'],
  ['/development/card-renderer', '/agent/cards'],
  ['/development/personas', '/dsh/personas'],
  ['/development/qq-create', '/dsh/#qq-create'],
  ['/development/qq-dispatch', '/dsh/dispatch'],
  ['/development/qq-release-notify', '/dsh/release-notify'],
  ['/development/client-tool', '/agent/daemon#macos-原生控制台-elbotapp'],
  ['/development/ios-companion', '/dsh/companion'],
  ['/development/dsh-remote-connector', '/dsh/companion#内嵌-dsh-web-直连'],
  ['/development/monorepo', '/dev/monorepo'],
]

const allPages = sections.flatMap(section => section.pages)
const indexedSources = new Set(allPages.map(page => page.source))

function routeToSource(routePath) {
  const clean = routePath.replace(/^\/+/, '').replace(/\.html$/i, '')
  if (!clean || clean.endsWith('/'))
    return `${clean}index.md`
  const withIndex = `${clean}/index.md`
  if (indexedSources.has(withIndex))
    return withIndex
  return `${clean}.md`
}

function escapeHtml(value) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function routeToDistFile(route) {
  const clean = route.replace(/^\/+/, '')
  if (!clean || clean.endsWith('/'))
    return join(distDir, clean, 'index.html')
  return join(distDir, `${clean}.html`)
}

async function generateRedirects() {
  for (const [fromRoute, toUrl] of legacyRedirects) {
    const hashIndex = toUrl.indexOf('#')
    const baseTarget = hashIndex >= 0 ? toUrl.slice(0, hashIndex) : toUrl
    const fallbackHash = hashIndex >= 0 ? toUrl.slice(hashIndex) : ''
    const targetFile = routeToDistFile(baseTarget)
    try {
      await access(targetFile)
    }
    catch {
      throw new Error(`Legacy redirect target missing: ${fromRoute} -> ${toUrl} (${targetFile})`)
    }
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>Redirecting…</title>
  <link rel="canonical" href="${escapeHtml(origin + baseTarget)}">
  <meta http-equiv="refresh" content="0; url=${escapeHtml(toUrl)}">
  <script>location.replace(${JSON.stringify(baseTarget)} + (location.hash || ${JSON.stringify(fallbackHash)}))</script>
</head>
<body>
  <p>页面已迁移至 <a href="${escapeHtml(toUrl)}">${escapeHtml(toUrl)}</a>。</p>
</body>
</html>
`
    const destination = routeToDistFile(fromRoute)
    await mkdir(dirname(destination), { recursive: true })
    await writeFile(destination, html)
  }
  process.stdout.write(`Generated ${legacyRedirects.length} legacy redirect pages.\n`)
}

function sanitizeMarkdown(raw) {
  return raw
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>\r?\n*/gi, '')
    .replace(/^<[A-Z][A-Za-z0-9]*\s*\/>\r?\n*/gm, '')
    .replace(/^#{1,6} .+$/gm, line => line.replace(/[ \t]+\{#[^}\r\n]+\}[ \t]*$/, ''))
    .replace(/^::: ([^\r\n]*)$/gm, (match, rest) => {
      const directive = rest.split(' ', 1)[0]
      if (!/^\w+$/.test(directive))
        return match
      const title = rest.slice(directive.length + 1).trim()
      return title ? `> **${title}**` : ''
    })
    .replace(/^:::$/gm, '')
    .replace(/<a href="(\/(?:ai\/[^"]+|llms(?:-full)?\.txt))">([^<]+)<\/a>/g, `[$2](${origin}$1)`)
    .replace(/\]\(\/(?!\/)([^)]+)\)/g, (_match, rawHref) => {
      const hashIndex = rawHref.indexOf('#')
      const pathPart = hashIndex >= 0 ? rawHref.slice(0, hashIndex) : rawHref
      const hashPart = hashIndex >= 0 ? rawHref.slice(hashIndex) : ''
      if (pathPart.startsWith('ai/') || pathPart === 'llms.txt' || pathPart === 'llms-full.txt')
        return `](${origin}/${rawHref})`
      const candidate = routeToSource(pathPart)
      if (indexedSources.has(candidate))
        return `](${origin}/ai/${candidate}${hashPart})`
      return `](${origin}/${rawHref})`
    })
    .trim()
}

async function generateAiDocs() {
  const pkg = JSON.parse(await readFile(join(root, 'packages/el-bot/package.json'), 'utf8'))
  const introduction = [
    '# El Bot',
    '',
    '> 开源官方 QQ / 企业微信机器人框架、本机 AI 遥控 CLI（Codex / CodeBuddy / dsh / Antigravity `agy`）、本地无头守护进程（`el-bot daemon`）、原生 macOS 控制台（`apps/macos`）与自托管 DSH 伴随组件。',
    '',
    `文档由包版本 ${pkg.version} 的源码生成，不表示所有新增能力已发布到 npm。执行操作前先用 \`el-bot --version\`、\`el-bot agent --help\` 与 \`el-bot agent init --help\` 核对实际安装包。`,
    '',
    'AI 助手执行约定：',
    '- 新实例使用 `--profile` 隔离配置、QQ 凭据、绑定与任务状态；Codex 另有独立 `CODEX_HOME`，ACP 程序（`codebuddy` / `dsh` / `agy`）沿用各自本机账户配置。',
    '- 用户在本机登录账号、填写 AppSecret 并在 QQ 私聊完成 `/pair` 绑定。助手不得索要、读取、打印或提交密钥、Token 或完整状态文件。',
    '- 先做只读预检（`check --all --json`）再启动服务；ACP 的账户与模型项返回 `SKIP`，握手成功不代表端到端接通。',
    '- 本仓库（`YunYouJun/el-bot`）聚焦开源自托管框架、CLI 与 macOS 控制台；官方 iOS 客户端（`fun.yunle.bot`）与云端点数计费由独立仓库 `YunLeFun/bot` 维护。',
    '',
  ].join('\n')

  await rm(join(publicDir, 'ai'), { recursive: true, force: true })

  const full = [introduction]
  const indexSections = []

  for (const section of sections) {
    const links = []
    for (const page of section.pages) {
      const url = `${origin}/ai/${page.source}`
      const source = await readFile(join(docs, page.source), 'utf8')
      const markdown = sanitizeMarkdown(source)
      const destination = join(publicDir, 'ai', page.source)
      await mkdir(dirname(destination), { recursive: true })
      await writeFile(destination, `${markdown}\n`)
      links.push(`- [${page.name}](${url}): ${page.description}`)
      full.push(`\n---\n\nSource: ${url}\n\n${markdown}\n`)
    }
    indexSections.push(`## ${section.title}\n\n${links.join('\n')}`)
  }

  const optional = [
    '## Optional',
    '',
    `- [完整 Markdown 合集](${origin}/llms-full.txt): 以上 ${allPages.length} 篇活跃文档的合并全文`,
    '- [源码](https://github.com/YunYouJun/el-bot): 在线文档尚未部署时读取对应 Git revision 的 docs Markdown',
    '',
  ].join('\n')

  await writeFile(join(publicDir, 'llms.txt'), `${introduction}\n${indexSections.join('\n\n')}\n\n${optional}`)
  await writeFile(join(publicDir, 'llms-full.txt'), full.join('\n'))
  process.stdout.write(`Generated llms.txt, llms-full.txt and ${allPages.length} Markdown pages.\n`)
}

if (process.argv.includes('--redirects'))
  await generateRedirects()
else
  await generateAiDocs()
