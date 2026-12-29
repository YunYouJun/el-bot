import type { DispatchNotice, DispatchReceipt } from '@el-bot/commands'
import type { DispatchNotifyConfig } from './dispatch-link'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DispatchNotifier } from './dispatch-notify'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

const baseConfig: DispatchNotifyConfig = {
  proactiveOwner: true,
  directTodo: true,
  monthlyLimit: 2,
}

async function setup(overrides: {
  config?: Partial<DispatchNotifyConfig>
  online?: boolean
  deploymentPaused?: boolean
  takeoverPaused?: boolean
  reserveQuota?: () => Promise<boolean>
  sendProactive?: (text: string) => Promise<unknown>
  startTime?: number
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dispatch-notify-'))
  dirs.push(dir)
  const file = join(dir, 'dispatch-notifications.json')
  let time = overrides.startTime ?? Date.parse('2026-12-29T08:00:00.000Z')
  const state = {
    online: overrides.online ?? true,
    deploymentPaused: overrides.deploymentPaused ?? false,
    takeoverPaused: overrides.takeoverPaused ?? false,
  }
  const reserveQuota = vi.fn(overrides.reserveQuota ?? (async () => true))
  const sendProactive = vi.fn(overrides.sendProactive ?? (async () => ({ id: `qq-${randomUUID()}` })))
  const onWarn = vi.fn()
  const config: DispatchNotifyConfig = { ...baseConfig, ...overrides.config }
  const makeNotifier = () => new DispatchNotifier({
    file,
    appId: '123',
    owner: 'owner',
    config,
    timezone: 'Asia/Shanghai',
    now: () => time,
    bridge: {
      online: () => state.online,
      isDeploymentPaused: () => state.deploymentPaused,
      isTakeoverPaused: () => state.takeoverPaused,
      reserveQuota,
      sendProactive,
      onWarn,
    },
  })
  const notifier = makeNotifier()
  await notifier.load()
  return {
    dir,
    file,
    state,
    notifier,
    makeNotifier,
    reserveQuota,
    sendProactive,
    onWarn,
    now: () => time,
    advance: (ms: number) => { time += ms },
  }
}

function receipt(overrides: Partial<DispatchReceipt> = {}): DispatchReceipt {
  return {
    type: 'receipt',
    id: randomUUID(),
    runId: randomUUID(),
    project: 'todo',
    action: 'ai-fix',
    agent: 'codex',
    stage: 'review',
    createdAt: Date.parse('2026-12-29T08:01:00.000Z'),
    finishedAt: Date.parse('2026-12-29T08:05:00.000Z'),
    ...overrides,
  }
}

function notice(overrides: Partial<DispatchNotice> = {}): DispatchNotice {
  return {
    type: 'notice',
    runId: randomUUID(),
    taskId: randomUUID(),
    project: 'todo',
    action: 'ai-plan',
    agent: 'codex',
    outcome: 'review',
    finishedAt: Date.parse('2026-12-29T08:05:00.000Z'),
    ...overrides,
  }
}

describe('dispatch notifier', () => {
  it('suppresses proactive replay after passive delivery succeeded within the window', async () => {
    const f = await setup()
    const item = receipt({ createdAt: f.now(), finishedAt: f.now() + 10_000 })
    const passiveReply = vi.fn(async () => true)
    await f.notifier.notifyReceipt(item, 'passive text', { reply: passiveReply, until: f.now() + 240_000 })
    expect(passiveReply).toHaveBeenCalledOnce()
    expect(f.sendProactive).not.toHaveBeenCalled()

    // Reconnect replay arrives with no passive anchor.
    await f.notifier.notifyReceipt(item, 'proactive text')
    expect(f.sendProactive).not.toHaveBeenCalled()
    expect(f.reserveQuota).not.toHaveBeenCalled()
  })

  it('sends one proactive DM when the passive anchor has expired and deduplicates replays', async () => {
    const f = await setup()
    const item = receipt({ createdAt: f.now(), finishedAt: f.now() + 60_000 })
    const passiveReply = vi.fn(async () => true)
    await f.notifier.notifyReceipt(item, 'done', { reply: passiveReply, until: f.now() - 1 })
    expect(passiveReply).not.toHaveBeenCalled()
    expect(f.sendProactive).toHaveBeenCalledOnce()
    expect(f.reserveQuota).toHaveBeenCalledOnce()

    await f.notifier.notifyReceipt(item, 'done again')
    expect(f.sendProactive).toHaveBeenCalledOnce()
    expect(f.notifier.statusSummary()).toContain('1/2')
  })

  it('falls back to proactive only on definitive passive 4xx rejection and suppresses ambiguous errors', async () => {
    const f = await setup()
    const definitiveItem = receipt({ createdAt: f.now(), finishedAt: f.now() + 1000 })
    await f.notifier.notifyReceipt(definitiveItem, 'definitive', {
      reply: async () => { throw Object.assign(new Error('rejected'), { bizCode: 40034001 }) },
      until: f.now() + 240_000,
    })
    expect(f.sendProactive).toHaveBeenCalledOnce()

    const ambiguousItem = receipt({ createdAt: f.now(), finishedAt: f.now() + 2000 })
    await f.notifier.notifyReceipt(ambiguousItem, 'ambiguous', {
      reply: async () => { throw new Error('socket reset') },
      until: f.now() + 240_000,
    })
    expect(f.sendProactive).toHaveBeenCalledOnce()
    expect(f.notifier.statusSummary()).toContain('delivery_unknown')
  })

  it('converts interrupted pending records to unknown on reload and preserves sent records across restart', async () => {
    const f = await setup()
    const sentItem = receipt({ createdAt: f.now(), finishedAt: f.now() + 1000 })
    await f.notifier.notifyReceipt(sentItem, 'sent before restart')
    expect(f.sendProactive).toHaveBeenCalledOnce()

    const pendingItem = receipt({ createdAt: f.now(), finishedAt: f.now() + 2000 })
    const raw = JSON.parse(await readFile(f.file, 'utf8'))
    const pendingKey = `receipt:${pendingItem.id}:${pendingItem.runId}:${pendingItem.stage}`
    raw.deliveries[pendingKey] = {
      key: pendingKey,
      kind: 'receipt',
      taskId: pendingItem.id,
      runId: pendingItem.runId,
      stage: pendingItem.stage,
      mode: 'proactive',
      status: 'pending',
      createdAt: f.now(),
      updatedAt: f.now(),
    }
    await writeFile(f.file, `${JSON.stringify(raw)}\n`, { mode: 0o600 })

    const restarted = f.makeNotifier()
    await restarted.load()
    await restarted.notifyReceipt(sentItem, 'replay sent')
    await restarted.notifyReceipt(pendingItem, 'replay pending')
    expect(f.sendProactive).toHaveBeenCalledOnce()
    expect(restarted.statusSummary()).toContain('delivery_unknown')
  })

  it('fails closed when the notification journal is corrupted', async () => {
    const f = await setup()
    await writeFile(f.file, '{corrupt', { mode: 0o600 })
    const broken = f.makeNotifier()
    await broken.load()
    expect(f.onWarn).toHaveBeenCalled()
    await broken.notifyReceipt(receipt({ finishedAt: f.now() + 1000 }), 'should not send')
    expect(f.sendProactive).not.toHaveBeenCalled()
    expect(broken.statusSummary()).toContain('日志损坏')
  })

  it('keeps first-enable historical receipts silent and suppresses stale replays', async () => {
    const f = await setup()
    const historical = receipt({ finishedAt: f.now() - 1000 })
    await f.notifier.notifyReceipt(historical, 'historical')
    expect(f.sendProactive).not.toHaveBeenCalled()

    f.advance(31 * 60_000)
    const stale = receipt({ finishedAt: f.now() - 31 * 60_000 + 5000 })
    await f.notifier.notifyReceipt(stale, 'stale')
    expect(f.sendProactive).not.toHaveBeenCalled()
    expect(f.notifier.statusSummary()).toContain('stale')
  })

  it('suppresses notifications during offline, takeover pause, and deployment pause without delayed burst', async () => {
    const f = await setup()
    f.state.online = false
    const offlineItem = receipt({ finishedAt: f.now() + 1000 })
    await f.notifier.notifyReceipt(offlineItem, 'offline')
    f.state.online = true
    await f.notifier.notifyReceipt(offlineItem, 'after online')

    f.state.takeoverPaused = true
    const takeoverItem = receipt({ finishedAt: f.now() + 2000 })
    await f.notifier.notifyReceipt(takeoverItem, 'takeover')
    f.state.takeoverPaused = false
    await f.notifier.notifyReceipt(takeoverItem, 'after takeover')

    f.state.deploymentPaused = true
    const deployItem = receipt({ finishedAt: f.now() + 3000 })
    await f.notifier.notifyReceipt(deployItem, 'deploy')
    f.state.deploymentPaused = false
    await f.notifier.notifyReceipt(deployItem, 'after deploy')

    expect(f.sendProactive).not.toHaveBeenCalled()
  })

  it('enforces monthly budget with rollover, respects reserveQuota, and never retries 40034105', async () => {
    const f = await setup({ config: { monthlyLimit: 2 } })
    await f.notifier.notifyReceipt(receipt({ finishedAt: f.now() + 1000 }), 'first')
    f.sendProactive.mockRejectedValueOnce(Object.assign(new Error('forbidden'), { bizCode: 40034105 }))
    const denied = receipt({ finishedAt: f.now() + 2000 })
    await f.notifier.notifyReceipt(denied, 'denied')
    await f.notifier.notifyReceipt(denied, 'denied replay')
    expect(f.sendProactive).toHaveBeenCalledTimes(2)
    expect(f.notifier.statusSummary()).toContain('40034105')

    // Monthly budget exhausted (2/2).
    f.advance(1000)
    await f.notifier.notifyReceipt(receipt({ finishedAt: f.now() + 3000 }), 'over budget')
    expect(f.sendProactive).toHaveBeenCalledTimes(2)
    expect(f.notifier.statusSummary()).toContain('monthly_budget')

    // Roll into January 2027 (Asia/Shanghai).
    f.advance(4 * 24 * 60 * 60_000)
    f.reserveQuota.mockResolvedValueOnce(false)
    await f.notifier.notifyReceipt(receipt({ finishedAt: f.now() + 1000 }), 'rate limited')
    expect(f.sendProactive).toHaveBeenCalledTimes(2)
    expect(f.notifier.statusSummary()).toContain('rate_limited')

    f.advance(1000)
    await f.notifier.notifyReceipt(receipt({ finishedAt: f.now() + 2000 }), 'new month ok')
    expect(f.sendProactive).toHaveBeenCalledTimes(3)
    expect(f.notifier.statusSummary()).toContain('1/2')
  })

  it('notifies once per runId for repeated executions of the same direct Todo task', async () => {
    const f = await setup({ config: { monthlyLimit: 5 } })
    const taskId = randomUUID()
    const firstRun = notice({ taskId, finishedAt: f.now() + 1000 })
    const secondRun = notice({ taskId, finishedAt: f.now() + 2000 })
    await f.notifier.notifyNotice(firstRun, 'run 1')
    await f.notifier.notifyNotice(firstRun, 'run 1 replay')
    await f.notifier.notifyNotice(secondRun, 'run 2')
    expect(f.sendProactive).toHaveBeenCalledTimes(2)
  })
})
