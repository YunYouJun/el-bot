import type { QQCommandRegistry, QQCommandReply } from '../qq-commands/registry'
import type { QQInlineButton, QQInlineKeyboard } from './contracts'

const MAX_REPLY = 1600
const MAX_ROWS = 5
const MAX_BUTTONS_PER_ROW = 5
const HTTPS_URL = /^https:\/\/[^\s<>"'`]+$/u

export interface DispatchMenuSummary {
  readonly connected: boolean
  readonly list?: string
  readonly projects: readonly string[]
  readonly projectAliases?: Readonly<Record<string, string>>
  readonly inboxEnabled: boolean
  readonly inboxCount: number
  readonly inboxPending: number
  readonly hasDraft: boolean
  readonly draftCount?: number
  readonly stagedCount?: number
}

export interface HelpMenuOptions {
  readonly registry: QQCommandRegistry
  readonly dispatch?: () => DispatchMenuSummary | undefined
  readonly hasRestart?: boolean
  readonly query?: string
}

export function escapeQQMarkdown(text: string): string {
  return text.replace(/[\x5C`*_{}[\]()~|!#]/gu, '\\$&').replace(/</gu, '＜').replace(/>/gu, '＞')
}

export function buttonLabel(label: string): string {
  const cleaned = label.replace(/\p{Cc}|\p{Cf}/gu, '').trim()
  return Array.from(cleaned).slice(0, 10).join('')
}

export function commandButton(
  id: string,
  label: string,
  command: string,
  options: { enter?: boolean, style?: 0 | 1 | 4, modal?: string } = {},
): QQInlineButton {
  return {
    id,
    render_data: {
      label: buttonLabel(label),
      style: options.style ?? 0,
    },
    action: {
      type: 2,
      permission: { type: 2 },
      data: command,
      enter: options.enter ?? true,
      ...(options.modal ? { modal: { content: options.modal, confirm_text: '确认', cancel_text: '取消' } } : {}),
      unsupport_tips: '请直接发送消息中的文字指令。',
    },
  }
}

export function linkButton(
  id: string,
  label: string,
  url: string,
  style: 0 | 1 | 4 = 1,
): QQInlineButton | undefined {
  if (!HTTPS_URL.test(url))
    return undefined
  return {
    id,
    render_data: {
      label: buttonLabel(label),
      visited_label: buttonLabel(label),
      style,
    },
    action: {
      type: 0,
      permission: { type: 2 },
      data: url,
      unsupport_tips: '请打开消息中的链接。',
    },
  }
}

export function inlineKeyboard(rows: (QQInlineButton | undefined)[][]): QQInlineKeyboard | undefined {
  const normalized = rows
    .map(row => row.filter((button): button is QQInlineButton => Boolean(button)).slice(0, MAX_BUTTONS_PER_ROW))
    .filter(row => row.length > 0)
    .slice(0, MAX_ROWS)
  if (!normalized.length)
    return undefined
  return { content: { rows: normalized.map(buttons => ({ buttons })) } }
}

/** Prefer the shortest configured non-ASCII (e.g. Chinese) alias for readable button labels. */
export function projectDisplayLabel(project: string, aliases?: Readonly<Record<string, string>>): string {
  if (!aliases)
    return project
  const matched = Object.entries(aliases)
    .filter(([, target]) => target === project)
    .map(([alias]) => alias.trim())
    .filter(Boolean)
  if (!matched.length)
    return project
  const nonAscii = matched.filter(alias => /\P{ASCII}/u.test(alias))
  const pool = nonAscii.length ? nonAscii : matched
  pool.sort((a, b) => Array.from(a).length - Array.from(b).length)
  return pool[0] ?? project
}

function buildCard(markdown: string, text: string, rows: (QQInlineButton | undefined)[][]): QQCommandReply {
  const safeText = text.slice(0, MAX_REPLY)
  const keyboard = inlineKeyboard(rows)
  return {
    markdown: markdown.length > MAX_REPLY ? '' : markdown,
    text: safeText,
    ...(keyboard ? { keyboard } : {}),
  }
}

function aliasesFor(project: string, aliases?: Readonly<Record<string, string>>) {
  if (!aliases)
    return []
  return Object.entries(aliases)
    .filter(([, target]) => target === project)
    .map(([alias]) => alias.trim())
    .filter(Boolean)
}

function consoleReply(options: HelpMenuOptions, summary?: DispatchMenuSummary): QQCommandReply {
  const primaryProject = summary?.projects[0]
  const primaryLabel = primaryProject ? projectDisplayLabel(primaryProject, summary?.projectAliases) : undefined
  const statusLines: string[] = []
  if (summary) {
    const projects = summary.projects.map(project => projectDisplayLabel(project, summary.projectAliases)).join('、')
    const listPart = summary.connected && summary.list ? `（清单：${summary.list}）` : ''
    statusLines.push(`本机 Runner ${summary.connected ? '在线' : '离线'}${listPart} · 项目：${projects || '未配置'}`)
    const flags: string[] = []
    if (summary.hasDraft)
      flags.push(summary.draftCount && summary.draftCount > 1 ? `有 ${summary.draftCount} 张待确认草稿` : '有待确认草稿')
    if (summary.stagedCount && summary.stagedCount > 0)
      flags.push(`暂存转发 ${summary.stagedCount} 条`)
    if (summary.inboxEnabled)
      flags.push(`收件箱 ${summary.inboxCount} 条${summary.inboxPending > 0 ? `（${summary.inboxPending} 待同步）` : ''}`)
    if (flags.length)
      statusLines.push(flags.join(' · '))
  }
  const tips = [
    '发截图或聊天直说「推进实现这个需求」，会自动起草确认卡。',
    '合并转发后可直接点按钮记入收件箱、起草分析或起草实现。',
    '发送 /help guide 查看 4 步引导，/help all 查看完整指令目录。',
  ]
  const markdownLines = [
    '### 小云快捷控制台',
    ...(statusLines.length ? statusLines.map(line => `> ${escapeQQMarkdown(line)}`) : []),
    '',
    ...tips.map(tip => `- ${escapeQQMarkdown(tip)}`),
  ]
  const plainLines = [
    '小云快捷控制台',
    ...statusLines,
    '',
    ...tips,
    '',
    ...(summary
      ? [
          '常用：/dispatch status · /dispatch inbox · /help guide · /help all',
          ...(primaryProject ? [`起草：/fix ${primaryProject} 需求 · /plan ${primaryProject} 需求`] : []),
        ]
      : ['常用：/help guide · /help all · /create list · /new']),
  ]
  const row1 = summary
    ? [
        commandButton('el-menu:status', '任务状态', '/dispatch status', { style: 1 }),
        summary.inboxEnabled ? commandButton('el-menu:inbox', '收件箱', '/dispatch inbox') : undefined,
        commandButton('el-menu:new', '新对话', '/new', { modal: '开启全新会话并清空当前暂存？' }),
      ]
    : [
        commandButton('el-menu:all', '全部指令', '/help all', { style: 1 }),
        commandButton('el-menu:create-list', '快捷指令', '/create list'),
        commandButton('el-menu:new', '新对话', '/new', { modal: '开启全新会话？' }),
      ]
  const row2 = primaryProject && primaryLabel
    ? [
        commandButton('el-menu:fix', `实现${primaryLabel}`, `/fix ${primaryProject} `, { enter: false, style: 1 }),
        commandButton('el-menu:plan', `分析${primaryLabel}`, `/plan ${primaryProject} `, { enter: false }),
        summary?.inboxEnabled ? commandButton('el-menu:save', '记待办', '/dispatch save ', { enter: false }) : undefined,
      ]
    : []
  const row3 = [
    commandButton('el-menu:guide', '使用引导', '/help guide'),
    commandButton('el-menu:all', '全部指令', '/help all'),
    summary && summary.projects.length > 1
      ? commandButton('el-menu:projects', '项目列表', '/help projects')
      : commandButton('el-menu:create-list', '快捷指令', '/create list'),
  ]
  return buildCard(markdownLines.join('\n'), plainLines.join('\n'), [row1, row2, row3])
}

function guideReply(summary?: DispatchMenuSummary): QQCommandReply {
  const primaryProject = summary?.projects[0]
  const primaryLabel = primaryProject ? projectDisplayLabel(primaryProject, summary?.projectAliases) : undefined
  const steps = [
    '1. 截图或聊天直派：直接发图或描述需求，再说「推进实现一下这个需求」，小云会生成待确认卡片。',
    '2. 合并转发处理：转发群消息后，直接点下方按钮「记入收件箱」「起草分析」或「起草实现」。',
    '3. 指定模型与范围：句中提到 Codex 或 agy（也可在确认卡切换）；想只看方案不改代码时说「先只分析」。',
    '4. 随时查进度与收尾：用 /dispatch status 看排队状态，/dispatch inbox 翻看收件，/new 开始新对话。',
  ]
  const markdown = [
    '### 小云派单 4 步引导',
    '',
    ...steps.map(escapeQQMarkdown),
    '',
    '> 确认前不会建单或改代码；也可直接发送「帮助」或「菜单」回到控制台。',
  ].join('\n')
  const text = [
    '小云派单 4 步引导',
    '',
    ...steps,
    '',
    '确认前不会建单或改代码；发送 /help 或「菜单」回到控制台。',
  ].join('\n')
  const row1 = primaryProject && primaryLabel
    ? [
        commandButton('el-menu:fix', `实现${primaryLabel}`, `/fix ${primaryProject} `, { enter: false, style: 1 }),
        commandButton('el-menu:plan', `分析${primaryLabel}`, `/plan ${primaryProject} `, { enter: false }),
        summary?.inboxEnabled ? commandButton('el-menu:save', '记待办', '/dispatch save ', { enter: false }) : undefined,
      ]
    : []
  const row2 = [
    summary ? commandButton('el-menu:status', '任务状态', '/dispatch status') : undefined,
    summary?.inboxEnabled ? commandButton('el-menu:inbox', '查看收件箱', '/dispatch inbox') : undefined,
    commandButton('el-menu:home', '返回控制台', '/help', { style: 1 }),
  ]
  return buildCard(markdown, text, [row1, row2])
}

function projectsReply(summary?: DispatchMenuSummary): QQCommandReply {
  if (!summary || !summary.projects.length) {
    return buildCard(
      '### 已配对项目\n\n当前未配对本机 Runner 项目。',
      '当前未配对本机 Runner 项目。发送 /help 返回控制台。',
      [[commandButton('el-menu:home', '返回控制台', '/help', { style: 1 }), commandButton('el-menu:all', '全部指令', '/help all')]],
    )
  }
  const lines = summary.projects.map((project) => {
    const aliases = aliasesFor(project, summary.projectAliases)
    return aliases.length ? `${project}（别名：${aliases.join('、')}）` : project
  })
  const header = `本机 Runner ${summary.connected ? '在线' : '离线'}${summary.list ? ` · 清单：${summary.list}` : ''}`
  const markdown = [
    '### 已配对项目',
    `> ${escapeQQMarkdown(header)}`,
    '',
    ...lines.map(line => `- ${escapeQQMarkdown(line)}`),
  ].join('\n')
  const text = ['已配对项目', header, '', ...lines].join('\n')
  const projectRows = summary.projects.slice(0, MAX_ROWS - 1).map((project) => {
    const label = projectDisplayLabel(project, summary.projectAliases)
    return [
      commandButton(`el-menu:fix:${project}`, `实现${label}`, `/fix ${project} `, { enter: false, style: 1 }),
      commandButton(`el-menu:plan:${project}`, `分析${label}`, `/plan ${project} `, { enter: false }),
    ]
  })
  const footer = [
    commandButton('el-menu:status', '任务状态', '/dispatch status'),
    commandButton('el-menu:home', '返回控制台', '/help', { style: 1 }),
  ]
  return buildCard(markdown, text, [...projectRows, footer])
}

function commandDetailButtons(
  query: string,
  summary?: DispatchMenuSummary,
  hasRestart?: boolean,
): (QQInlineButton | undefined)[][] {
  const name = query.trim().replace(/^\//u, '').toLowerCase()
  const primaryProject = summary?.projects[0]
  if (name === 'dispatch') {
    return [[
      commandButton('el-menu:status', '任务状态', '/dispatch status', { style: 1 }),
      summary?.inboxEnabled ? commandButton('el-menu:inbox', '收件箱', '/dispatch inbox') : undefined,
      commandButton('el-menu:clear', '清空草稿', '/dispatch clear', { modal: '清空当前暂存和草稿？已确认的任务不受影响。' }),
      commandButton('el-menu:home', '返回控制台', '/help'),
    ]]
  }
  if (name === 'fix' || name === 'plan') {
    return [[
      primaryProject ? commandButton('el-menu:fix', '预填实现', `/fix ${primaryProject} `, { enter: false, style: 1 }) : undefined,
      primaryProject ? commandButton('el-menu:plan', '预填分析', `/plan ${primaryProject} `, { enter: false }) : undefined,
      commandButton('el-menu:guide', '使用引导', '/help guide'),
      commandButton('el-menu:home', '返回控制台', '/help'),
    ]]
  }
  if (name === 'create') {
    return [[
      commandButton('el-menu:create', '开启创造模式', '/create', { style: 1 }),
      commandButton('el-menu:create-list', '快捷指令', '/create list'),
      commandButton('el-menu:home', '返回控制台', '/help'),
    ]]
  }
  if (name === 'group-images') {
    return [[
      commandButton('el-menu:gi-list', '授权列表', '/group-images list', { style: 1 }),
      commandButton('el-menu:gi-cache', '缓存设置', '/group-images cache show'),
      commandButton('el-menu:home', '返回控制台', '/help'),
    ]]
  }
  if (name === 'restart' && hasRestart) {
    return [[
      commandButton('el-menu:restart', '安全重启', '/restart', { modal: '确认重启云端小云？有任务运行时会自动取消重启。', style: 1 }),
      commandButton('el-menu:home', '返回控制台', '/help'),
    ]]
  }
  return [[
    commandButton('el-menu:home', '返回控制台', '/help', { style: 1 }),
    commandButton('el-menu:all', '全部指令', '/help all'),
  ]]
}

export function buildHelpMenu(options: HelpMenuOptions): QQCommandReply {
  const summary = options.dispatch?.()
  const raw = options.query?.trim()
  const topic = raw?.toLowerCase()
  if (!topic)
    return consoleReply(options, summary)
  if (topic === 'guide' || topic === '引导')
    return guideReply(summary)
  if (topic === 'all' || topic === '全部') {
    return buildCard(
      options.registry.helpMarkdown(),
      options.registry.help(),
      [[
        commandButton('el-menu:home', '返回控制台', '/help', { style: 1 }),
        commandButton('el-menu:guide', '使用引导', '/help guide'),
        summary ? commandButton('el-menu:status', '任务状态', '/dispatch status') : undefined,
      ]],
    )
  }
  if (topic === 'projects' || topic === '项目')
    return projectsReply(summary)
  return buildCard(
    options.registry.helpMarkdown(raw),
    options.registry.help(raw),
    commandDetailButtons(raw!, summary, options.hasRestart),
  )
}

export function buildUnknownCommandCard(
  name: string | undefined,
  dispatch?: () => DispatchMenuSummary | undefined,
): QQCommandReply {
  const plain = name ? `未找到指令 /${name}。发送 /help 查看可用指令。` : '发送 /help 查看可用指令。'
  const markdown = name
    ? `### 未找到指令\n\n未找到 \`/${escapeQQMarkdown(name)}\`。点下方按钮打开快捷控制台或查看全部指令。`
    : '### 需要帮助？\n\n点下方按钮打开快捷控制台或查看全部指令。'
  const summary = dispatch?.()
  return buildCard(markdown, plain, [[
    commandButton('el-menu:home', '打开控制台', '/help', { style: 1 }),
    commandButton('el-menu:all', '全部指令', '/help all'),
    summary ? commandButton('el-menu:status', '任务状态', '/dispatch status') : undefined,
  ]])
}
