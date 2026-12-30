import type { QQCommandMarkdownReply, QQCommandReply } from '../qq-commands/registry'
import type { Inbound, Interaction, QQInlineKeyboard } from './contracts'
import type { Feedback } from './dispatch-inbox'
import type { QuotedTextRecord } from './transcript'
import { createHash, randomBytes } from 'node:crypto'
import { MAX_DISPATCH_TEXT } from '@el-bot/commands'
import { parseQQCommand } from '../qq-commands/router'
import { description } from './dispatch-inbox'
import { isQuote } from './group-images'

export const GROUP_HANDOFF_TTL_MS = 30 * 60_000
export const GROUP_HANDOFF_TTL_MINUTES = 30
const QUOTE_WINDOW_MS = 24 * 60 * 60_000
const PART_LIMIT = 600
const BUTTON_PREFIX = 'el-handoff:'
const GROUP_ID_RE = /^[\w-]{1,128}$/u
const HANDOFF_TRIGGER_RE = /^(?:请|帮我|帮忙|麻烦)?先?(?:记(?:一下)?待办|记到云待办|转派单)(?:([ \t]*[:：]\s*|\s+)(\S[\s\S]*))?$/u
const MERGED_FORWARD_RE = /^\[(?:群聊的)?聊天记录\]\s*=== 消息 \d+ ===/u
const META_SPEECH_RE = /[「『“"《`]|如果|假如|比如|例如|他说|她说|我说/u
const NEGATION_RE = /^(?:别|不要|不用|不需要|无需|不)/u
const QUESTION_TAIL_RE = /^(?:怎么|如何|为什么|为啥|什么意思|啥意思|好不好|行不行|可以吗|能不能|有用吗|吗|呢)/u
const MARKDOWN_SPECIAL_RE = /[\x5C`*_{}[\]()~|!#]/gu

export interface GroupHandoffButton {
  subject: 'handoff'
  action: 'save' | 'cancel'
  code: string
}

export interface GroupHandoffCard {
  markdown: string
  text: string
  keyboard: QQInlineKeyboard
}

export interface GroupHandoffIntent {
  quoted: boolean
  note?: string
}

export interface GroupHandoffDecision {
  accepted: boolean
  text: string
  card?: QQCommandMarkdownReply
}

export type QuoteTextLookup = (
  peer: string,
  textQuoteKey: string,
  since: number,
  until: number,
) => Promise<QuotedTextRecord | undefined>

export interface GroupHandoffOptions {
  readonly appId: string
  readonly owner: string
  readonly enabled: () => boolean
  readonly lookupQuotedText: QuoteTextLookup
  readonly saveFeedback: (feedback: Feedback, source: 'group') => Promise<QQCommandReply>
  readonly resolveGroupName?: (groupOpenid: string) => string | undefined
  readonly lookupGroupName?: (groupOpenid: string) => Promise<string | undefined>
  readonly onWarn?: (message: string) => void
  readonly now?: () => number
}

interface PendingGroupHandoff {
  code: string
  generation: number
  groupOpenid: string
  groupName?: string
  forwarded?: string
  owner: string[]
  createdAt: number
  until: number
  state: 'pending' | 'processing'
}

export type GroupHandoffClaim
  = | { kind: 'claimed', pending: PendingGroupHandoff, claimToken: symbol }
    | { kind: 'cancelled', text: string }
    | { kind: 'rejected', text: string }

function hashQuoteKey(appId: string, groupOpenid: string, idx: string): string {
  return createHash('sha256').update(JSON.stringify([appId, groupOpenid, 'text-quote', idx])).digest('hex')
}

function validIndex(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !/\p{Cc}/u.test(value)
}

function isGroupEvent(msg: Inbound): boolean {
  return msg.kind === 'group' && ['GROUP_MESSAGE_CREATE', 'GROUP_AT_MESSAGE_CREATE'].includes(msg.rawEventType ?? '')
}

function sanitizeText(text: string): string {
  return text
    .replace(/<@[^>]*>|<qqbot-[^>]*>/giu, '')
    .replace(/\r\n?/gu, '\n')
    .replace(/[^\P{Cc}\n]|\p{Cf}/gu, ' ')
    .trim()
}

function safeDisplayName(value?: string): string | undefined {
  return value?.replace(/[\p{Cc}\p{Cf}<>]/gu, ' ').trim().slice(0, 64) || undefined
}

function escapeMarkdown(value: string): string {
  return value.replace(MARKDOWN_SPECIAL_RE, '\\$&').replace(/</gu, '＜').replace(/>/gu, '＞')
}

const MAX_TRANSCRIPT_TEXT = 4000

function isQuoteLike(msg: Inbound): boolean {
  if (isQuote(msg))
    return true
  const raw = msg.raw && typeof msg.raw === 'object' ? msg.raw as Record<string, unknown> : undefined
  return Boolean(raw && (raw.message_reference || raw.ref_msg_idx))
}

function hasNonTextPayload(msg: Inbound): boolean {
  if (msg.msgType !== undefined && msg.msgType !== 0)
    return true
  if (Array.isArray(msg.attachments) && msg.attachments.length > 0)
    return true
  if (Array.isArray(msg.msgElements) && msg.msgElements.length > 0)
    return true
  const raw = msg.raw && typeof msg.raw === 'object' ? msg.raw as Record<string, unknown> : undefined
  if (!raw)
    return false
  return (raw.message_type !== undefined && raw.message_type !== 0)
    || (Array.isArray(raw.attachments) && raw.attachments.length > 0)
    || (Array.isArray(raw.msg_elements) && raw.msg_elements.length > 0)
    || Boolean(raw.ark || raw.embed || raw.markdown)
}

/** Build a group-scoped lookup key for a quote reference index. */
export function textQuoteKey(appId: string, groupOpenid: string, idx: unknown): string | undefined {
  if (!GROUP_ID_RE.test(groupOpenid) || !validIndex(idx))
    return undefined
  return hashQuoteKey(appId, groupOpenid, idx)
}

/** Compute a text-quote lookup key only for eligible incoming original group text messages. */
export function eligibleTextQuoteKey(appId: string, msg: Inbound): string | undefined {
  if (!isGroupEvent(msg) || !msg.groupOpenid || !GROUP_ID_RE.test(msg.groupOpenid) || !msg.senderId || msg.senderIsBot)
    return undefined
  if (isQuoteLike(msg) || hasNonTextPayload(msg) || parseQQCommand(msg.content))
    return undefined
  const rawContent = typeof msg.content === 'string' ? msg.content : ''
  if (!rawContent || rawContent.length > MAX_TRANSCRIPT_TEXT)
    return undefined
  const sanitized = sanitizeText(rawContent)
  if (!sanitized || MERGED_FORWARD_RE.test(sanitized))
    return undefined
  const idx = validIndex(msg.msgIdx) ? msg.msgIdx : msg.messageId
  return textQuoteKey(appId, msg.groupOpenid, idx)
}

/** Parse owner inline button clicks for group feedback handoff confirmations. */
export function groupHandoffButton(event: Interaction): GroupHandoffButton | 'invalid' | undefined {
  const { button_id: id, button_data: data } = event.data?.resolved ?? {}
  if (![id, data].some(value => typeof value === 'string' && value.startsWith(BUTTON_PREFIX)))
    return undefined
  const match = typeof data === 'string' ? /^el-handoff:(save|cancel):([a-f0-9]{16})$/u.exec(data) : null
  if (!match || id !== BUTTON_PREFIX + match[1])
    return 'invalid'
  return {
    subject: 'handoff',
    action: match[1] as 'save' | 'cancel',
    code: match[2]!,
  }
}

/**
 * Isolated single-slot state machine for owner-only QQ group feedback handoff.
 * Never writes to the inbox or dispatches from a group message; requires explicit C2C confirmation.
 */
export class QQGroupHandoff {
  private readonly now: () => number
  private pending?: PendingGroupHandoff
  private activeClaimToken?: symbol
  private generation = 0
  private staging = false

  constructor(private readonly options: GroupHandoffOptions) {
    this.now = options.now ?? Date.now
  }

  get busy(): boolean {
    return this.staging || this.pending?.state === 'processing'
  }

  clear(): void {
    this.generation++
    if (this.pending?.state !== 'processing') {
      this.pending = undefined
      this.activeClaimToken = undefined
    }
  }

  quoteKeyForInbound(msg: Inbound): string | undefined {
    if (!this.options.enabled())
      return undefined
    return eligibleTextQuoteKey(this.options.appId, msg)
  }

  /** Detect explicit anchored handoff intent strictly for the authenticated owner. */
  groupIntent(msg: Inbound): GroupHandoffIntent | undefined {
    if (!this.options.enabled() || !isGroupEvent(msg) || msg.senderIsBot || msg.senderId !== this.options.owner)
      return undefined
    const cleaned = String(msg.content ?? '').replace(/<@[^>]+>/gu, '').trim()
    if (!cleaned || cleaned.startsWith('/') || META_SPEECH_RE.test(cleaned) || NEGATION_RE.test(cleaned))
      return undefined
    const match = HANDOFF_TRIGGER_RE.exec(cleaned)
    if (!match)
      return undefined
    const separator = match[1] ?? ''
    const note = match[2]?.trim()
    if (note && !/[:：]/u.test(separator) && QUESTION_TAIL_RE.test(note))
      return undefined
    return {
      quoted: isQuoteLike(msg),
      ...(note ? { note } : {}),
    }
  }

  private expireIfStale(): void {
    if (this.pending && this.pending.state === 'pending' && this.pending.until <= this.now())
      this.pending = undefined
  }

  private async buildCard(pending: PendingGroupHandoff): Promise<GroupHandoffCard> {
    if (!pending.groupName) {
      pending.groupName = safeDisplayName(
        this.options.resolveGroupName?.(pending.groupOpenid)
        ?? await this.options.lookupGroupName?.(pending.groupOpenid).catch(() => undefined),
      )
    }
    const remainMinutes = Math.max(1, Math.ceil((pending.until - this.now()) / 60_000))
    const tail = pending.groupOpenid.slice(-6)
    const sourceLabel = pending.groupName ? `${pending.groupName} · …${tail}` : `群 …${tail}`
    const sections: string[] = []
    if (pending.forwarded)
      sections.push(`引用原文：\n${pending.forwarded}`)
    if (pending.owner.length > 0)
      sections.push(`主人补充：\n${pending.owner.join('\n')}`)
    const plainBody = sections.join('\n\n')
    const header = `待确认的群聊反馈（剩余 ${remainMinutes} 分钟）\n来源：${sourceLabel}`
    const footer = `\n\n保存后可继续在收件卡中起草分析或实现。\n/dispatch gh-save ${pending.code}\n/dispatch gh-cancel ${pending.code}`
    const text = `${header}\n\n${plainBody}${footer}`
    const safeText = text.length <= 1600
      ? text
      : `${header}\n\n${plainBody.slice(0, Math.max(0, 1600 - header.length - footer.length - 3))}…${footer}`

    const mdLines = [
      '**待确认的群聊反馈**',
      `> 来源：${escapeMarkdown(sourceLabel)}`,
      ...(pending.forwarded ? [`**引用原文**\n${escapeMarkdown(pending.forwarded)}`] : []),
      ...(pending.owner.length > 0 ? [`**主人补充**\n${escapeMarkdown(pending.owner.join('\n'))}`] : []),
      `> 剩余有效期：${remainMinutes} 分钟 · 保存后可继续起草分析或实现。`,
    ]
    const md = mdLines.join('\n\n')
    const button = (action: 'save' | 'cancel', label: string, style: 0 | 1) => ({
      id: `${BUTTON_PREFIX}${action}`,
      render_data: { label, visited_label: '已提交', style },
      action: { type: 1 as const, permission: { type: 2 as const }, data: `${BUTTON_PREFIX}${action}:${pending.code}` },
    })
    return {
      markdown: md.length <= 1600 ? md : '',
      text: safeText,
      keyboard: {
        content: {
          rows: [{
            buttons: [
              button('save', '存收件箱', 1),
              button('cancel', '取消', 0),
            ],
          }],
        },
      },
    }
  }

  /** Validate and stage an owner group handoff request, optionally pushing a C2C confirmation card. */
  async stage(
    msg: Inbound,
    intent: GroupHandoffIntent,
    refMsgIdx: string | undefined,
    options: {
      notify?: (card: GroupHandoffCard) => Promise<unknown>
      isStillActive?: () => boolean
    } = {},
  ): Promise<string | undefined> {
    if (!this.options.enabled() || msg.senderIsBot || msg.senderId !== this.options.owner || !msg.groupOpenid || !GROUP_ID_RE.test(msg.groupOpenid))
      return undefined
    this.expireIfStale()
    if (this.staging || this.pending)
      return '已有待确认的群聊反馈，请主人私聊发送 /dispatch pending 处理。'

    const groupOpenid = msg.groupOpenid
    const startGeneration = this.generation
    this.staging = true
    try {
      let forwarded: string | undefined
      if (intent.quoted) {
        const quoteKey = textQuoteKey(this.options.appId, groupOpenid, refMsgIdx)
        if (!quoteKey)
          return '未获取到被引用消息，请重新引用纯文本消息，或发送「记待办：具体内容」。'
        const now = this.now()
        const parsedTs = Date.parse(msg.timestamp ?? '')
        const triggerAt = Number.isFinite(parsedTs) ? Math.min(now, parsedTs) : now
        const since = Math.max(0, triggerAt - QUOTE_WINDOW_MS)
        const quoted = await this.options.lookupQuotedText(groupOpenid, quoteKey, since, triggerAt)
        if (this.generation !== startGeneration || (options.isStillActive && !options.isStillActive()))
          return undefined
        if (!quoted)
          return '未找到可引用的纯文本反馈（仅支持最近 24 小时内收到的群文本消息），请改用「记待办：具体内容」。'
        const cleaned = sanitizeText(quoted.text)
        if (!cleaned)
          return '被引用的消息不含可用文字，请改用「记待办：具体内容」。'
        if (cleaned.length > PART_LIMIT)
          return `被引用的反馈超过 ${PART_LIMIT} 字，未截断暂存。请精简后发送「记待办：摘要」。`
        forwarded = cleaned
      }

      const ownerNote = intent.note ? sanitizeText(intent.note) : undefined
      if (!intent.quoted && !ownerNote)
        return '请引用反馈原文，或发送「记待办：具体内容」。'
      if (ownerNote && ownerNote.length > PART_LIMIT)
        return `补充说明超过 ${PART_LIMIT} 字，未截断暂存。请精简后重试。`

      const owner = ownerNote ? [ownerNote] : []
      if (description({ forwarded, owner }).length > MAX_DISPATCH_TEXT)
        return '反馈与补充合计过长，未截断暂存。请精简后重试。'

      this.expireIfStale()
      if (this.generation !== startGeneration || (options.isStillActive && !options.isStillActive()))
        return undefined
      if (this.pending)
        return '已有待确认的群聊反馈，请主人私聊发送 /dispatch pending 处理。'

      const now = this.now()
      const groupName = safeDisplayName(this.options.resolveGroupName?.(groupOpenid))
      const pending: PendingGroupHandoff = {
        code: randomBytes(8).toString('hex'),
        generation: startGeneration,
        groupOpenid,
        ...(groupName ? { groupName } : {}),
        ...(forwarded ? { forwarded } : {}),
        owner,
        createdAt: now,
        until: now + GROUP_HANDOFF_TTL_MS,
        state: 'pending',
      }
      this.pending = pending

      if (options.notify) {
        try {
          const card = await this.buildCard(pending)
          if (this.generation !== startGeneration || this.pending !== pending || (options.isStillActive && !options.isStillActive()))
            return undefined
          if (!card.markdown)
            return '已暂存反馈，请主人私聊发送 /dispatch pending 查看。'
          await options.notify(card)
          return '已暂存反馈，请在私聊确认。'
        }
        catch (error) {
          const bizCode = (error as { bizCode?: unknown } | null)?.bizCode
          const detail = Number.isSafeInteger(bizCode) ? ` (code ${bizCode})` : ''
          this.options.onWarn?.(`QQ group handoff: proactive owner card was not delivered${detail}`)
        }
      }
      return '已暂存反馈，请主人私聊发送 /dispatch pending 查看。'
    }
    finally {
      this.staging = false
    }
  }

  /** Reopen the active handoff card in owner private chat without extending its TTL. */
  async pendingReply(): Promise<QQCommandReply> {
    this.expireIfStale()
    const pending = this.pending
    if (!pending)
      return '当前没有待确认的群聊反馈。'
    if (pending.state === 'processing')
      return '当前群聊反馈正在保存中，请稍候。'
    const gen = this.generation
    const card = await this.buildCard(pending)
    this.expireIfStale()
    if (this.generation !== gen || this.pending !== pending || pending.state !== 'pending')
      return '当前没有待确认的群聊反馈。'
    return card
  }

  /** Synchronously validate and reserve the pending handoff before any async inbox write. */
  claim(action: 'save' | 'cancel', code: string): GroupHandoffClaim {
    this.expireIfStale()
    const pending = this.pending
    if (!pending || pending.code !== code)
      return { kind: 'rejected', text: '这条群聊反馈确认卡无效、已过期或已处理。' }
    if (pending.state === 'processing')
      return { kind: 'rejected', text: '这条群聊反馈正在保存中，请勿重复点击。' }
    if (action === 'cancel') {
      this.pending = undefined
      this.activeClaimToken = undefined
      return { kind: 'cancelled', text: '已取消这条群聊反馈，未写入收件箱。' }
    }
    pending.state = 'processing'
    const claimToken = Symbol('handoff-claim')
    this.activeClaimToken = claimToken
    return { kind: 'claimed', pending, claimToken }
  }

  /** Finish a previously claimed save operation against the durable personal inbox (single-use claim token). */
  async finishSave(pending: PendingGroupHandoff, claimToken: symbol): Promise<GroupHandoffDecision> {
    if (this.pending !== pending || this.activeClaimToken !== claimToken || pending.state !== 'processing')
      return { accepted: false, text: '这条群聊反馈确认卡无效、已过期或已处理。' }
    // Consume the claim token synchronously so duplicate finishSave calls cannot write twice.
    this.activeClaimToken = undefined
    try {
      const reply = await this.options.saveFeedback({
        ...(pending.forwarded ? { forwarded: pending.forwarded } : {}),
        owner: [...pending.owner],
      }, 'group')
      if (this.pending === pending)
        this.pending = undefined
      if (typeof reply === 'string')
        return { accepted: true, text: reply }
      return {
        accepted: true,
        text: reply.text ?? '已记录到云待办个人收件箱。',
        ...(reply.markdown && reply.keyboard ? { card: reply } : {}),
      }
    }
    catch {
      if (this.pending === pending) {
        if (this.generation === pending.generation && pending.until > this.now())
          pending.state = 'pending'
        else
          this.pending = undefined
      }
      return {
        accepted: false,
        text: '小云收件箱写入失败或已满，请稍后通过 /dispatch pending 重试。',
      }
    }
  }

  /** Shared async consumer for text fallback commands (`/dispatch gh-save` / `gh-cancel`). */
  async consume(action: 'save' | 'cancel', code: string): Promise<GroupHandoffDecision> {
    const claimed = this.claim(action, code)
    if (claimed.kind === 'rejected')
      return { accepted: false, text: claimed.text }
    if (claimed.kind === 'cancelled')
      return { accepted: true, text: claimed.text }
    return this.finishSave(claimed.pending, claimed.claimToken)
  }
}
