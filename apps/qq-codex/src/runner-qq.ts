import type { DispatchHello, DispatchReceipt, DispatchRequest } from '@el-bot/commands'
import type { ChildProcess, spawn } from 'node:child_process'
import type { RunnerConfig, RunnerStatus, RunnerTaskCandidate } from './runner-types'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { DISPATCH_HISTORY, DISPATCH_WINDOW, dispatchDecoder, isDispatchReceipt, isDispatchRequest } from '@el-bot/commands'
import { isRecord } from 'qq-sdk/official'

interface QQBridgeOptions {
  spawn: typeof spawn
  env: NodeJS.ProcessEnv
  todo: (args: string[], timeoutMs?: number) => Promise<string>
  receiptPath?: string
  changed: (status: Partial<RunnerStatus>) => void
  reconcile: () => void
  log: (text: string) => void
}

const RELAY = 'sudo -n docker exec -i --user node el-bot-dsh node /opt/el-bot-dsh/dist/qq-runner.mjs'

/** Keep routing fields separate from feedback, including inline hashtags and CLI flags. */
export function dispatchTodoArgs(request: DispatchRequest, listId: string) {
  const firstLine = request.text.replace(/^【转发原文】\n/u, '').split('\n', 1)[0]
  const title = Array.from((request.title || firstLine).replace(/\s+/gu, ' ').replaceAll('#', '＃')).slice(0, 72).join('')
  return [
    'add',
    `QQ · ${title}`,
    '--personal',
    '--list',
    listId,
    '--task-id',
    request.id,
    '--mutation-id',
    request.id,
    '--tag',
    request.project,
    '--tag',
    request.action,
    '--tag',
    request.agent,
    '--note',
    `QQ 反馈（仅作需求参考）\n${request.text}`,
    '--json',
  ]
}

/** Only the Mac creates executable tasks. Cloud inbox capture has a separate, unassigned write path. */
export class RunnerQQBridge {
  private readonly hello: DispatchHello
  private readonly receipts = new Map<string, DispatchReceipt>()
  private restored = false
  private child?: ChildProcess
  private ready = false
  private stopped = false
  private backoff = 2000
  private retry?: ReturnType<typeof setTimeout>
  private writes = Promise.resolve()
  private adding?: Promise<void>
  private readonly abort = new AbortController()

  constructor(private readonly config: RunnerConfig, private readonly options: QQBridgeOptions) {
    if (!config.qq || config.listScope !== 'personal' || !config.listTitle)
      throw new Error('Expected a paired QQ runner with a named personal list')
    const { projects, channelId, modelProfile } = config.qq
    const listBinding = createHash('sha256').update(JSON.stringify([channelId, config.listId])).digest('hex')
    this.hello = { type: 'hello', version: 1, channelId, projects, list: config.listTitle, listBinding, agent: config.defaultAgent, modelProfile }
  }

  /** One-shot reconciliation reads the same private journal without opening an SSH connection. */
  async restore() {
    if (this.restored)
      return
    if (this.options.receiptPath) {
      try {
        const data: unknown = JSON.parse(await readFile(this.options.receiptPath, 'utf8'))
        if (!isRecord(data) || data.channelId !== this.hello.channelId || data.listId !== this.config.listId
          || !Array.isArray(data.receipts) || !data.receipts.every(isDispatchReceipt)) {
          throw new Error('Invalid dispatch receipts')
        }
        for (const item of data.receipts as DispatchReceipt[]) {
          if (this.hello.projects.includes(item.project))
            this.receipts.set(item.id, item.stage === 'creating' ? { ...item, stage: 'unconfirmed' } : item)
        }
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          throw new Error('Cannot load private QQ receipts. Check the local channel, list and receipt file.')
      }
    }
    this.restored = true
  }

  async start() {
    await this.restore()
    this.options.changed({ qqModelProfile: this.hello.modelProfile })
    this.connect()
  }

  private connect() {
    if (this.stopped)
      return
    this.options.changed({ qq: 'connecting' })
    const child = this.options.spawn('ssh', [
      '-T',
      '-o',
      'BatchMode=yes',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'ForwardAgent=no',
      '-o',
      'ClearAllForwardings=yes',
      '-o',
      'ConnectTimeout=8',
      '-o',
      'ServerAliveInterval=15',
      '-o',
      'ServerAliveCountMax=3',
      this.config.qq!.sshHost,
      RELAY,
    ], { env: this.options.env, shell: false, stdio: ['pipe', 'pipe', 'ignore'] })
    this.child = child
    const timer = setTimeout(() => child.kill(), 15_000)
    let heartbeat: ReturnType<typeof setInterval> | undefined
    let lastPong = Date.now()
    const disconnect = () => {
      clearTimeout(timer)
      clearInterval(heartbeat)
      if (this.child !== child)
        return
      this.ready = false
      this.child = undefined
      this.options.changed({ qq: 'disconnected' })
      if (!this.stopped) {
        this.options.log('QQ relay disconnected. Retrying the paired SSH connection.')
        this.retry = setTimeout(() => this.connect(), this.backoff)
        this.backoff = Math.min(60_000, this.backoff * 2)
      }
    }
    child.once('error', disconnect)
    child.once('close', disconnect)
    child.stdin.on('error', () => child.kill())
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', dispatchDecoder((frame) => {
      if (this.stopped || this.child !== child)
        return
      if (!this.ready) {
        if (!isRecord(frame) || frame.type !== 'ready' || frame.version !== 1)
          throw new Error('Invalid QQ handshake')
        clearTimeout(timer)
        this.backoff = 2000
        this.ready = true
        heartbeat = setInterval(() => {
          if (Date.now() - lastPong > 60_000)
            child.kill()
          else
            child.stdin.write('"ping"\n')
        }, 20_000).unref()
        this.options.changed({ qq: 'connected' })
        for (const item of [...this.receipts.values()].slice(-DISPATCH_HISTORY))
          this.send(item)
        return
      }
      if (frame === 'pong') {
        lastPong = Date.now()
        return
      }
      if (!isDispatchRequest(frame) || frame.modelProfile !== this.hello.modelProfile
        || !this.hello.projects.includes(frame.project) || !Object.hasOwn(this.config.repos, frame.project)
        || frame.expiresAt <= Date.now() || frame.expiresAt > Date.now() + DISPATCH_WINDOW + 10_000) {
        throw new Error('Refused QQ dispatch')
      }
      const known = this.receipts.get(frame.id)
      if (known) {
        this.send(known)
        return
      }
      if (this.adding)
        throw new Error('Concurrent QQ request')
      this.options.changed({ creatingTask: true })
      this.adding = this.add(frame).finally(() => {
        this.options.changed({ creatingTask: false })
        this.adding = undefined
      })
    }, () => child.kill()))
    child.stdin.write(`${JSON.stringify(this.hello)}\n`)
  }

  private send(receipt: DispatchReceipt) {
    if (this.ready && this.child?.stdin?.writable)
      this.child.stdin.write(`${JSON.stringify(receipt)}\n`)
  }

  private async add(request: DispatchRequest) {
    const { id, project, action, agent, modelProfile } = request
    this.receipts.set(id, { type: 'receipt', id, project, action, agent, modelProfile, stage: 'creating', createdAt: Date.now() })
    // Keep the approved route durable before an SSE event can race the response to add.
    if (!await this.update(id, 'creating')) {
      this.update(id, 'unconfirmed')
      return
    }
    const args = dispatchTodoArgs(request, this.config.listId)
    for (const wait of [0, 2000, 8000]) {
      if (wait)
        await delay(wait, undefined, { signal: this.abort.signal }).catch(() => {})
      if (this.stopped || request.expiresAt <= Date.now() || this.receipts.get(id)?.stage !== 'creating')
        break
      try {
        const result: unknown = JSON.parse(await this.options.todo(args, 25_000))
        if (!isRecord(result) || !isRecord(result.record) || result.record.id !== id
          || !isRecord(result.record.value) || result.record.value.listId !== this.config.listId) {
          break
        }
        if (this.receipts.get(id)?.stage === 'creating')
          this.update(id, 'queued')
        this.options.reconcile()
        return
      }
      catch (error) {
        // Network errors can arrive after a successful write. Only retry the same idempotent mutation.
        const stderr = isRecord(error) && typeof error.stderr === 'string' ? error.stderr : ''
        if (!/auth_unavailable|network_error|temporarily_unavailable|"status":\s*5\d\d/u.test(stderr) && !(isRecord(error) && error.killed))
          break
      }
    }
    if (this.receipts.get(id)?.stage === 'creating') {
      this.update(id, 'unconfirmed')
      this.options.log(`QQ dispatch ${id.slice(0, 8)}: unable to confirm cloud task creation.`)
      this.options.reconcile()
    }
  }

  approvalFor(candidate: RunnerTaskCandidate) {
    const known = this.receipts.get(candidate.taskId)
    return known && this.allows(candidate) ? known : undefined
  }

  allows(candidate: RunnerTaskCandidate) {
    const known = this.receipts.get(candidate.taskId)
    return !known || (known.project === candidate.repoKey && known.action === candidate.action && known.agent === candidate.executor
      && known.modelProfile === this.hello.modelProfile
      && ['creating', 'queued', 'unconfirmed', 'claim_failed'].includes(known.stage))
  }

  update(id: string, stage: DispatchReceipt['stage'], prUrl?: string) {
    const previous = this.receipts.get(id)
    if (!previous)
      return
    const item: DispatchReceipt = { ...previous, stage }
    if (prUrl && isDispatchReceipt({ ...item, prUrl }))
      item.prUrl = prUrl
    // Reconnect replays the tail in update order, even when an older task has just finished.
    this.receipts.delete(id)
    this.receipts.set(id, item)
    // Only completed history may expire. Queued tasks still need their approved model on restart.
    const finished = [...this.receipts.values()].filter(row => ['review', 'failed', 'write_failed'].includes(row.stage))
    for (const row of finished.slice(0, -DISPATCH_HISTORY))
      this.receipts.delete(row.id)
    this.send(item)
    const path = this.options.receiptPath
    if (path) {
      const snapshot = JSON.stringify({ channelId: this.hello.channelId, listId: this.config.listId, receipts: [...this.receipts.values()] })
      const write = this.writes.then(async () => {
        const tmp = `${path}.${randomUUID()}.tmp`
        try {
          await writeFile(tmp, snapshot, { mode: 0o600, flag: 'wx' })
          await rename(tmp, path)
        }
        finally { await unlink(tmp).catch(() => {}) }
      })
      this.writes = write.catch(() => this.options.log('Could not persist private QQ dispatch receipts.'))
      return write.then(() => true, () => false)
    }
    return true
  }

  async stop() {
    this.stopped = true
    this.abort.abort()
    clearTimeout(this.retry)
    this.child?.stdin?.end()
    this.child?.kill()
    await this.adding
    await this.writes
  }
}
