import { Buffer } from 'node:buffer'
import { createHmac, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QQReleaseNotifier, serveReleaseBridge } from '../../../packages/dsh/src/qq/release-notify'
import { createReleaseRelay } from './relay.mjs'

const WEBHOOK_SECRET = 'w'.repeat(40)
const BRIDGE_TOKEN = 'b'.repeat(40)
const RELAY_PATH = '/webhooks/el-bot/release'

const cleanups = []
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    await fn()
  }
})

function sign(secret, timestamp, body) {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex')}`
}

function sampleEvent(overrides = {}) {
  return {
    version: 1,
    eventId: `todo:android:${randomUUID()}`,
    product: 'todo',
    productName: '云待办',
    platform: 'android',
    releaseVersion: 'v0.1.14',
    tag: 'v0.1.14',
    repo: 'YunLeFun/todo',
    channel: 'stable',
    prerelease: false,
    notes: '- 优化小组件排序',
    downloadUrl: 'https://www.yunle.fun/apps/todo',
    publishedAt: '2026-12-30T03:00:00.000Z',
    ...overrides,
  }
}

async function startRelay(socketPath, now = () => Date.now()) {
  const server = createReleaseRelay({
    webhookSecret: WEBHOOK_SECRET,
    bridgeToken: BRIDGE_TOKEN,
    relayPath: RELAY_PATH,
    socketPath,
    now,
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  cleanups.push(() => new Promise(resolve => server.close(resolve)))
  const address = server.address()
  return `http://127.0.0.1:${address.port}`
}

async function postSigned(baseUrl, event, opts = {}) {
  const body = opts.rawBody ?? JSON.stringify(event)
  const timestamp = String(opts.timestamp ?? Math.floor(Date.now() / 1000))
  const signature = opts.signature ?? sign(opts.secret ?? WEBHOOK_SECRET, timestamp, Buffer.from(body))
  return fetch(`${baseUrl}${opts.path ?? RELAY_PATH}`, {
    method: opts.method ?? 'POST',
    headers: {
      'content-type': opts.contentType ?? 'application/json',
      'x-release-timestamp': timestamp,
      'x-release-signature-256': signature,
    },
    body,
  })
}

describe('release-relay', () => {
  it('serves health check and rejects bad method, path, content-type, payload size, and invalid signatures', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'relay-unit-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const fixedNow = Date.parse('2026-12-30T03:00:00.000Z')
    const baseUrl = await startRelay(join(dir, 'missing.sock'), () => fixedNow)
    const nowSec = Math.floor(fixedNow / 1000)

    const health = await fetch(`${baseUrl}${RELAY_PATH}/health`)
    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ ok: true })

    const notFound = await fetch(`${baseUrl}/other`)
    expect(notFound.status).toBe(404)

    const badType = await postSigned(baseUrl, sampleEvent(), { timestamp: nowSec, contentType: 'text/plain' })
    expect(badType.status).toBe(415)

    const tooLarge = await postSigned(baseUrl, null, { timestamp: nowSec, rawBody: 'x'.repeat(33 * 1024) })
    expect(tooLarge.status).toBe(413)

    const staleTs = await postSigned(baseUrl, sampleEvent(), { timestamp: nowSec - 301 })
    expect(staleTs.status).toBe(401)

    const futureTs = await postSigned(baseUrl, sampleEvent(), { timestamp: nowSec + 301 })
    expect(futureTs.status).toBe(401)

    const wrongSecret = await postSigned(baseUrl, sampleEvent(), { timestamp: nowSec, secret: 'x'.repeat(40) })
    expect(wrongSecret.status).toBe(401)

    const tamperedBody = JSON.stringify(sampleEvent({ releaseVersion: 'v9.9.9' }))
    const tamperedSig = sign(WEBHOOK_SECRET, String(nowSec), Buffer.from(JSON.stringify(sampleEvent())))
    const tampered = await postSigned(baseUrl, null, { timestamp: nowSec, rawBody: tamperedBody, signature: tamperedSig })
    expect(tampered.status).toBe(401)

    const badSchema = await postSigned(baseUrl, sampleEvent({ platform: 'invalid' }), { timestamp: nowSec })
    expect(badSchema.status).toBe(400)

    const unavailable = await postSigned(baseUrl, sampleEvent(), { timestamp: nowSec })
    expect(unavailable.status).toBe(503)
    expect(await unavailable.json()).toEqual({ ok: false, error: 'upstream_unavailable' })
  })

  it('forwards signed events over Unix socket to QQReleaseNotifier, batches platforms, and alerts owner on group failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'relay-e2e-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const socketPath = join(dir, 'release-bridge', 'notify.sock')
    const stateFile = join(dir, 'release-notify-state.json')
    const fixedNow = Date.parse('2026-12-30T03:00:00.000Z')
    const nowSec = Math.floor(fixedNow / 1000)

    const sendGroup = vi.fn(async (groupId) => {
      if (groupId === 'group-denied')
        throw Object.assign(new Error('forbidden'), { bizCode: 40034105 })
      return { id: `qq-${randomUUID()}` }
    })
    const sendOwner = vi.fn(async () => ({ id: 'dm-1' }))

    const notifier = new QQReleaseNotifier({
      file: stateFile,
      config: {
        version: 1,
        appId: '102275406',
        owner: 'owner-openid',
        bridgeToken: BRIDGE_TOKEN,
        batchWindowSec: 600,
        products: {
          todo: {
            displayName: '云待办',
            groups: ['group-ok', 'group-denied'],
            downloadHint: '官网 www.yunle.fun/apps/todo',
          },
        },
      },
      now: () => fixedNow,
      bridge: {
        online: () => true,
        isDeploymentPaused: () => false,
        isGroupTakeoverPaused: () => false,
        canChatGroup: () => true,
        reserveGroupQuota: async () => true,
        sendGroup,
        sendOwner,
      },
    })
    await notifier.load()
    const closeBridge = await serveReleaseBridge(socketPath, BRIDGE_TOKEN, notifier)
    cleanups.push(async () => {
      notifier.close()
      closeBridge()
    })

    const baseUrl = await startRelay(socketPath, () => fixedNow)
    const androidEvent = sampleEvent({ eventId: 'todo:android:v0.1.14', platform: 'android', tag: 'v0.1.14' })
    const webEvent = sampleEvent({ eventId: 'todo:web:web-v0.1.14', platform: 'web', releaseVersion: 'web-v0.1.14', tag: 'web-v0.1.14', notes: '- 修复网页端拖拽' })
    const cliEvent = sampleEvent({ eventId: 'todo:cli:cli-v0.1.14', platform: 'cli', releaseVersion: 'cli-v0.1.14', tag: 'cli-v0.1.14' })

    const r1 = await postSigned(baseUrl, androidEvent, { timestamp: nowSec })
    const r2 = await postSigned(baseUrl, webEvent, { timestamp: nowSec })
    const dup = await postSigned(baseUrl, androidEvent, { timestamp: nowSec })
    const cli = await postSigned(baseUrl, cliEvent, { timestamp: nowSec })

    expect(r1.status).toBe(202)
    expect(r2.status).toBe(202)
    expect(dup.status).toBe(200)
    expect(await dup.json()).toEqual({ ok: true, status: 'duplicate' })
    expect(cli.status).toBe(200)
    expect(await cli.json()).toEqual({ ok: true, status: 'ignored', reason: 'platform_filtered' })

    await notifier.flushNow()
    expect(sendGroup).toHaveBeenCalledTimes(2)
    const sentText = sendGroup.mock.calls[0][1]
    expect(sentText).toContain('【云待办】新版本已发布')
    expect(sentText).toContain('Android v0.1.14 · Web v0.1.14')
    expect(sentText).toContain('优化小组件排序')
    expect(sentText).toContain('修复网页端拖拽')
    expect(sentText).toContain('获取更新：官网 www.yunle.fun/apps/todo')

    expect(sendOwner).toHaveBeenCalledTimes(1)
    expect(sendOwner.mock.calls[0][0]).toContain('40034105')
  })
})
