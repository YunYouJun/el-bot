import { Buffer } from 'node:buffer'
import { describe, expect, it, vi } from 'vitest'
import {
  inspectWecomMessage,
  normalizeWecomMessage,
  parseWecomRichMessage,
  parseWecomTemplateCardEvent,
} from './normalize'
import {
  downloadWecomFile,
  replyOnWecom,
  replyStreamOnWecom,
  replyTemplateCardOnWecom,
  updateTemplateCardOnWecom,
} from './reply'

function textFrame(overrides: Record<string, unknown> = {}) {
  return {
    cmd: 'aibot_msg_callback',
    headers: { req_id: 'req-1' },
    body: {
      msgid: 'msg-1',
      aibotid: 'bot-1',
      chattype: 'single',
      from: { userid: 'user-1' },
      msgtype: 'text',
      text: { content: 'hello' },
      ...overrides,
    },
  }
}

describe('normalizeWecomMessage', () => {
  it('maps a single-chat text callback to a dm payload', () => {
    expect(normalizeWecomMessage(textFrame())).toEqual({
      source: 'wecom',
      text: 'hello',
      sender: { id: 'user-1' },
      chat: { type: 'dm' },
      msg: { id: 'msg-1' },
    })
  })

  it('maps a group text callback and keeps sender name when WeCom provides it', () => {
    expect(normalizeWecomMessage(textFrame({
      msgid: 'msg-2',
      chattype: 'group',
      chatid: 'chat-9',
      from: { userid: 'user-2', name: 'Ada' },
      text: { content: '@Bot hello' },
    }))).toEqual({
      source: 'wecom',
      text: '@Bot hello',
      sender: { id: 'user-2', name: 'Ada' },
      chat: { type: 'group', id: 'chat-9' },
      msg: { id: 'msg-2' },
    })
  })

  it('omits sender name and group id when they are blank', () => {
    expect(normalizeWecomMessage(textFrame({
      chattype: 'group',
      chatid: '',
      from: { userid: 'user-1', name: '   ' },
    }))).toEqual({
      source: 'wecom',
      text: 'hello',
      sender: { id: 'user-1' },
      chat: { type: 'group' },
      msg: { id: 'msg-1' },
    })
  })

  it.each([
    ['image', { msgtype: 'image', image: { url: 'https://example.invalid/a', aeskey: 'k' } }, 'unsupported-type'],
    ['mixed', { msgtype: 'mixed', mixed: { msg_item: [] } }, 'unsupported-type'],
    ['voice', { msgtype: 'voice', voice: { content: 'transcribed' } }, 'unsupported-type'],
    ['file', { msgtype: 'file', file: { url: 'https://example.invalid/f' } }, 'unsupported-type'],
    ['video', { msgtype: 'video', video: { url: 'https://example.invalid/v' } }, 'unsupported-type'],
    ['empty text', { text: { content: '   ' } }, 'empty-text'],
    ['non-user', { compat_info: { source: 'ai_assistant' } }, 'non-user'],
  ] as const)('ignores %s', (_label, patch, reason) => {
    const frame = textFrame(patch)
    expect(normalizeWecomMessage(frame)).toBeUndefined()
    expect(inspectWecomMessage(frame)).toMatchObject({ action: 'ignore', ignored: { reason } })
  })

  it('skips event callbacks, including enter_chat and disconnect', () => {
    expect(normalizeWecomMessage({
      cmd: 'aibot_event_callback',
      headers: { req_id: 'req-event' },
      body: {
        msgid: 'evt-1',
        msgtype: 'event',
        from: { userid: 'user-1' },
        event: { eventtype: 'enter_chat' },
      },
    })).toBeUndefined()
    expect(inspectWecomMessage({
      cmd: 'aibot_event_callback',
      body: { msgtype: 'event', event: { eventtype: 'disconnected_event' } },
    })).toEqual({ action: 'skip' })
  })
})

describe('replyOnWecom', () => {
  it('keeps the request identity and completes a stream reply through the SDK', async () => {
    const replyStream = vi.fn().mockResolvedValue({ errcode: 0 })
    const frame = { headers: { req_id: 'original-request' } }
    await replyOnWecom({ replyStream }, frame, 'pong')
    expect(replyStream).toHaveBeenCalledExactlyOnceWith(frame, expect.any(String), 'pong', true)
  })

  it('does not leak SDK error details', async () => {
    const replyStream = vi.fn().mockRejectedValue(new Error('private-secret'))
    await expect(replyOnWecom({ replyStream }, { headers: { req_id: 'request' } }, 'pong')).rejects.toThrow('WeCom message reply failed')
  })

  it('preserves the reply acknowledgement code without exposing its body', async () => {
    const replyStream = vi.fn().mockRejectedValue({ errcode: 846607, errmsg: 'private-response-body' })
    await expect(replyOnWecom({ replyStream }, { headers: { req_id: 'request' } }, 'pong')).rejects.toMatchObject({
      code: 846607,
      message: 'WeCom message reply failed (code 846607)',
    })
  })

  it('wraps stream, template card, update, and download SDK helpers without leaking secrets', async () => {
    const frame = { headers: { req_id: 'req-card' } }
    const card = { card_type: 'button_interaction', task_id: 'task_1' }
    const replyStream = vi.fn().mockResolvedValue({ errcode: 0 })
    const replyTemplateCard = vi.fn().mockResolvedValue({ errcode: 0 })
    const updateTemplateCard = vi.fn().mockRejectedValue({ errcode: 40001, errmsg: 'secret-body' })
    const downloadFile = vi.fn().mockResolvedValue({ buffer: Buffer.from('ok'), filename: 'shot.png' })

    await replyStreamOnWecom({ replyStream }, frame, 'stream-1', 'progress', false)
    expect(replyStream).toHaveBeenCalledWith(frame, 'stream-1', 'progress', false)

    await replyTemplateCardOnWecom({ replyTemplateCard }, frame, card)
    expect(replyTemplateCard).toHaveBeenCalledWith(frame, card)

    await expect(updateTemplateCardOnWecom({ updateTemplateCard }, frame, card)).rejects.toMatchObject({
      code: 40001,
      message: 'WeCom message update failed (code 40001)',
    })

    const file = await downloadWecomFile({ downloadFile }, 'https://example.invalid/shot.png', 'aes-secret')
    expect(file.filename).toBe('shot.png')
    expect(file.buffer.toString()).toBe('ok')
    expect(downloadFile).toHaveBeenCalledWith('https://example.invalid/shot.png', 'aes-secret')

    const badDownload = vi.fn().mockRejectedValue(new Error('aes-secret-leaked'))
    await expect(downloadWecomFile({ downloadFile: badDownload }, 'https://example.invalid/x', 'aes-secret')).rejects.toThrow(/^WeCom media download failed$/)
  })
})

describe('parseWecomRichMessage', () => {
  it('parses image, file, voice, mixed media, and quote payloads', () => {
    expect(parseWecomRichMessage(textFrame({
      msgtype: 'image',
      image: { url: 'https://example.invalid/a.png', aeskey: 'k1' },
      quote: { msgtype: 'text', text: { content: 'quoted bug' } },
    }))).toMatchObject({
      source: 'wecom',
      msgtype: 'image',
      text: '',
      attachments: [{ kind: 'image', url: 'https://example.invalid/a.png', aeskey: 'k1' }],
      quote: { msgtype: 'text', text: 'quoted bug', attachments: [] },
      reqId: 'req-1',
    })

    expect(parseWecomRichMessage(textFrame({
      msgtype: 'mixed',
      mixed: {
        msg_item: [
          { msgtype: 'text', text: { content: '#todo fix login' } },
          { msgtype: 'image', image: { url: 'https://example.invalid/b.png', aeskey: 'k2' } },
        ],
      },
      quote: {
        msgtype: 'mixed',
        mixed: {
          msg_item: [
            { msgtype: 'text', text: { content: 'user report' } },
            { msgtype: 'file', file: { url: 'https://example.invalid/log.txt', filename: 'log.txt' } },
          ],
        },
      },
    }))).toMatchObject({
      msgtype: 'mixed',
      text: '#todo fix login',
      attachments: [{ kind: 'image', url: 'https://example.invalid/b.png', aeskey: 'k2' }],
      quote: {
        msgtype: 'mixed',
        text: 'user report',
        attachments: [{ kind: 'file', url: 'https://example.invalid/log.txt', filename: 'log.txt' }],
      },
    })

    expect(parseWecomRichMessage(textFrame({
      msgtype: 'voice',
      voice: { content: 'check checkout button' },
    }))).toMatchObject({
      msgtype: 'voice',
      text: 'check checkout button',
      attachments: [],
    })

    expect(parseWecomRichMessage(textFrame({
      msgtype: 'file',
      file: { url: 'https://example.invalid/trace.json', aeskey: 'k3', filename: 'trace.json' },
    }))).toMatchObject({
      msgtype: 'file',
      attachments: [{ kind: 'file', url: 'https://example.invalid/trace.json', aeskey: 'k3', filename: 'trace.json' }],
    })
  })

  it('supports defensive fallback for unknown merged-forward shapes and rejects empty payloads', () => {
    expect(parseWecomRichMessage(textFrame({
      msgtype: 'merged_forward',
      text: undefined,
      items: [{ text: { content: 'line 1' } }, { content: 'line 2' }],
    }))).toMatchObject({
      msgtype: 'unknown',
      text: 'line 1\nline 2',
    })
    expect(parseWecomRichMessage(textFrame({ msgtype: 'text', text: { content: '   ' } }))).toBeUndefined()
    expect(parseWecomRichMessage(textFrame({ compat_info: { source: 'ai_assistant' } }))).toBeUndefined()
  })
})

describe('parseWecomTemplateCardEvent', () => {
  it('parses template_card_event callbacks cleanly', () => {
    expect(parseWecomTemplateCardEvent({
      cmd: 'aibot_event_callback',
      headers: { req_id: 'evt-req-1' },
      body: {
        msgid: 'evt-1',
        chattype: 'group',
        chatid: 'grp-1',
        from: { userid: 'user-1', corpid: 'corp-1' },
        msgtype: 'event',
        event: {
          eventtype: 'template_card_event',
          event_key: 'approve:task-123',
          task_id: 'card-task-123',
        },
      },
    })).toEqual({
      source: 'wecom',
      msgId: 'evt-1',
      reqId: 'evt-req-1',
      eventKey: 'approve:task-123',
      taskId: 'card-task-123',
      sender: { id: 'user-1', corpid: 'corp-1' },
      chat: { type: 'group', id: 'grp-1' },
    })
  })
})
