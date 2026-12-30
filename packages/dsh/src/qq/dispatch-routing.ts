import type { DispatchAction, DispatchAgent } from '@el-bot/commands'
import type { DispatchContext, DispatchSuggestion, DispatchTaskType, Missing } from './dispatch-intent'
import { resolveProjectAliases } from '@el-bot/commands'
import { captureAndImplement, isRecordStatusQuery } from './dispatch-inbox'

export { resolveProjectAliases }

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const PLATFORMS = /iPad(?:OS)?|iOS|iPhone|WidgetKit|Android|安卓|Glance|macOS|Mac 端|Windows|WinUI|鸿蒙|HarmonyOS|小程序|网页端|Web 端/iu
const EXACT_PLATFORM = new RegExp(`^(?:${PLATFORMS.source})$`, 'iu')

function buildProjectLookup(projects: readonly string[], aliases?: Readonly<Record<string, string>>) {
  const lookup = new Map<string, string>()
  for (const project of projects)
    lookup.set(project.toLowerCase(), project)
  for (const [alias, target] of resolveProjectAliases(projects, aliases)) {
    if (!lookup.has(alias))
      lookup.set(alias, target)
  }
  return lookup
}

function projectPatterns(lookup: Map<string, string>) {
  return [...lookup.keys()]
    .sort((a, b) => b.length - a.length)
    .map((key) => {
      const prefix = /^[\w-]/.test(key) ? '(?<![a-z0-9_-])' : ''
      const suffix = /[\w-]$/.test(key) ? '(?![a-z0-9_-])' : ''
      return `${prefix}${escapeRegExp(key)}${suffix}`
    })
}

function scanProjectMentions(
  text: string,
  projects: readonly string[],
  aliases?: Readonly<Record<string, string>>,
  options?: { preservePlatforms?: boolean, replacement?: string },
) {
  const lookup = buildProjectLookup(projects, aliases)
  const parts = projectPatterns(lookup)
  if (!parts.length)
    return { projects: [] as string[], stripped: text }
  const matched = new Set<string>()
  const stripped = text.replace(new RegExp(parts.join('|'), 'giu'), (match) => {
    const target = lookup.get(match.toLowerCase())
    if (target)
      matched.add(target)
    return options?.preservePlatforms && EXACT_PLATFORM.test(match) ? match : (options?.replacement ?? ' ')
  })
  return { projects: projects.filter(project => matched.has(project)), stripped }
}

/** Remove recognized canonical project keys and configured aliases on token boundaries. */
export function stripProjectMentions(
  text: string,
  projects: readonly string[],
  aliases?: Readonly<Record<string, string>>,
  options?: { preservePlatforms?: boolean },
) {
  return scanProjectMentions(text, projects, aliases, options).stripped
}

/** Strip routing hashtags and slash tags from untrusted forwarded feedback without consuming adjacent prose. */
export function stripForwardedTags(source: string, projects: readonly string[] = [], aliases?: Readonly<Record<string, string>>) {
  const aliasMap = resolveProjectAliases(projects, aliases)
  const nonAscii = [...aliasMap.keys()]
    .filter(key => !/^[\w-]+$/u.test(key))
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
  const token = nonAscii.length
    ? `(?:[\\w-]*(?:${nonAscii.join('|')})[\\w-]*|[\\w-]+)`
    : '[\\w-]+'
  return source
    .replace(new RegExp(`#${token}`, 'giu'), '')
    .replace(new RegExp(`(?<![\\w.:/])/(${token})`, 'giu'), (match, captured: string) => {
      if (EXACT_PLATFORM.test(captured) && !aliasMap.has(captured.toLowerCase()) && !projects.some(p => p.toLowerCase() === captured.toLowerCase()))
        return match
      return ''
    })
}

export interface DispatchCommand {
  action: DispatchAction
  project: string
  agent?: DispatchAgent | 'ambiguous'
}

export type RoutingResult
  = | { kind: 'chat' }
    | { kind: 'ask', missing: Missing, organize?: boolean }
    | { kind: 'draft', project: string, action: DispatchAction, agent: DispatchAgent, recommended: DispatchAgent, reason: string }

const READ_ONLY = /只读|只[要需做]?看|[先仅](?:给.{0,5}方案|看)|(?:别|不要|不用|禁止|不许|无需|不)(?:直接|实际|动手|进行)?(?:改(?:代码|动代码|动文件|文件|[了吧]|(?=[\s，,。！!？?]|$))|修改代码|写代码|实现|动(?:代码|文件)|提交|推送|开发)/u
const ANALYZE = /分析|评估|调研|排查|审查|审阅|评审|定位|诊断|review|看一?[看下]|[出做给]一?[个份]?方案|^方案$/iu
const CLEAR_TASK = /^(?:实现|实施|修复|优化|重构|新增)|(?:帮我|帮忙|交给|派给|[请让只先]).{0,40}(?:实现|实施|修改|修复|修一下|优化|开发|重构|只分析)/u
const IMPLEMENT = /实现|实施|修复|修好|修一?下|开发|修改|优化|重构|重新设计|接入|改造|改成|改一?下|做一?下|做掉|加(?:一?个|[上入]|一下)|增加|新增|落地|搞定|解决|适配|调整|完善|改进|补齐|完成|更新|fix\b/iu
const ORGANIZE = /整理|总结|(?:添加|[加记放写]|录入).{0,12}[到进成为](?:云待办|todo|清单|一条待办)|(?:添加|新增|加|建)一?[个条].{0,16}(?:待办|任务|提醒)|记(?:下来|一?下|一条)|(?:只|先|帮我)记录|只建单|收集反馈/iu
const ALTERNATIVES = /还是|或者?|二选一/u
const RISK = /大(?:型|规模|范围)重构|重构.{0,8}(?:架构|核心|整[体个])|数据库迁移|计费|会员权益|支付逻辑/u
const CROSS_PLATFORM = /跨(?:平台|端)|多(?:平台|端)|[两三四五双全各]端|所有的?平台|^都[做要]$/u
const ONLY_AGENT = /^#?(?:codex|agy)$/iu
const AUTO = /^(?:恢复推荐|(?:恢复|改为|改回|使用)?自动(?:分配|推荐|选择))[。！!]?$/u

/** Normalize only the owner's selector, never the stored source or the visible notes. */
function normalizeAgents(text: string) {
  return text.replace(/\b(?:antigravity|orchestrator|neon(?!\s*(?:数据库|postgres(?:ql)?\b|db\b)))\b/giu, 'agy').replace(/\b(?:astra|chat\s*gpt)\b/giu, 'codex')
}

export function dispatchAgentTag(tag: string) {
  const name = normalizeAgents(tag).toLowerCase()
  return name === 'agy' || name === 'codex' ? name : 'ambiguous'
}

/** An exact text equivalent of a card edit has no task content and needs no model call. */
export function dispatchEdit(text: string) {
  if (AUTO.test(text))
    return 'auto'
  if (/^先?(?:只|仅)分析[。！!]?$/u.test(text))
    return 'plan'
  const match = /^(?:请|帮我)?(?:换[成用到]?|切换[到为]?|切到|改[成用为]|交给|用|指定)?\s*#?(agy|codex)[。！!]?$/iu.exec(normalizeAgents(text))
  if (match)
    return match[1].toLowerCase() as DispatchAgent
}

const OTHER_PROJECT = /(?:项目|仓库|repo)(?:\s*[是为:：])?\s*#?([a-z][\w-]*)/iu
const REF = /^(?:请|麻烦)?(?:你能|能不能|能否|可以|你可以)?(?:帮我|帮忙|给我)?(?:实现|修复|处理|分析|评估|做|看看|修)(?:一下|下)?#?([a-z][\w-]*)(?:[的吗吧]|$)/iu

export function isAutoAgent(text: string) {
  return AUTO.test(text)
}

export function projectName(name: string, projects?: readonly string[], aliases?: Readonly<Record<string, string>>) {
  const lowered = name.trim().toLowerCase()
  if (projects)
    return resolveProjectAliases(projects, aliases).get(lowered) ?? lowered
  if (aliases) {
    for (const [alias, target] of Object.entries(aliases)) {
      if (alias.trim().toLowerCase() === lowered)
        return target
    }
  }
  return lowered
}

export function namedProjects(text: string, projects: readonly string[], aliases?: Readonly<Record<string, string>>) {
  return scanProjectMentions(text, projects, aliases).projects
}

export function unknownProject(text: string, projects: readonly string[], aliases?: Readonly<Record<string, string>>) {
  const { projects: found, stripped } = scanProjectMentions(text, projects, aliases, { replacement: '、' })
  const cleaned = normalizeAgents(stripped)
  if (/(?:其他|其它|另一个|别的)(?:项目|仓库)/u.test(cleaned))
    return true
  const explicit = OTHER_PROJECT.exec(cleaned)?.[1] ?? /\b([a-z][\w-]*)\s*(?:项目|仓库)/iu.exec(cleaned)?.[1]
  const named = explicit ?? REF.exec(cleaned.replaceAll(' ', ''))?.[1]
    ?? /\b([a-z][\w-]*)\s*的(?:需求|实现|代码)/iu.exec(cleaned)?.[1]
  if (!explicit && named && found.length === 1
    && (/^(?:widget|pr|api|ui|bug|sdk|cli|ci)$/iu.test(named) || /(?:里|中的?|内)\s*[a-z][\w-]*\s*的(?:需求|实现|代码)/iu.test(cleaned))) {
    return false
  }
  return Boolean(named && !projects.includes(projectName(named, projects, aliases)) && !PLATFORMS.test(named) && !ONLY_AGENT.test(named))
}

export function cancelDispatch(text: string) {
  return /^(?:算了[，, ]*)?(?:算了|取消(?:本次)?(?:派单|任务|草稿)?|不用了|先?不做了|(?:不要|别|先不|不用|停止)(?:派单|建单|执行|处理|分配|提交)了?)[。！!]?$/u.test(text)
    || (!ANALYZE.test(text) && !READ_ONLY.test(text) && /^(?:不要|别|不需要|不用|禁止|先不)你?(?:帮我|帮忙|给我)(?:实现|修改|开发|处理|修复)/u.test(text))
}

export function revising(text: string) {
  if (dispatchEdit(text) || /^(?:切换到|切到|换到?|切换为|改成)\s*#?(?:agy|codex)/iu.test(normalizeAgents(text)))
    return true
  return /^(?:请|帮我)?(?:[只仅再别先用让]|另外|还有|还要|补充|追加|要求|改为|改用|换成|换用|不要|注意|范围|平台|项目|指定|交给|刚才|上面|还是|保留|以及|并且|也要|也不|不改|暂时|这次|这个交给|现在直接)/u.test(text)
    || ONLY_AGENT.test(normalizeAgents(text)) || PLATFORMS.test(text) || CROSS_PLATFORM.test(text) || READ_ONLY.test(text)
}

/** Keep ordinary QQ chat out of the classifier. An eligible message is never an approval. */
export function dispatchCandidate(text: string, context: DispatchContext | undefined, projects: string[], aliases?: Readonly<Record<string, string>>) {
  const raw = text
  const { projects: matchedProjects, stripped } = scanProjectMentions(raw, projects, aliases)
  text = normalizeAgents(stripped)
  if (isRecordStatusQuery(text))
    return false
  if (context && cancelDispatch(text))
    return true
  if (!text || /^(?:确认(?:派单)?|好[的呀]?|可以|[是对嗯]|继续|yes|ok|谢谢|你好)[。！!]?$/iu.test(text))
    return false
  if (!ANALYZE.test(text) && !READ_ONLY.test(text) && /^(?:不要|别|不需要|不用|禁止|先不)你?(?:帮我|帮忙|给我)/u.test(text))
    return false
  if (/^(?:你觉得|你认为|(?:给我)?讲讲)|(?:能|可以)(?:做|实现|支持|修复)吗[？?]?$|能不能(?:做|实现|支持|修复)[？?]?$/u.test(text))
    return false
  if (/支持.+吗[？?]?$/u.test(text) && !/一下|帮我|请|能不能/u.test(text))
    return false
  if (!context && unknownProject(raw, projects, aliases))
    return false
  const named = matchedProjects.length > 0
  if (context?.waiting && (['goal', 'scope'].includes(context.waiting) || /^(?:直接)?(?:实现|分析|修复|开发|做|改|方案)/u.test(text) || named))
    return true
  if (context && revising(text))
    return true
  const targeted = !!context || named || /派单|(?:交给|分配给|[让用#])\s*(?:codex|agy)|(?:帮我|请)(?:实现这个需求|修复这个\s*bug)/iu.test(text)
  if (!targeted)
    return false
  const parts = projectPatterns(buildProjectLookup(projects, aliases))
  const leadAction = parts.length
    ? new RegExp(`^(?:给|为)?(?:${parts.join('|')})\\s*(?:推进)?(?:实现|修复|增加|新增|优化|改进|重构|调整|加一?个)`, 'iu')
    : undefined
  if (named && (leadAction?.test(raw)
    || ORGANIZE.test(raw) || /支持.{2,}/u.test(raw))) {
    return true
  }
  const request = /帮我|帮忙|麻烦|请|交给|派给|分配|派单|让|能不能|能否|给我|一下|这个|这条|需求|反馈|代码|问题|功能|bug|codex|agy/iu.test(text)
  return (request || /^(?:推进)?(?:实现|修复|分析|评估|改进|优化|重构|新增|审查|评审|定位|排查|诊断|review)/iu.test(text))
    && (IMPLEMENT.test(text) || READ_ONLY.test(text) || ANALYZE.test(text) || ORGANIZE.test(text) || /处理|派单|交给|分配|搞一?下|[做改修]|支持|跟进|安排|codex|agy/iu.test(text))
}

/** Recognize a direct follow-up request to dispatch or analyze the just-captured inbox record. */
export function followUpFromCapture(text: string, projects: string[] = [], aliases?: Readonly<Record<string, string>>) {
  const raw = text.trim()
  const { projects: matchedProjects, stripped } = scanProjectMentions(raw, projects, aliases)
  const normalized = normalizeAgents(stripped)
  if (!normalized || isRecordStatusQuery(normalized) || cancelDispatch(normalized))
    return false
  if (/^(?:你觉得|你认为|(?:给我)?讲讲)|(?:这个|它)(?:能|可以)(?:做|实现|支持|修复)吗[？?]?$|(?:这个|它)能不能(?:做|实现|支持|修复)[？?]?$|支持.+吗[？?]?$/u.test(normalized))
    return false
  if (!ANALYZE.test(normalized) && !READ_ONLY.test(normalized) && /^(?:不要|别|不需要|不用|禁止|先不)你?(?:帮我|帮忙|给我)/u.test(normalized))
    return false
  const hasBackRef = /刚才|刚刚|上面|那条|这条|这个|把[这那]条?|它/u.test(normalized)
  const hasStrongRef = /刚才|刚刚|上面|那条/u.test(normalized)
  if (matchedProjects.length > 0 && !hasStrongRef)
    return false
  if (hasBackRef) {
    return /(?:交给|分配给|[让用#])\s*(?:codex|agy)|分配(?:一?下)?任务|派单|实现|实施|修复|开发|分析|评估|处理|落地/iu.test(normalized)
      && (IMPLEMENT.test(normalized) || READ_ONLY.test(normalized) || ANALYZE.test(normalized) || /派单|分配|交给|codex|agy/iu.test(normalized))
  }
  return /^(?:你?(?:可以|能|能不能|能否)?(?:直接)?|帮我|请)(?:直接|马上|立即)?(?:分配(?:一?下)?任务(?:实现|修复|分析|处理)?|派单|实现|实施|修复|开发|分析|评估|处理|落地|只分析)(?:一下|[它吗吧呢])?[。！？?!]*$/u.test(normalized)
}

export function explicitAgent(text: string, hint?: DispatchSuggestion, projects?: readonly string[], aliases?: Readonly<Record<string, string>>) {
  text = normalizeAgents(projects ? stripProjectMentions(text, projects, aliases) : text)
  const recipient = /(?:交给|派给|分配给|执行器|\bagent\b(?!\s+(?:session|sdk|api|runner)\b))\s*(?:[:：]\s*)?#?([a-z][\w-]*)/iu.exec(text)?.[1]
    ?? /让\s*([a-z][\w-]*)\s*(?:来|帮我)?(?:实现|处理|负责|执行|修复|修一下)/iu.exec(text)?.[1]
  if (recipient && !ONLY_AGENT.test(recipient))
    return 'ambiguous'
  const named = [...new Set(text.toLowerCase().match(/\b(?:codex|agy)\b/gu) ?? [])] as DispatchAgent[]
  if (!named.length)
    return
  if (named.length > 1 || /(?:不要|别|不用|不想用|不让|排除)再?(?:用|让|交给)?\s*#?(?:agy|codex)/iu.test(text))
    return 'ambiguous'
  if (ONLY_AGENT.test(text) || /(?:[用让给由请派#]|指定|换成?|改成|切换到|切到|换到|切换为|^)\s*#?(?:codex|agy)\b/iu.test(text) || named[0] === hint?.agent)
    return named[0]
}

export function stripCaptureWording(text: string) {
  return text.replace(/(?:先|帮我|给我|请|麻烦)?(?:记(?:下来?|一下|一条)?|记录(?:一下|下来)?|[存写放加]|保存|收集|收录|添加|录入)(?:一?下)?(?:这(?:个|条)?(?:需求|建议|反馈|事情|问题)?)?[入进到为成在上]?(?:我的)?(?:一?[个条份项])?(?:云[待代]办|待办(?:清单|队列|事项)?|收件箱|todo\b)/giu, '')
}

export function hasGoal(context: DispatchContext, projects: readonly string[], aliases?: Readonly<Record<string, string>>) {
  if (context.forwarded)
    return true
  return context.owner.some((text) => {
    const cleaned = normalizeAgents(stripProjectMentions(stripCaptureWording(text), projects, aliases)).toLowerCase()
    const detail = cleaned.replace(new RegExp(PLATFORMS, 'giu'), '').replace(/\bbug\b/gu, '').replace(/[请做搞]|麻烦|你能|能不能|能否|可以|帮我|帮忙|给我|交给|分配给|派给|改用|换成|codex|agy|待办|推进|实现|实施|修复|处理|分析|评估|准备|马上|立即|同时|顺便|然后|落地|一下|下来|这个|这条|上述|上面|刚才|需求|问题|功能|反馈|看看|派单|分配|任务|直接|代码|优化|不要|修改|记录?|保存|收录|收集/gu, '').replace(/[的吗么吧下用让先只改修及和\s\p{P}\p{S}]/gu, '')
    return detail.length >= 2
  })
}

function platformScope(context: DispatchContext) {
  const text = context.owner.findLast(line => PLATFORMS.test(line) || CROSS_PLATFORM.test(line)) ?? context.forwarded ?? ''
  if (CROSS_PLATFORM.test(text))
    return 'multiple'
  const names = new Set([...text.matchAll(new RegExp(PLATFORMS, 'giu'))].map(([name]) => name.toLowerCase()
    .replace(/ipad(?:os)?|iphone|widgetkit/u, 'ios')
    .replace(/安卓|glance/u, 'android')))
  if (!names.size)
    return 'unspecified'
  if (names.size === 1)
    return 'single'
  if (ALTERNATIVES.test(text))
    return 'ambiguous'
  return /只(?:做|改|支持)|不动|不涉及/u.test(text) ? 'single' : 'multiple'
}

export function feedbackProject(source: string, projects: string[], aliases?: Readonly<Record<string, string>>) {
  const text = stripForwardedTags(source, projects, aliases)
  const named = namedProjects(text, projects, aliases)
  if (named.length === 1)
    return named[0]
}

function requestedAction(context: DispatchContext, latest: string, hint?: DispatchSuggestion, command?: DispatchCommand) {
  if (READ_ONLY.test(latest) || command?.action === 'ai-plan')
    return 'ai-plan'
  if (command)
    return command.action
  if (ANALYZE.test(latest) || hint?.intent === 'analyze')
    return 'ai-plan'
  if (context.action && !/^(?:现在|改为|改成)?直接(?:实现|修复|开发|做|改)/u.test(latest))
    return context.action
  if (IMPLEMENT.test(latest) || (hint?.intent === 'implement' && /[做改修搞]|处理|安排|跟进|支持/u.test(latest)))
    return 'ai-fix'
}

function classifyWork(context: DispatchContext, hint?: DispatchSuggestion): DispatchTaskType {
  const owner = context.owner.join('\n')
  const subject = stripForwardedTags([context.forwarded, owner].filter(Boolean).join('\n'))
  if (/代码审查|代码评审|审查|审阅|review/iu.test(owner))
    return 'review'
  if (/架构|跨模块|跨服务|重构|依赖关系|数据模型|兼容性设计/u.test(subject))
    return 'architecture'
  if (/根因|定位|排查|诊断|复现|偶发|崩溃|闪退|死锁|并发|竞态|性能瓶颈|内存泄漏|数据(?:不一致|丢失)|同步冲突|race condition|deadlock/iu.test(subject))
    return 'debugging'
  if (hint?.taskType && hint.taskType !== 'general')
    return hint.taskType
  if (/批量|统一替换|文案|补[充齐]?测试|单元测试|文档|重命名|格式化/u.test(subject))
    return 'routine'
  if (/小组件|界面|页面|布局|交互|配色|样式|按钮|widget|\bui\b/iu.test(subject))
    return 'ui'
  return context.taskType ?? 'general'
}

const reasons: Record<DispatchTaskType, string> = {
  ui: '涉及界面、布局或小组件，适合边实现边验证。',
  routine: '改动规则明确，适合批量执行和验证。',
  debugging: '需要追踪故障原因并验证修复。',
  architecture: '需要梳理模块依赖和改动影响。',
  review: '需要检查变更、边界条件和回归风险。',
  general: '按本机默认执行器分配。',
}

export function draftRoute(context: DispatchContext, project: string, action: DispatchAction, defaultAgent: DispatchAgent): Extract<RoutingResult, { kind: 'draft' }> {
  const category = context.taskType ?? 'general'
  const recommended = context.complex || ['debugging', 'architecture', 'review'].includes(category)
    ? 'codex'
    : category === 'general' ? defaultAgent : 'agy'
  const reason = context.complex ? '涉及跨端或复杂改动，先给出方案。' : reasons[category]
  return { kind: 'draft', project, action, recommended, agent: context.agent ?? recommended, reason }
}

/** Analyze project-stripped scope, complexity, read-only intent and platform ambiguity for tool-drafted requests. */
export function analyzeDraftScope(
  summary: string,
  projects: readonly string[],
  aliases?: Readonly<Record<string, string>>,
  complexHint?: boolean,
  taskTypeHint?: DispatchTaskType,
  ownerText?: string,
) {
  const stripped = stripProjectMentions(summary, projects, aliases, { preservePlatforms: true })
  const ownerClean = ownerText ? stripProjectMentions(ownerText, projects, aliases, { preservePlatforms: true }) : ''
  const ownerPlatform = ownerClean ? platformScope({ owner: [ownerClean] }) : 'unspecified'
  const summaryPlatform = platformScope({ owner: [stripped] })
  const platform = ownerPlatform === 'multiple' || summaryPlatform === 'multiple'
    ? 'multiple'
    : ownerPlatform === 'ambiguous' || summaryPlatform === 'ambiguous'
      ? 'ambiguous'
      : ownerPlatform === 'single'
        ? 'single'
        : summaryPlatform
  const strippedContext: DispatchContext = { owner: [ownerClean, stripped].filter(Boolean) }
  const scopeSubject = strippedContext.owner.join('\n')
  const complex = Boolean(complexHint) || RISK.test(scopeSubject) || platform === 'multiple'
  const hint = taskTypeHint
    ? { intent: 'implement' as const, project: null, agent: null, complexity: 'normal' as const, taskType: taskTypeHint, title: '', missing: 'none' as const }
    : undefined
  const taskType = classifyWork(strippedContext, hint)
  const missingPlatform = platform === 'ambiguous' || (/小组件|widget/iu.test(scopeSubject) && platform === 'unspecified')
  const ambiguousAction = Boolean(ownerClean && ANALYZE.test(ownerClean) && IMPLEMENT.test(ownerClean) && ALTERNATIVES.test(ownerClean))
  const forcePlan = READ_ONLY.test(stripped)
    || /[只仅先](?:分析|评估|调研|排查|审查|审阅|评审)/u.test(stripped)
    || Boolean(ownerClean && (READ_ONLY.test(ownerClean) || ANALYZE.test(ownerClean)))
  return { platform, complex, taskType, missingPlatform, forcePlan, ambiguousAction }
}

/** The model can suggest a draft. Owner constraints and the local allowlist decide the route. */
export function routeDispatch(
  context: DispatchContext,
  latest: string,
  projects: string[],
  defaultAgent: DispatchAgent,
  hint?: DispatchSuggestion,
  command?: DispatchCommand,
  aliases?: Readonly<Record<string, string>>,
): RoutingResult {
  const ask = (missing: Missing, organize = false): RoutingResult => ({ kind: 'ask', missing, organize })
  const capture = !command && !captureAndImplement(latest) && ((ORGANIZE.test(latest) && !/并且?(?:实现|实施|修复)|再(?:实现|实施|修复)/u.test(latest)) || hint?.intent === 'organize')
  if (hint?.intent === 'chat' && !capture && !CLEAR_TASK.test(latest) && !revising(latest))
    return { kind: 'chat' }

  if (AUTO.test(latest))
    context.agent = undefined
  const forwardedClean = context.forwarded ? stripForwardedTags(context.forwarded, projects, aliases) : undefined
  const forwardedRawProjects = context.forwarded ? namedProjects(context.forwarded, projects, aliases) : []
  const forwardedCleanProjects = forwardedClean ? namedProjects(forwardedClean, projects, aliases) : []
  const forwardedTagOnly = new Set(forwardedRawProjects.filter(item => !forwardedCleanProjects.includes(item)))
  const safeHintProject = hint?.project && !forwardedTagOnly.has(hint.project) ? hint.project : undefined
  const direct = namedProjects(stripCaptureWording(latest), projects, aliases)
  const ownerProject = feedbackProject(stripCaptureWording(context.owner.join('\n')), projects, aliases)
  const project = context.untrustedForwarded
    ? (command?.project ?? direct[0] ?? context.project ?? ownerProject ?? (projects.length === 1 ? projects[0] : undefined))
    : (command?.project ?? direct[0] ?? context.project ?? feedbackProject(context.forwarded ?? '', projects, aliases) ?? ownerProject ?? safeHintProject)
  const agent = command?.agent ?? explicitAgent(latest, hint, projects, aliases)
  if (agent && agent !== 'ambiguous')
    context.agent = agent
  const alternatives = ANALYZE.test(latest) && IMPLEMENT.test(latest) && ALTERNATIVES.test(latest)
  context.action = capture || alternatives ? undefined : requestedAction(context, latest, hint, command)
  const strippedContext: DispatchContext = {
    ...context,
    forwarded: forwardedClean ? stripProjectMentions(forwardedClean, projects, aliases, { preservePlatforms: true }) : undefined,
    owner: context.owner.map(line => stripProjectMentions(line, projects, aliases, { preservePlatforms: true })),
  }
  const scopeSubject = [strippedContext.forwarded, ...strippedContext.owner].filter(Boolean).join('\n')
  const strippedLatest = stripProjectMentions(latest, projects, aliases, { preservePlatforms: true })
  const platform = platformScope(strippedContext)
  context.taskType = classifyWork(strippedContext, hint)
  context.complex = hint?.complexity === 'complex' || RISK.test(scopeSubject) || platform === 'multiple'
    || (!!context.complex && (!!dispatchEdit(latest) || !PLATFORMS.test(strippedLatest)))

  if (!command && (unknownProject(latest, projects, aliases) || direct.length > 1 || (context.waiting === 'project' && !direct.length)))
    return ask('project')
  if (!project || !projects.includes(project))
    return ask('project')
  context.project = project
  if (agent === 'ambiguous' || (context.waiting === 'agent' && !agent && !AUTO.test(latest)))
    return ask('agent')
  if (capture)
    return ask('action', true)
  if (!hasGoal(context, projects, aliases))
    return ask('goal')
  if (!context.action)
    return ask('action')
  const action = context.complex ? 'ai-plan' : context.action
  if (action === 'ai-fix' && (platform === 'ambiguous' || (/小组件|widget/iu.test(scopeSubject) && platform === 'unspecified')))
    return ask('platform')
  if (hint?.missing && hint.missing !== 'none') {
    const key = hint.missing
    const resolved = (key === 'platform' && (action === 'ai-plan' || platform !== 'unspecified'))
      || (key === 'project' && direct.length)
      || (key === 'agent' && context.agent)
      || (key === 'action' && (READ_ONLY.test(latest) || context.waiting === 'action'))
    if (!resolved)
      return ask(key)
  }
  else if (hint?.intent === 'clarify') {
    return ask('scope')
  }
  // A follow-up constraint or executor edit must not expand a read-only preview.
  context.action = action
  return draftRoute(context, project, action, defaultAgent)
}
