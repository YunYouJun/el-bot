import type { TemplateCard, WecomBridgeOptions, WecomCardEventHandle, WecomReplyHandle, WecomRichInboundMessage, WecomTemplateCardEvent } from '@el-bot/plugin-wecom'
import type {
  ApprovalCardPayload,
  ChannelHealth,
  IncomingApprovalAction,
  IncomingChatCommand,
  IngressAdapter,
  IngressAdapterCallbacks,
  LocalAttachment,
  ReplyHandle,
  WecomChannelConfig,
} from '../types'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { WecomBridge } from '@el-bot/plugin-wecom'
import { redactError } from '../redact'

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024

const APPROVAL_TEXT_RE = /^(批准|同意|确认|执行|approve|归档|待办|todo|取消|拒绝|cancel)\s+([a-f0-9-]{4,36})$/i
const TASKS_CMD_RE = /^(?:\/tasks|任务列表|查看任务|任务)$/i
const STATUS_CMD_RE = /^(?:\/status|状态)\s+([a-f0-9-]{4,36})$/i
const FOLLOWUP_CMD_RE = /^(?:\/send|追问)\s+([a-f0-9-]{4,36})\s+(\S[\s\S]*)$/i
const BIND_SMARTSHEET_CMD_RE = /^(?:\/bind-sheet|\/bind-smartsheet|绑定表格|绑定智能表格)\s+([\w.-]+)\s+(https?:\/\/\S+)(?:\s+(\S[\s\S]*))?$/i

function sanitizePathSegment(value: string): string {
  return value.replace(/[^\w.-]/g, '_').slice(0, 64) || 'item'
}

function defaultExtension(kind: LocalAttachment['kind']): string {
  if (kind === 'image')
    return '.png'
  if (kind === 'video')
    return '.mp4'
  return '.bin'
}

function buildApprovalTemplateCard(card: ApprovalCardPayload): TemplateCard {
  const safeTaskId = `elbot_${card.shortId}_${Date.now().toString(36)}`.replace(/[^\w-]/g, '')
  const riskLabel = card.riskLevel === 'high' ? '高风险' : card.riskLevel === 'low' ? '低风险' : '中风险'
  const title = card.title.trim().slice(0, 32) || `任务 #${card.shortId}`
  const summary = card.summary.trim().slice(0, 110) || title
  const targetProject = card.targetProject?.trim() || '未指定'
  const suggestedAction = card.suggestedAction.trim().slice(0, 28) || '待确认'
  return {
    card_type: 'button_interaction',
    source: { desc: 'el-bot 本地任务分诊' },
    main_title: {
      title,
      desc: `任务 #${card.shortId} · ${riskLabel}`,
    },
    sub_title_text: summary,
    horizontal_content_list: [
      { keyname: '目标项目', value: targetProject },
      { keyname: '建议动作', value: suggestedAction },
    ],
    task_id: safeTaskId,
    button_list: [
      { text: '批准派发', style: 1, key: `approve:${card.taskId}` },
      { text: '仅存待办', style: 2, key: `todo_only:${card.taskId}` },
      { text: '取消', style: 3, key: `cancel:${card.taskId}` },
    ],
  }
}

function buildApprovalMarkdownFallback(card: ApprovalCardPayload): string {
  const riskLabel = card.riskLevel === 'high' ? '高风险' : card.riskLevel === 'low' ? '低风险' : '中风险'
  return [
    `**待审批任务 #${card.shortId}**（${riskLabel}）`,
    `标题：${card.title}`,
    `目标项目：${card.targetProject ?? '未指定'}`,
    `建议动作：${card.suggestedAction}`,
    '',
    `回复 \`批准 ${card.shortId}\` 派发 Paseo，回复 \`归档 ${card.shortId}\` 仅存待办，回复 \`取消 ${card.shortId}\` 取消。`,
  ].join('\n')
}

function parseCardEventKey(eventKey: string | undefined): { decision: IncomingApprovalAction['decision'], taskId: string } | undefined {
  if (!eventKey)
    return undefined
  const idx = eventKey.indexOf(':')
  if (idx <= 0)
    return undefined
  const action = eventKey.slice(0, idx)
  const taskId = eventKey.slice(idx + 1).trim()
  if (!taskId)
    return undefined
  if (action === 'approve' || action === 'todo_only' || action === 'cancel')
    return { decision: action, taskId }
  return undefined
}

function parseTextApprovalCommand(text: string): { decision: IncomingApprovalAction['decision'], taskIdOrShortId: string } | undefined {
  const match = APPROVAL_TEXT_RE.exec(text.trim())
  if (!match)
    return undefined
  const verb = match[1].toLowerCase()
  const taskIdOrShortId = match[2]
  if (['批准', '同意', '确认', '执行', 'approve'].includes(verb))
    return { decision: 'approve', taskIdOrShortId }
  if (['归档', '待办', 'todo'].includes(verb))
    return { decision: 'todo_only', taskIdOrShortId }
  return { decision: 'cancel', taskIdOrShortId }
}

function parseChatCommand(text: string): Pick<IncomingChatCommand, 'kind' | 'taskIdOrShortId' | 'project' | 'docUrl' | 'sheetTitle' | 'text'> | undefined {
  const trimmed = text.trim()
  if (TASKS_CMD_RE.test(trimmed))
    return { kind: 'tasks' }
  const statusMatch = STATUS_CMD_RE.exec(trimmed)
  if (statusMatch)
    return { kind: 'status', taskIdOrShortId: statusMatch[1] }
  const bindMatch = BIND_SMARTSHEET_CMD_RE.exec(trimmed)
  if (bindMatch) {
    const sheetTitle = bindMatch[3]?.trim()
    return {
      kind: 'bind_smartsheet',
      project: bindMatch[1],
      docUrl: bindMatch[2],
      ...(sheetTitle ? { sheetTitle } : {}),
    }
  }
  const followupMatch = FOLLOWUP_CMD_RE.exec(trimmed)
  if (followupMatch && followupMatch[2].trim())
    return { kind: 'followup', taskIdOrShortId: followupMatch[1], text: followupMatch[2].trim() }
  return undefined
}

export interface WecomBridgeLike {
  readonly connected: boolean
  readonly lastHeartbeatAt?: string
  start: () => void
  stop: () => void
  sendMessage: (target: string, content: string) => Promise<unknown>
  sendTemplateCard: (target: string, card: TemplateCard) => Promise<unknown>
}

export interface WecomIngressAdapterOptions {
  config: WecomChannelConfig
  attachmentsDir: string
  secrets?: () => readonly string[]
  bridgeFactory?: (options: WecomBridgeOptions) => WecomBridgeLike
}

/** Enterprise WeChat Smart Bot WebSocket ingress adapter with AES attachment download and card approvals. */
export class WecomIngressAdapter implements IngressAdapter {
  readonly channel = 'wecom' as const
  private bridge?: WecomBridgeLike
  private callbacks?: IngressAdapterCallbacks
  private health: ChannelHealth

  constructor(private readonly options: WecomIngressAdapterOptions) {
    this.health = {
      channel: 'wecom',
      enabled: options.config.enabled,
      status: options.config.enabled ? 'disconnected' : 'disabled',
      reconnectCount: 0,
    }
  }

  getHealth(): ChannelHealth {
    return {
      ...this.health,
      ...(this.bridge?.lastHeartbeatAt ? { lastHeartbeatAt: this.bridge.lastHeartbeatAt } : {}),
    }
  }

  private updateHealth(patch: Partial<ChannelHealth>): void {
    this.health = {
      ...this.health,
      ...patch,
      ...(this.bridge?.lastHeartbeatAt ? { lastHeartbeatAt: this.bridge.lastHeartbeatAt } : {}),
    }
    this.callbacks?.onHealthChange(this.getHealth())
  }

  private isAllowed(senderId: string, chatId: string): boolean {
    const { allowedSenderIds, allowedChatIds } = this.options.config
    if (allowedSenderIds?.length && !allowedSenderIds.includes(senderId))
      return false
    if (allowedChatIds?.length && !allowedChatIds.includes(chatId))
      return false
    return true
  }

  async start(callbacks: IngressAdapterCallbacks): Promise<void> {
    this.callbacks = callbacks
    if (!this.options.config.enabled) {
      this.updateHealth({ status: 'disabled' })
      return
    }
    if (!this.options.config.botId || !this.options.config.secret) {
      this.updateHealth({ status: 'error', lastError: 'WeCom botId or secret is missing' })
      return
    }

    this.updateHealth({ status: 'connecting', lastError: undefined })
    const bridgeOptions: WecomBridgeOptions = {
      botId: this.options.config.botId,
      secret: this.options.config.secret,
      ...(this.options.config.wsUrl ? { wsUrl: this.options.config.wsUrl } : {}),
      ...(this.options.config.heartbeatIntervalMs ? { heartbeatIntervalMs: this.options.config.heartbeatIntervalMs } : {}),
      onReady: () => {
        this.updateHealth({ status: 'connected', lastError: undefined })
      },
      onReconnecting: () => {
        this.updateHealth({ status: 'connecting', reconnectCount: this.health.reconnectCount + 1 })
      },
      onDisconnect: () => {
        this.updateHealth({ status: 'disconnected' })
      },
      onError: (error) => {
        this.updateHealth({
          status: this.bridge?.connected ? 'connected' : 'error',
          lastError: redactError(error, this.options.secrets?.()),
        })
      },
      onRichMessage: (message, handle) => this.handleRichMessage(message, handle),
      onTemplateCardEvent: (event, handle) => this.handleCardEvent(event, handle),
    }
    const factory = this.options.bridgeFactory ?? (opts => new WecomBridge(opts))
    this.bridge = factory(bridgeOptions)
    this.bridge.start()
  }

  async stop(): Promise<void> {
    this.bridge?.stop()
    this.bridge = undefined
    if (this.options.config.enabled)
      this.updateHealth({ status: 'disconnected' })
  }

  async sendProactive(chatId: string, content: string): Promise<void> {
    if (!this.bridge)
      throw new Error('WeCom adapter is not started')
    await this.bridge.sendMessage(chatId, content)
  }

  private createReplyHandle(chatId: string, handle: WecomReplyHandle): ReplyHandle {
    return {
      replyText: async (content) => {
        try {
          await handle.reply(content)
        }
        catch {
          await this.bridge?.sendMessage(chatId, content)
        }
      },
      sendApprovalCard: async (card) => {
        try {
          await handle.replyTemplateCard(buildApprovalTemplateCard(card))
        }
        catch {
          const fallback = buildApprovalMarkdownFallback(card)
          try {
            await handle.reply(fallback)
          }
          catch {
            await this.bridge?.sendMessage(chatId, fallback)
          }
        }
      },
      sendProactive: async (content) => {
        await this.bridge?.sendMessage(chatId, content)
      },
    }
  }

  private async downloadAttachments(message: WecomRichInboundMessage, handle: WecomReplyHandle): Promise<LocalAttachment[]> {
    const refs = [
      ...message.attachments,
      ...(message.quote?.attachments ?? []),
    ].slice(0, 5)
    if (!refs.length)
      return []
    const dir = join(this.options.attachmentsDir, sanitizePathSegment(message.msg.id))
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const saved: LocalAttachment[] = []
    for (let index = 0; index < refs.length; index++) {
      const ref = refs[index]
      try {
        const downloaded = await handle.downloadFile(ref.url, ref.aeskey)
        if (downloaded.buffer.byteLength > MAX_ATTACHMENT_BYTES)
          continue
        const rawName = downloaded.filename ?? ref.filename ?? `attachment-${index + 1}${defaultExtension(ref.kind)}`
        const safeName = sanitizePathSegment(basename(rawName))
        const finalName = extname(safeName) ? safeName : `${safeName}${defaultExtension(ref.kind)}`
        const targetPath = join(dir, `${index + 1}-${finalName}`)
        await writeFile(targetPath, downloaded.buffer, { mode: 0o600 })
        await chmod(targetPath, 0o600)
        saved.push({
          kind: ref.kind,
          filename: finalName,
          path: targetPath,
          sizeBytes: downloaded.buffer.byteLength,
        })
      }
      catch (error) {
        this.updateHealth({ lastError: redactError(error, this.options.secrets?.()) })
      }
    }
    return saved
  }

  private async handleRichMessage(message: WecomRichInboundMessage, handle: WecomReplyHandle): Promise<void> {
    const chatId = message.chat.id ?? message.sender.id
    this.updateHealth({ lastEventAt: new Date().toISOString() })
    if (!this.isAllowed(message.sender.id, chatId))
      return

    const cleanText = message.chat.type === 'group'
      ? message.text.replace(/^@\S+\s+/u, '').trim()
      : message.text.trim()
    const reply = this.createReplyHandle(chatId, handle)

    const approvalCmd = parseTextApprovalCommand(cleanText)
    if (approvalCmd) {
      await this.callbacks?.onApprovalAction({
        channel: 'wecom',
        taskIdOrShortId: approvalCmd.taskIdOrShortId,
        decision: approvalCmd.decision,
        senderId: message.sender.id,
        chatId,
        reply,
      })
      return
    }

    const chatCmd = parseChatCommand(cleanText)
    if (chatCmd) {
      await this.callbacks?.onChatCommand?.({
        channel: 'wecom',
        ...chatCmd,
        senderId: message.sender.id,
        chatId,
        reply,
      })
      return
    }

    const attachments = await this.downloadAttachments(message, handle)
    await this.callbacks?.onTaskEvent({
      channel: 'wecom',
      externalMessageId: message.msg.id,
      receivedAt: message.msg.createTime
        ? new Date(message.msg.createTime * 1000).toISOString()
        : new Date().toISOString(),
      sender: message.sender,
      chat: { type: message.chat.type, id: chatId },
      text: cleanText,
      ...(message.quote
        ? {
            quote: {
              msgtype: message.quote.msgtype,
              ...(message.quote.text ? { text: message.quote.text } : {}),
              attachmentCount: message.quote.attachments.length,
            },
          }
        : {}),
      attachments,
      reply,
    })
  }

  private async handleCardEvent(event: WecomTemplateCardEvent, handle: WecomCardEventHandle): Promise<void> {
    const chatId = event.chat.id ?? event.sender.id
    this.updateHealth({ lastEventAt: new Date().toISOString() })
    if (!this.isAllowed(event.sender.id, chatId))
      return
    const parsed = parseCardEventKey(event.eventKey)
    if (!parsed)
      return

    const reply: ReplyHandle = {
      replyText: async (content) => {
        try {
          await handle.reply(content)
        }
        catch {
          await this.bridge?.sendMessage(chatId, content)
        }
      },
      sendProactive: async (content) => {
        await this.bridge?.sendMessage(chatId, content)
      },
    }

    await this.callbacks?.onApprovalAction({
      channel: 'wecom',
      taskIdOrShortId: parsed.taskId,
      decision: parsed.decision,
      senderId: event.sender.id,
      chatId,
      reply,
      updateCard: async (statusText) => {
        await handle.updateTemplateCard({
          card_type: 'button_interaction',
          task_id: event.taskId ?? `elbot_upd_${Date.now().toString(36)}`,
          main_title: { title: '任务已处理', desc: statusText.slice(0, 40) },
          button_list: [{ text: statusText.slice(0, 10), style: 2, key: 'done' }],
        }).catch(() => {})
      },
    })
  }
}
