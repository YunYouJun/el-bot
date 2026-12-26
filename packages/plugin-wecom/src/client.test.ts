import type { IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { WecomBridge } from './client'

interface RecordedRequest {
  method: string
  url: string
  headers: IncomingMessage['headers']
  body: string
}

const cleanup: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

function track(close: () => Promise<void> | void) {
  cleanup.push(close)
}

async function webhookServer() {
  const requests: RecordedRequest[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push({
      method: req.method ?? '',
      url: req.url ?? '',
      headers: req.headers,
      body,
    })
    const status = req.url === '/fail' ? 500 : 204
    res.writeHead(status)
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  track(() => new Promise<void>(resolve => server.close(() => resolve())))
  const port = (server.address() as AddressInfo).port
  return {
    requests,
    url: `http://127.0.0.1:${port}/grok/wecom-inbound`,
    failUrl: `http://127.0.0.1:${port}/fail`,
  }
}

async function wecomSocket() {
  const sockets: import('ws').WebSocket[] = []
  const frames: unknown[] = []
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(wss, 'listening')
  track(() => new Promise<void>(resolve => wss.close(() => resolve())))
  wss.on('connection', (socket) => {
    sockets.push(socket)
    socket.on('error', () => {})
    socket.on('message', (data) => {
      frames.push(JSON.parse(data.toString()))
    })
  })
  const port = (wss.address() as AddressInfo).port
  return {
    frames,
    url: `ws://127.0.0.1:${port}`,
    async send(frame: unknown) {
      await vi.waitFor(() => expect(sockets.length).toBeGreaterThan(0))
      sockets[0]?.send(JSON.stringify(frame))
    },
  }
}

function textCallback(overrides: Record<string, unknown> = {}) {
  return {
    cmd: 'aibot_msg_callback',
    headers: { req_id: 'server-req' },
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

async function ackSubscribe(gateway: Awaited<ReturnType<typeof wecomSocket>>) {
  await vi.waitFor(() => {
    expect(gateway.frames.some(frame => isRecord(frame) && frame.cmd === 'aibot_subscribe')).toBe(true)
  })
  const subscribe = gateway.frames.find(frame => isRecord(frame) && frame.cmd === 'aibot_subscribe')
  if (!isRecord(subscribe) || !isRecord(subscribe.headers))
    throw new Error('missing subscribe frame')
  await gateway.send({
    headers: { req_id: subscribe.headers.req_id },
    errcode: 0,
    errmsg: 'ok',
  })
  return subscribe
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

describe('wecom bridge', () => {
  it('preserves a rejected SDK acknowledgement code without exposing its response body', async () => {
    const gateway = await wecomSocket()
    const onReady = vi.fn()
    const bridge = new WecomBridge({
      botId: 'fake-bot',
      secret: 'fake-secret',
      wsUrl: gateway.url,
      maxReconnectAttempts: 0,
      onReady,
    })
    track(() => bridge.stop())
    bridge.start()
    await ackSubscribe(gateway)
    await vi.waitFor(() => expect(onReady).toHaveBeenCalledTimes(1))
    const result = bridge.sendMessage('owner', 'hello').catch((error: unknown) => error)
    await vi.waitFor(() => expect(gateway.frames.some(frame => isRecord(frame) && frame.cmd === 'aibot_send_msg')).toBe(true))
    const send = gateway.frames.find(frame => isRecord(frame) && frame.cmd === 'aibot_send_msg')
    if (!isRecord(send))
      throw new Error('Missing SDK send frame')
    await gateway.send({ headers: send.headers, errcode: 846607, errmsg: 'private-response-body' })
    const error = await result
    expect(error).toMatchObject({ code: 846607, message: 'WeCom message send failed (code 846607)' })
    expect(String(error)).not.toContain('private-response-body')
  })

  it('receives and deduplicates text without an outbound webhook', async () => {
    const gateway = await wecomSocket()
    const onInbound = vi.fn()
    const fetchImpl = vi.fn()
    const bridge = new WecomBridge({
      botId: 'your-bot-id',
      secret: 'your-bot-secret',
      wsUrl: gateway.url,
      maxReconnectAttempts: 0,
      fetchImpl,
      onInbound,
    })
    track(() => bridge.stop())
    bridge.start()
    await ackSubscribe(gateway)
    await gateway.send(textCallback())
    await gateway.send(textCallback())
    await vi.waitFor(() => expect(onInbound).toHaveBeenCalledTimes(1))
    expect(onInbound).toHaveBeenCalledWith(expect.objectContaining({ text: 'hello', msg: { id: 'msg-1' } }))
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reports local-handler failures and allows the message to be retried', async () => {
    const gateway = await wecomSocket()
    const errors: string[] = []
    const onInbound = vi.fn().mockRejectedValueOnce(new Error('private-handler-secret')).mockResolvedValue(undefined)
    const bridge = new WecomBridge({
      botId: 'your-bot-id',
      secret: 'your-bot-secret',
      wsUrl: gateway.url,
      maxReconnectAttempts: 0,
      onInbound,
      onError: error => errors.push(error.message),
    })
    track(() => bridge.stop())
    bridge.start()
    await ackSubscribe(gateway)
    await gateway.send(textCallback())
    await vi.waitFor(() => expect(errors).toEqual(['Failed to handle msg-1']))
    await gateway.send(textCallback())
    await vi.waitFor(() => expect(onInbound).toHaveBeenCalledTimes(2))
  })

  it('subscribes with bot credentials and posts the normalized text message', async () => {
    const http = await webhookServer()
    const gateway = await wecomSocket()
    const inbound: unknown[] = []
    const bridge = new WecomBridge({
      botId: 'your-bot-id',
      secret: 'super-secret-value',
      wsUrl: gateway.url,
      webhookUrl: http.url,
      webhookAuthHeader: 'Authorization',
      webhookAuthValue: 'Bearer REPLACE_WITH_ROUTINE_KEY',
      heartbeatIntervalMs: 60_000,
      maxReconnectAttempts: 0,
      webhookRetries: 0,
      onInbound: payload => inbound.push(payload),
    })
    track(() => bridge.stop())
    bridge.start()

    const subscribe = await ackSubscribe(gateway)
    expect(subscribe).toMatchObject({
      cmd: 'aibot_subscribe',
      body: { bot_id: 'your-bot-id', secret: 'super-secret-value' },
    })

    await gateway.send(textCallback())
    await vi.waitFor(() => expect(http.requests).toHaveLength(1))

    const expected = {
      source: 'wecom',
      text: 'hello',
      sender: { id: 'user-1' },
      chat: { type: 'dm' },
      msg: { id: 'msg-1' },
    }
    expect(http.requests[0]).toMatchObject({
      method: 'POST',
      url: '/grok/wecom-inbound',
      body: JSON.stringify(expected),
    })
    expect(http.requests[0]?.headers.authorization).toBe('Bearer REPLACE_WITH_ROUTINE_KEY')
    expect(http.requests[0]?.headers['content-type']).toBe('application/json')
    expect(http.requests[0]?.body).not.toContain('super-secret-value')
    expect(inbound).toEqual([expected])
  })

  it('posts group text with sender name and a custom auth header', async () => {
    const http = await webhookServer()
    const gateway = await wecomSocket()
    const bridge = new WecomBridge({
      botId: 'your-bot-id',
      secret: 'your-bot-secret',
      wsUrl: gateway.url,
      webhookUrl: http.url,
      webhookAuthHeader: 'X-Grok-Routine-Key',
      webhookAuthValue: 'REPLACE_WITH_ROUTINE_KEY',
      heartbeatIntervalMs: 60_000,
      maxReconnectAttempts: 0,
      webhookRetries: 0,
    })
    track(() => bridge.stop())
    bridge.start()
    await ackSubscribe(gateway)
    await gateway.send(textCallback({
      msgid: 'msg-2',
      chattype: 'group',
      chatid: 'chat-9',
      from: { userid: 'user-2', name: 'Ada' },
      text: { content: '@Bot hello' },
    }))
    await vi.waitFor(() => expect(http.requests).toHaveLength(1))
    expect(http.requests[0]?.headers['x-grok-routine-key']).toBe('REPLACE_WITH_ROUTINE_KEY')
    expect(JSON.parse(http.requests[0]?.body ?? '')).toEqual({
      source: 'wecom',
      text: '@Bot hello',
      sender: { id: 'user-2', name: 'Ada' },
      chat: { type: 'group', id: 'chat-9' },
      msg: { id: 'msg-2' },
    })
  })

  it('does not post image, voice, events, or a duplicate msgid', async () => {
    const http = await webhookServer()
    const gateway = await wecomSocket()
    const ignored: string[] = []
    const bridge = new WecomBridge({
      botId: 'your-bot-id',
      secret: 'your-bot-secret',
      wsUrl: gateway.url,
      webhookUrl: http.url,
      webhookAuthValue: 'Bearer REPLACE_WITH_ROUTINE_KEY',
      heartbeatIntervalMs: 60_000,
      maxReconnectAttempts: 0,
      webhookRetries: 0,
      onIgnored: message => ignored.push(`${message.msgtype}:${message.reason}`),
    })
    track(() => bridge.stop())
    bridge.start()
    await ackSubscribe(gateway)
    await gateway.send(textCallback())
    await gateway.send(textCallback())
    await gateway.send({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'img' },
      body: {
        msgid: 'img-1',
        chattype: 'single',
        from: { userid: 'user-1' },
        msgtype: 'image',
        image: { url: 'https://example.invalid/a.png', aeskey: 'key' },
      },
    })
    await gateway.send({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'voice' },
      body: {
        msgid: 'voice-1',
        chattype: 'single',
        from: { userid: 'user-1' },
        msgtype: 'voice',
        voice: { content: 'transcribed but ignored' },
      },
    })
    await gateway.send({
      cmd: 'aibot_event_callback',
      headers: { req_id: 'event' },
      body: {
        msgid: 'evt-1',
        msgtype: 'event',
        from: { userid: 'user-1' },
        event: { eventtype: 'enter_chat' },
      },
    })
    await vi.waitFor(() => {
      expect(ignored).toEqual([
        'image:unsupported-type',
        'voice:unsupported-type',
      ])
      expect(http.requests).toHaveLength(1)
    })
    expect(http.requests[0]?.body).toContain('"text":"hello"')
  })

  it('reports a failed webhook without a live WeCom call', async () => {
    const http = await webhookServer()
    const gateway = await wecomSocket()
    const errors: string[] = []
    const bridge = new WecomBridge({
      botId: 'your-bot-id',
      secret: 'your-bot-secret',
      wsUrl: gateway.url,
      webhookUrl: http.failUrl,
      webhookAuthValue: 'Bearer REPLACE_WITH_ROUTINE_KEY',
      heartbeatIntervalMs: 60_000,
      maxReconnectAttempts: 0,
      webhookRetries: 0,
      onError: error => errors.push(error.message),
    })
    track(() => bridge.stop())
    bridge.start()
    await ackSubscribe(gateway)
    await gateway.send(textCallback({ msgid: 'msg-fail' }))
    await vi.waitFor(() => expect(errors).toContain('Failed to forward msg-fail: Grok webhook responded 500'))
    expect(http.requests[0]?.method).toBe('POST')
  })

  it('sends ping heartbeats after subscribe', async () => {
    const http = await webhookServer()
    const gateway = await wecomSocket()
    const bridge = new WecomBridge({
      botId: 'your-bot-id',
      secret: 'your-bot-secret',
      wsUrl: gateway.url,
      webhookUrl: http.url,
      webhookAuthValue: 'Bearer REPLACE_WITH_ROUTINE_KEY',
      heartbeatIntervalMs: 30,
      maxReconnectAttempts: 0,
      webhookRetries: 0,
    })
    track(() => bridge.stop())
    bridge.start()
    await ackSubscribe(gateway)
    await vi.waitFor(() => {
      expect(gateway.frames.some(frame => isRecord(frame) && frame.cmd === 'ping')).toBe(true)
    })
    expect(http.requests).toHaveLength(0)
  })

  it('delivers rich media messages, template card events, and sends template cards', async () => {
    const gateway = await wecomSocket()
    const richMessages: unknown[] = []
    const cardEvents: unknown[] = []
    const onReady = vi.fn()
    const bridge = new WecomBridge({
      botId: 'rich-bot',
      secret: 'rich-secret',
      wsUrl: gateway.url,
      maxReconnectAttempts: 0,
      onReady,
      onRichMessage: (msg, handle) => {
        richMessages.push({ msg, hasCard: typeof handle.replyTemplateCard === 'function', hasDownload: typeof handle.downloadFile === 'function' })
      },
      onTemplateCardEvent: (evt, handle) => {
        cardEvents.push({ evt, hasUpdate: typeof handle.updateTemplateCard === 'function' })
      },
    })
    track(() => bridge.stop())
    bridge.start()
    await ackSubscribe(gateway)
    await vi.waitFor(() => expect(onReady).toHaveBeenCalledTimes(1))
    expect(bridge.connected).toBe(true)
    expect(bridge.lastHeartbeatAt).toBeDefined()

    await gateway.send({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'req-rich' },
      body: {
        msgid: 'rich-1',
        chattype: 'single',
        from: { userid: 'user-1' },
        msgtype: 'mixed',
        mixed: {
          msg_item: [
            { msgtype: 'text', text: { content: 'bug report' } },
            { msgtype: 'image', image: { url: 'https://example.invalid/img.png', aeskey: 'k' } },
          ],
        },
        quote: { msgtype: 'text', text: { content: 'original msg' } },
      },
    })
    await gateway.send({
      cmd: 'aibot_event_callback',
      headers: { req_id: 'req-evt' },
      body: {
        msgid: 'evt-card-1',
        chattype: 'single',
        from: { userid: 'user-1' },
        msgtype: 'event',
        event: { eventtype: 'template_card_event', event_key: 'approve:t1', task_id: 'ct1' },
      },
    })

    await vi.waitFor(() => {
      expect(richMessages).toHaveLength(1)
      expect(cardEvents).toHaveLength(1)
    })
    expect(richMessages[0]).toMatchObject({
      hasCard: true,
      hasDownload: true,
      msg: {
        msgtype: 'mixed',
        text: 'bug report',
        attachments: [{ kind: 'image', url: 'https://example.invalid/img.png', aeskey: 'k' }],
        quote: { msgtype: 'text', text: 'original msg' },
      },
    })
    expect(cardEvents[0]).toMatchObject({
      hasUpdate: true,
      evt: { eventKey: 'approve:t1', taskId: 'ct1', sender: { id: 'user-1' } },
    })

    const sendPromise = bridge.sendTemplateCard('user-1', { card_type: 'text_notice', main_title: { title: 'Done' } })
    await vi.waitFor(() => expect(gateway.frames.some(f => isRecord(f) && f.cmd === 'aibot_send_msg')).toBe(true))
    const sendFrame = gateway.frames.find(f => isRecord(f) && f.cmd === 'aibot_send_msg')
    if (!isRecord(sendFrame))
      throw new Error('missing send frame')
    expect(sendFrame.body).toMatchObject({ msgtype: 'template_card', template_card: { card_type: 'text_notice' } })
    await gateway.send({ headers: sendFrame.headers, errcode: 0, errmsg: 'ok' })
    await sendPromise
  })
})
