import type { DispatchAction, DispatchAgent, DispatchHello, DispatchNotice, DispatchReceipt, DispatchRequest } from '@el-bot/commands'
import type { QQCommandMarkdownReply, QQCommandRegistry, QQCommandReply } from '../qq-commands/registry'
import type { Inbound, Interaction } from './contracts'
import type { Feedback, InboxItem } from './dispatch-inbox'
import type { DispatchContext, DispatchResolver, DispatchSuggestion, DispatchTaskType, Missing } from './dispatch-intent'
import type { DispatchLink } from './dispatch-link'
import type { DispatchNotificationPayload, DispatchNotifier, PassiveCardReply, PassiveReply } from './dispatch-notify'
import type { DispatchCommand, RoutingResult } from './dispatch-routing'
import type { QQGroupHandoff } from './group-handoff'
import type { DispatchMenuSummary } from './menu'
import { randomBytes, randomUUID } from 'node:crypto'
import { DISPATCH_HISTORY, DISPATCH_WINDOW, dispatchModels, MAX_DISPATCH_TEXT, resolveProjectAliases } from '@el-bot/commands'
import { passiveDeadline } from '../qq-commands/router'
import { captureAndImplement, captureIntent, captureSubject, description, isRecordStatusQuery } from './dispatch-inbox'
import { parseTodoWebOrigin } from './dispatch-link'
import { stripUrls } from './dispatch-notify'
import { analyzeDraftScope, cancelDispatch, dispatchAgentTag, dispatchCandidate, dispatchEdit, draftRoute, explicitAgent, feedbackProject, followUpFromCapture, hasGoal, isAutoAgent, namedProjects, projectName, revising, routeDispatch, stripCaptureWording, stripForwardedTags, unknownProject } from './dispatch-routing'
import { isQuote } from './group-images'
import { commandButton, inlineKeyboard, linkButton, projectDisplayLabel } from './menu'

const TTL_MINUTES = 30
const TTL = TTL_MINUTES * 60_000
const MAX_STAGED_FORWARDS = 16
const MAX_RETIRED_FORWARDS = 32
const MAX_DRAFTS = 16
const MAX_RETIRED_DRAFTS = 32
const MAX_PENDING_SENDS = 8
const PREFIX = 'el-dispatch:'
const PART = 600
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
const CONFIRMED_STAGES = new Set<DispatchReceipt['stage']>(['queued', 'running', 'review', 'failed', 'cancelled', 'write_failed'])

export function buildPersonalTodoUrl(origin: string | undefined, taskId: string): string | undefined {
  if (!origin || !UUID_RE.test(taskId))
    return undefined
  let normalizedOrigin: string | undefined
  try {
    normalizedOrigin = parseTodoWebOrigin(origin)
  }
  catch {
    return undefined
  }
  if (!normalizedOrigin)
    return undefined
  const url = new URL('/', normalizedOrigin)
  url.searchParams.set('scope', 'personal')
  url.searchParams.set('taskId', taskId.toLowerCase())
  return url.toString()
}
const clean = (text: string) => text.replace(/<@[^>]*>|<qqbot-[^>]*>/giu, '').replace(/\r\n?/gu, '\n').replace(/[^\P{Cc}\n]|\p{Cf}/gu, ' ').trim()
const markdown = (text: string) => text.replace(/[\x5C`*_{}[\]()~|!#]/gu, '\\$&').replace(/</gu, '＜').replace(/>/gu, '＞')
function direct(message: Inbound) {
  return !message.senderIsBot && !isQuote(message)
    && !message.attachments?.length && !message.msgElements?.length
}
const stageText: Record<DispatchReceipt['stage'], string> = {
  creating: '正在创建云待办',
  unconfirmed: '尚未确认建单结果，请先核对云待办，避免重复提交',
  queued: '已写入云待办，等待执行',
  claim_failed: '暂未领取成功，请查看云待办状态，勿重复派单',
  running: '已开始处理',
  review: '已回写云待办，待验收',
  failed: '执行失败，请查看云待办备注',
  cancelled: '任务已中止并回写云待办',
  write_failed: '执行已结束，结果回写失败，请检查云待办（最新结果可能尚未写入）',
}
const noticeText: Record<DispatchNotice['outcome'], string> = {
  review: '已完成处理并回写云待办，待验收',
  failed: '执行失败，请查看云待办备注',
  cancelled: '任务已中止并回写云待办',
  write_failed: '执行已结束，结果回写失败，请检查云待办（最新结果可能尚未写入）',
}
const isTerminalStage = (stage: DispatchReceipt['stage']) => stage === 'review' || stage === 'failed' || stage === 'cancelled' || stage === 'write_failed'
type Reply = PassiveReply
type Natural = (reply: Reply, replyCard?: PassiveCardReply) => QQCommandReply | Promise<QQCommandReply | null | undefined>
type DraftDecision = 'confirm' | 'cancel' | 'switch' | 'plan' | 'auto'
type InboxDecision = 'draft-plan' | 'draft-fix'
type ForwardDecision = 'fwd-save' | 'fwd-plan' | 'fwd-fix' | 'fwd-clear'
type Decision = DraftDecision | InboxDecision | ForwardDecision
export interface OwnerCardDecision {
  accepted: boolean
  text: string
  card?: QQCommandMarkdownReply
}
export interface StagedForward {
  id: string
  forwarded: string
  count: number
  preview: string
  createdAt: number
  expiresAt: number
  timer?: ReturnType<typeof setTimeout>
  state: 'staged' | 'saving'
  claimToken?: symbol
}
type RetiredForward =
  | { reason: 'expired' | 'cleared' | 'evicted' }
  | { reason: 'saved', inboxId: string }
export type ForwardSaveClaim =
  | { kind: 'claimed', forward: StagedForward, claimToken: symbol }
  | { kind: 'rejected', text: string }
interface Draft {
  code: string
  createdAt: number
  expiresAt: number
  timer?: ReturnType<typeof setTimeout>
  context: DispatchContext
  request: DispatchRequest
  reply: Reply
  replyCard?: PassiveCardReply
  replyUntil: number
  list: string
  listBinding?: string
}

function forwardPreview(forwarded: string): string {
  const firstLine = forwarded.split('\n').map(line => line.trim()).find(Boolean) ?? ''
  const cleaned = firstLine.replace(/\p{C}+/gu, ' ').replace(/\s+/gu, ' ').trim()
  const chars = Array.from(cleaned)
  return chars.length > 48 ? `${chars.slice(0, 48).join('')}…` : cleaned
}

type PendingDispatch = Pick<Draft, 'request' | 'list' | 'listBinding'>

function sameDestination(pending: PendingDispatch, hello: DispatchHello) {
  return pending.list === hello.list && pending.listBinding === hello.listBinding
    && pending.request.modelProfile === hello.modelProfile && hello.projects.includes(pending.request.project)
}

function sanitizeTitle(title?: string): string | undefined {
  if (!title)
    return
  const cleaned = title.replace(/[\p{C}<>@#/]+/gu, ' ').replace(/\s+/gu, ' ').trim()
  let result = ''
  for (const ch of cleaned) {
    if (result.length + ch.length > 64)
      break
    result += ch
  }
  return result.trim() || undefined
}

export function dispatchButton(event: Interaction) {
  const { button_id: id, button_data: data } = event.data?.resolved ?? {}
  if (![id, data].some(value => typeof value === 'string' && value.startsWith(PREFIX)))
    return
  const match = typeof data === 'string' && (
    /^el-dispatch:(confirm|cancel|switch|plan|auto):([a-f0-9]{16})$/u.exec(data)
    ?? /^el-dispatch:(draft-plan|draft-fix):([a-f0-9]{32})$/u.exec(data)
    ?? /^el-dispatch:(fwd-save|fwd-plan|fwd-fix|fwd-clear):([a-f0-9]{8})$/u.exec(data)
  )
  if (!match || id !== PREFIX + match[1])
    return 'invalid' as const
  return { subject: 'dispatch' as const, action: match[1] as Decision, code: match[2] }
}

/** Only the transport's text sections are feedback. Never parse sender lines or nested quotes as commands. */
function forwardedText(content: string) {
  return content.split(/^=== 消息 \d+ ===[ \t]*$/gmu).slice(1).map((section) => {
    const [message] = section.split(/^\[(?:发送者|关联消息|消息类型)\]/mu, 1)
    const marker = '[消息内容]'
    const body = message.trim()
    return body.startsWith(marker) ? clean(body.slice(marker.length)) : ''
  }).filter(Boolean).join('\n')
}

const inboxState: Record<InboxItem['state'], string> = {
  saved: '已记录到云待办个人收件箱',
  auth: '已在小云排队，云待办需要重新授权，授权恢复后自动补写',
  offline: '已在小云排队，尚未确认写入云待办，将自动重试',
  blocked: '已在小云排队，云待办拒绝了写入，请检查额度或内容后用 /dispatch retry 重试',
}

const waitingFor: Record<Missing, string> = {
  action: '处理方式',
  agent: '执行器',
  goal: '具体需求',
  platform: '平台',
  project: '项目',
  scope: '范围',
}

function describe(receipt: DispatchReceipt, options: { todoUrl?: string, includePrUrl?: boolean } = {}) {
  const { project, agent, id, stage, prUrl } = receipt
  const includePr = options.includePrUrl !== false
  return [
    `${project} · ${agent} · ${id.slice(0, 8)}`,
    stageText[stage],
    ...(includePr && prUrl ? [prUrl] : []),
    ...(options.todoUrl ? [`云待办：${options.todoUrl}`] : []),
  ].join('\n')
}

function describeNotice(notice: DispatchNotice, options: { todoUrl?: string, includePrUrl?: boolean, includeHint?: boolean, showRunId?: boolean } = {}) {
  const shortId = notice.taskId.slice(0, 8)
  const runShort = notice.runId.slice(0, 8)
  const includePr = options.includePrUrl !== false
  const includeHint = options.includeHint !== false
  const head = options.showRunId
    ? `[直建待办] ${notice.project} · ${notice.agent} · 任务 ${shortId} · 执行 ${runShort}`
    : `[直建待办] ${notice.project} · ${notice.agent} · ${shortId}`
  const hintCode = options.showRunId ? runShort : shortId
  return [
    head,
    noticeText[notice.outcome],
    ...(includePr && notice.prUrl ? [notice.prUrl] : []),
    ...(options.todoUrl ? [`云待办：${options.todoUrl}`] : []),
    ...(includeHint ? [`查看状态：/dispatch status ${hintCode}`] : []),
  ].join('\n')
}

/** Only called after owner, target, takeover, deployment and persistent message checks. */
export class QQDispatch {
  private context?: DispatchContext
  private activeDraftCode?: string
  private activeContextForwardId?: string
  private until = 0
  private lookup?: AbortController
  private drafts = new Map<string, Draft>()
  private stagedForwards = new Map<string, StagedForward>()
  private retiredForwards = new Map<string, RetiredForward>()
  private savingForwards = new Set<string>()
  private expiry?: ReturnType<typeof setTimeout>
  private lastCaptured?: { item: InboxItem, until: number, seq: number }
  private captureExpiry?: ReturnType<typeof setTimeout>
  private captureSeq = 0
  private explicitClearCount = 0
  private pendingSends = new Map<string, PendingDispatch>()
  private capturing = false
  private stateVersion = 0
  private groupHandoff?: QQGroupHandoff
  private retiredDrafts = new Map<string, 'expired' | 'replaced' | 'confirmed' | 'cancelled' | 'disconnected'>()
  private receipts = new Map<string, DispatchReceipt>()
  private confirmedIds = new Set<string>()
  private notices = new Map<string, DispatchNotice>()
  private replies = new Map<string, { reply: Reply, replyCard?: PassiveCardReply, until: number, queued: boolean, unconfirmed: boolean }>()

  constructor(
    private readonly link: DispatchLink,
    private readonly now = Date.now,
    private readonly resolve?: DispatchResolver,
    private readonly notifier?: DispatchNotifier,
  ) {
    link.onReady = () => {
      if (!link.hello)
        return
      const now = this.now()
      for (const [id, pending] of [...this.pendingSends.entries()]) {
        if (pending.request.expiresAt <= now) {
          this.pendingSends.delete(id)
          continue
        }
        if (sameDestination(pending, link.hello)) {
          link.send(pending.request)
          continue
        }
        // The first attempt may already have landed. Never retry it in a different list.
        this.pendingSends.delete(id)
        const { action, project, agent, modelProfile } = pending.request
        this.receive({ type: 'receipt', id, action, project, agent, modelProfile, stage: 'unconfirmed', createdAt: now })
      }
    }
    link.onReceipt = receipt => this.receive(receipt)
    link.onNotice = notice => this.receiveNotice(notice)
  }

  private hasPendingSend() {
    const now = this.now()
    for (const [id, pending] of this.pendingSends) {
      if (pending.request.expiresAt <= now)
        this.pendingSends.delete(id)
    }
    return this.pendingSends.size > 0
  }

  get busy() {
    return this.capturing || this.savingForwards.size > 0 || Boolean(this.notifier?.active) || this.hasPendingSend()
  }

  get version() {
    return this.stateVersion
  }

  menuSummary(): DispatchMenuSummary {
    this.pruneDrafts()
    this.pruneForwards()
    const items = this.link.inbox?.recent() ?? []
    return {
      connected: Boolean(this.link.hello),
      ...(this.link.hello?.list ? { list: this.link.hello.list } : {}),
      projects: this.link.projects,
      ...(this.link.projectAliases ? { projectAliases: this.link.projectAliases } : {}),
      inboxEnabled: Boolean(this.link.inbox),
      inboxCount: items.length,
      inboxPending: items.filter(item => item.state !== 'saved').length,
      hasDraft: this.drafts.size > 0,
      draftCount: this.drafts.size,
      stagedCount: this.stagedForwards.size,
    }
  }

  attachGroupHandoff(handoff: QQGroupHandoff) {
    this.groupHandoff = handoff
  }

  private recordRetiredDraft(code: string, reason: 'expired' | 'replaced' | 'confirmed' | 'cancelled' | 'disconnected') {
    this.retiredDrafts.delete(code)
    this.retiredDrafts.set(code, reason)
    while (this.retiredDrafts.size > MAX_RETIRED_DRAFTS)
      this.retiredDrafts.delete(this.retiredDrafts.keys().next().value!)
  }

  private recordRetiredForward(id: string, retired: RetiredForward) {
    this.retiredForwards.delete(id)
    this.retiredForwards.set(id, retired)
    while (this.retiredForwards.size > MAX_RETIRED_FORWARDS)
      this.retiredForwards.delete(this.retiredForwards.keys().next().value!)
  }

  private retireDraft(code: string, reason: 'expired' | 'replaced' | 'confirmed' | 'cancelled' | 'disconnected') {
    const draft = this.drafts.get(code)
    if (!draft)
      return false
    clearTimeout(draft.timer)
    this.drafts.delete(code)
    this.recordRetiredDraft(code, reason)
    if (this.activeDraftCode === code)
      this.activeDraftCode = undefined
    this.stateVersion++
    return true
  }

  private pruneDrafts() {
    const now = this.now()
    for (const [code, draft] of [...this.drafts.entries()]) {
      if (draft.expiresAt <= now)
        this.retireDraft(code, 'expired')
    }
  }

  private retireForward(id: string, retired: RetiredForward) {
    const fwd = this.stagedForwards.get(id)
    if (!fwd)
      return false
    clearTimeout(fwd.timer)
    this.stagedForwards.delete(id)
    this.recordRetiredForward(id, retired)
    if (this.activeContextForwardId === id && !this.activeDraftCode) {
      this.lookup?.abort()
      this.lookup = undefined
      clearTimeout(this.expiry)
      this.expiry = undefined
      this.context = undefined
      this.activeContextForwardId = undefined
    }
    else if (this.activeContextForwardId === id) {
      this.activeContextForwardId = undefined
    }
    this.stateVersion++
    return true
  }

  private expireForward(id: string) {
    const fwd = this.stagedForwards.get(id)
    if (!fwd || fwd.state === 'saving' || fwd.expiresAt > this.now())
      return
    this.retireForward(id, { reason: 'expired' })
  }

  private pruneForwards() {
    const now = this.now()
    for (const [id, fwd] of [...this.stagedForwards.entries()]) {
      if (fwd.state !== 'saving' && fwd.expiresAt <= now)
        this.retireForward(id, { reason: 'expired' })
    }
  }

  private allocateForwardId(): string {
    const inboxPrefixes = new Set(
      (typeof this.link.inbox?.recent === 'function' ? this.link.inbox.recent() : []).map(item => item.id.slice(0, 8).toLowerCase()),
    )
    for (let i = 0; i < 64; i++) {
      const id = randomBytes(4).toString('hex')
      if (!this.stagedForwards.has(id) && !this.retiredForwards.has(id) && !inboxPrefixes.has(id))
        return id
    }
    return randomBytes(4).toString('hex')
  }

  private missingForwardText(id: string): string {
    const retired = this.retiredForwards.get(id)
    if (retired?.reason === 'saved')
      return '这条转发已记入收件箱，请勿重复保存。可用收件回执卡起草任务或发送 /dispatch inbox 查看。'
    if (retired?.reason === 'expired')
      return `这条转发已超过 ${TTL_MINUTES} 分钟过期，请重新转发。`
    if (retired?.reason === 'cleared')
      return '这条转发已放弃暂存。'
    if (retired?.reason === 'evicted')
      return '暂存转发数量过多，这条较早的转发已被顶出，请重新转发。'
    return '未找到这条暂存转发（可能已过期或服务刚重启）。请发送 /dispatch inbox 确认是否已保存，或重新转发。'
  }

  private clearLastCaptured() {
    clearTimeout(this.captureExpiry)
    this.lastCaptured = undefined
    this.captureExpiry = undefined
  }

  private clearActiveContext(retireActiveDraft?: 'expired' | 'replaced' | 'confirmed' | 'cancelled') {
    if (retireActiveDraft && this.activeDraftCode)
      this.retireDraft(this.activeDraftCode, retireActiveDraft)
    this.lookup?.abort()
    this.lookup = undefined
    clearTimeout(this.expiry)
    this.expiry = undefined
    this.context = undefined
    this.activeDraftCode = undefined
    this.activeContextForwardId = undefined
    this.stateVersion++
  }

  private expireActiveContext() {
    if (!this.context || this.until > this.now())
      return
    const draftCode = this.activeDraftCode
    if (draftCode) {
      const draft = this.drafts.get(draftCode)
      if (draft && draft.expiresAt <= this.now())
        this.retireDraft(draftCode, 'expired')
    }
    this.clearActiveContext()
  }

  clear(reason: 'expired' | 'replaced' | 'confirmed' | 'cancelled' = 'replaced') {
    for (const code of [...this.drafts.keys()])
      this.retireDraft(code, reason)
    for (const [id, fwd] of [...this.stagedForwards.entries()]) {
      if (fwd.state !== 'saving')
        this.retireForward(id, { reason: 'cleared' })
    }
    this.lookup?.abort()
    this.lookup = undefined
    clearTimeout(this.expiry)
    this.expiry = undefined
    this.clearLastCaptured()
    this.context = undefined
    this.activeDraftCode = undefined
    this.activeContextForwardId = undefined
    this.captureSeq++
    this.stateVersion++
  }

  clearDraftIfCode(code: string): boolean {
    const draft = this.drafts.get(code)
    if (!draft)
      return false
    clearTimeout(draft.timer)
    this.drafts.delete(code)
    if (this.activeDraftCode === code)
      this.activeDraftCode = undefined
    this.stateVersion++
    return true
  }

  private rememberCaptured(item: InboxItem) {
    clearTimeout(this.captureExpiry)
    const seq = ++this.captureSeq
    this.lastCaptured = { item, until: this.now() + TTL, seq }
    this.captureExpiry = setTimeout(() => {
      if (this.lastCaptured?.seq === seq) {
        this.lastCaptured = undefined
        this.captureExpiry = undefined
      }
    }, TTL).unref()
  }

  private recentCaptured() {
    if (this.lastCaptured && this.lastCaptured.until <= this.now())
      this.clearLastCaptured()
    return this.lastCaptured?.item
  }

  private setContext(
    context: DispatchContext,
    options: { forwardId?: string, draftCode?: string, until?: number, keepCaptured?: boolean } = {},
  ) {
    this.lookup?.abort()
    this.lookup = undefined
    clearTimeout(this.expiry)
    if (!options.keepCaptured) {
      this.clearLastCaptured()
      this.captureSeq++
    }
    this.context = context
    this.activeContextForwardId = options.forwardId
    this.activeDraftCode = options.draftCode
    this.until = options.until ?? this.now() + TTL
    const delay = Math.max(0, this.until - this.now())
    this.expiry = setTimeout(() => this.expireActiveContext(), delay).unref()
    this.stateVersion++
  }

  private current() {
    if (this.context && this.until <= this.now())
      this.expireActiveContext()
    return this.context
  }

  /** Persist an explicit feedback snapshot into the personal inbox without disturbing active DM draft state. */
  async saveFeedback(feedback: Feedback, source?: 'group'): Promise<QQCommandReply> {
    const inbox = this.link.inbox
    if (!inbox)
      throw new Error('Inbox unavailable')
    const startClearCount = this.explicitClearCount
    const saved = await inbox.save(feedback, undefined, undefined, source)
    if (this.explicitClearCount === startClearCount) {
      if (!this.current()) {
        this.rememberCaptured(saved)
      }
      else {
        this.clearLastCaptured()
        this.captureSeq++
      }
    }
    const savedHeader = `${inboxState[saved.state]} · ${saved.id.slice(0, 8)}`
    return this.inboxCard(saved, savedHeader)
  }

  register(registry: QQCommandRegistry) {
    const commands = [
      registry.command('dispatch')
        .description('查看私聊收件箱和派单状态，确认或取消草稿')
        .usage('dispatch save [@短码] [内容] | pending | gh-save 确认码 | gh-cancel 确认码 | inbox [页码或短码] | retry | status [任务短码] | confirm/cancel/switch/plan/auto 确认码 | clear [@短码]')
        .action(async ([op = 'status', code, ...rest], { message, reply, replyStrict, replyCardStrict }) => {
          if (direct(message) && op === 'save' && /^\/dispatch save(?:\s|$)/u.test(message.content.trim())) {
            const payload = clean(message.content.trim().replace(/^\/dispatch save\s*/u, ''))
            if (payload.startsWith('@')) {
              const ref = /^@([\da-f]{8})(?=\s|$)/iu.exec(payload)
              if (!ref)
                return '请使用转发卡片上的八位短码，格式为 /dispatch save @短码。'
              const note = payload.slice(ref[0].length).trim()
              return this.saveStagedForward(ref[1].toLowerCase(), note)
            }
            return this.capture(payload, true)
          }
          if (!direct(message) || rest.length)
            return '请直接私聊发送 /help dispatch。'
          if (op === 'pending' && !code)
            return this.groupHandoff ? this.groupHandoff.pendingReply() : '当前没有待确认的群聊反馈。'
          if ((op === 'gh-save' || op === 'gh-cancel') && code && /^\/dispatch gh-(?:save|cancel) [a-f0-9]{16}$/u.test(message.content.trim())) {
            if (!this.groupHandoff)
              return '群聊反馈转接暂不可用。'
            const result = await this.groupHandoff.consume(op === 'gh-save' ? 'save' : 'cancel', code)
            return result.card ?? result.text
          }
          if (op === 'inbox' || (op === 'retry' && !code)) {
            if (!this.link.inbox)
              return '小云收件箱尚未启用。'
            if (op === 'retry')
              await this.link.inbox.retry()
            return this.inboxStatus(code)
          }
          if (op === 'status')
            return this.status(code)
          if (op === 'clear') {
            if (!code)
              return this.discard()
            const ref = /^@([\da-f]{8})$/iu.exec(code)
            if (ref)
              return this.clearStagedForward(ref[1].toLowerCase()).text
            return '请发送 /dispatch clear 清空全部，或 /dispatch clear @短码 放弃单条暂存转发。'
          }
          if (code && /^\/dispatch (?:confirm|cancel|switch|plan|auto) [a-f0-9]{16}$/u.test(message.content.trim())) {
            const result = this.button(op as Decision, code, replyStrict ?? reply, undefined, replyCardStrict, passiveDeadline(message.timestamp, this.now))
            return result.card ?? result.text
          }
          return '请发送 /dispatch status 查看状态，或使用确认卡上的指令。'
        }),
      registry.command('status')
        .description('查看本机 Runner 与派单状态')
        .usage('status [任务短码]')
        .action(([code, ...rest], { message }) => !direct(message) || rest.length
          ? '请直接私聊发送 /status。'
          : this.status(code)),
      registry.command('inbox')
        .description('查看云待办个人收件箱队列')
        .usage('inbox [页码或短码]')
        .action(([code, ...rest], { message }) => {
          if (!direct(message) || rest.length)
            return '请直接私聊发送 /inbox。'
          if (!this.link.inbox)
            return '小云收件箱尚未启用。'
          return this.inboxStatus(code)
        }),
      registry.command('retry')
        .description('立即重试未同步的收件箱记录')
        .usage('retry')
        .action(async (args, { message }) => {
          if (!direct(message) || args.length)
            return '请直接私聊发送 /retry。'
          if (!this.link.inbox)
            return '小云收件箱尚未启用。'
          await this.link.inbox.retry()
          return this.inboxStatus()
        }),
      registry.command('discard')
        .description('清空当前暂存内容和未确认草稿')
        .usage('discard')
        .action((args, { message }) => !direct(message) || args.length
          ? '请直接私聊发送 /discard。'
          : this.discard()),
      ...(['fix', 'plan'] as const).map(op => registry.command(op)
        .description(op === 'fix' ? '起草云待办实现任务，确认后交给本机执行' : '起草只读分析任务，确认后交给本机执行')
        .usage(`${op} 项目 [@转发或收件短码] [#codex|#agy|#astra|#neon] [需求或最近的转发]`)
        .action(async ([name], { message, reply, replyStrict, replyCardStrict }) => {
          if (!direct(message))
            return '请单独发送文字指令，引用和附件不会派单。'
          const project = projectName(name ?? '', this.link.projects, this.link.projectAliases)
          if (!this.link.projects.includes(project)) {
            const previous = this.current()
            if (previous) {
              if (this.activeDraftCode)
                this.retireDraft(this.activeDraftCode, 'replaced')
              this.setContext({ ...previous, project: undefined, waiting: 'project' }, { forwardId: this.activeContextForwardId })
            }
            return `可派单项目：${this.link.projects.join('、')}。请指定其中一个项目并重新发送指令。`
          }
          let body = message.content.trim().replace(/^\/\s*(?:fix|plan)\s+\S+\s*/iu, '')
          const ref = /^@([\da-f]{8})(?=\s|$)/iu.exec(body)
          if (body.startsWith('@') && !ref)
            return '请用转发卡片或 /dispatch inbox 查看八位短码，格式为 @短码。'
          if (ref) {
            this.pruneForwards()
            const refId = ref[1].toLowerCase()
            const fwd = this.stagedForwards.get(refId)
            let item = this.inboxRecord(refId)
            if (fwd && item)
              return '短码同时匹配到暂存转发和收件箱记录，请用 /dispatch inbox 查看或重新转发。'
            if (!fwd && !item) {
              const retired = this.retiredForwards.get(refId)
              if (retired?.reason === 'saved')
                item = this.link.inbox?.recent().find(row => row.id === retired.inboxId)
              if (!item)
                return retired ? this.missingForwardText(refId) : '暂存转发或收件箱记录不存在或短码不唯一。请重新转发或用 /dispatch inbox 查看。'
            }
            if (this.busy)
              return '上一条请求仍在处理中，请稍后再试。'
            if (fwd) {
              this.setContext({ forwarded: fwd.forwarded, owner: [] }, { forwardId: fwd.id })
            }
            else if (item) {
              this.setContext({
                forwarded: item.forwarded,
                owner: [...item.owner],
                ...(item.source === 'group' ? { untrustedForwarded: true } : {}),
              })
            }
            body = body.slice(ref[0].length).trimStart()
          }
          const tag = /^#([a-z][\w-]*)(?=\s|$)/iu.exec(body)?.[1].toLowerCase()
          const agent = tag === undefined ? undefined : dispatchAgentTag(tag)
          // Parse the original body to preserve line breaks and spacing in the owner's requirements.
          return await this.propose(clean(agent ? body.replace(/^\S+\s*/u, '') : body), replyStrict ?? reply, { project, action: op === 'fix' ? 'ai-fix' : 'ai-plan', agent }, !!ref, replyCardStrict, passiveDeadline(message.timestamp, this.now)) ?? undefined
        })),
    ]
    return () => commands.forEach(command => command.dispose())
  }

  private discard() {
    this.explicitClearCount++
    this.clear('cancelled')
    return '已清空私聊暂存内容和草稿。已确认的任务和待确认的群聊反馈不受影响。'
  }

  private cancelActive() {
    const hasDraft = Boolean(this.activeDraftCode && this.drafts.has(this.activeDraftCode))
    const hasContext = Boolean(this.current())
    if (!hasDraft && !hasContext)
      return this.discard()
    this.clearActiveContext('cancelled')
    return '已取消当前暂存或草稿，没有建单。其他待确认草稿和暂存转发不受影响。'
  }

  private clearStagedForward(id: string): OwnerCardDecision {
    this.pruneForwards()
    const fwd = this.stagedForwards.get(id)
    if (!fwd)
      return { accepted: false, text: this.missingForwardText(id) }
    if (fwd.state === 'saving')
      return { accepted: false, text: '这条转发正在保存到收件箱，暂时无法放弃。' }
    this.retireForward(id, { reason: 'cleared' })
    return { accepted: true, text: `已放弃暂存的转发 #${id}。其他转发和待确认草稿不受影响。` }
  }

  claimForwardSave(id: string): ForwardSaveClaim {
    this.pruneForwards()
    if (!this.link.inbox)
      return { kind: 'rejected', text: '小云收件箱尚未启用，没有记录或派单。' }
    const fwd = this.stagedForwards.get(id)
    if (!fwd)
      return { kind: 'rejected', text: this.missingForwardText(id) }
    if (fwd.state === 'saving')
      return { kind: 'rejected', text: '这条转发正在保存到收件箱，请勿重复点击。' }
    fwd.state = 'saving'
    const claimToken = Symbol('fwd-save')
    fwd.claimToken = claimToken
    this.savingForwards.add(id)
    return { kind: 'claimed', forward: fwd, claimToken }
  }

  async finishForwardSave(fwd: StagedForward, claimToken: symbol, owner: string[] = []): Promise<OwnerCardDecision> {
    if (this.stagedForwards.get(fwd.id) !== fwd || fwd.claimToken !== claimToken || fwd.state !== 'saving')
      return { accepted: false, text: this.missingForwardText(fwd.id) }
    // Consume claim token synchronously so duplicate calls cannot write twice.
    fwd.claimToken = undefined
    const inbox = this.link.inbox
    if (!inbox) {
      if (this.stagedForwards.get(fwd.id) === fwd)
        fwd.state = 'staged'
      this.savingForwards.delete(fwd.id)
      this.pruneForwards()
      return { accepted: false, text: '小云收件箱尚未启用，没有记录或派单。' }
    }
    const startClearCount = this.explicitClearCount
    try {
      const saved = await inbox.save({ forwarded: fwd.forwarded, owner: [...owner] })
      const wasActiveForward = this.activeContextForwardId === fwd.id
      this.retireForward(fwd.id, { reason: 'saved', inboxId: saved.id })
      if (this.explicitClearCount === startClearCount) {
        if (!this.current()) {
          this.rememberCaptured(saved)
        }
        else if (wasActiveForward) {
          this.clearLastCaptured()
          this.captureSeq++
        }
      }
      const savedHeader = `${inboxState[saved.state]} · ${saved.id.slice(0, 8)}`
      const card = this.inboxCard(saved, savedHeader)
      return typeof card === 'string'
        ? { accepted: true, text: card }
        : { accepted: true, text: card.text ?? savedHeader, card }
    }
    catch {
      if (this.stagedForwards.get(fwd.id) === fwd) {
        if (fwd.expiresAt > this.now() && this.explicitClearCount === startClearCount) {
          fwd.state = 'staged'
        }
        else {
          clearTimeout(fwd.timer)
          this.stagedForwards.delete(fwd.id)
          this.recordRetiredForward(fwd.id, { reason: fwd.expiresAt <= this.now() ? 'expired' : 'cleared' })
          this.stateVersion++
        }
      }
      return { accepted: false, text: '小云收件箱写入失败或已满，没有派单。请检查 /dispatch inbox 后重试。' }
    }
    finally {
      this.savingForwards.delete(fwd.id)
    }
  }

  private async saveStagedForward(id: string, note: string): Promise<QQCommandReply> {
    if (note.length > PART)
      return `补充内容超过 ${PART} 字，没有截断保存。请精简后重试。`
    const claimed = this.claimForwardSave(id)
    if (claimed.kind === 'rejected')
      return claimed.text
    const decision = await this.finishForwardSave(claimed.forward, claimed.claimToken, note ? [note] : [])
    return decision.card ?? decision.text
  }

  private inboxRecord(code: string) {
    if (!/^[\da-f]{8}$/iu.test(code))
      return
    const items = this.link.inbox?.recent().filter(item => item.id.startsWith(code.toLowerCase()))
    return items?.length === 1 ? items[0] : undefined
  }

  private inboxStatus(code?: string): QQCommandReply {
    if (code && !/^[1-9]\d?$/u.test(code)) {
      const item = this.inboxRecord(code)
      return item ? this.inboxCard(item, `${inboxState[item.state]} · ${code}`, `${description(item)}\n`) : '没有找到唯一匹配的收件记录。'
    }
    const items = this.link.inbox!.recent()
    if (!items.length) {
      const text = '小云收件箱暂无记录。合并转发后发送「记一下待办」即可保存。'
      const keyboard = inlineKeyboard([[
        commandButton('el-menu:save', '快速记待办', '/dispatch save ', { enter: false, style: 1 }),
        commandButton('el-menu:status', '任务状态', '/dispatch status'),
        commandButton('el-menu:home', '打开菜单', '/help'),
      ]])
      return { markdown: `### 小云收件箱\n\n${markdown(text)}`, text, ...(keyboard ? { keyboard } : {}) }
    }
    const pending = items.filter(item => item.state !== 'saved').length
    const page = Number(code ?? 1)
    const pages = Math.ceil(items.length / 6)
    if (page > pages)
      return `收件箱共 ${pages} 页，请用 /dispatch inbox 页码 查看。`
    const rows = items.slice((page - 1) * 6, page * 6)
    const state = { saved: '已同步', auth: '待授权', offline: '待同步', blocked: '需检查' }
    const recent = rows.map(item => `${item.id.slice(0, 8)} · ${state[item.state]} · ${item.title}`)
    const header = `小云收件箱 · ${pending} 条待同步 · 第 ${page}/${pages} 页（已同步记录保存在云待办「个人收件箱」）`
    const text = [header, ...recent, page < pages ? `下一页 /dispatch inbox ${page + 1}` : '', this.inboxHint(rows[0])].filter(Boolean).join('\n')
    const card = [
      `**${markdown(header)}**`,
      recent.map(line => `- ${markdown(line)}`).join('\n'),
      `> ${markdown(this.inboxHint(rows[0]).replaceAll('\n', ' · '))}`,
    ].join('\n\n')
    const keyboard = inlineKeyboard([
      [
        page > 1 ? commandButton('el-menu:inbox-prev', '上一页', `/dispatch inbox ${page - 1}`) : undefined,
        page < pages ? commandButton('el-menu:inbox-next', '下一页', `/dispatch inbox ${page + 1}`, { style: 1 }) : undefined,
        pending > 0 ? commandButton('el-menu:inbox-retry', '重试待同步', '/dispatch retry', { style: 1 }) : undefined,
        commandButton('el-menu:inbox-latest', '查看最新', `/dispatch inbox ${rows[0].id.slice(0, 8)}`),
      ],
      [
        commandButton('el-menu:save', '快速记待办', '/dispatch save ', { enter: false }),
        commandButton('el-menu:status', '任务状态', '/dispatch status'),
        commandButton('el-menu:home', '打开菜单', '/help'),
      ],
    ])
    return {
      markdown: card.length > 1600 ? '' : card,
      text: text.slice(0, 1600),
      ...(keyboard ? { keyboard } : {}),
    }
  }

  private inboxQueryReply(): QQCommandReply {
    const prefix = '小云收件默认写入云待办「个人收件箱」（不在具体项目清单里）。'
    const status = this.inboxStatus()
    if (typeof status === 'string')
      return `${prefix}\n\n${status}`
    const text = `${prefix}\n\n${status.text ?? ''}`.slice(0, 1600)
    const card = status.markdown ? `> ${markdown(prefix)}\n\n${status.markdown}` : ''
    return {
      ...status,
      markdown: card.length > 1600 ? '' : card,
      text,
    }
  }

  private inboxCard(item: InboxItem, header: string, extra = ''): QQCommandReply {
    const code = item.id.slice(0, 8)
    const hexId = item.id.replaceAll('-', '')
    const button = (operation: InboxDecision, label: string, style: 0 | 1) => ({
      id: PREFIX + operation,
      render_data: { label, visited_label: '已起草', style },
      action: { type: 1 as const, permission: { type: 2 as const }, data: `${PREFIX}${operation}:${hexId}` },
    })
    const card = [
      `**${markdown(header)}**`,
      markdown(item.title),
      ...(extra.trim() ? [markdown(extra.trim())] : []),
      `> 未派给 Agent。点击下方按钮起草派单，确认前不会执行。\n> 查看原文：/dispatch inbox ${code}`,
    ].join('\n\n')
    const plain = `${header}\n${item.title}\n${extra}未派给 Agent。\n${this.inboxHint(item)}`
    const fallback = plain.length <= 1600 ? plain : `${header}\n${item.title}\n未派给 Agent。\n${this.inboxHint(item)}`
    return {
      markdown: card.length > 1600 ? '' : card,
      text: fallback,
      keyboard: { content: { rows: [{ buttons: [button('draft-plan', '起草分析', 0), button('draft-fix', '起草实现', 1)] }] } },
    }
  }

  private inboxHint(item: InboxItem) {
    const code = item.id.slice(0, 8)
    const project = this.link.projects[0]
    return `查看原文 /dispatch inbox ${code}\n起草分析 /plan ${project} @${code}\n起草实现 /fix ${project} @${code}\n派单仍需在私聊确认。`
  }

  private async capture(detail: string, command = false, reply?: Reply, replyCard?: PassiveCardReply, replyUntil?: number): Promise<QQCommandReply> {
    const inbox = this.link.inbox
    if (!inbox)
      return '小云收件箱尚未启用，没有记录或派单。'
    if (this.capturing)
      return '上一条记录正在保存，请稍后重试。'
    const standalone = command && !!detail
    const previous = standalone ? undefined : this.current()
    const capturedForwardId = standalone ? undefined : this.activeContextForwardId
    const claimedFwd = capturedForwardId ? this.stagedForwards.get(capturedForwardId) : undefined
    if (claimedFwd?.state === 'saving')
      return '上一条记录正在保存，请稍后重试。'
    const previousDraftCode = standalone ? undefined : this.activeDraftCode
    const owner = [...(previous?.owner ?? []), ...(detail ? [detail] : [])]
    const context: DispatchContext = {
      forwarded: previous?.forwarded,
      owner,
      ...(previous?.untrustedForwarded ? { untrustedForwarded: true } : {}),
    }
    if (owner.join('\n').length > PART)
      return `补充内容超过 ${PART} 字，没有截断保存。请精简后重试。`
    if (!context.forwarded && !((command && detail) || owner.some(line => captureSubject(line).length >= 2)))
      return '还缺待办内容，请先合并转发，或发送 /dispatch save 待办内容。尚未记录或派单。'
    if (!standalone) {
      this.setContext(context, { forwardId: capturedForwardId, draftCode: previousDraftCode })
      if (claimedFwd) {
        claimedFwd.state = 'saving'
        this.savingForwards.add(claimedFwd.id)
      }
    }
    const startClearCount = this.explicitClearCount
    this.capturing = true
    const analyze = !command && /分析|评估/u.test(detail) && !/(?:不|别|无需|不用|不要).{0,5}(?:分析|评估)/u.test(detail)
    let saved: InboxItem | undefined
    let extra = ''
    let stillCurrent = false
    let retiredSaved = false
    try {
      let hint: DispatchSuggestion | undefined
      if (analyze && this.resolve) {
        const controller = new AbortController()
        this.lookup = controller
        hint = await this.resolve({ ...context, projects: this.link.projects, inboxAnalysis: true }, controller.signal).catch(() => undefined)
        if (controller.signal.aborted || this.current() !== context)
          return '已取消记录。'
        this.lookup = undefined
      }
      const item = context.untrustedForwarded
        ? await inbox.save(context, hint?.title, hint?.analysis, 'group')
        : await inbox.save(context, hint?.title, hint?.analysis)
      const wasCurrent = this.current() === context
      if (claimedFwd && this.stagedForwards.get(claimedFwd.id) === claimedFwd) {
        this.retireForward(claimedFwd.id, { reason: 'saved', inboxId: item.id })
        retiredSaved = true
      }
      stillCurrent = standalone ? !this.current() : wasCurrent
      if (wasCurrent && this.current() === context)
        this.clearActiveContext('replaced')
      if (stillCurrent)
        this.rememberCaptured(item)
      saved = item
      extra = item.analysis ? `小云初步分析（未验证代码）\n${item.analysis}\n` : analyze ? '初步分析暂不可用，已保留原文和要求。\n' : ''
    }
    catch {
      return '小云收件箱写入失败或已满，没有派单。请检查 /dispatch inbox 后重试。'
    }
    finally {
      this.capturing = false
      if (claimedFwd) {
        this.savingForwards.delete(claimedFwd.id)
        if (!retiredSaved && this.stagedForwards.get(claimedFwd.id) === claimedFwd) {
          if (claimedFwd.expiresAt > this.now() && this.explicitClearCount === startClearCount) {
            claimedFwd.state = 'staged'
          }
          else {
            clearTimeout(claimedFwd.timer)
            this.stagedForwards.delete(claimedFwd.id)
            this.recordRetiredForward(claimedFwd.id, { reason: claimedFwd.expiresAt <= this.now() ? 'expired' : 'cleared' })
            this.stateVersion++
          }
        }
      }
    }
    const savedHeader = `${inboxState[saved.state]} · ${saved.id.slice(0, 8)}`
    if (!command && captureAndImplement(detail)) {
      if (!stillCurrent)
        return this.inboxCard(saved, savedHeader, `${extra}收到新消息，已保留当前上下文，未自动起草旧记录。\n`)
      if (!this.link.hello || !reply)
        return this.inboxCard(saved, savedHeader, `${extra}本机 Runner 未连接，已先存入收件箱，连接后可点按钮起草派单。\n`)
      const drafted = await this.propose(detail, reply, undefined, {
        forwarded: saved.forwarded,
        owner: saved.owner.slice(0, -1),
        ...(saved.source === 'group' ? { untrustedForwarded: true } : {}),
      }, replyCard, replyUntil)
      if (typeof drafted === 'string')
        return `${savedHeader}\n\n${drafted}`
      if (drafted) {
        const nextText = `${savedHeader}\n\n${drafted.text ?? ''}`
        const nextMarkdown = drafted.markdown ? `> ${markdown(savedHeader)}\n\n${drafted.markdown}` : ''
        return {
          ...drafted,
          markdown: nextMarkdown.length <= 1600 ? nextMarkdown : '',
          text: nextText.length <= 1600 ? nextText : drafted.text,
        }
      }
    }
    return this.inboxCard(saved, savedHeader, extra)
  }

  natural(message: Inbound): Natural | undefined {
    const content = (message.content ?? '').trim()
    if (message.senderIsBot || isQuote(message))
      return
    if (/^\[(?:群聊的)?聊天记录\]\s*=== 消息 \d+ ===/u.test(content)) {
      return () => {
        const text = content.length > 16_000 ? '' : forwardedText(content)
        if (!text || text.length > PART)
          return `未缓存这份转发。请用 /fix 项目 需求 发送 ${PART} 字以内的文字摘要。`
        this.pruneForwards()
        if (this.stagedForwards.size >= MAX_STAGED_FORWARDS) {
          const oldest = [...this.stagedForwards.values()].find(item => item.state !== 'saving')
          if (!oldest)
            return '当前有太多转发正在保存，请稍后再试。'
          this.retireForward(oldest.id, { reason: 'evicted' })
        }
        const id = this.allocateForwardId()
        const count = content.match(/^=== 消息 \d+ ===[ \t]*$/gmu)?.length ?? 1
        const preview = forwardPreview(text)
        const createdAt = this.now()
        const expiresAt = createdAt + TTL
        const timer = setTimeout(() => this.expireForward(id), TTL).unref()
        const entry: StagedForward = { id, forwarded: text, count, preview, createdAt, expiresAt, timer, state: 'staged' }
        this.stagedForwards.set(id, entry)
        this.setContext({ forwarded: text, owner: [] }, { forwardId: id, until: expiresAt })
        const primary = this.link.projects[0]
        const inbox = this.link.inbox ? '回复「记一下待办」可直接保存，不派单。' : ''
        const replyText = [
          `收到 ${count} 条转发 · #${id}`,
          preview ? `摘要：${preview}` : '',
          `文字保留 ${TTL_MINUTES} 分钟。${inbox}可直接点按钮，或发送 /fix ${primary} @${id}、/plan ${primary} @${id}${this.link.inbox ? `、/dispatch save @${id}` : ''}。确认前不会派单。`,
        ].filter(Boolean).join('\n')
        const fwdButton = (operation: ForwardDecision, label: string, visited: string, style: 0 | 1) => ({
          id: PREFIX + operation,
          render_data: { label, visited_label: visited, style },
          action: { type: 1 as const, permission: { type: 2 as const }, data: `${PREFIX}${operation}:${id}` },
        })
        const keyboard = inlineKeyboard([
          [
            this.link.inbox ? fwdButton('fwd-save', '记入收件箱', '已保存', 1) : undefined,
            primary ? fwdButton('fwd-plan', '起草分析', '已起草', 0) : undefined,
            primary ? fwdButton('fwd-fix', '起草实现', '已起草', this.link.inbox ? 0 : 1) : undefined,
          ],
          [
            primary ? commandButton('el-menu:fwd-edit', '补充后实现', `/fix ${primary} @${id} `, { enter: false }) : undefined,
            fwdButton('fwd-clear', '放弃暂存', '已放弃', 0),
          ],
        ])
        const md = [
          `### 收到 ${count} 条转发 · \`#${id}\``,
          ...(preview ? [`> ${markdown(preview)}`] : []),
          `> 文字保留 ${TTL_MINUTES} 分钟，确认前不会派单。`,
          '可直接点下方按钮处理这条转发，或继续发文字补充。',
        ].join('\n\n')
        return {
          markdown: md.length <= 1600 ? md : '',
          text: replyText,
          ...(keyboard ? { keyboard } : {}),
        }
      }
    }
    if (!direct(message))
      return
    if (this.link.inbox && isRecordStatusQuery(content))
      return () => this.inboxQueryReply()
    if (this.link.inbox && captureIntent(content, !!this.current()))
      return (reply, replyCard) => this.capture(clean(content), false, reply, replyCard, passiveDeadline(message.timestamp, this.now))
    const captured = !this.current() ? this.recentCaptured() : undefined
    if (captured && followUpFromCapture(content, this.link.projects, this.link.projectAliases)) {
      return (reply, replyCard) => this.propose(clean(content), reply, undefined, {
        forwarded: captured.forwarded,
        owner: [...captured.owner],
        ...(captured.source === 'group' ? { untrustedForwarded: true } : {}),
      }, replyCard, passiveDeadline(message.timestamp, this.now))
    }
    if (!dispatchCandidate(content, this.current(), this.link.projects, this.link.projectAliases))
      return
    if (cancelDispatch(content))
      return () => this.cancelActive()
    const edit = dispatchEdit(content)
    const code = this.activeDraftCode && this.drafts.has(this.activeDraftCode) ? this.activeDraftCode : undefined
    if (edit && code) {
      return (reply, replyCard) => {
        const result = this.button(edit, code, reply, undefined, replyCard, passiveDeadline(message.timestamp, this.now))
        return result.card ?? result.text
      }
    }
    return (reply, replyCard) => this.propose(clean(content), reply, undefined, false, replyCard, passiveDeadline(message.timestamp, this.now))
  }

  private async propose(detail: string, reply: Reply, command?: DispatchCommand, fromInbox: boolean | (Feedback & { untrustedForwarded?: boolean }) = false, replyCard?: PassiveCardReply, replyUntil?: number): Promise<QQCommandReply | null | undefined> {
    if (this.busy)
      return '上一条任务还在建单，请稍后再试。'
    const previous = this.current()
    const previousActiveDraftCode = this.activeDraftCode && this.drafts.has(this.activeDraftCode) ? this.activeDraftCode : undefined
    const previousActiveForwardId = this.activeContextForwardId
    const previousCaptured = this.lastCaptured
    const seed = typeof fromInbox === 'object' ? fromInbox : undefined
    const priorProject = previous?.project ?? (previous?.untrustedForwarded ? undefined : feedbackProject(previous?.forwarded ?? '', this.link.projects, this.link.projectAliases))
    const newRequest = command && detail && !fromInbox && (
      (priorProject && priorProject !== command.project)
      || (previousActiveDraftCode && !revising(detail))
    )
    const continuing = !!seed || (!!previous && !newRequest && (!!fromInbox || !!previous.forwarded || !!previous.waiting || !detail || revising(detail) || !!this.lookup))
    const revisingDraftCode = (continuing && !seed && !fromInbox) ? previousActiveDraftCode : undefined
    const nextForwardId = seed ? undefined : (fromInbox === true ? previousActiveForwardId : (continuing ? previousActiveForwardId : undefined))
    const context: DispatchContext = seed
      ? {
          forwarded: seed.forwarded,
          owner: [...seed.owner],
          ...(seed.untrustedForwarded ? { untrustedForwarded: true } : {}),
        }
      : continuing ? { ...previous!, owner: [...previous!.owner] } : { owner: [] }
    const defaultAgent = this.link.hello?.agent ?? 'agy'
    // A fast second message can arrive while the first classification is pending.
    // Carry over explicit choices without waiting for or trusting the stale model result.
    if (this.lookup && context.owner.length)
      routeDispatch(context, context.owner.at(-1)!, this.link.projects, defaultAgent, undefined, undefined, this.link.projectAliases)
    if (detail)
      context.owner.push(detail)
    if (context.owner.join('\n').length > PART) {
      if (revisingDraftCode)
        this.retireDraft(revisingDraftCode, 'replaced')
      if (continuing && previous && !seed)
        this.setContext(previous, { forwardId: previousActiveForwardId })
      else
        this.clearActiveContext()
      return `补充内容超过 ${PART} 字，未截断派单，旧草稿已失效。请重新发送精简后的需求。`
    }
    const previousUntil = this.until
    // Do NOT delete revisingDraftCode from this.drafts before resolve() finishes so its expiry timer stays accurate.
    this.setContext(context, { forwardId: nextForwardId, draftCode: revisingDraftCode })
    const startCaptureSeq = this.captureSeq
    let hint: DispatchSuggestion | undefined
    if (!command && this.resolve) {
      const controller = new AbortController()
      this.lookup = controller
      try {
        hint = await this.resolve({
          ...context,
          ...(context.forwarded ? { forwarded: stripForwardedTags(context.forwarded, this.link.projects, this.link.projectAliases) } : {}),
          projects: this.link.projects,
          ...(this.link.projectAliases !== undefined ? { projectAliases: this.link.projectAliases } : {}),
        }, controller.signal)
      }
      catch { /* The same owner-only constraints apply to the deterministic fallback. */ }
      if (controller.signal.aborted || this.current() !== context)
        return
      this.lookup = undefined
    }
    const result = routeDispatch(context, detail, this.link.projects, defaultAgent, hint, command, this.link.projectAliases)
    if (result.kind === 'chat') {
      const preservedVersion = this.stateVersion
      const captureSeqBeforeClear = this.captureSeq
      this.clearActiveContext()
      this.stateVersion = preservedVersion
      this.pruneDrafts()
      if (previous && previousUntil > this.now()) {
        this.context = previous
        this.activeDraftCode = (previousActiveDraftCode && this.drafts.has(previousActiveDraftCode)) ? previousActiveDraftCode : undefined
        this.activeContextForwardId = previousActiveForwardId
        this.until = previousUntil
        this.expiry = setTimeout(() => this.expireActiveContext(), Math.max(0, this.until - this.now())).unref()
      }
      if (captureSeqBeforeClear === startCaptureSeq && previousCaptured && previousCaptured.until > this.now()) {
        const seq = previousCaptured.seq
        this.lastCaptured = previousCaptured
        this.captureExpiry = setTimeout(() => {
          if (this.lastCaptured?.seq === seq) {
            this.lastCaptured = undefined
            this.captureExpiry = undefined
          }
        }, previousCaptured.until - this.now()).unref()
      }
      return null
    }
    if (result.kind === 'ask') {
      if (revisingDraftCode)
        this.retireDraft(revisingDraftCode, 'replaced')
      context.waiting = result.missing
      if (result.missing === 'action')
        context.action = undefined
      this.activeDraftCode = undefined
      return this.question(context, result.missing, result.organize, hint?.title)
    }
    context.waiting = undefined
    const method = command ? '明确指令' : hint ? '模型辅助识别' : '本地规则识别'
    return this.preview(context, result, reply, method, hint?.title, replyUntil, replyCard, {
      replaceCode: revisingDraftCode,
      forwardId: nextForwardId,
    })
  }

  private question(context: DispatchContext, missing: Missing, organize = false, title?: string) {
    const questions: Record<Missing, string> = {
      agent: '希望交给哪个执行器？请回复 Codex（ChatGPT）或 agy（Antigravity），也可以回复「自动推荐」。',
      project: `这条需求属于哪个项目？可选 ${this.link.projects.join('、')}。`,
      action: '你想先只分析，还是直接实现？',
      goal: `请附上 ${PART} 字以内的具体需求，或重新合并转发群聊文字。`,
      platform: '这次要改哪个平台的小组件？例如只改 iOS、只改 Android，或两端都做。',
      scope: '还缺具体范围。请说明要改哪里、预期效果或需要保留的行为。',
    }
    const summary = organize ? `需求整理${title ? ` · ${title}` : ''}\n${description(context)}\n\n` : ''
    return `${summary}${questions[missing]}\n尚未建单。请在 ${TTL_MINUTES} 分钟内回复，或发送 /dispatch clear 放弃。`
  }

  private preview(
    context: DispatchContext,
    result: Extract<RoutingResult, { kind: 'draft' }>,
    reply: Reply,
    method: string,
    title?: string,
    replyUntil = this.now() + 240_000,
    replyCard?: PassiveCardReply,
    options: { replaceCode?: string, forwardId?: string, draftCode?: string } = {},
  ): QQCommandReply {
    const hello = this.link.hello
    if (!hello)
      return this.link.inbox ? '本机 Runner 未连接，尚未派单。可以回复「记一下待办」先存入云待办，之后再派单。' : '本机 Runner 未连接，没有建单。恢复连接后请重试。'
    const { action, project, agent, recommended, reason } = result
    const text = description(context)
    if (!text || text.length > MAX_DISPATCH_TEXT)
      return '请精简需求后重新发送，没有建单。'
    this.pruneDrafts()
    if (options.replaceCode)
      this.retireDraft(options.replaceCode, 'replaced')
    while (this.drafts.size >= MAX_DRAFTS) {
      const oldest = this.drafts.keys().next().value
      if (!oldest)
        break
      this.retireDraft(oldest, 'replaced')
    }
    const code = options.draftCode ?? randomBytes(8).toString('hex')
    const request: DispatchRequest = {
      type: 'create',
      id: randomUUID(),
      action,
      project,
      agent,
      text,
      modelProfile: hello.modelProfile,
      ...(title ? { title } : {}),
      expiresAt: 0,
    }
    const createdAt = this.now()
    const expiresAt = createdAt + TTL
    const clonedContext: DispatchContext = { ...context, owner: [...context.owner] }
    const timer = setTimeout(() => this.retireDraft(code, 'expired'), TTL).unref()
    this.drafts.set(code, {
      code,
      context: clonedContext,
      request,
      reply,
      ...(replyCard ? { replyCard } : {}),
      replyUntil,
      list: hello.list,
      listBinding: hello.listBinding,
      createdAt,
      expiresAt,
      timer,
    })
    this.setContext(clonedContext, {
      forwardId: options.forwardId,
      draftCode: code,
      until: expiresAt,
      keepCaptured: true,
    })
    const scope = action === 'ai-plan' ? '只读分析，结果写入备注' : '在独立分支实现并验证，允许推送分支和创建草稿 PR'
    const selection = context.agent ? '你指定的执行器' : '自动推荐'
    const model = hello.modelProfile ? dispatchModels[agent].label : ''
    const header = [`${hello.list} · ${project} · ${agent}`, model, scope].filter(Boolean).join('\n')
    const other = agent === 'agy' ? 'Codex' : hello.modelProfile ? 'Neon' : 'agy'
    const body = [
      header,
      `${method} · ${selection}`,
      `推荐 ${recommended} · ${reason}`,
      title ? `摘要 · ${title}` : '',
      `\n${text}`,
    ].filter(Boolean).join('\n')
    const button = (operation: DraftDecision, label: string, style: 0 | 1 = 0) => ({
      id: PREFIX + operation,
      render_data: { label, visited_label: '已处理', style },
      action: { type: 1 as const, permission: { type: 2 as const }, data: `${PREFIX}${operation}:${code}` },
    })
    const edits = [button('switch', `换 ${other}`)]
    if (action === 'ai-fix')
      edits.push(button('plan', '仅分析'))
    if (context.agent)
      edits.push(button('auto', '恢复推荐'))
    const card = `**确认派单到云待办**\n\n${markdown(body)}\n\n> ${TTL_MINUTES} 分钟内有效。切换后需重新确认。`
    const plain = (content: string) => `确认派单到云待办\n${content}\n\n${TTL_MINUTES} 分钟内有效。可回复「换成 ${other}」或「只分析」。\n/dispatch confirm ${code}\n/dispatch cancel ${code}`
    // Never let a long summary, list title or escaped Markdown truncate the code or source.
    const fallback = plain(body)
    return {
      markdown: card.length > 1600 ? '' : card,
      text: fallback.length <= 1600 ? fallback : plain(`${header}\n\n${text}`),
      keyboard: { content: { rows: [{ buttons: [button('confirm', '确认派单', 1), button('cancel', '取消')] }, { buttons: edits }] } },
    }
  }

  private disconnectedDraft(code?: string): OwnerCardDecision {
    // Retire only this approval without extending the original feedback TTL or replaying it on reconnect.
    if (code)
      this.retireDraft(code, 'disconnected')
    if (!this.link.inbox && code && (!this.activeDraftCode || this.activeDraftCode === code))
      this.clearActiveContext()
    const save = this.link.inbox ? '暂存期间可回复「记一下待办」保存原文。' : ''
    return { accepted: false, text: `本机 Runner 未连接，没有建单。旧确认卡已失效。${save}重连后请重新起草。` }
  }

  button(action: Decision | DispatchAgent, code: string, reply?: Reply, fallbackReply?: Reply, replyCard?: PassiveCardReply, replyUntil?: number): OwnerCardDecision {
    if (action === 'fwd-save')
      return { accepted: false, text: '请通过转发卡片按钮或 /dispatch save @短码 保存。' }
    if (action === 'fwd-clear')
      return this.clearStagedForward(code)
    if (action === 'fwd-plan' || action === 'fwd-fix') {
      if (this.busy)
        return { accepted: false, text: '上一条任务仍在处理中，请稍后再试。' }
      this.pruneForwards()
      const fwd = this.stagedForwards.get(code)
      if (!fwd) {
        const retired = this.retiredForwards.get(code)
        if (retired?.reason === 'saved') {
          const item = this.link.inbox?.recent().find(row => row.id === retired.inboxId)
          if (item)
            return this.button(action === 'fwd-fix' ? 'draft-fix' : 'draft-plan', item.id.replaceAll('-', ''), reply, fallbackReply, replyCard, replyUntil)
        }
        return { accepted: false, text: this.missingForwardText(code) }
      }
      const hello = this.link.hello
      if (!hello) {
        const save = this.link.inbox ? '可先点「记入收件箱」保存，' : ''
        return { accepted: false, text: `本机 Runner 未连接，尚未派单。${save}恢复连接后再点按钮，或发送 /plan / /fix 起草。` }
      }
      const kind: DispatchAction = action === 'fwd-fix' ? 'ai-fix' : 'ai-plan'
      const project = this.link.projects.length === 1
        ? this.link.projects[0]
        : feedbackProject(fwd.forwarded, this.link.projects, this.link.projectAliases)
      const context: DispatchContext = {
        forwarded: fwd.forwarded,
        owner: [],
        ...(project ? { project } : {}),
        action: kind,
      }
      this.setContext(context, { forwardId: fwd.id })
      const route = routeDispatch(context, '', this.link.projects, hello.agent, undefined, project ? { project, action: kind } : undefined, this.link.projectAliases)
      const safeTitle = sanitizeTitle(fwd.preview)
      if (route.kind === 'ask') {
        context.waiting = route.missing
        return { accepted: true, text: this.question(context, route.missing, route.organize, safeTitle) }
      }
      if (route.kind === 'chat')
        return { accepted: false, text: '无法从该转发起草任务，请发送 /plan 或 /fix 手动指定。' }
      context.waiting = undefined
      const next = this.preview(context, route, reply ?? fallbackReply ?? (async () => {}), '转发快捷起草', safeTitle, undefined, replyCard, { forwardId: fwd.id })
      return typeof next === 'string'
        ? { accepted: false, text: next }
        : { accepted: true, text: next.text!, card: next }
    }
    if (action === 'draft-plan' || action === 'draft-fix') {
      if (this.busy)
        return { accepted: false, text: '上一条任务仍在处理中，请稍后再试。' }
      const item = this.link.inbox?.recent().find(row => row.id.replaceAll('-', '') === code)
      if (!item)
        return { accepted: false, text: '收件箱记录不存在或已过期，请用 /dispatch inbox 查看。' }
      const hello = this.link.hello
      if (!hello)
        return { accepted: false, text: '本机 Runner 未连接，尚未派单。本机恢复连接后再点按钮，或发送 /plan / /fix 起草。' }
      const kind: DispatchAction = action === 'draft-fix' ? 'ai-fix' : 'ai-plan'
      const untrustedForwarded = item.source === 'group'
      const project = this.link.projects.length === 1
        ? this.link.projects[0]
        : ((untrustedForwarded ? undefined : feedbackProject(item.forwarded ?? '', this.link.projects, this.link.projectAliases))
          ?? feedbackProject(stripCaptureWording(item.owner.join('\n')), this.link.projects, this.link.projectAliases))
      let explicitOwnerAgent: DispatchAgent | undefined
      for (let i = item.owner.length - 1; i >= 0; i--) {
        const picked = explicitAgent(item.owner[i], undefined, this.link.projects, this.link.projectAliases)
        if (picked && picked !== 'ambiguous') {
          explicitOwnerAgent = picked
          break
        }
      }
      const context: DispatchContext = {
        forwarded: item.forwarded,
        owner: [...item.owner],
        ...(untrustedForwarded ? { untrustedForwarded: true } : {}),
        ...(project ? { project } : {}),
        ...(explicitOwnerAgent ? { agent: explicitOwnerAgent } : {}),
        action: kind,
      }
      this.setContext(context)
      const route = routeDispatch(context, '', this.link.projects, hello.agent, undefined, project ? { project, action: kind } : undefined, this.link.projectAliases)
      const safeTitle = sanitizeTitle(item.title)
      if (route.kind === 'ask') {
        context.waiting = route.missing
        return { accepted: true, text: this.question(context, route.missing, route.organize, safeTitle) }
      }
      if (route.kind === 'chat')
        return { accepted: false, text: '无法从该记录起草任务，请发送 /plan 或 /fix 手动指定。' }
      context.waiting = undefined
      const next = this.preview(context, route, reply ?? fallbackReply ?? (async () => {}), '收件记录起草', safeTitle, undefined, replyCard)
      return typeof next === 'string'
        ? { accepted: false, text: next }
        : { accepted: true, text: next.text!, card: next }
    }
    this.pruneDrafts()
    const draft = this.drafts.get(code)
    if (!draft) {
      const reason = this.retiredDrafts.get(code)
      const text = reason === 'expired'
        ? `草稿已超过 ${TTL_MINUTES} 分钟过期，没有建单。可重新起草或从收件箱卡片再试。`
        : reason === 'confirmed'
          ? '这条草稿已确认提交，请勿重复点击。发送 /dispatch status 查看进度。'
          : reason === 'cancelled'
            ? '这条草稿已取消，没有建单。'
            : reason === 'disconnected'
              ? '本机 Runner 断开，旧草稿已失效。重连后请重新起草。'
              : reason === 'replaced'
                ? '这条草稿已被新操作替换，请使用最新一张确认卡。'
                : '无法确认这份草稿状态（可能已过期、已处理或服务刚重启）。请先发送 /dispatch status 核对是否已建单，再决定是否重新起草。'
      return { accepted: false, text }
    }
    if (action === 'cancel') {
      const wasActive = this.activeDraftCode === code
      this.retireDraft(code, 'cancelled')
      if (wasActive)
        this.clearActiveContext()
      return { accepted: true, text: '已取消，没有建单。' }
    }
    const { request } = draft
    const hello = this.link.hello
    if (!hello)
      return this.disconnectedDraft(code)
    if (!sameDestination(draft, hello)) {
      const wasActive = this.activeDraftCode === code
      this.retireDraft(code, 'replaced')
      if (wasActive)
        this.clearActiveContext()
      return { accepted: false, text: '清单或模型配置已变更。没有建单，请重新起草。' }
    }
    // Only a new private text message grants a fresh passive reply window.
    const anchor = reply ?? draft.reply
    const anchorCard = reply ? replyCard : draft.replyCard
    const until = reply ? (replyUntil ?? this.now() + 240_000) : draft.replyUntil
    if (action !== 'confirm') {
      // Changes invalidate the original code synchronously and never go through the model or transport.
      const nextContext: DispatchContext = { ...draft.context, owner: [...draft.context.owner] }
      if (action === 'agy' || action === 'codex')
        nextContext.agent = action
      else if (action === 'switch')
        nextContext.agent = request.agent === 'agy' ? 'codex' : 'agy'
      else if (action === 'auto' && nextContext.agent)
        nextContext.agent = undefined
      else if (action === 'plan' && request.action === 'ai-fix')
        nextContext.action = 'ai-plan'
      else
        return { accepted: false, text: '当前草稿不支持该操作。' }
      const route = draftRoute(nextContext, request.project, action === 'plan' ? 'ai-plan' : request.action, hello.agent)
      const next = this.preview(nextContext, route, anchor, '已更新草稿', request.title, until, anchorCard, {
        replaceCode: code,
        forwardId: this.activeDraftCode === code ? this.activeContextForwardId : undefined,
      })
      return typeof next === 'string'
        ? { accepted: false, text: next }
        : { accepted: true, text: next.text!, card: next }
    }
    if (this.hasPendingSend() && this.pendingSends.size >= MAX_PENDING_SENDS)
      return { accepted: false, text: '当前同时建单任务过多，请稍后再试。' }
    request.expiresAt = this.now() + DISPATCH_WINDOW
    if (!this.link.send(request))
      return this.disconnectedDraft(code)
    const wasActive = this.activeDraftCode === code
    this.retireDraft(code, 'confirmed')
    if (wasActive) {
      this.clearActiveContext()
      this.clearLastCaptured()
      this.captureSeq++
    }
    this.pendingSends.set(request.id, { request, list: draft.list, listBinding: draft.listBinding })
    const { id, project, agent, action: kind, modelProfile } = request
    this.receive({ type: 'receipt', id, action: kind, project, agent, modelProfile, stage: 'creating', createdAt: this.now() })
    this.replies.set(id, { reply: anchor, ...(anchorCard ? { replyCard: anchorCard } : {}), until, queued: false, unconfirmed: false })
    setTimeout(() => {
      this.pendingSends.delete(id)
    }, DISPATCH_WINDOW).unref()
    setTimeout(() => this.replies.delete(id), 240_000).unref()
    return { accepted: true, text: `已确认 ${id.slice(0, 8)}，正在建单。可随时发送 /dispatch status 查看进度。` }
  }

  private receiptLinks(receipt: DispatchReceipt): { todoUrl?: string, prUrl?: string } {
    if (receipt.stage === 'creating' || receipt.stage === 'unconfirmed')
      return {}
    if (receipt.stage === 'claim_failed' && !this.confirmedIds.has(receipt.id))
      return {}
    const todoUrl = buildPersonalTodoUrl(this.link.todoWebOrigin, receipt.id)
    return {
      ...(todoUrl ? { todoUrl } : {}),
      ...(receipt.prUrl ? { prUrl: receipt.prUrl } : {}),
    }
  }

  private todoUrlForNotice(notice: DispatchNotice): string | undefined {
    return buildPersonalTodoUrl(this.link.todoWebOrigin, notice.taskId)
  }

  private buildReceiptNotification(receipt: DispatchReceipt): DispatchNotificationPayload {
    const shortId = receipt.id.slice(0, 8)
    const { todoUrl, prUrl } = this.receiptLinks(receipt)
    const urlFreeText = stripUrls(describe(receipt, { includePrUrl: false }))
    const text = describe(receipt, { todoUrl, includePrUrl: Boolean(prUrl) })
    const buttons = [
      todoUrl ? linkButton('el-menu:todo', '查看待办', todoUrl, 1) : undefined,
      prUrl ? linkButton('el-menu:pr', '查看 PR', prUrl, 1) : undefined,
      commandButton('el-menu:status', '查看状态', `/dispatch status ${shortId}`),
    ]
    const keyboard = inlineKeyboard([buttons])
    const mdLines = [
      `### 派单状态 · ${markdown(`${receipt.project} · ${receipt.agent}`)}`,
      `> ${markdown(`${shortId} · ${stageText[receipt.stage]}`)}`,
    ]
    return {
      text,
      urlFreeText,
      card: {
        markdown: mdLines.join('\n\n'),
        ...(keyboard ? { keyboard } : {}),
      },
    }
  }

  private buildNoticeNotification(notice: DispatchNotice): DispatchNotificationPayload {
    const shortId = notice.taskId.slice(0, 8)
    const hasRepeatedRun = [...this.notices.values()].filter(item => item.taskId === notice.taskId).length > 1
    const statusTarget = hasRepeatedRun ? notice.runId.slice(0, 8) : shortId
    const todoUrl = this.todoUrlForNotice(notice)
    const urlFreeText = stripUrls(describeNotice(notice, { includePrUrl: false, showRunId: hasRepeatedRun }))
    const text = describeNotice(notice, { todoUrl, includePrUrl: true, showRunId: hasRepeatedRun })
    const buttons = [
      todoUrl ? linkButton('el-menu:todo', '查看待办', todoUrl, 1) : undefined,
      notice.prUrl ? linkButton('el-menu:pr', '查看 PR', notice.prUrl, 1) : undefined,
      commandButton('el-menu:status', '查看状态', `/dispatch status ${statusTarget}`),
    ]
    const keyboard = inlineKeyboard([buttons])
    const mdLines = [
      `### 直建待办 · ${markdown(`${notice.project} · ${notice.agent}`)}`,
      `> ${markdown(`${hasRepeatedRun ? `任务 ${shortId} · 执行 ${notice.runId.slice(0, 8)}` : shortId} · ${noticeText[notice.outcome]}`)}`,
    ]
    return {
      text,
      urlFreeText,
      card: {
        markdown: mdLines.join('\n\n'),
        ...(keyboard ? { keyboard } : {}),
      },
    }
  }

  private normalizeReceipt(receipt: DispatchReceipt): DispatchReceipt {
    return receipt.stage === 'creating' && this.now() - receipt.createdAt > DISPATCH_WINDOW
      ? { ...receipt, stage: 'unconfirmed' }
      : receipt
  }

  private receiveNotice(notice: DispatchNotice) {
    this.notices.delete(notice.runId)
    this.notices.set(notice.runId, notice)
    while (this.notices.size > DISPATCH_HISTORY)
      this.notices.delete(this.notices.keys().next().value!)
    void this.notifier?.notifyNotice(notice, this.buildNoticeNotification(notice))
  }

  private receive(receipt: DispatchReceipt) {
    const { id, stage } = receipt
    const previous = this.receipts.get(id)
    if (previous && (previous.project !== receipt.project || previous.action !== receipt.action
      || previous.agent !== receipt.agent || previous.modelProfile !== receipt.modelProfile)) {
      return
    }
    if (CONFIRMED_STAGES.has(stage))
      this.confirmedIds.add(id)
    if (previous && isTerminalStage(previous.stage)) {
      if (!isTerminalStage(stage))
        return
      const previousTime = previous.finishedAt ?? previous.createdAt
      const nextTime = receipt.finishedAt ?? receipt.createdAt
      const shouldReplace = (receipt.runId && receipt.runId !== previous.runId && nextTime >= previousTime)
        || nextTime > previousTime
      if (shouldReplace) {
        this.receipts.delete(id)
        this.receipts.set(id, receipt)
      }
    }
    else {
      this.receipts.delete(id)
      this.receipts.set(id, receipt)
    }
    while (this.receipts.size > DISPATCH_HISTORY) {
      const dropped = this.receipts.keys().next().value!
      this.receipts.delete(dropped)
      this.confirmedIds.delete(dropped)
    }
    if (stage !== 'creating')
      this.pendingSends.delete(id)
    if (stage === 'creating' || stage === 'running' || stage === 'claim_failed')
      return
    const notification = this.buildReceiptNotification(receipt)
    if (stage === 'queued') {
      const anchor = this.replies.get(id)
      if (!anchor || anchor.queued || anchor.until <= this.now() || (this.notifier && !this.notifier.canSendPassive()))
        return
      anchor.queued = true
      try {
        void Promise.resolve(anchor.reply(notification.urlFreeText)).catch(() => {})
      }
      catch {}
      return
    }
    if (stage === 'unconfirmed') {
      const anchor = this.replies.get(id)
      if (!anchor || anchor.unconfirmed || anchor.until <= this.now() || (this.notifier && !this.notifier.canSendPassive()))
        return
      anchor.unconfirmed = true
      try {
        void Promise.resolve(anchor.reply(notification.urlFreeText)).catch(() => {})
      }
      catch {}
      return
    }
    const anchor = this.replies.get(id)
    this.replies.delete(id)
    if (this.notifier) {
      void this.notifier.notifyReceipt(
        receipt,
        notification,
        anchor ? { reply: anchor.reply, ...(anchor.replyCard ? { replyCard: anchor.replyCard } : {}), until: anchor.until } : undefined,
      )
      return
    }
    if (anchor && anchor.until > this.now()) {
      try {
        void Promise.resolve(anchor.reply(notification.text)).catch(() => {})
      }
      catch {}
    }
  }

  ownerPrompt(): string {
    const aliasMap = resolveProjectAliases(this.link.projects, this.link.projectAliases)
    const grouped = new Map<string, string[]>()
    for (const [alias, target] of aliasMap) {
      const list = grouped.get(target) ?? []
      list.push(alias)
      grouped.set(target, list)
    }
    const projectSummary = this.link.projects
      .map((key) => {
        const names = grouped.get(key)
        return names?.length ? `${key} (aliases: ${names.join(', ')})` : key
      })
      .join(', ')
    const runner = this.link.hello ? `connected (list: ${this.link.hello.list})` : 'offline'
    return [
      'Local Runner dispatch is configured for this authenticated owner private chat.',
      `Paired projects: ${projectSummary}. Runner status: ${runner}.`,
      'Source code for paired projects lives on the owner\'s local Mac Runner, NOT in this cloud sandbox. Do not search this sandbox or ask the owner for repository URLs, local paths or archives for paired projects.',
      'When the owner asks to implement, fix, advance or analyze a requirement for a paired project (including screenshots or earlier discussion in this chat), synthesize the concrete requirement and call `qq_dispatch_draft` to send an owner confirmation card.',
      'Never claim a task has been dispatched, queued or started before the owner confirms the card. Only set `agent` when the owner explicitly asks for Codex (ChatGPT/Astra) or agy (Antigravity/Neon); otherwise omit `agent` so the Runner recommends automatically.',
      'After `qq_dispatch_draft` succeeds, reply concisely in 1 sentence reminding the owner to tap confirm.',
    ].join('\n')
  }

  draftFromTool(
    input: {
      project: string
      action: DispatchAction
      title: string
      summary: string
      agent?: DispatchAgent
      complex?: boolean
      taskType?: DispatchTaskType
      ownerText?: string
    },
    reply: Reply,
    replyUntil: number,
    replyCard?: PassiveCardReply,
  ): { ok: false, reason: string, message: string } | {
    ok: true
    code: string
    project: string
    action: DispatchAction
    agent: DispatchAgent
    recommended: DispatchAgent
    list: string
    card: QQCommandMarkdownReply
  } {
    if (this.busy)
      return { ok: false, reason: 'busy', message: '上一条任务仍在建单，请稍后再试。' }
    const summary = clean(input.summary)
    if (!summary || summary.length > PART)
      return { ok: false, reason: 'invalid_summary', message: `需求摘要需为 1-${PART} 个字符。` }
    if (!hasGoal({ owner: [summary] }, this.link.projects, this.link.projectAliases))
      return { ok: false, reason: 'missing_goal', message: '需求摘要缺少具体改动内容，请结合截图或对话补充明确目标后再起草确认卡。' }
    const ownerText = input.ownerText ? clean(input.ownerText) : ''
    const ownerProjects = ownerText ? namedProjects(stripCaptureWording(ownerText), this.link.projects, this.link.projectAliases) : []
    const hasUnknownOwnerProject = ownerText ? unknownProject(ownerText, this.link.projects, this.link.projectAliases) : false
    const ownerAgent = ownerText ? explicitAgent(ownerText, undefined, this.link.projects, this.link.projectAliases) : undefined
    const ownerAuto = ownerText ? isAutoAgent(ownerText) : false
    if (hasUnknownOwnerProject || ownerProjects.length > 1) {
      if (this.link.hello) {
        this.setContext({
          owner: [summary],
          waiting: 'project',
          ...(ownerAgent && ownerAgent !== 'ambiguous' ? { agent: ownerAgent } : {}),
        })
      }
      return { ok: false, reason: 'ambiguous_project', message: `主人消息中指定了未知或多个项目，请先向主人确认目标项目（可选：${this.link.projects.join('、')}）。` }
    }
    const requestedProject = projectName(input.project, this.link.projects, this.link.projectAliases)
    const project = ownerProjects[0] ?? requestedProject
    if (!this.link.projects.includes(project))
      return { ok: false, reason: 'unknown_project', message: `未匹配到已配对项目。可选：${this.link.projects.join('、')}。` }
    const hello = this.link.hello
    if (!hello) {
      if (this.link.inbox) {
        this.setContext({ owner: [summary], project })
        return { ok: false, reason: 'runner_offline', message: '本机 Runner 未连接，暂时无法起草确认卡。已暂存这份需求，主人回复「记一下待办」即可先保存到云待办，或等本机恢复连接后重试。' }
      }
      return { ok: false, reason: 'runner_offline', message: '本机 Runner 未连接，暂时无法起草确认卡。请等本机恢复连接后重试。' }
    }
    const title = sanitizeTitle(input.title)
    const scope = analyzeDraftScope(summary, this.link.projects, this.link.projectAliases, input.complex, input.taskType, ownerText)
    if (ownerAgent === 'ambiguous') {
      this.setContext({ owner: [summary], project, waiting: 'agent', complex: scope.complex, taskType: scope.taskType })
      return { ok: false, reason: 'ambiguous_agent', message: '主人指定了冲突或不支持的执行器，请先向主人确认使用 Codex（ChatGPT）还是 agy（Antigravity）。' }
    }
    const resolvedAgent = ownerAuto ? undefined : (ownerAgent ?? input.agent)
    if (scope.ambiguousAction) {
      this.setContext({ owner: [summary], project, waiting: 'action', complex: scope.complex, taskType: scope.taskType, ...(resolvedAgent ? { agent: resolvedAgent } : {}) })
      return { ok: false, reason: 'ambiguous_action', message: '主人同时提到了分析和实现选项，请先向主人确认是先只分析（ai-plan）还是直接实现（ai-fix）。' }
    }
    const effectiveAction: DispatchAction = scope.complex || scope.forcePlan ? 'ai-plan' : input.action
    if (effectiveAction === 'ai-fix' && scope.missingPlatform) {
      this.setContext({
        owner: [summary],
        project,
        action: effectiveAction,
        waiting: 'platform',
        complex: scope.complex,
        taskType: scope.taskType,
        ...(resolvedAgent ? { agent: resolvedAgent } : {}),
      })
      return { ok: false, reason: 'missing_platform', message: '请先向主人确认要修改哪个平台的小组件（如 iOS、Android 或多端），或改用 ai-plan 先做只读分析。' }
    }
    const context: DispatchContext = {
      owner: [summary],
      project,
      action: effectiveAction,
      complex: scope.complex,
      taskType: scope.taskType,
      ...(resolvedAgent ? { agent: resolvedAgent } : {}),
    }
    this.setContext(context)
    const route = draftRoute(context, project, effectiveAction, hello.agent)
    const card = this.preview(context, route, reply, '对话总结起草', title, replyUntil, replyCard)
    if (typeof card === 'string')
      return { ok: false, reason: 'preview_failed', message: card }
    return {
      ok: true,
      code: this.activeDraftCode!,
      project,
      action: effectiveAction,
      agent: route.agent,
      recommended: route.recommended,
      list: hello.list,
      card,
    }
  }

  private status(code?: string): QQCommandReply {
    this.pruneDrafts()
    this.pruneForwards()
    const normalizedCode = code?.toLowerCase()
    const compactPrefix = this.link.hello
      ? `本机在线 · ${this.link.hello.list}`
      : '本机离线，以下为最近记录'
    const prefix = this.link.hello
      ? `${compactPrefix} · ${this.link.projects.join('、')}`
      : compactPrefix
    const hasCurrent = Boolean(this.current())
    const hasPending = hasCurrent || this.drafts.size > 0 || this.stagedForwards.size > 0
    const primary = this.link.projects[0]
    const primaryLabel = primary ? projectDisplayLabel(primary, this.link.projectAliases) : undefined
    interface StatusEntry {
      readonly text: string
      readonly urlFreeText?: string
      readonly match?: boolean
      readonly link?: {
        readonly time: number
        readonly shortId: string
        readonly todoUrl?: string
        readonly prUrl?: string
      }
    }
    const buildStatusCard = (
      head: string,
      entries: StatusEntry[],
      options: { exact?: boolean, unambiguous?: boolean, showFallbackActions?: boolean } = {},
    ): QQCommandReply => {
      const limit = 1600
      const omitFooter = '其余记录请用 /dispatch status <短码> 查看'
      const budget = (header: string, mode: 'markdown' | 'text' | 'urlFree') => {
        const isMd = mode === 'markdown'
        const format = (value: string) => isMd ? markdown(value) : value
        const safeHeader = mode === 'urlFree' ? stripUrls(header) : header
        const parts: string[] = [isMd ? `**${markdown(safeHeader)}**` : safeHeader]
        const retained: number[] = []
        let omitted = false
        for (let i = 0; i < entries.length; i++) {
          const entryText = mode === 'urlFree'
            ? stripUrls(entries[i].urlFreeText ?? entries[i].text)
            : entries[i].text
          const formatted = format(entryText)
          const reserveFooter = i < entries.length - 1 ? omitFooter.length + 4 : 0
          const candidate = [...parts, formatted].join('\n\n')
          if (candidate.length > limit - reserveFooter) {
            omitted = true
            break
          }
          parts.push(formatted)
          retained.push(i)
        }
        if (omitted) {
          const footer = format(omitFooter)
          if ([...parts, footer].join('\n\n').length <= limit)
            parts.push(footer)
        }
        return { content: parts.join('\n\n'), retained }
      }
      const hasMatches = entries.some(entry => entry.match)
      const satisfied = (result: { retained: number[] }) => hasMatches
        ? result.retained.some(idx => entries[idx].match)
        : result.retained.length > 0
      const pickHead = (mode: 'markdown' | 'text' | 'urlFree') => {
        if (!options.exact || !entries.length)
          return head
        for (const candidateHead of [head, compactPrefix, '状态']) {
          if (satisfied(budget(candidateHead, mode)))
            return candidateHead
        }
        return compactPrefix
      }
      const mdResult = budget(pickHead('markdown'), 'markdown')
      const textResult = budget(pickHead('text'), 'text')
      const urlFreeResult = budget(pickHead('urlFree'), 'urlFree')
      const card = satisfied(mdResult) && mdResult.content.length <= limit ? mdResult.content : ''
      const visibleIndices = card ? mdResult.retained : textResult.retained
      const text = textResult.content.length <= limit ? textResult.content : textResult.content.slice(0, limit)
      const urlFreeText = urlFreeResult.content.length <= limit ? urlFreeResult.content : stripUrls(urlFreeResult.content).slice(0, limit)
      const linkTarget = visibleIndices
        .map(idx => entries[idx].link)
        .filter((item): item is NonNullable<StatusEntry['link']> => Boolean(item && (item.todoUrl || item.prUrl)))
        .sort((a, b) => b.time - a.time)[0]
      const row1 = [
        commandButton('el-menu:status-refresh', '刷新状态', `/dispatch status${code ? ` ${code}` : ''}`, { style: 1 }),
        this.link.inbox ? commandButton('el-menu:inbox', '查看收件箱', '/dispatch inbox') : undefined,
        !code && hasPending
          ? commandButton('el-menu:clear', '清空草稿', '/dispatch clear', { modal: '清空当前暂存和草稿？已确认的任务不受影响。' })
          : commandButton('el-menu:home', '打开菜单', '/help'),
      ]
      let row2: (ReturnType<typeof linkButton> | ReturnType<typeof commandButton> | undefined)[] = []
      if (linkTarget) {
        const suffix = !options.unambiguous ? ` ${linkTarget.shortId.slice(0, 6)}` : ''
        row2 = [
          linkTarget.todoUrl ? linkButton('el-menu:todo', suffix ? `待办${suffix}` : '查看待办', linkTarget.todoUrl, 1) : undefined,
          linkTarget.prUrl ? linkButton('el-menu:pr', suffix ? `PR${suffix}` : '查看 PR', linkTarget.prUrl, 1) : undefined,
        ]
      }
      else if (options.showFallbackActions && !code && !hasCurrent && primary && primaryLabel) {
        row2 = [
          commandButton('el-menu:fix', `实现${primaryLabel}`, `/fix ${primary} `, { enter: false }),
          commandButton('el-menu:plan', `分析${primaryLabel}`, `/plan ${primary} `, { enter: false }),
        ]
      }
      const keyboard = inlineKeyboard([row1, row2])
      return {
        markdown: card,
        text,
        urlFreeText,
        ...(keyboard ? { keyboard } : {}),
      }
    }

    if (normalizedCode) {
      const matchedReceipts = [...this.receipts.values()]
        .map(record => this.normalizeReceipt(record))
        .filter(record => record.id.toLowerCase().startsWith(normalizedCode))
        .sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt))
        .slice(0, 3)
      const matchedNotices = [...this.notices.values()]
        .filter(item => item.taskId.toLowerCase().startsWith(normalizedCode) || item.runId.toLowerCase().startsWith(normalizedCode))
        .sort((a, b) => b.finishedAt - a.finishedAt)
        .slice(0, 3)
      const matchedInbox = /^[\da-f]{4,32}$/iu.test(normalizedCode)
        ? (this.link.inbox?.recent().filter(item => item.id.toLowerCase().replaceAll('-', '').startsWith(normalizedCode)) ?? []).slice(0, 3)
        : []
      const totalMatches = matchedReceipts.length + matchedNotices.length + matchedInbox.length
      if (!totalMatches)
        return buildStatusCard(prefix, [{ text: '暂无匹配的派单记录。' }], { exact: true })
      if (totalMatches > 1) {
        const collisionPrefix = (id: string) => id.slice(0, Math.min(id.length, Math.max(12, normalizedCode.length + 4)))
        const entries: StatusEntry[] = [
          { text: '匹配到多条记录，请使用更长短码或执行短码区分。' },
          ...matchedReceipts.map((record) => {
            const links = this.receiptLinks(record)
            return {
              match: true,
              text: `${describe(record, { includePrUrl: Boolean(links.prUrl) })}\n短码：${collisionPrefix(record.id)}`,
              urlFreeText: `${describe(record, { includePrUrl: false })}\n短码：${collisionPrefix(record.id)}`,
            }
          }),
          ...matchedNotices.map(item => ({
            match: true,
            text: `${describeNotice(item, { includePrUrl: true, showRunId: true })}\n执行短码：${collisionPrefix(item.runId)}`,
            urlFreeText: `${describeNotice(item, { includePrUrl: false, showRunId: true })}\n执行短码：${collisionPrefix(item.runId)}`,
          })),
          ...matchedInbox.map((item) => {
            const short = collisionPrefix(item.id.replaceAll('-', ''))
            return {
              match: true,
              text: `收件记录 · ${short} · ${inboxState[item.state]}。查看 /dispatch inbox ${item.id.slice(0, 8)}`,
            }
          }),
        ]
        return buildStatusCard(prefix, entries, { exact: true })
      }
      if (matchedReceipts.length === 1) {
        const record = matchedReceipts[0]
        const { todoUrl, prUrl } = this.receiptLinks(record)
        return buildStatusCard(prefix, [{
          text: describe(record, { todoUrl, includePrUrl: Boolean(prUrl) }),
          urlFreeText: describe(record, { includePrUrl: false }),
          link: {
            time: record.finishedAt ?? record.createdAt,
            shortId: record.id.slice(0, 8),
            todoUrl,
            prUrl,
          },
        }], { exact: true, unambiguous: true })
      }
      if (matchedNotices.length === 1) {
        const notice = matchedNotices[0]
        const todoUrl = this.todoUrlForNotice(notice)
        const hasRepeatedRun = [...this.notices.values()].filter(item => item.taskId === notice.taskId).length > 1
        return buildStatusCard(prefix, [{
          text: describeNotice(notice, { todoUrl, includePrUrl: true, showRunId: hasRepeatedRun }),
          urlFreeText: describeNotice(notice, { includePrUrl: false, showRunId: hasRepeatedRun }),
          link: {
            time: notice.finishedAt,
            shortId: notice.taskId.slice(0, 8),
            todoUrl,
            prUrl: notice.prUrl,
          },
        }], { exact: true, unambiguous: true })
      }
      const inboxItem = matchedInbox[0]
      const todoUrl = inboxItem.state === 'saved' ? buildPersonalTodoUrl(this.link.todoWebOrigin, inboxItem.id) : undefined
      const plainInbox = `收件记录 · ${inboxState[inboxItem.state]}。查看 /dispatch inbox ${inboxItem.id.slice(0, 8)}`
      return buildStatusCard(
        prefix,
        [{
          text: [plainInbox, ...(todoUrl ? [`云待办：${todoUrl}`] : [])].join('\n'),
          urlFreeText: plainInbox,
          link: { time: this.now(), shortId: inboxItem.id.slice(0, 8), todoUrl },
        }],
        { exact: true, unambiguous: true },
      )
    }

    const headerLines: StatusEntry[] = []
    const notifySummary = this.notifier?.statusSummary()
    if (notifySummary)
      headerLines.push({ text: notifySummary })
    const context = this.current()
    const inbox = this.link.inbox
    if (this.capturing) {
      headerLines.push({ text: '正在保存收件，请勿重复提交。' })
    }
    else if (context) {
      const stage = this.activeDraftCode && this.drafts.has(this.activeDraftCode) ? '草稿待私聊确认' : context.waiting ? `待补充${waitingFor[context.waiting]}` : '需求已暂存'
      const seconds = Math.max(0, Math.ceil((this.until - this.now()) / 1000))
      const save = inbox ? '可回复「记一下待办」先保存。' : ''
      headerLines.push({ text: `${stage}，尚未派单。暂存剩余 ${seconds} 秒。${save}` })
    }
    if (this.drafts.size > 1 || (!context && this.drafts.size === 1)) {
      headerLines.push({ text: `待确认派单草稿 ${this.drafts.size} 张，各卡独立有效，可分别确认或 /dispatch clear 全部清空。` })
    }
    const otherStagedCount = this.stagedForwards.size - (this.activeContextForwardId && !this.activeDraftCode && this.stagedForwards.has(this.activeContextForwardId) ? 1 : 0)
    if (this.stagedForwards.size > 1 || (!context && this.stagedForwards.size > 0)) {
      headerLines.push({ text: `已暂存转发 ${this.stagedForwards.size} 条，可分别点对应转发卡片按钮处理。` })
    }
    else if (otherStagedCount > 0 && context) {
      headerLines.push({ text: `另有 ${otherStagedCount} 条暂存转发待处理。` })
    }
    if (inbox) {
      const items = inbox.recent()
      const pending = items.filter(item => item.state !== 'saved').length
      headerLines.push({ text: `小云收件记录 ${items.length} 条，${pending} 条待同步。查看 /dispatch inbox` })
    }
    const recentReceipts = [...this.receipts.values()]
      .map(record => this.normalizeReceipt(record))
      .sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt))
      .slice(0, 3)
    const recentNotices = [...this.notices.values()]
      .sort((a, b) => b.finishedAt - a.finishedAt)
      .slice(0, 3)
    const noticeCounts = new Map<string, number>()
    for (const item of this.notices.values())
      noticeCounts.set(item.taskId, (noticeCounts.get(item.taskId) ?? 0) + 1)
    const mergedRecords: { time: number, entry: StatusEntry }[] = [
      ...recentReceipts.map((record) => {
        const { todoUrl, prUrl } = this.receiptLinks(record)
        const time = record.finishedAt ?? record.createdAt
        return {
          time,
          entry: {
            text: describe(record, { includePrUrl: Boolean(prUrl) }),
            urlFreeText: describe(record, { includePrUrl: false }),
            link: { time, shortId: record.id.slice(0, 8), todoUrl, prUrl },
          },
        }
      }),
      ...recentNotices.map((notice) => {
        const showRunId = (noticeCounts.get(notice.taskId) ?? 0) > 1
        const todoUrl = this.todoUrlForNotice(notice)
        return {
          time: notice.finishedAt,
          entry: {
            text: describeNotice(notice, { includePrUrl: true, showRunId }),
            urlFreeText: describeNotice(notice, { includePrUrl: false, showRunId }),
            link: { time: notice.finishedAt, shortId: notice.taskId.slice(0, 8), todoUrl, prUrl: notice.prUrl },
          },
        }
      }),
    ].sort((a, b) => b.time - a.time)
    const overviewEntries = mergedRecords.map(item => item.entry)
    return buildStatusCard(
      prefix,
      [...headerLines, ...(overviewEntries.length ? overviewEntries : [{ text: '暂无匹配的派单记录。' }])],
      { unambiguous: mergedRecords.length === 1, showFallbackActions: true },
    )
  }
}
