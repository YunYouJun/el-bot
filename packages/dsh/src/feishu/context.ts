import type {
  FeishuBotClient,
  FeishuContextMessage,
  FeishuImageAsset,
  FeishuIntentMode,
  FeishuMention,
  FeishuReceiveEvent,
} from './types'
import { Buffer } from 'node:buffer'

const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const DEFAULT_CONTEXT_LIMIT = 15
const DEFAULT_MAX_IMAGES = 4

function clamp(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return fallback
  return Math.max(min, Math.min(max, Math.floor(value)))
}

interface PostElement {
  tag?: string
  text?: string
  image_key?: string
  user_name?: string
  href?: string
}

/** Extract plain text and image keys from Feishu text, post, or image message content JSON. */
export function extractMessageTextAndImages(
  msgType: string,
  contentJson: string | undefined,
): { text: string, imageKeys: string[] } {
  if (!contentJson || typeof contentJson !== 'string')
    return { text: '', imageKeys: [] }
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(contentJson) as Record<string, unknown>
  }
  catch {
    return { text: '', imageKeys: [] }
  }

  if (msgType === 'text') {
    const text = typeof parsed.text === 'string' ? parsed.text.trim() : ''
    return { text, imageKeys: [] }
  }

  if (msgType === 'image') {
    const key = typeof parsed.image_key === 'string' ? parsed.image_key.trim() : ''
    return { text: key ? '[图片]' : '', imageKeys: key ? [key] : [] }
  }

  if (msgType === 'post') {
    const locale = (parsed.zh_cn ?? parsed.en_us ?? parsed.default ?? parsed) as {
      title?: string
      content?: PostElement[][]
    }
    const lines: string[] = []
    const imageKeys: string[] = []
    if (typeof locale?.title === 'string' && locale.title.trim())
      lines.push(locale.title.trim())
    const rows = Array.isArray(locale?.content) ? locale.content : []
    for (const row of rows) {
      if (!Array.isArray(row))
        continue
      const parts: string[] = []
      for (const el of row) {
        if (!el || typeof el !== 'object')
          continue
        if (el.tag === 'text' && typeof el.text === 'string') {
          parts.push(el.text)
        }
        else if (el.tag === 'a' && typeof el.text === 'string') {
          parts.push(el.href ? `${el.text} (${el.href})` : el.text)
        }
        else if (el.tag === 'at' && typeof el.user_name === 'string') {
          parts.push(`@${el.user_name}`)
        }
        else if (el.tag === 'img' && typeof el.image_key === 'string' && el.image_key.trim()) {
          imageKeys.push(el.image_key.trim())
          parts.push('[图片]')
        }
      }
      const line = parts.join('').trim()
      if (line)
        lines.push(line)
    }
    return { text: lines.join('\n').trim(), imageKeys }
  }

  return { text: '', imageKeys: [] }
}

/** Remove Feishu mention placeholders such as `@_user_1` from trigger text. */
export function stripMentions(text: string, mentions?: FeishuMention[]): string {
  let result = text
  if (Array.isArray(mentions)) {
    for (const mention of mentions) {
      if (typeof mention?.key === 'string' && mention.key)
        result = result.replaceAll(mention.key, '')
    }
  }
  return result.replace(/@_user_\d+/g, '').replace(/\s+/g, ' ').trim()
}

/** Detect fast-path write commands; defaults to interactive confirmation card preview. */
export function detectIntentMode(triggerText: string): FeishuIntentMode {
  const normalized = triggerText.trim()
  if (/直接[记写存加]待办/u.test(normalized))
    return 'todo'
  if (/直接[提建开写]\s*issue/iu.test(normalized))
    return 'issue'
  return 'preview'
}

/** Return true when a p2p message arrives or when a group message mentions the bot. */
export function isBotMentioned(event: FeishuReceiveEvent, botOpenId?: string): boolean {
  const msg = event.message
  if (!msg)
    return false
  if (msg.chat_type === 'p2p')
    return true
  const mentions = msg.mentions
  if (!Array.isArray(mentions) || mentions.length === 0)
    return false
  if (botOpenId)
    return mentions.some(m => m.id?.open_id === botOpenId)
  return true
}

function sniffImageMime(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47)
    return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF)
    return 'image/jpeg'
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46)
    return 'image/gif'
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp'
  }
  return 'image/png'
}

async function readResourceBytes(response: unknown): Promise<Uint8Array | undefined> {
  if (!response)
    return undefined
  if (response instanceof Uint8Array)
    return response.byteLength <= MAX_IMAGE_BYTES ? response : undefined
  const record = response as {
    getReadableStream?: () => NodeJS.ReadableStream
    data?: unknown
  }
  if (typeof record.getReadableStream === 'function') {
    const stream = record.getReadableStream()
    const chunks: Buffer[] = []
    let total = 0
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buf.byteLength
      if (total > MAX_IMAGE_BYTES)
        return undefined
      chunks.push(buf)
    }
    return new Uint8Array(Buffer.concat(chunks))
  }
  if (record.data instanceof Uint8Array)
    return record.data.byteLength <= MAX_IMAGE_BYTES ? record.data : undefined
  return undefined
}

function formatListError(err: unknown): string {
  const record = err as {
    code?: unknown
    message?: unknown
    response?: { data?: { code?: unknown, msg?: unknown } }
  } | undefined
  const code = record?.response?.data?.code ?? record?.code
  const msg = record?.response?.data?.msg ?? record?.message
  const parts: string[] = []
  if (typeof code === 'number' || (typeof code === 'string' && code))
    parts.push(`code=${String(code)}`)
  if (typeof msg === 'string' && msg.trim())
    parts.push(msg.trim())
  return parts.join(' ') || 'unknown error'
}

function normalizeListedMessage(raw: Record<string, unknown>): FeishuContextMessage | undefined {
  const messageId = typeof raw.message_id === 'string' ? raw.message_id : ''
  if (!messageId)
    return undefined
  const msgType = typeof raw.msg_type === 'string' ? raw.msg_type : ''
  const body = raw.body as { content?: string } | undefined
  const sender = raw.sender as { id?: string, sender_type?: string } | undefined
  if (sender?.sender_type === 'app')
    return undefined
  const extracted = extractMessageTextAndImages(msgType, body?.content)
  const rawMentions = Array.isArray(raw.mentions) ? raw.mentions as FeishuMention[] : undefined
  const text = stripMentions(extracted.text, rawMentions)
  const imageKeys = extracted.imageKeys
  if (!text && imageKeys.length === 0)
    return undefined
  return {
    messageId,
    rootId: typeof raw.root_id === 'string' ? raw.root_id : undefined,
    parentId: typeof raw.parent_id === 'string' ? raw.parent_id : undefined,
    senderId: typeof sender?.id === 'string' ? sender.id : undefined,
    senderType: typeof sender?.sender_type === 'string' ? sender.sender_type : undefined,
    msgType,
    text,
    imageKeys,
    createTime: typeof raw.create_time === 'string' ? raw.create_time : undefined,
  }
}

export interface CollectContextOptions {
  contextLimit?: number
  maxImages?: number
  logger?: { warn?: (msg: string) => void }
}

export interface CollectedFeishuContext {
  messages: FeishuContextMessage[]
  images: FeishuImageAsset[]
  triggerText: string
}

/** Collect thread or recent chat messages plus up to `maxImages` image binaries from Feishu. */
export async function collectFeishuContext(
  client: FeishuBotClient,
  event: FeishuReceiveEvent,
  options: CollectContextOptions = {},
): Promise<CollectedFeishuContext> {
  const msg = event.message!
  const chatId = msg.chat_id ?? ''
  const messageId = msg.message_id ?? ''
  const rootId = msg.root_id || undefined
  const limit = clamp(options.contextLimit, 1, 30, DEFAULT_CONTEXT_LIMIT)
  const maxImages = clamp(options.maxImages, 0, 6, DEFAULT_MAX_IMAGES)

  const triggerParsed = extractMessageTextAndImages(msg.message_type ?? '', msg.content)
  const triggerText = stripMentions(triggerParsed.text, msg.mentions)

  const messages: FeishuContextMessage[] = []
  try {
    const res = await client.im.message.list({
      params: rootId
        ? { container_id_type: 'thread', container_id: rootId, page_size: Math.min(50, limit + 5) }
        : { container_id_type: 'chat', container_id: chatId, page_size: Math.min(50, limit + 5), sort_type: 'ByCreateTimeDesc' },
    })
    const items = Array.isArray(res?.data?.items) ? res.data.items : []
    const normalized = items.map(normalizeListedMessage).filter((m): m is FeishuContextMessage => !!m)
    const ordered = rootId ? normalized : normalized.reverse()
    messages.push(...ordered.slice(-limit))
  }
  catch (err) {
    options.logger?.warn?.(`el-bot-dsh-feishu failed to list message history: ${formatListError(err)}`)
  }

  const existingTrigger = messageId ? messages.find(m => m.messageId === messageId) : undefined
  if (existingTrigger) {
    existingTrigger.text = triggerText
  }
  else if (messageId && (triggerText || triggerParsed.imageKeys.length > 0)) {
    messages.push({
      messageId,
      rootId,
      parentId: msg.parent_id,
      senderId: event.sender?.sender_id?.open_id,
      senderType: event.sender?.sender_type,
      msgType: msg.message_type ?? 'text',
      text: triggerText,
      imageKeys: triggerParsed.imageKeys,
      createTime: msg.create_time,
    })
  }

  // Prefer images attached to the triggering message, then newest context messages.
  const candidates: Array<{ messageId: string, imageKey: string }> = []
  const seenKeys = new Set<string>()
  const pushCandidate = (mid: string, key: string) => {
    const token = `${mid}:${key}`
    if (!mid || !key || seenKeys.has(token))
      return
    seenKeys.add(token)
    candidates.push({ messageId: mid, imageKey: key })
  }

  if (messageId) {
    for (const key of triggerParsed.imageKeys)
      pushCandidate(messageId, key)
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const item = messages[i]!
    for (const key of item.imageKeys)
      pushCandidate(item.messageId, key)
  }

  const images: FeishuImageAsset[] = []
  for (const candidate of candidates) {
    if (images.length >= maxImages)
      break
    try {
      const resource = await client.im.messageResource.get({
        path: { message_id: candidate.messageId, file_key: candidate.imageKey },
        params: { type: 'image' },
      })
      const bytes = await readResourceBytes(resource)
      if (!bytes || bytes.byteLength === 0)
        continue
      images.push({
        messageId: candidate.messageId,
        imageKey: candidate.imageKey,
        mimeType: sniffImageMime(bytes),
        bytes,
      })
    }
    catch {
      // Skip unreadable or oversized images without aborting summarization.
    }
  }

  return { messages, images, triggerText }
}
