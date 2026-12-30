import type { Server } from 'node:http'
import type { DispatchInbox } from './dispatch-inbox'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureAndImplement, captureIntent, inboxBinding, isRecordStatusQuery, openDispatchInbox } from './dispatch-inbox'

const binding = inboxBinding('app', 'owner', 'channel')
const feedback = { forwarded: '小组件点击后需要多次返回\n#ai-fix #codex', owner: ['先帮我记一下待办'] }
const dirs: string[] = []
const handles: DispatchInbox[] = []
async function folder() {
  const dir = await mkdtemp(join(tmpdir(), 'qi-'))
  dirs.push(dir)
  return dir
}

async function open(...args: Parameters<typeof openDispatchInbox>) {
  const inbox = await openDispatchInbox(...args)
  handles.push(inbox)
  return inbox
}

afterEach(async () => {
  handles.splice(0).forEach(inbox => inbox.close())
  vi.useRealTimers()
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('explicit owner capture', () => {
  it.each([
    '你看看这个可以优化实现吗，先帮我记一下待办？',
    '这个能不能优化一下，先帮我记一下待办？',
    '先别派单，帮我记一下待办',
    '不用分析，先记录到我的云待办',
    '先分析并记录到我的云待办',
    '帮我把这个需求加到云待办',
    '先记录一下待办，之后再分配',
    '帮我记一条待办 明天修复返回交互',
    '记录到我的云代办',
    '这个先记下来',
    '帮我添加一条待办：整理资料',
    '记下来马上派单',
  ])('recognizes %s', text => expect(captureIntent(text, true)).toBe(true))

  it.each([
    '不要记到云待办',
    '不要帮我记一下待办',
    '先别记录到我的云待办',
    '不需要记待办',
    '能不能直接记到待办？',
    '可以记一下待办吗？',
    '如何添加待办？',
    '帮我实现一个记录待办的功能',
    '优化云待办历史记录',
    '整理一下反馈',
    '分析一下能否实现',
    '帮我查一下待办',
    '如果我说帮我记一下待办会怎样？',
    '他说「帮我记一下待办」',
    '只分析，别记待办',
    '转发里写着记一下待办',
    '添加待办的按钮不见了',
    '记录待办时出现问题',
    '先帮我记一下待办还是直接实现？',
    '他说帮我记一下待办',
    '帮我实现记录待办功能',
    '先别写入云待办',
    '不要，先记一下待办',
    '先别记待办，帮我记一下待办',
    '记一下待办会自动派单吗？',
    '记一下待办要怎么操作？',
    '记一下待办，是什么意思？',
    '记一下待办后是否会分配 Agent？',
    '解释一下记录到云待办的机制',
    '有记录到云待办里吗 我怎么没看到',
    '帮我记录到云待办里了吗？',
    '有没有记到云待办里？',
    '刚才那条记到哪个清单了？',
    '云待办里我怎么没看到',
  ])('never treats discussion or negation as authority: %s', text => expect(captureIntent(text, true)).toBe(false))

  it.each([
    '有记录到云待办里吗 我怎么没看到',
    '帮我记录到云待办里了吗？',
    '有没有记到云待办里？',
    '刚才那条记到哪个清单了？',
    '云待办里我怎么没看到',
  ])('identifies status query: %s', text => expect(isRecordStatusQuery(text)).toBe(true))

  it.each([
    '你看看这个可以优化实现吗，先帮我记一下待办？',
    '记一下待办会自动派单吗？',
    '帮我修复云待办看不到列表的 bug',
    '先帮我记一下待办',
    '帮我记一下待办准备实施',
    '帮我记一条待办：确认文件保存到哪里',
    '帮我分析云待办导出的文件保存到哪里',
    '有同步冲突怎么办？',
    '有没有同步失败的日志？',
    '帮我看看云待办导出的文件保存到哪里？',
  ])('does not misclassify non-status text as status query: %s', text => expect(isRecordStatusQuery(text)).toBe(false))

  it.each([
    '帮我记一下待办准备实施',
    '先记一下待办，然后准备实现',
    '记到云待办并直接实现',
    '记下来马上派单',
  ])('recognizes capture-and-implement: %s', text => expect(captureAndImplement(text)).toBe(true))

  it.each([
    '帮我记一条待办 明天修复返回交互',
    '帮我记一条待办 修复返回交互',
    '你看看这个可以优化实现吗，先帮我记一下待办？',
    '先记录一下待办，之后再分配',
    '先分析并记录到我的云待办',
    '只记一下待办，别实施',
    '帮我记一下待办并直接实现还是先分析？',
    '帮我记一下待办并直接实现吗？',
    '记一下并直接实现会怎么样？',
    '记下来马上派单是什么意思？',
  ])('does not treat plain or deferred capture as immediate implementation: %s', text => expect(captureAndImplement(text)).toBe(false))
})

describe('durable QQ inbox', () => {
  it('keeps private-use emoji in the original while the title satisfies the inbox bridge', async () => {
    const inbox = await open(await folder(), binding, async row => /[\p{C}#]/u.test(row.title) ? 'blocked' : 'saved')
    const forwarded = '小组件\uE002返回桌面 #ai-fix'
    const record = await inbox.save({ forwarded, owner: ['记一下待办'] })
    expect(record).toMatchObject({ forwarded, title: '小组件 返回桌面 ＃ai-fix', state: 'saved' })
  })

  // The cloud service only reopens journals with verifiable POSIX owner-only permissions.
  it.runIf(process.platform !== 'win32')('persists first, retries the exact same record after lost replies and expiry, and stops after success', async () => {
    const dir = await folder()
    const path = join(dir, 'inbox.json')
    const attempts: string[] = []
    const offline = await open(dir, binding, async (row) => {
      expect(JSON.parse(await readFile(path, 'utf8')).items[0].id).toBe(row.id)
      attempts.push(row.id)
      throw new Error('reply lost')
    })
    const saved = await offline.save(feedback)
    offline.close()
    expect(saved.state).toBe('offline')
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    const reconnect = await open(dir, binding, async (row) => {
      attempts.push(row.id)
      return attempts.length === 2 ? 'auth' : 'saved'
    })
    await reconnect.retry()
    expect(reconnect.recent()[0]).toMatchObject({ ...feedback, state: 'auth' })
    await Promise.all([reconnect.retry(), reconnect.retry()])
    expect(reconnect.recent()[0].state).toBe('saved')
    expect(attempts).toEqual([saved.id, saved.id, saved.id])
    reconnect.close()
    const send = vi.fn(async () => 'saved' as const)
    const restarted = await open(dir, binding, send)
    await restarted.retry()
    expect(send).not.toHaveBeenCalled()
    expect(restarted.recent()[0].id).toBe(saved.id)
  })

  it('automatically drains expired grants after recovery and leaves permanent failures for explicit retry', async () => {
    vi.useFakeTimers()
    const send = vi.fn().mockResolvedValueOnce('blocked').mockResolvedValueOnce('auth').mockResolvedValue('saved')
    const inbox = await open(await folder(), binding, send)
    await inbox.save(feedback)
    await inbox.save({ owner: ['第二条'] })
    await vi.advanceTimersByTimeAsync(300_000)
    await vi.waitFor(() => expect(inbox.recent().map(row => row.state)).toEqual(['saved', 'blocked']))
    expect(send).toHaveBeenCalledTimes(3)
    await inbox.retry()
    expect(inbox.recent().every(row => row.state === 'saved')).toBe(true)
  })

  it('never sends a previous owner’s records to a different binding or silently resets corruption', async () => {
    const dir = await folder()
    const inbox = await open(dir, binding, async () => 'auth')
    await inbox.save(feedback)
    inbox.close()
    const send = vi.fn()
    await expect(open(dir, inboxBinding('app', 'other', 'channel'), send)).rejects.toThrow()
    await writeFile(join(dir, 'inbox.json'), 'broken')
    await expect(open(dir, binding, send)).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
    expect(await readFile(join(dir, 'inbox.json'), 'utf8')).toBe('broken')
  })

  it('keeps pending data when expiring synchronized snapshots', async () => {
    let now = 1
    const inbox = await open(await folder(), binding, async row => row.forwarded ? 'auth' : 'saved', () => now)
    await Promise.all([inbox.save(feedback), inbox.save({ owner: ['第二条'] })])
    now += 31 * 86_400_000
    expect(inbox.recent().map(row => row.state)).toEqual(['auth'])
  })

  it.runIf(process.platform !== 'win32')('sends a bounded inbox-only payload over a private socket and checks the returned task ID', async () => {
    const dir = await folder()
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(dir, 'inbox-bridge'))
    const socket = join(dir, 'inbox-bridge', 'write.sock')
    const submissions: any[] = []
    const server: Server = createServer(async (req, res) => {
      let text = ''
      for await (const chunk of req)
        text += chunk
      const data = JSON.parse(text)
      submissions.push(data)
      res.writeHead(201, { 'x-inbox-id': submissions.length === 1 ? 'wrong' : data.id }).end()
    })
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(socket, resolve))
    try {
      const inbox = await open(dir, binding)
      const first = await inbox.save(feedback, '检查返回', '入口可能影响返回栈')
      expect(first.state).toBe('offline')
      await inbox.retry()
      expect(inbox.recent()[0].state).toBe('saved')
      expect(submissions[0]).toEqual(submissions[1])
      expect(submissions[0]).toEqual({ id: first.id, binding, title: '检查返回', text: expect.stringContaining('【转发原文】') })
      expect(submissions[0].text).toContain('【主人补充】')
      expect(submissions[0].text).toContain('入口可能影响返回栈')
    }
    finally {
      server.close()
    }
  })

  it('persists optional group provenance safely across restarts', async () => {
    const dir = await folder()
    const inbox = await open(dir, binding, async () => 'saved')
    const saved = await inbox.save({ forwarded: 'bot 登录报错', owner: [] }, undefined, undefined, 'group')
    expect(saved.source).toBe('group')
    inbox.close()

    const reloaded = await open(dir, binding, async () => 'saved')
    expect(reloaded.recent()[0]?.source).toBe('group')
  })
})
