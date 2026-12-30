import type { ReleaseNotifyConfig, ReleaseNotifyEvent } from './release-notify'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  formatReleaseNotification,
  loadReleaseNotifyConfig,
  QQReleaseNotifier,
  releaseNotifyButton,
  serveReleaseBridge,
  validateReleaseEvent,
} from './release-notify'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

const TOKEN = 'b'.repeat(40)

function makeConfig(overrides: Partial<ReleaseNotifyConfig> = {}): ReleaseNotifyConfig {
  return {
    version: 1,
    appId: '102275406',
    owner: 'owner-openid',
    bridgeToken: TOKEN,
    batchWindowSec: 600,
    maxDeferSec: 1800,
    notifyOwnerOnFailure: true,
    products: {
      todo: {
        displayName: '云待办',
        groups: ['group-a', 'group-b'],
        downloadHint: '官网 www.yunle.fun/apps/todo',
      },
      pad: {
        displayName: '云栈',
        groups: ['group-a'],
      },
    },
    ...overrides,
  }
}

function makeEvent(overrides: Partial<ReleaseNotifyEvent> = {}): ReleaseNotifyEvent {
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
    notes: '- 新增批量完成提醒\n- 修复小组件返回路径',
    downloadUrl: 'https://www.yunle.fun/apps/todo',
    publishedAt: '2026-12-30T03:00:00.000Z',
    ...overrides,
  }
}

async function setup(overrides: {
  config?: Partial<ReleaseNotifyConfig>
  online?: boolean
  deploymentPaused?: boolean
  takeoverGroups?: string[]
  unavailableGroups?: string[]
  reserveGroupQuota?: (groupId: string) => Promise<boolean>
  sendGroup?: (groupId: string, text: string) => Promise<unknown>
  sendOwner?: (text: string) => Promise<unknown>
  startTime?: number
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'release-notify-'))
  dirs.push(dir)
  const file = join(dir, 'release-notify-state.json')
  let time = overrides.startTime ?? Date.parse('2026-12-30T03:00:00.000Z')
  const state = {
    online: overrides.online ?? true,
    deploymentPaused: overrides.deploymentPaused ?? false,
    takeoverGroups: new Set(overrides.takeoverGroups ?? []),
    unavailableGroups: new Set(overrides.unavailableGroups ?? []),
  }
  const reserveGroupQuota = vi.fn(overrides.reserveGroupQuota ?? (async () => true))
  const sendGroup = vi.fn(overrides.sendGroup ?? (async () => ({ id: `qq-${randomUUID()}` })))
  const sendOwner = vi.fn(overrides.sendOwner ?? (async () => ({ id: `dm-${randomUUID()}` })))
  const onWarn = vi.fn()
  const config = makeConfig(overrides.config)
  const makeNotifier = () => new QQReleaseNotifier({
    file,
    config,
    timezone: 'Asia/Shanghai',
    now: () => time,
    deferRetryMs: 60_000,
    bridge: {
      online: () => state.online,
      isDeploymentPaused: () => state.deploymentPaused,
      isGroupTakeoverPaused: groupId => state.takeoverGroups.has(groupId),
      canChatGroup: groupId => !state.unavailableGroups.has(groupId),
      reserveGroupQuota,
      sendGroup,
      sendOwner,
      resolveGroupName: groupId => groupId === 'group-a' ? '云乐坊内测群' : undefined,
      onWarn,
    },
  })
  const notifier = makeNotifier()
  await notifier.load()
  return {
    dir,
    file,
    state,
    config,
    notifier,
    makeNotifier,
    reserveGroupQuota,
    sendGroup,
    sendOwner,
    onWarn,
    now: () => time,
    advance: (ms: number) => { time += ms },
  }
}

function postSocket(socketPath: string, path: string, token: string, body: string, contentType = 'application/json') {
  return new Promise<{ status: number, body: string }>((resolve, reject) => {
    const req = request({
      socketPath,
      method: 'POST',
      path,
      headers: {
        'content-type': contentType,
        'x-release-bridge-token': token,
      },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', chunk => chunks.push(Buffer.from(chunk)))
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

describe('validateReleaseEvent', () => {
  it('accepts valid events and rejects malformed or unexpected payloads', () => {
    expect(validateReleaseEvent(makeEvent()).ok).toBe(true)
    expect(validateReleaseEvent({ ...makeEvent(), extra: true }).ok).toBe(false)
    expect(validateReleaseEvent({ ...makeEvent(), product: 'BAD_KEY' }).ok).toBe(false)
    expect(validateReleaseEvent({ ...makeEvent(), downloadUrl: 'http://insecure.example/app' }).ok).toBe(false)
    expect(validateReleaseEvent({ ...makeEvent(), publishedAt: 'not-a-date' }).ok).toBe(false)
  })
})

describe('loadReleaseNotifyConfig', () => {
  it('returns undefined when absent and enforces 0600 permissions and identity matching', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'release-cfg-'))
    dirs.push(dir)
    const file = join(dir, 'release-notify.json')
    expect(await loadReleaseNotifyConfig(file, '102275406', 'owner-openid')).toBeUndefined()

    await writeFile(file, JSON.stringify(makeConfig()), { mode: 0o644 })
    await chmod(file, 0o644)
    await expect(loadReleaseNotifyConfig(file, '102275406', 'owner-openid')).rejects.toThrow('Unsafe')

    await chmod(file, 0o600)
    const loaded = await loadReleaseNotifyConfig(file, '102275406', 'owner-openid')
    expect(loaded?.products.todo?.groups).toEqual(['group-a', 'group-b'])
    await expect(loadReleaseNotifyConfig(file, '999', 'owner-openid')).rejects.toThrow('mismatch')

    // Empty products and empty group arrays are valid for initial chat-based binding.
    await writeFile(file, JSON.stringify(makeConfig({ products: { todo: { displayName: '云待办', groups: [] } } })), { mode: 0o600 })
    const emptyLoaded = await loadReleaseNotifyConfig(file, '102275406', 'owner-openid')
    expect(emptyLoaded?.products.todo?.groups).toEqual([])
  })
})

describe('formatReleaseNotification', () => {
  it('renders single and merged multi-platform releases cleanly with QQ sanitization', () => {
    const single = formatReleaseNotification(
      { displayName: '云待办', downloadHint: '官网 www.yunle.fun/apps/todo' },
      [makeEvent({
        notes: '<!-- hidden -->\n## 更新内容\n- **修复** [查看详情](https://github.com/YunLeFun/todo/releases) `bug` <qqbot-at-everyone /> @all 裸链接 https://evil.example/x',
      })],
    )
    expect(single).toContain('【云待办】Android v0.1.14 已发布')
    expect(single).not.toContain('<!--')
    expect(single).not.toContain('https://')
    expect(single).not.toContain('<qqbot-')
    expect(single).not.toContain('@all')
    expect(single).toContain('＠all')
    expect(single).toContain('修复 查看详情 bug')
    expect(single).toContain('获取更新：官网 www.yunle.fun/apps/todo')

    const merged = formatReleaseNotification(
      { displayName: '云待办' },
      [
        makeEvent({ platform: 'android', releaseVersion: 'v0.1.14', tag: 'v0.1.14', notes: '- 统一拖拽排序\n- 优化安卓小组件' }),
        makeEvent({ platform: 'web', releaseVersion: 'web-v0.1.14', tag: 'web-v0.1.14', notes: '- 统一拖拽排序\n- 修复网页端弹窗' }),
        makeEvent({ platform: 'ios', channel: 'testflight', releaseVersion: '1.0', build: '29', tag: undefined, notes: '- 新增锁屏小组件' }),
        makeEvent({ platform: 'windows', releaseVersion: '0.3.8.0', tag: 'windows-v0.3.8', notes: '- 优化高分屏显示' }),
      ],
    )
    expect(merged).toContain('【云待办】新版本已发布')
    expect(merged).toContain('本次更新：Android v0.1.14 · Web v0.1.14 · iOS TestFlight 1.0 (29) · Windows v0.3.8')
    expect(merged.match(/统一拖拽排序/gu)?.length).toBe(1)
    expect(merged).toContain('获取更新：www.yunle.fun/apps/todo')
  })

  it('truncates oversized notes line-safely to 1200 chars while preserving header and footer', () => {
    const longNotes = Array.from({ length: 80 }, (_, idx) => `- 第 ${idx + 1} 项优化说明，包含一些较长的跨端细节描述内容用于测试截断`).join('\n')
    const rendered = formatReleaseNotification(
      { displayName: '云待办', downloadHint: '官网 www.yunle.fun/apps/todo' },
      [makeEvent({ notes: longNotes })],
    )
    expect(Array.from(rendered).length).toBeLessThanOrEqual(1200)
    expect(rendered.startsWith('【云待办】Android v0.1.14 已发布')).toBe(true)
    expect(rendered.endsWith('获取更新：官网 www.yunle.fun/apps/todo')).toBe(true)
    expect(rendered).toContain('…')
  })
})

describe('release notifier', () => {
  it('filters unconfigured products, cli/npm platforms, and prereleases by default', async () => {
    const f = await setup()
    expect(await f.notifier.ingest(makeEvent({ product: 'unknown' }))).toMatchObject({ ok: true, status: 'ignored', reason: 'unconfigured_product' })
    expect(await f.notifier.ingest(makeEvent({ platform: 'cli' }))).toMatchObject({ ok: true, status: 'ignored', reason: 'platform_filtered' })
    expect(await f.notifier.ingest(makeEvent({ platform: 'npm' }))).toMatchObject({ ok: true, status: 'ignored', reason: 'platform_filtered' })
    expect(await f.notifier.ingest(makeEvent({ prerelease: true }))).toMatchObject({ ok: true, status: 'ignored', reason: 'prerelease_filtered' })
    f.notifier.close()
  })

  it('batches same-product multi-platform events, keeps products separate, and deduplicates eventId', async () => {
    const f = await setup()
    const e1 = makeEvent({ eventId: 'todo:android:v0.1.14', platform: 'android', tag: 'v0.1.14' })
    const e2 = makeEvent({ eventId: 'todo:web:web-v0.1.14', platform: 'web', releaseVersion: 'web-v0.1.14', tag: 'web-v0.1.14' })
    const e3 = makeEvent({ eventId: 'pad:macos:macos-v1.0.4', product: 'pad', productName: '云栈', platform: 'macos', releaseVersion: 'macos-v1.0.4', tag: 'macos-v1.0.4' })

    const r1 = await f.notifier.ingest(e1)
    const r2 = await f.notifier.ingest(e2)
    const dup = await f.notifier.ingest(e1)
    const r3 = await f.notifier.ingest(e3)

    expect(r1).toMatchObject({ ok: true, status: 'queued' })
    expect(r2).toMatchObject({ ok: true, status: 'queued' })
    expect(r1.ok && r2.ok && r1.status === 'queued' && r2.status === 'queued' && r1.batchId === r2.batchId).toBe(true)
    expect(dup).toEqual({ ok: true, status: 'duplicate' })
    expect(r3).toMatchObject({ ok: true, status: 'queued' })
    expect(r1.ok && r3.ok && r1.status === 'queued' && r3.status === 'queued' && r1.batchId !== r3.batchId).toBe(true)

    await f.notifier.flushNow()
    // todo -> 2 groups (merged into 1 message per group), pad -> 1 group
    expect(f.sendGroup).toHaveBeenCalledTimes(3)
    const todoCall = f.sendGroup.mock.calls.find(call => call[1].includes('【云待办】'))
    expect(todoCall?.[1]).toContain('Android v0.1.14 · Web v0.1.14')
    f.notifier.close()
  })

  it('recovers queued batches after restart and converts crashed pending deliveries to unknown without resending', async () => {
    const f = await setup()
    const queued = await f.notifier.ingest(makeEvent({ eventId: 'todo:android:v0.2.0', tag: 'v0.2.0' }))
    expect(queued).toMatchObject({ ok: true, status: 'queued' })
    f.notifier.close()

    // Inject a crashed pending delivery directly into the persisted state file.
    const saved = JSON.parse(await readFile(f.file, 'utf8'))
    saved.batches[0].deliveries['group-a'] = { status: 'pending', updatedAt: f.now() }
    await writeFile(f.file, `${JSON.stringify(saved)}\n`, { mode: 0o600 })

    const restarted = f.makeNotifier()
    await restarted.load()
    await restarted.flushNow()

    expect(f.sendGroup).toHaveBeenCalledTimes(1)
    expect(f.sendGroup).toHaveBeenCalledWith('group-b', expect.any(String))
    expect(f.sendOwner).toHaveBeenCalledTimes(1)
    expect(f.sendOwner.mock.calls[0]?.[0]).toContain('投递结果未知，未自动重发')
    restarted.close()
  })

  it('defers while offline or in takeover pause, delivers after recovery, and expires after maxDeferSec', async () => {
    const f = await setup({ online: false })
    const queued = await f.notifier.ingest(makeEvent({ eventId: 'todo:android:v0.3.0', tag: 'v0.3.0' }))
    expect(queued.ok && queued.status === 'queued').toBe(true)
    if (!queued.ok || queued.status !== 'queued')
      return

    await f.notifier.flushBatch(queued.batchId)
    expect(f.sendGroup).not.toHaveBeenCalled()
    expect(f.notifier.statusSummary()).toContain('延迟重试')

    f.state.online = true
    f.state.takeoverGroups.add('group-b')
    await f.notifier.flushBatch(queued.batchId)
    expect(f.sendGroup).toHaveBeenCalledTimes(1)
    expect(f.sendGroup).toHaveBeenCalledWith('group-a', expect.any(String))

    f.advance(600_000 + 1800_000 + 1_000)
    await f.notifier.flushBatch(queued.batchId)
    expect(f.sendGroup).toHaveBeenCalledTimes(1)
    expect(f.sendOwner).toHaveBeenCalledTimes(1)
    expect(f.sendOwner.mock.calls[0]?.[0]).toContain('takeover_expired')
    f.notifier.close()
  })

  it('enforces monthly budget, rate limit, and alerts owner once on 40034105 rejection', async () => {
    const f = await setup({
      config: { monthlyLimitPerGroup: 1 },
      sendGroup: async (groupId) => {
        if (groupId === 'group-a')
          throw Object.assign(new Error('forbidden'), { bizCode: 40034105 })
        return { id: 'ok-1' }
      },
    })
    await f.notifier.ingest(makeEvent({ eventId: 'todo:android:v1.0.0' }))
    await f.notifier.flushNow()
    expect(f.sendGroup).toHaveBeenCalledTimes(2)
    expect(f.sendOwner).toHaveBeenCalledTimes(1)
    expect(f.sendOwner.mock.calls[0]?.[0]).toContain('40034105')
    expect(f.sendOwner.mock.calls[0]?.[0]).toContain('云乐坊内测群')

    // Second release hits monthly budget for both groups; alerts once more for the new batch.
    await f.notifier.ingest(makeEvent({ eventId: 'todo:android:v1.0.1' }))
    await f.notifier.flushNow()
    expect(f.sendGroup).toHaveBeenCalledTimes(2)
    expect(f.sendOwner).toHaveBeenCalledTimes(2)
    expect(f.sendOwner.mock.calls[1]?.[0]).toContain('monthly_budget')
    expect(f.notifier.preview('todo')).toContain('示例模板')
    f.notifier.close()
  })

  it('exposes authenticated POST /event over a private Unix socket', async () => {
    const f = await setup()
    const socketPath = join(f.dir, 'release-bridge', 'notify.sock')
    const closeBridge = await serveReleaseBridge(socketPath, TOKEN, f.notifier)
    try {
      const payload = JSON.stringify(makeEvent({ eventId: 'todo:web:web-v0.2.0', platform: 'web' }))
      const unauthorized = await postSocket(socketPath, '/event', 'wrong', payload)
      expect(unauthorized.status).toBe(401)
      const wrongType = await postSocket(socketPath, '/event', TOKEN, payload, 'text/plain')
      expect(wrongType.status).toBe(415)
      const accepted = await postSocket(socketPath, '/event', TOKEN, payload)
      expect(accepted.status).toBe(202)
      const duplicate = await postSocket(socketPath, '/event', TOKEN, payload)
      expect(duplicate.status).toBe(200)
      expect(JSON.parse(duplicate.body)).toEqual({ ok: true, status: 'duplicate' })
    }
    finally {
      closeBridge()
      f.notifier.close()
    }
  })

  it('ignores events when a configured product has no bound groups yet', async () => {
    const f = await setup({ config: { products: { todo: { displayName: '云待办', groups: [] } } } })
    expect(await f.notifier.ingest(makeEvent({ eventId: 'todo:android:probe-empty' }))).toEqual({
      ok: true,
      status: 'ignored',
      reason: 'no_groups_bound',
    })
    f.notifier.close()
  })

  it('supports owner-initiated group bind requests with private confirmation card and hot config persistence', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'release-bind-'))
    dirs.push(dir)
    const stateFile = join(dir, 'release-notify-state.json')
    const configFile = join(dir, 'release-notify.json')
    const config = makeConfig({ products: {} })
    await writeFile(configFile, JSON.stringify(config), { mode: 0o600 })
    const sendGroup = vi.fn(async () => ({ id: 'qq-bound-1' }))
    const sendOwner = vi.fn(async () => ({ id: 'dm-1' }))
    const notifier = new QQReleaseNotifier({
      file: stateFile,
      configFile,
      config,
      bridge: {
        online: () => true,
        isDeploymentPaused: () => false,
        isGroupTakeoverPaused: () => false,
        canChatGroup: () => true,
        reserveGroupQuota: async () => true,
        sendGroup,
        sendOwner,
        resolveGroupName: groupId => groupId === 'group-new' ? '测试发布群' : undefined,
      },
    })
    await notifier.load()

    const groupMsg = {
      kind: 'group',
      rawEventType: 'GROUP_AT_MESSAGE_CREATE',
      groupOpenid: 'group-new',
      senderId: 'owner-openid',
      messageId: 'm1',
      content: '<@!102275406> 绑定发版通知 todo',
    }
    const nonOwnerMsg = { ...groupMsg, senderId: 'stranger' }
    const quotedMsg = { ...groupMsg, refMsgIdx: 'ref-1' }

    const intent = notifier.groupIntent(groupMsg)
    expect(intent).toEqual({ action: 'bind', product: 'todo' })
    expect(notifier.groupIntent(quotedMsg)).toBeUndefined()
    expect(notifier.groupIntent({ ...groupMsg, content: '<@!102275406> 绑定发版通知' })).toEqual({ action: 'bind', missingProduct: true })

    expect(await notifier.requestGroupBinding(nonOwnerMsg, intent!)).toContain('只有已绑定的主人')

    let deliveredCard: { markdown: string, text: string, keyboard: { content: { rows: { buttons: { id: string, action: { data: string } }[] }[] } } } | undefined
    const reply = await notifier.requestGroupBinding(groupMsg, intent!, async (card) => {
      deliveredCard = card
    })
    expect(reply).toContain('确认卡发到主人私聊')
    expect(deliveredCard?.markdown).toContain('测试发布群')
    expect(deliveredCard?.markdown).toContain('允许主动发送消息')

    const confirmBtnData = deliveredCard!.keyboard.content.rows[0]!.buttons[0]!.action.data
    const parsedButton = releaseNotifyButton({
      id: 'i1',
      data: { resolved: { button_id: 'el-release:confirm', button_data: confirmBtnData } },
    })
    expect(parsedButton).toMatchObject({ subject: 'release', action: 'confirm' })
    if (!parsedButton || parsedButton === 'invalid')
      return

    const decision = await notifier.button(parsedButton)
    expect(decision.accepted).toBe(true)
    expect(decision.text).toContain('立即生效')

    const persisted = await loadReleaseNotifyConfig(configFile, '102275406', 'owner-openid')
    expect(persisted?.products.todo?.displayName).toBe('云待办')
    expect(persisted?.products.todo?.groups).toEqual(['group-new'])

    // Hot-effective immediately without restart.
    const queued = await notifier.ingest(makeEvent({ eventId: 'todo:android:after-bind' }))
    expect(queued).toMatchObject({ ok: true, status: 'queued' })
    await notifier.flushNow()
    expect(sendGroup).toHaveBeenCalledTimes(1)
    expect(sendGroup).toHaveBeenCalledWith('group-new', expect.stringContaining('【云待办】'))

    // Direct owner unbind command removes group and persists.
    const unbindText = await notifier.directBind('unbind', 'todo', 'group-new')
    expect(unbindText).toContain('已解绑')
    const afterUnbind = await loadReleaseNotifyConfig(configFile, '102275406', 'owner-openid')
    expect(afterUnbind?.products.todo?.groups).toEqual([])
    notifier.close()
  })

  it('defaults to no monthly cap and follows QQ platform and policy quotas', async () => {
    const f = await setup()
    // Seed state above the old 20/month default to confirm no monthly_budget suppression occurs.
    const saved = JSON.parse(await readFile(f.file, 'utf8'))
    saved.monthly = {
      'group-a': { month: '2026-12', count: 25 },
      'group-b': { month: '2026-12', count: 25 },
    }
    await writeFile(f.file, `${JSON.stringify(saved)}\n`, { mode: 0o600 })
    const reloaded = f.makeNotifier()
    await reloaded.load()

    await reloaded.ingest(makeEvent({ eventId: 'todo:android:over-20' }))
    await reloaded.flushNow()
    expect(f.sendGroup).toHaveBeenCalledTimes(2)
    expect(f.sendOwner).not.toHaveBeenCalled()
    expect(reloaded.statusSummary()).toContain('跟随 QQ 平台与实例配额')
    expect(reloaded.statusSummary()).toContain('26 条')
    reloaded.close()
  })
})
