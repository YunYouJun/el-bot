import type { Gateway, QQContext, Target } from './contracts'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { QQDeployment } from './deployment'
import { manualRuntime } from './manual-runtime'
import { QQPolicy } from './policy'
import { QQStateStore } from './store'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'qq-manual-runtime-'))
  directories.push(directory)
  const policy = new QQPolicy({ appId: '123', ownerOpenId: 'owner' }, new QQStateStore(join(directory, 'state.json')), join(directory, 'groups'))
  const preferences = join(directory, 'prefs.json')
  await writeFile(preferences, JSON.stringify({ sessionIds: { 'qqbot:123:group:group-a': 'session-a' } }))
  const captured = vi.fn()
  const captureSend = <T>(_target: Target, _text: string, _manual: boolean, send: () => Promise<T>) => {
    captured(_target, _text, _manual)
    return send()
  }
  const runtime = manualRuntime({
    sessionController: { list: async () => ({ items: [{ sessionId: 'session-a', projections: { values: { title: '测试群' } } }] }) },
  } as unknown as QQContext, policy, directory, preferences, captureSend)
  await runtime.controller.initialize()
  runtime.controller.online = true
  const sendMessage = vi.fn(async (_scope: string, _targetId: string, _text: string) => ({ id: 'qq-1' }))
  const api = {
    sendRaw: vi.fn(async () => ({ id: 'qq-raw' })),
    sendMessage,
    sendProactiveMessage: vi.fn(async () => ({ id: 'qq-proactive' })),
    sendC2CStreamMessage: vi.fn(async () => ({ id: 'qq-stream' })),
  }
  const bot = {
    appId: '123',
    messageApi: api,
    openStream: vi.fn(() => ({ cancel: vi.fn() })),
    on: vi.fn(),
  } as unknown as Gateway
  const sendCard = vi.fn(async (_target: Target, _payload: unknown) => ({ id: 'qq-card-1' }))
  runtime.hooks.bind(bot, (target, payload) => typeof payload === 'string'
    ? api.sendMessage(target.scope, target.targetId, payload)
    : sendCard(target, payload))
  return { directory, policy, runtime, api, sendMessage, sendCard, captured }
}

it('keeps deployments busy only while reply streams are actually active', async () => {
  const { runtime } = await fixture()
  const gate = new QQDeployment({ list: async () => ({ items: [] }) }, runtime.active, () => false)
  const target = { scope: 'c2c', targetId: 'owner', msgId: 'incoming' }
  const first = { cancel: vi.fn(), complete: async () => {} }
  const second = { cancel: vi.fn(), complete: async () => Promise.reject(new Error('interrupted')) }
  try {
    runtime.hooks.stream(target, first)
    runtime.hooks.stream(target, second)
    await first.complete()
    expect((await gate.command('prepare')).state).toBe('busy')
    await expect(second.complete()).rejects.toThrow('interrupted')
    expect(runtime.active()).toBe(false)
    const third = { cancel: vi.fn() }
    runtime.hooks.stream(target, third)
    first.cancel()
    expect(runtime.active()).toBe(true)
    third.cancel()
    expect((await gate.command('prepare')).state).toBe('prepared')
  }
  finally { runtime.controller.close() }
})

it('lets a scheduled proactive send use the owner transport without a message id', async () => {
  const f = await fixture()
  const target = { scope: 'group' as const, targetId: 'group-a', msgId: 'incoming' }
  const response = await f.runtime.sendProactive(target, '定时总结')
  expect(response).toEqual({ id: 'qq-1' })
  expect(f.sendMessage).toHaveBeenCalledWith('group', 'group-a', '定时总结')
  expect(f.captured).toHaveBeenCalledOnce()
  expect(f.captured.mock.calls[0]![2]).toBe(false)
  f.runtime.controller.close()
})

it('blocks scheduled proactive sends during an owner handoff but not after the lease expires', async () => {
  const f = await fixture()
  const target = f.policy.targetId('group', 'group-a')
  const beginning = await f.runtime.controller.request({ operation: 'begin', target, seconds: 60 }) as { sessions: { lease?: { id: string } }[] }
  await expect(f.runtime.sendProactive({ scope: 'group', targetId: 'group-a' }, '暂停中')).rejects.toMatchObject({ code: 'manual_active' })
  expect(f.sendMessage).not.toHaveBeenCalled()

  const lease = beginning.sessions[0]!.lease!
  await f.runtime.controller.request({ operation: 'end', target, lease: lease.id })
  await f.runtime.sendProactive({ scope: 'group', targetId: 'group-a' }, '接管后')
  expect(f.sendMessage).toHaveBeenCalledOnce()
  expect(f.captured.mock.calls[0]![2]).toBe(false)
  f.runtime.controller.close()
})

it('rejects proactive sends when the gateway is offline even if transport is bound', async () => {
  const f = await fixture()
  f.runtime.controller.online = false
  await expect(f.runtime.sendProactive({ scope: 'c2c', targetId: 'owner' }, '离线测试')).rejects.toMatchObject({ code: 'unavailable', status: 503 })
  expect(f.sendMessage).not.toHaveBeenCalled()
  f.runtime.controller.close()
})

it('allows proactive cards only for owner C2C with msgType 2 and keyboard', async () => {
  const f = await fixture()
  const card = {
    markdown: '### 派单状态',
    keyboard: { content: { rows: [{ buttons: [{ id: 'btn', render_data: { label: '查看待办', style: 1 as const }, action: { type: 0 as const, permission: { type: 2 as const }, data: 'https://todo.yunle.fun/?scope=personal&taskId=11111111-1111-4111-8111-111111111111' } }] }] } },
  }
  await expect(f.runtime.sendProactiveCard({ scope: 'group', targetId: 'group-a' }, card)).rejects.toMatchObject({ code: 'forbidden', status: 403 })
  await expect(f.runtime.sendProactiveCard({ scope: 'c2c', targetId: 'other' }, card)).rejects.toMatchObject({ code: 'forbidden', status: 403 })
  expect(f.sendCard).not.toHaveBeenCalled()

  const response = await f.runtime.sendProactiveCard({ scope: 'c2c', targetId: 'owner' }, card)
  expect(response).toEqual({ id: 'qq-card-1' })
  expect(f.sendCard).toHaveBeenCalledOnce()
  expect(f.sendCard).toHaveBeenCalledWith(
    { scope: 'c2c', targetId: 'owner' },
    { msgType: 2, markdown: { content: '### 派单状态' }, keyboard: card.keyboard },
  )
  f.runtime.controller.close()
})
