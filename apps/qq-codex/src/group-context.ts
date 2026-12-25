import type { GroupMessage, QQImageAttachment } from 'qq-sdk/official'
import { isRecord } from 'qq-sdk/official'

const MAX_GROUPS = 20
const MAX_MESSAGES_PER_GROUP = 20
const MAX_TEXT_LENGTH = 500
const CONTEXT_TTL_MS = 10 * 60 * 1000
const DEFAULT_MAX_RECENT = 6

export interface GroupContextEntry {
  id: string
  msgIdx?: string
  sender: string
  text: string
  images: QQImageAttachment[]
  timestampMs: number
}

export interface CollectedGroupContext {
  quoted?: string
  recent: string[]
  quotedImages: QQImageAttachment[]
}

/** Extract up to three validated QQ image attachments from a raw group event body. */
export function extractRawGroupImages(raw: Record<string, unknown>): QQImageAttachment[] {
  const images: QQImageAttachment[] = []
  if (!Array.isArray(raw.attachments))
    return images
  for (const attachment of raw.attachments) {
    if (isRecord(attachment) && typeof attachment.content_type === 'string'
      && ['image', 'image/png', 'image/jpeg', 'image/webp'].includes(attachment.content_type)
      && typeof attachment.url === 'string' && attachment.url.length > 0 && attachment.url.length <= 4096) {
      images.push({ url: attachment.url })
      if (images.length === 3)
        break
    }
  }
  return images
}

function sceneExtValue(raw: Record<string, unknown>, prefix: string): string | undefined {
  if (!isRecord(raw.message_scene) || !Array.isArray(raw.message_scene.ext))
    return undefined
  for (const entry of raw.message_scene.ext) {
    if (typeof entry === 'string' && entry.startsWith(prefix)) {
      const value = entry.slice(prefix.length).trim()
      if (value && value.length <= 256)
        return value
    }
  }
  return undefined
}

/** Extract the platform msg_idx used by QQ quote references when present. */
export function extractGroupMsgIdx(raw: Record<string, unknown>): string | undefined {
  if (typeof raw.msg_idx === 'string' && raw.msg_idx.trim() && raw.msg_idx.length <= 256)
    return raw.msg_idx.trim()
  return sceneExtValue(raw, 'msg_idx=')
}

/** Extract referenced message identifiers from a quoted group message payload. */
export function extractGroupQuoteRef(raw: Record<string, unknown>): { refMsgIdx?: string, refMessageId?: string } {
  const refMsgIdx = (typeof raw.ref_msg_idx === 'string' && raw.ref_msg_idx.trim() && raw.ref_msg_idx.length <= 256)
    ? raw.ref_msg_idx.trim()
    : sceneExtValue(raw, 'ref_msg_idx=')
  const refMessageId = isRecord(raw.message_reference) && typeof raw.message_reference.message_id === 'string'
    && raw.message_reference.message_id.trim() && raw.message_reference.message_id.length <= 256
    ? raw.message_reference.message_id.trim()
    : undefined
  return { ...(refMsgIdx ? { refMsgIdx } : {}), ...(refMessageId ? { refMessageId } : {}) }
}

function safeSenderLabel(author: GroupMessage['author']): string {
  const name = author.username?.replace(/[\p{Cc}\p{Cf}<>]/gu, ' ').trim().slice(0, 32)
  if (name)
    return name
  const suffix = author.member_openid.slice(-6)
  return `群成员(${suffix})`
}

function sanitizeGroupText(content: string): string {
  return content.replace(/<@!?[\w-]+>/gu, '').replace(/\p{Cc}/gu, ' ').trim().slice(0, MAX_TEXT_LENGTH)
}

function formatContextLine(entry: GroupContextEntry): string {
  const imageNote = entry.images.length ? ` [附图×${entry.images.length}]` : ''
  return `${entry.sender}：${entry.text || '（仅图片）'}${imageNote}`
}

/** Ephemeral in-memory ring buffer for authorized group chat context; never persisted to disk. */
export class GroupContextBuffer {
  private readonly groups = new Map<string, GroupContextEntry[]>()

  constructor(private readonly now: () => number = Date.now) {}

  record(message: GroupMessage): void {
    const timestampMs = Date.parse(message.timestamp)
    if (!Number.isFinite(timestampMs))
      return
    const text = sanitizeGroupText(message.content)
    const images = extractRawGroupImages(message.raw)
    if (!text && !images.length)
      return
    const groupId = message.group_openid
    const existing = this.prune(groupId)
    if (!existing.length && !this.groups.has(groupId) && this.groups.size >= MAX_GROUPS) {
      const oldestKey = this.groups.keys().next().value
      if (oldestKey !== undefined)
        this.groups.delete(oldestKey)
    }
    if (existing.some(entry => entry.id === message.id))
      return
    existing.push({
      id: message.id,
      msgIdx: extractGroupMsgIdx(message.raw),
      sender: safeSenderLabel(message.author),
      text,
      images,
      timestampMs,
    })
    this.groups.set(groupId, existing.slice(-MAX_MESSAGES_PER_GROUP))
  }

  collect(
    groupId: string,
    options: { excludeId?: string, refMsgIdx?: string, refMessageId?: string, maxRecent?: number } = {},
  ): CollectedGroupContext {
    const entries = this.prune(groupId).filter(entry => entry.id !== options.excludeId)
    if (!entries.length)
      return { recent: [], quotedImages: [] }
    let quotedEntry: GroupContextEntry | undefined
    if (options.refMsgIdx || options.refMessageId) {
      for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index]
        if ((options.refMsgIdx && entry.msgIdx === options.refMsgIdx)
          || (options.refMessageId && entry.id === options.refMessageId)) {
          quotedEntry = entry
          break
        }
      }
    }
    const maxRecent = options.maxRecent ?? DEFAULT_MAX_RECENT
    const recentEntries = entries.filter(entry => entry !== quotedEntry).slice(-maxRecent)
    return {
      ...(quotedEntry ? { quoted: formatContextLine(quotedEntry) } : {}),
      recent: recentEntries.map(formatContextLine),
      quotedImages: quotedEntry ? [...quotedEntry.images] : [],
    }
  }

  private prune(groupId: string): GroupContextEntry[] {
    const entries = this.groups.get(groupId)
    if (!entries?.length)
      return []
    const cutoff = this.now() - CONTEXT_TTL_MS
    const fresh = entries.filter(entry => entry.timestampMs >= cutoff)
    if (fresh.length)
      this.groups.set(groupId, fresh)
    else
      this.groups.delete(groupId)
    return fresh
  }
}
