import type {
  IgnoredWecomMessage,
  WecomAttachmentRef,
  WecomInboundPayload,
  WecomMessageDecision,
  WecomQuotePayload,
  WecomRichInboundMessage,
  WecomTemplateCardEvent,
} from './types'
import { isRecord } from './util'

function ignored(body: Record<string, unknown>, reason: IgnoredWecomMessage['reason']): WecomMessageDecision {
  return {
    action: 'ignore',
    ignored: {
      msgtype: typeof body.msgtype === 'string' && body.msgtype ? body.msgtype : 'unknown',
      msgid: typeof body.msgid === 'string' && body.msgid ? body.msgid : undefined,
      reason,
    },
  }
}

/**
 * Map one WeCom `aibot_msg_callback` frame to the webhook payload.
 * Only `msgtype: "text"` from a normal user is forwarded.
 * Image, mixed, voice, file, video, events, and assistant/channel callbacks are ignored.
 */
export function inspectWecomMessage(frame: unknown): WecomMessageDecision {
  if (!isRecord(frame) || frame.cmd !== 'aibot_msg_callback' || !isRecord(frame.body))
    return { action: 'skip' }

  const body = frame.body
  if (body.compat_info !== undefined)
    return ignored(body, 'non-user')
  if (body.msgtype !== 'text')
    return ignored(body, 'unsupported-type')
  if (!isRecord(body.text) || typeof body.text.content !== 'string' || body.text.content.trim() === '')
    return ignored(body, 'empty-text')
  if (typeof body.msgid !== 'string' || !body.msgid)
    return ignored(body, 'invalid')
  if (!isRecord(body.from) || typeof body.from.userid !== 'string' || !body.from.userid)
    return ignored(body, 'invalid')
  if (body.chattype !== 'single' && body.chattype !== 'group')
    return ignored(body, 'invalid')

  const sender: WecomInboundPayload['sender'] = { id: body.from.userid }
  if (typeof body.from.name === 'string' && body.from.name.trim())
    sender.name = body.from.name

  const chat: WecomInboundPayload['chat'] = {
    type: body.chattype === 'single' ? 'dm' : 'group',
  }
  if (chat.type === 'group' && typeof body.chatid === 'string' && body.chatid)
    chat.id = body.chatid

  return {
    action: 'forward',
    payload: {
      source: 'wecom',
      text: body.text.content,
      sender,
      chat,
      msg: { id: body.msgid },
    },
  }
}

export function normalizeWecomMessage(frame: unknown): WecomInboundPayload | undefined {
  const decision = inspectWecomMessage(frame)
  return decision.action === 'forward' ? decision.payload : undefined
}

/** Server tells the previous socket that a newer subscription replaced it. */
export function isWecomDisconnect(frame: unknown): boolean {
  if (!isRecord(frame) || frame.cmd !== 'aibot_event_callback' || !isRecord(frame.body))
    return false
  return isRecord(frame.body.event) && frame.body.event.eventtype === 'disconnected_event'
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function extractAttachment(kind: WecomAttachmentRef['kind'], raw: unknown): WecomAttachmentRef | undefined {
  if (!isRecord(raw))
    return undefined
  const url = readNonEmptyString(raw.url)
  if (!url)
    return undefined
  const aeskey = readNonEmptyString(raw.aeskey)
  const filename = readNonEmptyString(raw.filename) ?? readNonEmptyString(raw.name)
  return {
    kind,
    url,
    ...(aeskey ? { aeskey } : {}),
    ...(filename ? { filename } : {}),
  }
}

function extractMixedItems(raw: unknown): { texts: string[], attachments: WecomAttachmentRef[] } {
  const texts: string[] = []
  const attachments: WecomAttachmentRef[] = []
  if (!isRecord(raw) || !Array.isArray(raw.msg_item))
    return { texts, attachments }
  for (const item of raw.msg_item) {
    if (!isRecord(item))
      continue
    if (item.msgtype === 'text' && isRecord(item.text)) {
      const content = readNonEmptyString(item.text.content)
      if (content)
        texts.push(content)
    }
    else if (item.msgtype === 'image') {
      const attachment = extractAttachment('image', item.image)
      if (attachment)
        attachments.push(attachment)
    }
    else if (item.msgtype === 'file') {
      const attachment = extractAttachment('file', item.file)
      if (attachment)
        attachments.push(attachment)
    }
    else if (item.msgtype === 'video') {
      const attachment = extractAttachment('video', item.video)
      if (attachment)
        attachments.push(attachment)
    }
  }
  return { texts, attachments }
}

function parseQuote(raw: unknown): WecomQuotePayload | undefined {
  if (!isRecord(raw))
    return undefined
  const msgtype = raw.msgtype
  if (msgtype !== 'text' && msgtype !== 'image' && msgtype !== 'mixed' && msgtype !== 'voice' && msgtype !== 'file')
    return undefined
  const texts: string[] = []
  const attachments: WecomAttachmentRef[] = []
  if (msgtype === 'text' && isRecord(raw.text)) {
    const content = readNonEmptyString(raw.text.content)
    if (content)
      texts.push(content)
  }
  else if (msgtype === 'voice' && isRecord(raw.voice)) {
    const content = readNonEmptyString(raw.voice.content)
    if (content)
      texts.push(content)
  }
  else if (msgtype === 'image') {
    const attachment = extractAttachment('image', raw.image)
    if (attachment)
      attachments.push(attachment)
  }
  else if (msgtype === 'file') {
    const attachment = extractAttachment('file', raw.file)
    if (attachment)
      attachments.push(attachment)
  }
  else if (msgtype === 'mixed') {
    const mixed = extractMixedItems(raw.mixed)
    texts.push(...mixed.texts)
    attachments.push(...mixed.attachments)
  }
  const text = texts.join('\n').trim()
  if (!text && !attachments.length)
    return undefined
  return {
    msgtype,
    ...(text ? { text } : {}),
    attachments,
  }
}

function extractFallbackTexts(body: Record<string, unknown>): string[] {
  const texts: string[] = []
  if (isRecord(body.text)) {
    const content = readNonEmptyString(body.text.content)
    if (content)
      texts.push(content)
  }
  if (typeof body.content === 'string' && body.content.trim())
    texts.push(body.content)
  const items = Array.isArray(body.items) ? body.items : Array.isArray(body.msg_list) ? body.msg_list : undefined
  if (items) {
    for (const item of items) {
      if (!isRecord(item))
        continue
      const content = (isRecord(item.text) ? readNonEmptyString(item.text.content) : undefined)
        ?? readNonEmptyString(item.content)
      if (content)
        texts.push(content)
    }
  }
  return texts
}

/**
 * Parse a WeCom `aibot_msg_callback` frame into a rich message including
 * text, image, mixed media, file, voice transcript, and quoted message payloads.
 */
export function parseWecomRichMessage(frame: unknown): WecomRichInboundMessage | undefined {
  if (!isRecord(frame) || frame.cmd !== 'aibot_msg_callback' || !isRecord(frame.body))
    return undefined

  const body = frame.body
  if (body.compat_info !== undefined)
    return undefined
  if (typeof body.msgid !== 'string' || !body.msgid)
    return undefined
  if (!isRecord(body.from) || typeof body.from.userid !== 'string' || !body.from.userid)
    return undefined
  if (body.chattype !== 'single' && body.chattype !== 'group')
    return undefined

  const headers = isRecord(frame.headers) ? frame.headers : {}
  const reqId = typeof headers.req_id === 'string' ? headers.req_id : ''

  let msgtype: WecomRichInboundMessage['msgtype'] = 'unknown'
  const texts: string[] = []
  const attachments: WecomAttachmentRef[] = []

  if (body.msgtype === 'text') {
    msgtype = 'text'
    if (isRecord(body.text)) {
      const content = readNonEmptyString(body.text.content)
      if (content)
        texts.push(content)
    }
  }
  else if (body.msgtype === 'image') {
    msgtype = 'image'
    const attachment = extractAttachment('image', body.image)
    if (attachment)
      attachments.push(attachment)
  }
  else if (body.msgtype === 'mixed') {
    msgtype = 'mixed'
    const mixed = extractMixedItems(body.mixed)
    texts.push(...mixed.texts)
    attachments.push(...mixed.attachments)
  }
  else if (body.msgtype === 'file') {
    msgtype = 'file'
    const attachment = extractAttachment('file', body.file)
    if (attachment)
      attachments.push(attachment)
  }
  else if (body.msgtype === 'voice') {
    msgtype = 'voice'
    if (isRecord(body.voice)) {
      const content = readNonEmptyString(body.voice.content)
      if (content)
        texts.push(content)
    }
  }
  else {
    texts.push(...extractFallbackTexts(body))
    if (isRecord(body.video)) {
      const attachment = extractAttachment('video', body.video)
      if (attachment)
        attachments.push(attachment)
    }
  }

  const quote = parseQuote(body.quote)
  const text = texts.join('\n').trim()
  if (!text && !attachments.length && !quote)
    return undefined

  const sender: WecomRichInboundMessage['sender'] = { id: body.from.userid }
  if (typeof body.from.name === 'string' && body.from.name.trim())
    sender.name = body.from.name

  const chat: WecomRichInboundMessage['chat'] = {
    type: body.chattype === 'single' ? 'dm' : 'group',
  }
  if (chat.type === 'group' && typeof body.chatid === 'string' && body.chatid)
    chat.id = body.chatid

  const createTime = typeof body.create_time === 'number' && Number.isFinite(body.create_time)
    ? body.create_time
    : undefined

  return {
    source: 'wecom',
    msgtype,
    text,
    attachments,
    ...(quote ? { quote } : {}),
    sender,
    chat,
    msg: {
      id: body.msgid,
      ...(createTime !== undefined ? { createTime } : {}),
    },
    reqId,
  }
}

/** Parse a WeCom `aibot_event_callback` frame carrying a `template_card_event`. */
export function parseWecomTemplateCardEvent(frame: unknown): WecomTemplateCardEvent | undefined {
  if (!isRecord(frame) || frame.cmd !== 'aibot_event_callback' || !isRecord(frame.body))
    return undefined
  const body = frame.body
  if (!isRecord(body.event) || body.event.eventtype !== 'template_card_event')
    return undefined
  if (typeof body.msgid !== 'string' || !body.msgid)
    return undefined
  if (!isRecord(body.from) || typeof body.from.userid !== 'string' || !body.from.userid)
    return undefined
  const headers = isRecord(frame.headers) ? frame.headers : {}
  const reqId = typeof headers.req_id === 'string' ? headers.req_id : ''
  const chatType = body.chattype === 'group' ? 'group' : 'dm'
  const chat: WecomTemplateCardEvent['chat'] = { type: chatType }
  if (chatType === 'group' && typeof body.chatid === 'string' && body.chatid)
    chat.id = body.chatid
  const corpid = readNonEmptyString(body.from.corpid)
  const eventKey = readNonEmptyString(body.event.event_key)
  const taskId = readNonEmptyString(body.event.task_id)
  return {
    source: 'wecom',
    msgId: body.msgid,
    reqId,
    ...(eventKey ? { eventKey } : {}),
    ...(taskId ? { taskId } : {}),
    sender: {
      id: body.from.userid,
      ...(corpid ? { corpid } : {}),
    },
    chat,
  }
}
