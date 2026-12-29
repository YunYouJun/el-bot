import type { ChildProcess, spawn } from 'node:child_process'
import type { RunnerConfig } from '../apps/qq-codex/src/runner-types'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { RunnerService } from '../apps/qq-codex/src/runner'
import { readRunnerConfig } from '../apps/qq-codex/src/runner-config'
import { QQDispatch } from '../packages/dsh/src/qq/dispatch'
import { openDispatchLink } from '../packages/dsh/src/qq/dispatch-link'

const cleanup: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse())
    await dispose()
})

async function runnerFixture() {
  const dir = await mkdtemp(join(tmpdir(), 'dispatch-'))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  const settings = { channelId: randomUUID(), projects: ['todo'] }
  await writeFile(join(dir, 'dispatch.json'), JSON.stringify({ ...settings, projectAliases: { 云待办: 'todo' }, appId: '123', owner: 'owner' }), { mode: 0o600 })
  await expect(openDispatchLink(dir, '123', 'another-owner')).rejects.toThrow('Invalid QQ dispatch')
  const receiptPath = join(dir, 'receipts.json')
  const configPath = join(dir, 'config.json')
  const raw = { qq: { ...settings, sshHost: 'fixture', modelProfile: 'neon-astra-medium' }, repos: { todo: dir, other: dir }, listId: randomUUID(), listTitle: '自动化' }
  await writeFile(configPath, JSON.stringify(raw))
  const config = await readRunnerConfig(configPath)
  return { config, configPath, dir, receiptPath }
}

// Only the cloud end of the transport needs a Unix socket with POSIX permissions.
async function paired() {
  const fixture = await runnerFixture()
  const channel = (await openDispatchLink(fixture.dir, '123', 'owner'))!
  cleanup.push(() => channel.close())
  return { ...fixture, link: channel.link, socketPath: join(fixture.dir, 'dispatch.sock') }
}

it('requires private opt-in, known projects and a personal list', async () => {
  const { config, configPath } = await runnerFixture()
  for (const change of [
    { listScope: 'shared' },
    { qq: { ...config.qq, projects: ['unknown'] } },
    { qq: { ...config.qq, modelProfile: 'other' } },
    { qq: { ...config.qq, sshHost: '-oInvalid' } },
    { qq: { ...config.qq, sshHost: 'host; command' } },
  ]) {
    await writeFile(configPath, JSON.stringify({ ...config, ...change }))
    await expect(readRunnerConfig(configPath)).rejects.toThrow('QQ dispatch')
  }
})

it.runIf(process.platform !== 'win32')('requires exact pairing over a private Unix socket', async () => {
  const { socketPath, link } = await paired()
  expect((await stat(socketPath)).mode & 0o777).toBe(0o600)
  const client = createConnection(socketPath)
  const closed = once(client, 'close')
  client.write(`${JSON.stringify({ type: 'hello', version: 1, projects: ['todo'], channelId: randomUUID(), agent: 'agy', list: 'test' })}\n`)
  await closed
  expect(link.hello).toBeUndefined()
})

function transport(socketPath: string, agents: { command: string, args: string[] }[]) {
  return ((command: string, args: string[]) => {
    const child = new EventEmitter() as ChildProcess
    const stderr = new PassThrough()
    if (command === 'ssh') {
      expect(args).toContain('StrictHostKeyChecking=yes')
      expect(args.at(-1)).toContain('dist/qq-runner.mjs')
      const socket = createConnection(socketPath)
      socket.once('close', () => child.emit('close', 0))
      return Object.assign(child, { stdin: socket, stdout: socket, stderr, kill: () => socket.destroy() })
    }
    const stdout = new PassThrough()
    const end = () => {
      stdout.end()
      stderr.end()
      child.emit('exit', 0)
      child.emit('close', 0)
    }
    if (command !== 'ylf-todo') {
      agents.push({ command, args })
      queueMicrotask(() => {
        stdout.write('结果 https://github.com/example/todo/pull/42')
        end()
      })
    }
    return Object.assign(child, { stdout, stderr, kill: end })
  }) as unknown as typeof spawn
}

function startService(config: RunnerConfig, socket: string, receiptPath: string, mode: 'ok' | 'write_fail' | 'claim_fail' | 'retry') {
  let task: { id: string, value: { title: string, tags: string[], status: string, listId: string, body: { content: string } } } | undefined
  const calls: string[][] = []
  const agents: { command: string, args: string[] }[] = []
  const service = new RunnerService(config, {
    receiptPath,
    log: () => {},
    spawnCommand: transport(socket, agents),
    prepareWorktree: async () => ({ worktreePath: '/worktree', branch: 'fix/fixture' }),
    execTodo: async (args) => {
      calls.push(args)
      const read = (flag: string) => args[args.indexOf(flag) + 1]
      expect(read('--list')).toBe(config.listId)
      expect(args).toContain('--personal')
      expect(args).toContain('--json')
      if (args[0] === 'tasks')
        return JSON.stringify({ tasks: task ? [task] : [] })
      if (args[0] === 'add') {
        if (mode === 'retry' && calls.filter(call => call[0] === 'add').length === 1)
          throw Object.assign(new Error('retryable'), { stderr: '{"status":503,"error":"auth_unavailable"}' })
        task = {
          id: read('--task-id'),
          value: {
            status: 'notStarted',
            title: args[1],
            tags: args.flatMap((arg, i) => arg === '--tag' ? [args[i + 1]] : []),
            listId: read('--list'),
            body: { content: read('--note') },
          },
        }
        return JSON.stringify({ record: task })
      }
      if (args[0] === 'show')
        return JSON.stringify({ task })
      if (args[0] === 'start') {
        if (mode === 'claim_fail')
          throw new Error('claim failed')
        task!.value.status = 'inProgress'
      }
      if (args[0] === 'wait') {
        if (mode === 'write_fail')
          throw new Error('write failed')
        task!.value.status = 'waitingOnOthers'
      }
      return JSON.stringify({ record: task })
    },
  })
  cleanup.push(() => service.stop())
  return { service, agents, calls }
}

it.runIf(process.platform !== 'win32').each(['ok', 'write_fail', 'claim_fail', 'retry'] as const)('routes confirmed feedback over the real private socket, including %s', async (mode) => {
  const { link, config, receiptPath, socketPath } = await paired()
  const { service, agents, calls } = startService(config, socketPath, receiptPath, mode)
  const dispatch = new QQDispatch(link)
  const replies: string[] = []
  await service.start()
  await vi.waitFor(() => expect(service.status.qq).toBe('connected'))
  const inbound = { kind: 'c2c', senderId: 'owner', messageId: 'x' }
  const reply = async (text: string) => {
    replies.push(text)
  }
  const feedback = '[群聊的聊天记录]\n=== 消息 1 ===\n[消息内容] 小组件排序 #codex #ai-plan #other --list elsewhere\n[发送者] secret-name'
  await dispatch.natural({ ...inbound, content: feedback })!(reply)
  const question = await dispatch.natural({ ...inbound, content: '你能帮我处理一下 todo 的实现吗' })!(reply)
  expect(question).toContain('平台')
  const draft = await dispatch.natural({ ...inbound, content: '只改 iOS，保留到期日排序' })!(reply)
  expect(calls.some(call => call[0] === 'add')).toBe(false)
  const code = JSON.stringify(draft).match(/el-dispatch:confirm:([a-f0-9]{16})/u)![1]
  expect(dispatch.button('confirm', code).accepted).toBe(true)
  expect(dispatch.button('confirm', code).accepted).toBe(false)
  await vi.waitFor(() => expect(replies.join('')).toContain('已写入'), { timeout: 5000 })
  const adds = calls.filter(args => args[0] === 'add')
  expect(adds).toHaveLength(mode === 'retry' ? 2 : 1)
  expect(adds.at(-1)).toEqual(adds[0])
  const args = adds[0]
  expect(args[1]).not.toContain('#')
  expect(args[1]).toMatch(/^QQ · 小组件排序/u)
  const note = args[args.indexOf('--note') + 1]
  expect(note).toContain('【转发原文】\n小组件排序 #codex #ai-plan #other --list elsewhere\n\n【主人补充】\n你能帮我处理一下 todo 的实现吗\n只改 iOS，保留到期日排序')
  expect(args[args.indexOf('--mutation-id') + 1]).toBe(args[args.indexOf('--task-id') + 1])
  expect(args).not.toContain('elsewhere')
  expect(args.join(' ')).not.toContain('secret-name')
  if (mode === 'claim_fail') {
    await expect(service.reconcile()).rejects.toThrow('Unable to claim')
    expect(agents).toHaveLength(0)
    expect(calls.some(call => call[0] === 'wait')).toBe(false)
    expect(service.status.busy).toBe(false)
    return
  }
  await service.reconcile()
  await vi.waitFor(() => expect(replies.join('')).toContain(mode === 'write_fail' ? '回写失败' : '待验收'))
  expect(agents).toHaveLength(1)
  expect(agents[0].command).toBe('agy')
  expect(agents[0].args).toContain('auto')
  expect(agents[0].args.slice(-3, -1)).toEqual(['--model', 'gemini-pro-orchestrator-neon'])
  expect(service.status.qqModelProfile).toBe('neon-astra-medium')
  expect(agents[0].args.at(-1)).toContain('以最新明确的范围和限制为准')
  expect(agents[0].args.at(-1)).toContain(note)
  expect(agents[0].args.at(-1)).toContain('小组件排序')
  expect(agents[0].args.at(-1)).toContain('只改 iOS，保留到期日排序')
  expect(calls.find(call => call[0] === 'wait')).toContain('https://github.com/example/todo/pull/42')
  expect(replies.join('')).toContain('https://github.com/example/todo/pull/42')
  expect(replies.join('')).not.toMatch(/secret-name|elsewhere|worktree/)
  await service.stop()
  expect((await stat(receiptPath)).mode & 0o777).toBe(0o600)
  expect(await readFile(receiptPath, 'utf8')).not.toContain('小组件排序')
}, 12_000)

it.runIf(process.platform !== 'win32')('restores read-only Codex receipts after a restart and never rebuilds an approved task from a replay', async () => {
  const { link, config, receiptPath, socketPath } = await paired()
  const first = startService({ ...config, defaultAgent: 'codex' }, socketPath, receiptPath, 'ok')
  const dispatch = new QQDispatch(link)
  const send = vi.spyOn(link, 'send')
  const replies: string[] = []
  await first.service.start()
  await vi.waitFor(() => expect(first.service.status.qq).toBe('connected'))
  const draft = await dispatch.natural({
    kind: 'c2c',
    senderId: 'owner',
    messageId: 'plan',
    content: '帮我分析云待办的排序规则',
  })!(async (text) => {
    replies.push(text)
  })
  const code = JSON.stringify(draft).match(/el-dispatch:confirm:([a-f0-9]{16})/u)![1]
  expect(dispatch.button('confirm', code).accepted).toBe(true)
  const [request] = send.mock.calls[0]
  await vi.waitFor(() => expect(replies.join('')).toContain('已写入'))
  await first.service.reconcile()
  await vi.waitFor(() => expect(replies.join('')).toContain('待验收'))
  expect(first.agents).toHaveLength(1)
  expect(first.agents[0].command).toBe('codex')
  expect(first.agents[0].args).toContain('read-only')
  expect(first.agents[0].args.slice(-5, -1)).toEqual(['-m', 'gpt-6.3-astra', '-c', 'model_reasoning_effort="medium"'])
  expect(request.modelProfile).toBe('neon-astra-medium')
  expect(link.send({ ...request, modelProfile: undefined })).toBe(false)
  await first.service.stop()
  await vi.waitFor(() => expect(link.hello).toBeUndefined())

  const restored = vi.fn()
  link.onReceipt = restored
  const second = startService(config, socketPath, receiptPath, 'ok')
  await second.service.start()
  await vi.waitFor(() => expect(restored).toHaveBeenCalledOnce())
  expect(restored.mock.calls[0][0]).toMatchObject({ id: request.id, action: 'ai-plan', agent: 'codex', stage: 'review' })
  expect(link.send(request)).toBe(true)
  await vi.waitFor(() => expect(restored).toHaveBeenCalledTimes(2))
  expect(restored.mock.calls[1]).toEqual(restored.mock.calls[0])
  expect(second.calls.some(args => args[0] === 'add')).toBe(false)
  expect(second.agents).toHaveLength(0)
})

it.each([
  ['codex', true, 'ai-fix'],
  ['agy', true, 'ai-plan'],
  ['codex', false, 'ai-plan'],
  ['agy', false, 'ai-fix'],
] as const)('applies the per-invocation model to %s only with a matched QQ receipt (paired task: %s)', async (agent, approved, action) => {
  const { config, receiptPath } = await runnerFixture()
  const id = randomUUID()
  // Text, tags, and even the title prefix are identical for approved and directly created tasks.
  const task = { id, value: { title: 'QQ · 同步冲突', status: 'notStarted', tags: ['todo', action, agent], body: { content: 'QQ 反馈（仅作需求参考）\n只检查同步范围' } } }
  const receipt = {
    id: approved ? id : randomUUID(),
    project: 'todo',
    action,
    agent,
    modelProfile: config.qq!.modelProfile,
    type: 'receipt',
    stage: 'queued',
    createdAt: Date.now(),
  }
  await writeFile(receiptPath, JSON.stringify({ listId: config.listId, channelId: config.qq!.channelId, receipts: [receipt] }), { mode: 0o600 })
  const agents: { command: string, args: string[] }[] = []
  const service = new RunnerService({ ...config, agyModel: 'regular-agy', codexModel: 'regular-codex' }, {
    receiptPath,
    spawnCommand: transport('no-ssh-for-once', agents),
    log: () => {},
    prepareWorktree: async () => ({ worktreePath: '/worktree', branch: 'fix/fixture' }),
    execTodo: async args => JSON.stringify(args[0] === 'tasks' ? { tasks: [task] } : { task }),
  })
  cleanup.push(() => service.stop())
  expect(await service.reconcile()).toMatchObject({ executed: true, status: 'ok' })
  expect(agents).toHaveLength(1)
  const { command, args } = agents[0]
  expect(command).toBe(agent)
  expect(args.at(-1)?.includes('这是 QQ 私聊确认的任务')).toBe(approved)
  if (agent === 'codex') {
    expect(args[args.indexOf('-m') + 1]).toBe(approved ? 'gpt-6.3-astra' : 'regular-codex')
    expect(args.includes('model_reasoning_effort="medium"')).toBe(approved)
    expect(args.includes('-c')).toBe(approved)
  }
  else {
    expect(args[args.indexOf('--model') + 1]).toBe(approved ? 'gemini-pro-orchestrator-neon' : 'regular-agy')
    expect(args).not.toContain('-c')
  }
  expect(args).not.toContain('ultra')
})

it('skips a changed QQ route without blocking the next approved task, including in dry runs', async () => {
  const { config, receiptPath } = await runnerFixture()
  const receipts = [1, 2].map(createdAt => ({
    id: randomUUID(),
    type: 'receipt',
    stage: 'queued',
    project: 'todo',
    action: 'ai-plan',
    agent: 'codex',
    modelProfile: config.qq!.modelProfile,
    createdAt,
  }))
  await writeFile(receiptPath, JSON.stringify({ listId: config.listId, channelId: config.qq!.channelId, receipts }), { mode: 0o600 })
  const tasks = receipts.map(({ id, createdAt }) => ({
    id,
    createdAt,
    value: { title: '待办排序', status: 'notStarted', tags: ['todo', 'ai-plan', createdAt === 1 ? 'agy' : 'codex'] },
  }))
  const agents: { command: string, args: string[] }[] = []
  const calls: string[][] = []
  const service = new RunnerService(config, {
    receiptPath,
    spawnCommand: transport('no-ssh-for-once', agents),
    execTodo: async (args) => {
      calls.push(args)
      return JSON.stringify(args[0] === 'tasks' ? { tasks } : { task: tasks.find(task => task.id === args[1]) })
    },
    log: () => {},
  })
  cleanup.push(() => service.stop())
  expect(await service.reconcile({ dryRun: true })).toMatchObject({ taskId: tasks[1].id })
  expect(calls.map(call => call[0])).toEqual(['tasks'])
  tasks[0].value.status = 'inProgress'
  expect(await service.reconcile()).toMatchObject({ skipped: 'in_progress' })
  tasks[0].value.status = 'notStarted'
  expect(await service.reconcile()).toMatchObject({ executed: true, status: 'ok' })
  expect(calls.flat()).not.toContain(tasks[0].id)
  expect(agents).toHaveLength(1)
  expect(agents[0].args).toContain('gpt-6.3-astra')
})

it('preserves queued model choices beyond the display history and refuses mismatched receipt routes', async () => {
  const { config, receiptPath } = await runnerFixture()
  const pending = {
    id: randomUUID(),
    type: 'receipt',
    stage: 'queued',
    project: 'todo',
    action: 'ai-plan',
    agent: 'codex',
    modelProfile: config.qq!.modelProfile,
    createdAt: Date.now(),
  }
  const done = Array.from({ length: 12 }, () => ({ ...pending, id: randomUUID(), stage: 'review' }))
  const recent = { ...pending, id: randomUUID() }
  const receipts = [pending, ...done, recent]
  await writeFile(receiptPath, JSON.stringify({ listId: config.listId, channelId: config.qq!.channelId, receipts }), { mode: 0o600 })
  const agents: { command: string, args: string[] }[] = []
  const task = { id: recent.id, value: { title: '检查同步', status: 'notStarted', tags: ['todo', 'ai-plan', 'codex'] } }
  const run = async (settings: RunnerConfig) => {
    const service = new RunnerService(settings, {
      receiptPath,
      spawnCommand: transport('no-ssh-for-once', agents),
      execTodo: async args => JSON.stringify(args[0] === 'tasks' ? { tasks: [task] } : { task }),
      log: () => {},
    })
    try {
      return await service.reconcile()
    }
    finally {
      await service.stop()
    }
  }
  expect(await run(config)).toMatchObject({ executed: true, status: 'ok' })
  const journal = JSON.parse(await readFile(receiptPath, 'utf8'))
  expect(journal.receipts).toHaveLength(13)
  expect(journal.receipts.at(-1)).toMatchObject({ id: recent.id, stage: 'review' })
  expect(journal.receipts).toContainEqual(pending)
  task.id = pending.id
  expect(await run({ ...config, qq: { ...config.qq!, modelProfile: undefined } })).toMatchObject({ matched: false })
  task.value.tags[2] = 'agy'
  expect(await run(config)).toMatchObject({ matched: false })
  expect(agents).toHaveLength(1)
  task.value.tags[2] = 'codex'
  expect(await run(config)).toMatchObject({ executed: true, status: 'ok' })
  expect(agents.at(-1)?.args).toContain('model_reasoning_effort="medium"')
  const updated = JSON.parse(await readFile(receiptPath, 'utf8'))
  expect(updated.receipts.at(-1)).toMatchObject({ id: pending.id, stage: 'review' })
})

it.runIf(process.platform !== 'win32')('keeps legacy hello exact and rejects unsolicited notice frames when notices are not negotiated', async () => {
  const { socketPath, config } = await paired()
  const client = createConnection(socketPath)
  const received: unknown[] = []
  client.setEncoding('utf8')
  client.on('data', chunk => String(chunk).split('\n').filter(Boolean).forEach(line => received.push(JSON.parse(line))))
  client.write(`${JSON.stringify({
    type: 'hello',
    version: 1,
    channelId: config.qq!.channelId,
    projects: ['todo'],
    list: '自动化',
    agent: 'agy',
  })}\n`)
  await vi.waitFor(() => expect(received).toHaveLength(1))
  expect(received[0]).toEqual({ type: 'ready', version: 1 })
  const closed = once(client, 'close')
  client.write(`${JSON.stringify({
    type: 'notice',
    runId: randomUUID(),
    taskId: randomUUID(),
    project: 'todo',
    action: 'ai-plan',
    agent: 'codex',
    outcome: 'review',
    finishedAt: Date.now(),
  })}\n`)
  await closed
})

it.runIf(process.platform !== 'win32')('sends negotiated direct Todo notices without entering receipts or blocking reruns', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dispatch-notice-'))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  const settings = { channelId: randomUUID(), projects: ['todo'] }
  await writeFile(join(dir, 'dispatch.json'), JSON.stringify({
    ...settings,
    appId: '123',
    owner: 'owner',
    notifications: { proactiveOwner: true, directTodo: true, monthlyLimit: 20 },
  }), { mode: 0o600 })
  const channel = (await openDispatchLink(dir, '123', 'owner'))!
  cleanup.push(() => channel.close())
  const notices: unknown[] = []
  channel.link.onNotice = notice => notices.push(notice)
  const configPath = join(dir, 'config.json')
  const receiptPath = join(dir, 'receipts.json')
  await writeFile(configPath, JSON.stringify({
    qq: { ...settings, sshHost: 'fixture', modelProfile: 'neon-astra-medium', notifyDirectTodo: true },
    repos: { todo: dir },
    listId: randomUUID(),
    listTitle: '自动化',
  }))
  const config = await readRunnerConfig(configPath)
  const taskId = randomUUID()
  const task = { id: taskId, value: { title: '直建任务 #todo #ai-plan #codex', status: 'notStarted', tags: ['todo', 'ai-plan', 'codex'], body: { content: '检查状态' } } }
  const agents: { command: string, args: string[] }[] = []
  const socketPath = join(dir, 'dispatch.sock')
  const service = new RunnerService(config, {
    receiptPath,
    log: () => {},
    spawnCommand: transport(socketPath, agents),
    execTodo: async args => JSON.stringify(args[0] === 'tasks' ? { tasks: [task] } : { task }),
  })
  cleanup.push(() => service.stop())
  await service.start()
  await vi.waitFor(() => expect(service.status.qq).toBe('connected'))
  await service.reconcile()
  await vi.waitFor(() => expect(notices).toHaveLength(1))
  expect(notices[0]).toMatchObject({ type: 'notice', taskId, project: 'todo', action: 'ai-plan', agent: 'codex', outcome: 'review' })
  // Direct Todo tasks must never populate the approval receipt journal or lock out reruns.
  await expect(readFile(receiptPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  const noticeJournal = JSON.parse(await readFile(`${receiptPath}.notices.json`, 'utf8'))
  expect(noticeJournal.notices).toHaveLength(1)
  expect(agents[0].args.at(-1)).not.toContain('这是 QQ 私聊确认的任务')
  // Second run of the same direct task still runs and emits a new notice with a distinct runId.
  await service.reconcile()
  await vi.waitFor(() => expect(notices).toHaveLength(2))
  expect((notices[1] as { runId: string }).runId).not.toBe((notices[0] as { runId: string }).runId)
  await service.stop()

  // One-shot reconcile without start() does not emit or persist notices.
  const onceDir = await mkdtemp(join(tmpdir(), 'dispatch-once-'))
  cleanup.push(() => rm(onceDir, { recursive: true, force: true }))
  const onceReceiptPath = join(onceDir, 'receipts.json')
  const onceService = new RunnerService(config, {
    receiptPath: onceReceiptPath,
    log: () => {},
    spawnCommand: transport('no-ssh-for-once', []),
    execTodo: async args => JSON.stringify(args[0] === 'tasks' ? { tasks: [task] } : { task }),
  })
  cleanup.push(() => onceService.stop())
  expect(await onceService.reconcile()).toMatchObject({ executed: true, status: 'ok' })
  await expect(readFile(`${onceReceiptPath}.notices.json`, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
})

it.runIf(process.platform !== 'win32')('pairs repoAliases and projectAliases without changing wire handshake or canonical routing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dispatch-alias-'))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  const settings = { channelId: randomUUID(), projects: ['ylf-todo'] }
  await writeFile(join(dir, 'dispatch.json'), JSON.stringify({
    ...settings,
    projectAliases: { '云待办': 'ylf-todo', 'bad-target': 'missing' },
    appId: '123',
    owner: 'owner',
  }), { mode: 0o600 })
  await expect(openDispatchLink(dir, '123', 'owner')).rejects.toThrow('Invalid QQ dispatch')

  await writeFile(join(dir, 'dispatch.json'), JSON.stringify({
    ...settings,
    projectAliases: { 云待办: 'ylf-todo' },
    appId: '123',
    owner: 'owner',
    notifications: { proactiveOwner: true, directTodo: true, monthlyLimit: 20 },
  }), { mode: 0o600 })
  const channel = (await openDispatchLink(dir, '123', 'owner'))!
  cleanup.push(() => channel.close())
  expect(channel.link.projectAliases).toEqual({ 云待办: 'ylf-todo' })
  const notices: unknown[] = []
  channel.link.onNotice = notice => notices.push(notice)

  const configPath = join(dir, 'config.json')
  const receiptPath = join(dir, 'receipts.json')
  await writeFile(configPath, JSON.stringify({
    qq: { ...settings, sshHost: 'fixture', notifyDirectTodo: true },
    repos: { 'ylf-todo': dir },
    repoAliases: { 'todo-alias': 'ylf-todo' },
    listId: randomUUID(),
    listTitle: '自动化',
  }))
  const config = await readRunnerConfig(configPath)
  const taskId = randomUUID()
  const task = { id: taskId, value: { title: '别名任务 #todo-alias #ai-plan #codex', status: 'notStarted', tags: ['todo-alias', 'ai-plan', 'codex'], body: { content: '核查别名' } } }
  const socketPath = join(dir, 'dispatch.sock')
  const service = new RunnerService(config, {
    receiptPath,
    log: () => {},
    spawnCommand: transport(socketPath, []),
    execTodo: async args => JSON.stringify(args[0] === 'tasks' ? { tasks: [task] } : { task }),
  })
  cleanup.push(() => service.stop())
  await service.start()
  await vi.waitFor(() => expect(service.status.qq).toBe('connected'))
  await service.reconcile()
  await vi.waitFor(() => expect(notices).toHaveLength(1))
  expect(notices[0]).toMatchObject({ type: 'notice', taskId, project: 'ylf-todo', action: 'ai-plan', agent: 'codex', outcome: 'review' })
})

it.runIf(process.platform !== 'win32')('rejects executor synonyms in projectAliases and preserves historical QQ receipts across project key migration', async () => {
  const { link, config, receiptPath, socketPath, dir } = await paired()
  for (const synonym of ['astra', 'chatgpt', 'neon', 'antigravity', 'orchestrator']) {
    const badDir = await mkdtemp(join(tmpdir(), 'dispatch-bad-alias-'))
    cleanup.push(() => rm(badDir, { recursive: true, force: true }))
    await writeFile(join(badDir, 'dispatch.json'), JSON.stringify({
      channelId: randomUUID(),
      projects: ['ylf-todo'],
      projectAliases: { [synonym]: 'ylf-todo' },
      appId: '123',
      owner: 'owner',
    }), { mode: 0o600 })
    await expect(openDispatchLink(badDir, '123', 'owner')).rejects.toThrow('Invalid QQ dispatch')
  }

  const first = startService({ ...config, defaultAgent: 'codex' }, socketPath, receiptPath, 'ok')
  const dispatch = new QQDispatch(link)
  const send = vi.spyOn(link, 'send')
  const replies: string[] = []
  await first.service.start()
  await vi.waitFor(() => expect(first.service.status.qq).toBe('connected'))
  const draft = await dispatch.natural({
    kind: 'c2c',
    senderId: 'owner',
    messageId: 'plan-migrate',
    content: '帮我分析云待办的排序规则',
  })!(async (text) => {
    replies.push(text)
  })
  const code = JSON.stringify(draft).match(/el-dispatch:confirm:([a-f0-9]{16})/u)![1]
  expect(dispatch.button('confirm', code).accepted).toBe(true)
  const [request] = send.mock.calls[0]
  await vi.waitFor(() => expect(replies.join('')).toContain('已写入'))
  await first.service.reconcile()
  await vi.waitFor(() => expect(replies.join('')).toContain('待验收'))
  await first.service.stop()
  await vi.waitFor(() => expect(link.hello).toBeUndefined())

  const migratedDir = await mkdtemp(join(tmpdir(), 'dispatch-migrated-'))
  cleanup.push(() => rm(migratedDir, { recursive: true, force: true }))
  const migratedSettings = { channelId: config.qq!.channelId, projects: ['ylf-todo'] }
  await writeFile(join(migratedDir, 'dispatch.json'), JSON.stringify({
    ...migratedSettings,
    projectAliases: { 云待办: 'ylf-todo', todo: 'ylf-todo' },
    appId: '123',
    owner: 'owner',
  }), { mode: 0o600 })
  const migratedChannel = (await openDispatchLink(migratedDir, '123', 'owner'))!
  cleanup.push(() => migratedChannel.close())
  const replayed = vi.fn()
  migratedChannel.link.onReceipt = replayed
  const migratedCfgPath = join(migratedDir, 'config.json')
  await writeFile(migratedCfgPath, JSON.stringify({
    qq: { ...migratedSettings, sshHost: 'fixture', modelProfile: config.qq!.modelProfile },
    repos: { 'ylf-todo': dir },
    repoAliases: { todo: 'ylf-todo' },
    listId: config.listId,
    listTitle: config.listTitle,
  }))
  const migratedCfg = await readRunnerConfig(migratedCfgPath)
  const reopenedTask = { id: request.id, value: { title: 'QQ · 排序规则', status: 'notStarted', tags: ['todo', 'ai-fix', 'codex'], body: { content: '重新打开尝试执行' } } }
  const migratedSocket = join(migratedDir, 'dispatch.sock')
  const migratedAgents: unknown[] = []
  const second = new RunnerService(migratedCfg, {
    receiptPath,
    log: () => {},
    spawnCommand: transport(migratedSocket, migratedAgents as never),
    execTodo: async args => JSON.stringify(args[0] === 'tasks' ? { tasks: [reopenedTask] } : { task: reopenedTask }),
  })
  cleanup.push(() => second.stop())
  await second.start()
  await vi.waitFor(() => expect(second.status.qq).toBe('connected'))
  await expect(second.reconcile()).resolves.toMatchObject({ matched: false, checkedCount: 1 })
  expect(replayed).not.toHaveBeenCalled()
  expect(migratedAgents).toHaveLength(0)
})

it.runIf(process.platform !== 'win32')('rejects edge-punctuation projectAliases and blocks stale receipts for projects removed from qq.projects', async () => {
  for (const badAlias of ['-todo', '_todo', 'todo-', '.todo']) {
    const badDir = await mkdtemp(join(tmpdir(), 'dispatch-punct-alias-'))
    cleanup.push(() => rm(badDir, { recursive: true, force: true }))
    await writeFile(join(badDir, 'dispatch.json'), JSON.stringify({
      channelId: randomUUID(),
      projects: ['ylf-todo'],
      projectAliases: { [badAlias]: 'ylf-todo' },
      appId: '123',
      owner: 'owner',
    }), { mode: 0o600 })
    await expect(openDispatchLink(badDir, '123', 'owner')).rejects.toThrow('Invalid QQ dispatch')
  }

  const dir = await mkdtemp(join(tmpdir(), 'dispatch-removed-project-'))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  const channelId = randomUUID()
  const listId = randomUUID()
  const receiptPath = join(dir, 'receipts.json')
  const taskId = randomUUID()
  await writeFile(receiptPath, JSON.stringify({
    channelId,
    listId,
    receipts: [{
      type: 'receipt',
      id: taskId,
      project: 'todo',
      action: 'ai-fix',
      agent: 'codex',
      stage: 'queued',
      createdAt: Date.now(),
    }],
  }), { mode: 0o600 })
  const settings = { channelId, projects: ['other'] }
  await writeFile(join(dir, 'dispatch.json'), JSON.stringify({ ...settings, appId: '123', owner: 'owner' }), { mode: 0o600 })
  const channel = (await openDispatchLink(dir, '123', 'owner'))!
  cleanup.push(() => channel.close())
  const replayed = vi.fn()
  channel.link.onReceipt = replayed
  const configPath = join(dir, 'config.json')
  await writeFile(configPath, JSON.stringify({
    qq: { ...settings, sshHost: 'fixture' },
    repos: { todo: dir, other: dir },
    listId,
    listTitle: '自动化',
  }))
  const config = await readRunnerConfig(configPath)
  const task = { id: taskId, value: { title: '旧批准任务', status: 'notStarted', tags: ['todo', 'ai-fix', 'codex'], body: { content: 'test' } } }
  const agents: unknown[] = []
  const socketPath = join(dir, 'dispatch.sock')
  const service = new RunnerService(config, {
    receiptPath,
    log: () => {},
    spawnCommand: transport(socketPath, agents as never),
    execTodo: async args => JSON.stringify(args[0] === 'tasks' ? { tasks: [task] } : { task }),
  })
  cleanup.push(() => service.stop())
  await service.start()
  await vi.waitFor(() => expect(service.status.qq).toBe('connected'))
  await expect(service.reconcile()).resolves.toMatchObject({ matched: false, checkedCount: 1 })
  expect(replayed).not.toHaveBeenCalled()
  expect(agents).toHaveLength(0)
})
