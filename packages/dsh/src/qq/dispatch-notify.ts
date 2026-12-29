import type { DispatchNotice, DispatchReceipt } from '@el-bot/commands'
import type { DispatchNotifyConfig } from './dispatch-link'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export type PassiveReply = (text: string) => Promise<boolean | void>

export interface DispatchNotifierBridge {
  readonly online: () => boolean
  readonly isDeploymentPaused: () => boolean
  readonly isTakeoverPaused: () => boolean
  readonly reserveQuota: () => Promise<boolean>
  readonly sendProactive: (text: string) => Promise<unknown>
  readonly onWarn?: (message: string) => void
}

export interface DispatchNotifierOptions {
  readonly file: string
  readonly appId: string
  readonly owner: string
  readonly config: DispatchNotifyConfig
  readonly bridge: DispatchNotifierBridge
  readonly timezone?: string
  readonly now?: () => number
}

type DeliveryStatus = 'pending' | 'sent' | 'suppressed' | 'failed' | 'unknown'
type DeliveryMode = 'passive' | 'proactive'
type DeliveryKind = 'receipt' | 'notice'

interface DeliveryRecord {
  key: string
  kind: DeliveryKind
  taskId: string
  runId?: string
  stage: string
  mode: DeliveryMode
  status: DeliveryStatus
  code?: string
  messageId?: string
  createdAt: number
  updatedAt: number
}

interface NotificationJournal {
  version: 1
  appId: string
  owner: string
  enabledAt: number
  monthly: {
    month: string
    count: number
  }
  deliveries: Record<string, DeliveryRecord>
}

const MAX_BYTES = 1024 * 1024
const MAX_DELIVERIES = 256
const MAX_PROACTIVE_AGE_MS = 30 * 60_000
const MONTH_RE = /^\d{4}-\d{2}$/u
const STATUS_VALUES = new Set<DeliveryStatus>(['pending', 'sent', 'suppressed', 'failed', 'unknown'])

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function validRecord(key: string, value: unknown): value is DeliveryRecord {
  if (!isObject(value))
    return false
  return value.key === key
    && (value.kind === 'receipt' || value.kind === 'notice')
    && typeof value.taskId === 'string' && value.taskId.length > 0 && value.taskId.length <= 64
    && (value.runId === undefined || (typeof value.runId === 'string' && value.runId.length > 0 && value.runId.length <= 64))
    && typeof value.stage === 'string' && value.stage.length > 0 && value.stage.length <= 32
    && (value.mode === 'passive' || value.mode === 'proactive')
    && typeof value.status === 'string' && STATUS_VALUES.has(value.status as DeliveryStatus)
    && (value.code === undefined || (typeof value.code === 'string' && value.code.length <= 64))
    && (value.messageId === undefined || (typeof value.messageId === 'string' && value.messageId.length <= 512))
    && Number.isSafeInteger(value.createdAt) && (value.createdAt as number) >= 0
    && Number.isSafeInteger(value.updatedAt) && (value.updatedAt as number) >= 0
}

function classifyTransportError(error: unknown): { definitive: boolean, code: string } {
  const failure = error && typeof error === 'object' ? error as { bizCode?: unknown, httpStatus?: unknown } : undefined
  const code = typeof failure?.bizCode === 'number' || (typeof failure?.bizCode === 'string' && /^\d+$/u.test(failure.bizCode))
    ? String(failure.bizCode)
    : undefined
  const definitive = code !== undefined
    || (typeof failure?.httpStatus === 'number' && failure.httpStatus >= 400 && failure.httpStatus < 500)
  return {
    definitive,
    code: code ?? (definitive ? 'platform_rejected' : 'delivery_unknown'),
  }
}

export function monthKey(timestamp: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit' }).formatToParts(timestamp)
  const year = parts.find(part => part.type === 'year')?.value ?? '1970'
  const month = parts.find(part => part.type === 'month')?.value ?? '01'
  return `${year}-${month}`
}

function pruneDeliveries(deliveries: Record<string, DeliveryRecord>) {
  const entries = Object.entries(deliveries)
  if (entries.length <= MAX_DELIVERIES)
    return deliveries
  entries.sort((a, b) => a[1].updatedAt - b[1].updatedAt)
  return Object.fromEntries(entries.slice(entries.length - MAX_DELIVERIES))
}

/**
 * Durable, single-flight delivery coordinator for QQ terminal receipts and direct Todo notices.
 * Follows the reserve-before-send journal pattern so reconnect replays and ambiguous failures never duplicate sends.
 */
export class DispatchNotifier {
  private readonly now: () => number
  private readonly timezone: string
  private readonly enabled: boolean
  private journal: NotificationJournal
  private unreadable = false
  private closed = false
  private inFlight = 0
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly options: DispatchNotifierOptions) {
    this.now = options.now ?? Date.now
    this.timezone = options.timezone ?? 'Asia/Shanghai'
    this.enabled = options.config.proactiveOwner || options.config.directTodo
    this.journal = this.emptyJournal(this.now())
  }

  get active(): boolean {
    return this.inFlight > 0
  }

  private emptyJournal(timestamp: number): NotificationJournal {
    return {
      version: 1,
      appId: this.options.appId,
      owner: this.options.owner,
      enabledAt: timestamp,
      monthly: { month: monthKey(timestamp, this.timezone), count: 0 },
      deliveries: {},
    }
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation)
    this.queue = result.catch(() => {})
    return result
  }

  private async save() {
    if (!this.enabled || this.unreadable)
      return
    this.journal.deliveries = pruneDeliveries(this.journal.deliveries)
    const content = `${JSON.stringify(this.journal)}\n`
    if (Buffer.byteLength(content) > MAX_BYTES)
      throw new Error('QQ dispatch notification journal is full')
    await mkdir(dirname(this.options.file), { recursive: true, mode: 0o700 })
    const tmp = `${this.options.file}.${randomUUID()}.tmp`
    try {
      await writeFile(tmp, content, { mode: 0o600, flag: 'wx' })
      await rename(tmp, this.options.file)
    }
    finally {
      await unlink(tmp).catch(() => {})
    }
  }

  async load(): Promise<void> {
    await this.serial(async () => {
      try {
        if ((await stat(this.options.file)).size > MAX_BYTES)
          throw new Error('Oversized notification journal')
        const raw: unknown = JSON.parse(await readFile(this.options.file, 'utf8'))
        if (!isObject(raw) || raw.version !== 1 || raw.appId !== this.options.appId || raw.owner !== this.options.owner
          || !Number.isSafeInteger(raw.enabledAt) || (raw.enabledAt as number) < 0
          || !isObject(raw.monthly) || typeof raw.monthly.month !== 'string' || !MONTH_RE.test(raw.monthly.month)
          || !Number.isSafeInteger(raw.monthly.count) || (raw.monthly.count as number) < 0
          || !isObject(raw.deliveries)) {
          throw new Error('Invalid notification journal')
        }
        const entries = Object.entries(raw.deliveries)
        if (entries.length > MAX_DELIVERIES || !entries.every(([key, value]) => validRecord(key, value)))
          throw new Error('Invalid notification journal entry')
        const timestamp = this.now()
        let dirty = false
        const deliveries: Record<string, DeliveryRecord> = {}
        for (const [key, value] of entries as [string, DeliveryRecord][]) {
          if (value.status === 'pending') {
            deliveries[key] = { ...value, status: 'unknown', code: 'delivery_unknown', updatedAt: timestamp }
            dirty = true
          }
          else {
            deliveries[key] = value
          }
        }
        this.journal = {
          version: 1,
          appId: this.options.appId,
          owner: this.options.owner,
          enabledAt: raw.enabledAt as number,
          monthly: { month: raw.monthly.month as string, count: raw.monthly.count as number },
          deliveries,
        }
        if (dirty && this.enabled)
          await this.save()
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          this.journal = this.emptyJournal(this.now())
          if (this.enabled) {
            await this.save().catch(() => {
              this.unreadable = true
              this.options.bridge.onWarn?.('QQ dispatch notification journal could not be initialized; proactive sends paused')
            })
          }
          return
        }
        this.unreadable = true
        this.options.bridge.onWarn?.('QQ dispatch notification journal is unreadable; proactive sends paused')
      }
    })
  }

  close() {
    this.closed = true
  }

  statusSummary(): string | undefined {
    if (!this.options.config.proactiveOwner)
      return undefined
    if (this.unreadable)
      return '主动私聊通知：日志损坏，已暂停主动推送'
    const currentMonth = monthKey(this.now(), this.timezone)
    const count = this.journal.monthly.month === currentMonth ? this.journal.monthly.count : 0
    const lines = [`主动私聊通知：已开启（本月 ${count}/${this.options.config.monthlyLimit}）`]
    const recentFailure = Object.values(this.journal.deliveries)
      .filter(row => (row.status === 'suppressed' || row.status === 'failed' || row.status === 'unknown') && row.code !== 'baseline')
      .reverse()
      .sort((a, b) => b.updatedAt - a.updatedAt)[0]
    if (recentFailure)
      lines.push(`最近未推送：${recentFailure.taskId.slice(0, 8)}（${recentFailure.code ?? recentFailure.status}）`)
    return lines.join('\n')
  }

  notifyReceipt(receipt: DispatchReceipt, text: string, passive?: { reply: PassiveReply, until: number }): Promise<void> {
    const key = `receipt:${receipt.id}:${receipt.runId ?? receipt.createdAt}:${receipt.stage}`
    const eventTime = receipt.finishedAt ?? receipt.createdAt
    return this.deliver({
      key,
      kind: 'receipt',
      taskId: receipt.id,
      ...(receipt.runId ? { runId: receipt.runId } : {}),
      stage: receipt.stage,
      eventTime,
      text,
      passive,
    })
  }

  notifyNotice(notice: DispatchNotice, text: string): Promise<void> {
    const key = `notice:${notice.runId}`
    return this.deliver({
      key,
      kind: 'notice',
      taskId: notice.taskId,
      runId: notice.runId,
      stage: notice.outcome,
      eventTime: notice.finishedAt,
      text,
    })
  }

  private async recordSuppressed(
    item: { key: string, kind: DeliveryKind, taskId: string, runId?: string, stage: string },
    mode: DeliveryMode,
    code: string,
    existing?: DeliveryRecord,
  ) {
    const timestamp = this.now()
    const record: DeliveryRecord = existing
      ? { ...existing, mode, status: 'suppressed', code, updatedAt: timestamp }
      : {
          key: item.key,
          kind: item.kind,
          taskId: item.taskId,
          ...(item.runId ? { runId: item.runId } : {}),
          stage: item.stage,
          mode,
          status: 'suppressed',
          code,
          createdAt: timestamp,
          updatedAt: timestamp,
        }
    this.journal.deliveries[item.key] = record
    await this.save().catch(() => this.options.bridge.onWarn?.('Could not persist suppressed QQ notification'))
  }

  private async admitProactive(
    item: { key: string, kind: DeliveryKind, taskId: string, runId?: string, stage: string, eventTime: number },
    existing?: DeliveryRecord,
  ): Promise<DeliveryRecord | undefined> {
    if (this.closed || !this.options.config.proactiveOwner)
      return undefined
    if (item.kind === 'notice' && !this.options.config.directTodo)
      return undefined
    if (this.unreadable)
      return undefined
    const timestamp = this.now()
    if (item.eventTime < this.journal.enabledAt) {
      await this.recordSuppressed(item, 'proactive', 'baseline', existing)
      return undefined
    }
    if (timestamp - item.eventTime > MAX_PROACTIVE_AGE_MS) {
      await this.recordSuppressed(item, 'proactive', 'stale', existing)
      return undefined
    }
    if (this.options.bridge.isDeploymentPaused()) {
      await this.recordSuppressed(item, 'proactive', 'deployment_paused', existing)
      return undefined
    }
    if (this.options.bridge.isTakeoverPaused()) {
      await this.recordSuppressed(item, 'proactive', 'takeover_paused', existing)
      return undefined
    }
    if (!this.options.bridge.online()) {
      await this.recordSuppressed(item, 'proactive', 'offline', existing)
      return undefined
    }
    const currentMonth = monthKey(timestamp, this.timezone)
    if (this.journal.monthly.month !== currentMonth)
      this.journal.monthly = { month: currentMonth, count: 0 }
    if (this.journal.monthly.count >= this.options.config.monthlyLimit) {
      await this.recordSuppressed(item, 'proactive', 'monthly_budget', existing)
      return undefined
    }
    let reserved = false
    try {
      reserved = await this.options.bridge.reserveQuota()
    }
    catch {
      reserved = false
    }
    if (!reserved) {
      await this.recordSuppressed(item, 'proactive', 'rate_limited', existing)
      return undefined
    }
    const record: DeliveryRecord = existing
      ? { ...existing, mode: 'proactive', status: 'pending', code: undefined, updatedAt: timestamp }
      : {
          key: item.key,
          kind: item.kind,
          taskId: item.taskId,
          ...(item.runId ? { runId: item.runId } : {}),
          stage: item.stage,
          mode: 'proactive',
          status: 'pending',
          createdAt: timestamp,
          updatedAt: timestamp,
        }
    this.journal.monthly.count++
    this.journal.deliveries[item.key] = record
    try {
      await this.save()
    }
    catch {
      this.journal.monthly.count = Math.max(0, this.journal.monthly.count - 1)
      delete this.journal.deliveries[item.key]
      this.options.bridge.onWarn?.('Could not persist pending QQ notification; send aborted')
      return undefined
    }
    return record
  }

  private async deliver(item: {
    key: string
    kind: DeliveryKind
    taskId: string
    runId?: string
    stage: string
    eventTime: number
    text: string
    passive?: { reply: PassiveReply, until: number }
  }): Promise<void> {
    if (this.closed)
      return
    const plan = await this.serial(async (): Promise<
      | { action: 'noop' }
      | { action: 'passive', record?: DeliveryRecord }
      | { action: 'proactive', record: DeliveryRecord }
    > => {
      if (this.closed || this.journal.deliveries[item.key])
        return { action: 'noop' }
      if (item.passive && item.passive.until > this.now()) {
        if (this.options.bridge.isDeploymentPaused()) {
          if (this.enabled && !this.unreadable)
            await this.recordSuppressed(item, 'passive', 'deployment_paused')
          return { action: 'noop' }
        }
        if (this.options.bridge.isTakeoverPaused()) {
          if (this.enabled && !this.unreadable)
            await this.recordSuppressed(item, 'passive', 'takeover_paused')
          return { action: 'noop' }
        }
        const timestamp = this.now()
        const record: DeliveryRecord = {
          key: item.key,
          kind: item.kind,
          taskId: item.taskId,
          ...(item.runId ? { runId: item.runId } : {}),
          stage: item.stage,
          mode: 'passive',
          status: 'pending',
          createdAt: timestamp,
          updatedAt: timestamp,
        }
        this.journal.deliveries[item.key] = record
        if (this.enabled && !this.unreadable) {
          try {
            await this.save()
          }
          catch {
            delete this.journal.deliveries[item.key]
            this.options.bridge.onWarn?.('Could not persist passive QQ notification reservation')
            return { action: 'noop' }
          }
        }
        return { action: 'passive', record }
      }
      const admitted = await this.admitProactive(item)
      return admitted ? { action: 'proactive', record: admitted } : { action: 'noop' }
    })

    if (plan.action === 'noop')
      return

    let proactiveRecord: DeliveryRecord | undefined
    if (plan.action === 'passive') {
      let passiveOutcome: { status: DeliveryStatus, code?: string, fallback?: boolean }
      this.inFlight++
      try {
        const delivered = await item.passive!.reply(item.text)
        passiveOutcome = delivered === false
          ? { status: 'suppressed', code: 'takeover_paused' }
          : { status: 'sent' }
      }
      catch (error) {
        const classified = classifyTransportError(error)
        passiveOutcome = {
          status: classified.definitive ? 'failed' : 'unknown',
          code: classified.code,
          fallback: classified.definitive && this.options.config.proactiveOwner && !this.closed,
        }
      }
      finally {
        this.inFlight--
      }
      proactiveRecord = await this.serial(async () => {
        const current = this.journal.deliveries[item.key] ?? plan.record
        if (!current)
          return undefined
        if (passiveOutcome.fallback)
          return this.admitProactive(item, current)
        this.journal.deliveries[item.key] = {
          ...current,
          status: passiveOutcome.status,
          ...(passiveOutcome.code ? { code: passiveOutcome.code } : {}),
          updatedAt: this.now(),
        }
        if (this.enabled && !this.unreadable)
          await this.save().catch(() => this.options.bridge.onWarn?.('Could not update passive QQ notification status'))
        return undefined
      })
      if (!proactiveRecord)
        return
    }
    else {
      proactiveRecord = plan.record
    }

    let finalUpdate: { status: DeliveryStatus, code?: string, messageId?: string }
    this.inFlight++
    try {
      const response = await this.options.bridge.sendProactive(item.text) as { id?: unknown } | undefined
      if (typeof response?.id === 'string' && response.id) {
        finalUpdate = { status: 'sent', messageId: response.id.slice(0, 512) }
      }
      else {
        finalUpdate = { status: 'unknown', code: 'delivery_unknown' }
      }
    }
    catch (error) {
      const classified = classifyTransportError(error)
      finalUpdate = { status: classified.definitive ? 'failed' : 'unknown', code: classified.code }
    }
    finally {
      this.inFlight--
    }

    await this.serial(async () => {
      const current = this.journal.deliveries[item.key] ?? proactiveRecord
      this.journal.deliveries[item.key] = {
        ...current,
        status: finalUpdate.status,
        ...(finalUpdate.code ? { code: finalUpdate.code } : { code: undefined }),
        ...(finalUpdate.messageId ? { messageId: finalUpdate.messageId } : {}),
        updatedAt: this.now(),
      }
      await this.save().catch(() => this.options.bridge.onWarn?.('Could not update proactive QQ notification status'))
    })
  }
}
