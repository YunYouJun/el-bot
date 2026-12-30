import type { InboundContext, QQInlineKeyboard } from '../qq/contracts'
import type { QQCommandContext, QQCommandRegistry, QQCommandReply, RegisteredQQCommand } from './registry'
import { classifyQQTransportError, stripUrls } from '../qq/dispatch-notify'

export interface ParsedQQCommand {
  readonly name: string
  readonly args: string[]
  readonly raw: string
}

export interface QQCommandRouterOptions {
  /** Authenticated C2C owner. Commands never trust display names or message claims. */
  readonly owner: string
  /** Checked before execution and again before every reply so manual takeover always wins. */
  readonly isPaused?: () => boolean
  /** Checked before every passive reply so offline gateways never send stale responses. */
  readonly isOnline?: () => boolean
  readonly now?: () => number
  readonly onError?: (command: string, error: unknown) => void
  readonly maxReplyLength?: number
  readonly markdown?: boolean
  /** Owner-defined read-only shortcuts; registered and delegated commands always win. */
  readonly shortcut?: (name: string) => RegisteredQQCommand | undefined
  /** Optional interactive fallback for empty `/` or unknown commands. */
  readonly unknownReply?: (name?: string) => QQCommandReply | undefined
}

const MAX_REPLY = 1600
const PASSIVE_WINDOW_MS = 240_000
const URL_BLOCKED_NOTICE = '内容包含未加白链接，QQ 已拦截发送；请移除链接后重试。'

export function passiveDeadline(timestamp: string | undefined, now: () => number): number {
  const current = now()
  const parsed = timestamp ? Date.parse(timestamp) : Number.NaN
  return Number.isFinite(parsed) && parsed <= current ? parsed + PASSIVE_WINDOW_MS : current + PASSIVE_WINDOW_MS
}

export function parseQQCommand(content?: string): ParsedQQCommand | undefined {
  if (!content)
    return
  const cleaned = content.replace(/<@[^>]+>\s*/gu, '').trim()
  if (/^(?:帮助|菜单)[？?！!。]?$/u.test(cleaned))
    return { name: 'help', args: [], raw: '' }
  if (/^\/(?:[?？]|帮助|菜单)(?:\s|$)/u.test(cleaned)) {
    const body = cleaned.slice(1).trim()
    const [, ...args] = body.split(/\s+/u)
    return { name: 'help', args, raw: args.join(' ') }
  }
  if (!cleaned.startsWith('/'))
    return
  const body = cleaned.slice(1).trim()
  if (!body)
    return { name: '', args: [], raw: '' }
  const [name, ...args] = body.split(/\s+/u)
  return { name: name.toLowerCase(), args, raw: args.join(' ') }
}

function replyText(value: string, limit: number) {
  const text = value
    .replace(/<qqbot-[^>]*>/giu, '')
    .replace(/<@[^>]*>/gu, '')
    .replace(/[^\P{Cc}\t\n\r]/gu, '')
    .trim()
  return text.slice(0, limit)
}

/** Deterministic command boundary in front of the model and dsh-qqbot's slash registry. */
export class QQCommandRouter {
  private markdownAvailable = true

  private readonly now: () => number

  constructor(private readonly registry: QQCommandRegistry, private readonly options: QQCommandRouterOptions) {
    this.now = options.now ?? Date.now
  }

  private passiveAllowed(ctx: InboundContext): boolean {
    if (this.options.isPaused?.() || this.options.isOnline?.() === false)
      return false
    return passiveDeadline(ctx.message.timestamp, this.now) > this.now()
  }

  async handle(ctx: InboundContext): Promise<boolean> {
    const parsed = parseQQCommand(ctx.message.content)
    if (!parsed)
      return false
    if (ctx.message.kind !== 'c2c')
      return false

    const stop = (reason: string) => ctx.stop(`qq:command:${reason}`)
    if (this.options.isPaused?.()) {
      stop('paused')
      return true
    }

    const name = parsed.name.replace(/[^\w:-]/giu, '').slice(0, 32)
    if (!name) {
      const fallback = this.options.unknownReply?.()
      if (fallback)
        await this.sendReply(ctx, fallback)
      else
        await this.send(ctx, '发送 /help 查看可用指令。')
      stop('empty')
      return true
    }

    const delegated = this.registry.isCatalogName(name)
    const command = this.registry.resolve(name) ?? (!delegated && name === parsed.name ? this.options.shortcut?.(name) : undefined)
    if (!command) {
      if (delegated)
        return false
      const fallback = this.options.unknownReply?.(name)
      if (fallback)
        await this.sendReply(ctx, fallback)
      else
        await this.send(ctx, `未找到指令 /${name}。发送 /help 查看可用指令。`)
      stop('unknown')
      return true
    }

    const denied = this.deny(ctx, command)
    if (denied) {
      await this.send(ctx, denied)
      stop('denied')
      return true
    }

    const reply = async (text: string) => {
      await this.send(ctx, text)
    }
    const replyStrict = (text: string) => this.sendStrict(ctx, text)
    const replyCardStrict = this.options.markdown !== false && typeof ctx.bot.send === 'function'
      ? (card: { markdown: string, keyboard?: QQInlineKeyboard }) => this.sendCardStrict(ctx, card)
      : undefined
    const replyMarkdown = async (markdown: string, text?: string) => {
      await this.sendReply(ctx, { markdown, ...(text ? { text } : {}) })
    }
    const commandContext: QQCommandContext = {
      name: command.name,
      scope: 'c2c',
      senderId: ctx.message.senderId,
      messageId: ctx.message.messageId,
      target: ctx.replyTarget,
      message: ctx.message,
      args: parsed.args,
      raw: parsed.raw,
      reply,
      replyStrict,
      ...(replyCardStrict ? { replyCardStrict } : {}),
      replyMarkdown,
    }

    try {
      const result = await command.action(parsed.args, commandContext)
      for (const item of Array.isArray(result) ? result : result ? [result] : [])
        await this.sendReply(ctx, item)
    }
    catch (error) {
      this.options.onError?.(command.name, error)
      await this.send(ctx, '指令执行失败，请稍后重试。')
    }
    stop('matched')
    return true
  }

  private deny(ctx: InboundContext, command: RegisteredQQCommand) {
    if (ctx.message.senderId !== this.options.owner)
      return '该指令仅限主人私聊使用。'
    if (command.scope === 'group' && ctx.message.kind === 'c2c')
      return '该指令仅限群聊使用。'
    if (command.permission === 'group-admin')
      return '该指令仅限群管理员使用。'
  }

  async sendStrict(ctx: InboundContext, value: string): Promise<boolean> {
    if (!this.passiveAllowed(ctx))
      return false
    const text = replyText(value, this.options.maxReplyLength ?? MAX_REPLY)
    if (!text)
      return false
    await ctx.bot.sendText(ctx.replyTarget, text)
    return true
  }

  /** Deliver an owner C2C markdown/keyboard card strictly without catching errors or auto-falling back. */
  async sendCardStrict(ctx: InboundContext, card: { markdown: string, keyboard?: QQInlineKeyboard }): Promise<boolean> {
    if (!this.passiveAllowed(ctx) || ctx.message.senderId !== this.options.owner
      || ctx.replyTarget.scope !== 'c2c' || ctx.replyTarget.targetId !== this.options.owner) {
      return false
    }
    if (this.options.markdown === false || typeof ctx.bot.send !== 'function')
      return false
    const markdown = replyText(card.markdown, this.options.maxReplyLength ?? MAX_REPLY)
    if (!markdown)
      return false
    await ctx.bot.send({
      target: ctx.replyTarget,
      msgType: 2,
      markdown: { content: markdown },
      ...(card.keyboard ? { keyboard: card.keyboard } : {}),
    })
    return true
  }

  private async send(ctx: InboundContext, value: string) {
    if (!this.passiveAllowed(ctx))
      return
    const text = replyText(value, this.options.maxReplyLength ?? MAX_REPLY)
    if (!text)
      return
    try {
      await ctx.bot.sendText(ctx.replyTarget, text)
    }
    catch (error) {
      this.options.onError?.('reply', error)
    }
  }

  private async sendWithUrlFallback(ctx: InboundContext, text: string, urlFreeText: string | undefined, strict: boolean): Promise<boolean> {
    if (!this.passiveAllowed(ctx))
      return false
    const primary = replyText(text, this.options.maxReplyLength ?? MAX_REPLY)
    if (!primary)
      return false
    try {
      await ctx.bot.sendText(ctx.replyTarget, primary)
      return true
    }
    catch (error) {
      const classified = classifyQQTransportError(error)
      if (!strict)
        this.options.onError?.('reply', error)
      if (!classified.definitive || !classified.urlRejected)
        return false
      if (!this.passiveAllowed(ctx))
        return false
      if (!urlFreeText) {
        if (strict)
          return false
        await this.send(ctx, URL_BLOCKED_NOTICE)
        return false
      }
      const safeFallback = replyText(stripUrls(urlFreeText), this.options.maxReplyLength ?? MAX_REPLY)
      if (!safeFallback || safeFallback === primary)
        return false
      try {
        await ctx.bot.sendText(ctx.replyTarget, safeFallback)
        return true
      }
      catch (fallbackError) {
        if (!strict)
          this.options.onError?.('reply', fallbackError)
        return false
      }
    }
  }

  private async deliverReply(ctx: InboundContext, value: QQCommandReply, strict: boolean): Promise<boolean> {
    if (!this.passiveAllowed(ctx))
      return false
    if (typeof value === 'string') {
      if (strict)
        return this.sendStrict(ctx, value).catch(() => false)
      await this.send(ctx, value)
      return true
    }
    const limit = this.options.maxReplyLength ?? MAX_REPLY
    const markdown = replyText(value.markdown, limit)
    if (!markdown) {
      if (!value.text && !value.urlFreeText)
        return false
      return this.sendWithUrlFallback(ctx, value.text ?? stripUrls(value.urlFreeText!), value.urlFreeText, strict)
    }
    if (value.keyboard) {
      if (ctx.message.senderId !== this.options.owner || ctx.replyTarget.scope !== 'c2c'
        || ctx.replyTarget.targetId !== this.options.owner || !this.passiveAllowed(ctx)) {
        return false
      }
      if (this.options.markdown !== false && typeof ctx.bot.send === 'function') {
        try {
          await ctx.bot.send({ target: ctx.replyTarget, msgType: 2, markdown: { content: markdown }, keyboard: value.keyboard })
          return true
        }
        catch (error) {
          const classified = classifyQQTransportError(error)
          const detail = classified.code ? ` (code ${classified.code})` : ''
          this.options.onError?.('keyboard-fallback', new Error(`QQ rejected the private command card${detail}`))
          if (!classified.definitive || classified.terminalStop)
            return false
          if (classified.urlRejected) {
            if (!this.passiveAllowed(ctx))
              return false
            if (!value.urlFreeText) {
              if (!strict)
                await this.send(ctx, URL_BLOCKED_NOTICE)
              return false
            }
            return this.sendWithUrlFallback(ctx, stripUrls(value.urlFreeText), undefined, strict)
          }
          if (!classified.cardRejected)
            return false
        }
      }
      return this.sendWithUrlFallback(ctx, value.text ?? markdown, value.urlFreeText, strict)
    }
    if (this.options.markdown !== false && this.markdownAvailable && typeof ctx.bot.sendMarkdown === 'function') {
      if (!this.passiveAllowed(ctx))
        return false
      try {
        await ctx.bot.sendMarkdown(ctx.replyTarget, markdown)
        return true
      }
      catch (error) {
        const classified = classifyQQTransportError(error)
        if (!classified.definitive || classified.terminalStop) {
          this.options.onError?.('markdown', error)
          return false
        }
        if (classified.urlRejected) {
          if (!this.passiveAllowed(ctx))
            return false
          if (!value.urlFreeText) {
            if (!strict)
              await this.send(ctx, URL_BLOCKED_NOTICE)
            return false
          }
          return this.sendWithUrlFallback(ctx, stripUrls(value.urlFreeText), undefined, strict)
        }
        if (!classified.cardRejected) {
          this.options.onError?.('markdown', error)
          return false
        }
        this.markdownAvailable = false
        this.options.onError?.('markdown-fallback', error)
      }
    }
    return this.sendWithUrlFallback(ctx, value.text ?? markdown, value.urlFreeText, strict)
  }

  async sendReply(ctx: InboundContext, value: QQCommandReply) {
    await this.deliverReply(ctx, value, false)
  }

  /** Deliver a reply and report whether either the card/markdown or plain-text fallback actually succeeded. */
  async sendReplyStrict(ctx: InboundContext, value: QQCommandReply): Promise<boolean> {
    return this.deliverReply(ctx, value, true)
  }
}
