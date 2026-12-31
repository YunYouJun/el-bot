import type {
  ChannelHealth,
  IngressAdapter,
  IngressAdapterCallbacks,
  SmartsheetChannelConfig,
  SmartsheetTargetConfig,
  TaskOutcomeEvent,
  TaskRecord,
} from '../types'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { promisify } from 'node:util'
import { redactError } from '../redact'

const execFileAsync = promisify(execFile)
const DEFAULT_EXECUTABLE = 'wecom-cli'
const DEFAULT_POLL_INTERVAL_MS = 60_000
const DEFAULT_LIMIT = 50

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1F || code === 0x7F)
      return true
  }
  return false
}

export interface SmartsheetExecResult {
  stdout: string
  stderr: string
}

export type ExecSmartsheetFn = (
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
) => Promise<SmartsheetExecResult>

export function buildScrubbedWecomCliEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    const upper = key.toUpperCase()
    if (
      upper.startsWith('WECOM_BOT_')
      || upper.startsWith('QQ_BOT_')
      || upper.startsWith('TAPD_')
      || upper === 'EL_BOT_DAEMON_TOKEN'
      || upper === 'EL_BOT_RUNNER_WEBHOOK_SECRET'
    ) {
      continue
    }
    env[key] = value
  }
  return env
}

const defaultExecSmartsheet: ExecSmartsheetFn = async (executable, args, env, timeoutMs) => {
  const { stdout, stderr } = await execFileAsync(executable, args, {
    env,
    shell: false,
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024,
  })
  return { stdout, stderr }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertSafeIdentifier(value: string, label: string): string {
  if (!value || value.includes('`') || hasControlChar(value))
    throw new Error(`Invalid Smartsheet ${label}`)
  return value
}

/** Build a validated read-only SQL query for `wecom-cli smartsheet records query`. */
export function buildSmartsheetQuerySql(target: SmartsheetTargetConfig): string {
  const fields = new Set<string>(['RECORD_ID'])
  for (const key of ['title', 'description', 'project', 'owner', 'status', 'mrUrl', 'result'] as const) {
    const fieldName = target.fields[key]
    if (fieldName)
      fields.add(assertSafeIdentifier(fieldName, `field "${key}"`))
  }
  const sheetTitle = assertSafeIdentifier(target.sheetTitle, 'sheetTitle')
  const columns = [...fields].map(name => (name === 'RECORD_ID' ? 'RECORD_ID' : `\`${name}\``)).join(', ')
  const whereClause = target.whereSql?.trim()
  if (whereClause && (whereClause.includes(';') || whereClause.includes('--') || whereClause.includes('/*')))
    throw new Error('Smartsheet whereSql contains disallowed SQL tokens')
  const limit = Math.max(1, Math.min(target.limit ?? DEFAULT_LIMIT, 200))
  return `SELECT ${columns} FROM \`${sheetTitle}\`${whereClause ? ` WHERE ${whereClause}` : ''} LIMIT ${limit}`
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined)
    return ''
  if (typeof value === 'string')
    return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value)
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (isRecord(item)) {
          const name = typeof item.name === 'string' && item.name.trim()
            ? item.name.trim()
            : typeof item.text === 'string' && item.text.trim()
              ? item.text.trim()
              : typeof item.id === 'string' && item.id.trim()
                ? item.id.trim()
                : ''
          return name
        }
        return formatCellValue(item)
      })
      .filter(Boolean)
      .join(', ')
  }
  if (isRecord(value)) {
    if (typeof value.text === 'string' && value.text.trim())
      return value.text.trim()
    if (typeof value.name === 'string' && value.name.trim())
      return value.name.trim()
  }
  return ''
}

async function parseCliJson(stdout: string): Promise<Record<string, unknown>> {
  const trimmed = stdout.trim()
  if (!trimmed)
    return {}
  let rawText = trimmed
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    const pathMatch = trimmed.match(/(\/\S+\.json)\b/)
    if (pathMatch?.[1])
      rawText = await readFile(pathMatch[1], 'utf8')
  }
  const parsed = JSON.parse(rawText) as unknown
  if (!isRecord(parsed))
    throw new Error('Unexpected wecom-cli JSON response')
  return parsed
}

function extractRows(payload: Record<string, unknown>): Array<Record<string, unknown>> {
  if (payload.errcode !== undefined && Number(payload.errcode) !== 0)
    throw new Error(`wecom-cli smartsheet error (${String(payload.errcode)}): ${String(payload.errmsg ?? 'unknown')}`)
  const values = payload.values
  if (!Array.isArray(values) || values.length === 0)
    return []
  const first = values[0]
  const decoded = typeof first === 'string' ? (JSON.parse(first) as unknown) : first
  if (!isRecord(decoded) || !Array.isArray(decoded.rows))
    return []
  return decoded.rows.filter(isRecord)
}

function formatWritebackResult(task: TaskRecord, outcome: TaskOutcomeEvent): string {
  if (outcome.stage === 'completed') {
    const parts = [`#${task.shortId} 已完成`]
    if (outcome.branch)
      parts.push(`分支: ${outcome.branch}`)
    if (outcome.mrUrl)
      parts.push(`MR: ${outcome.mrUrl}`)
    if (outcome.summary)
      parts.push(outcome.summary.slice(0, 600))
    return parts.join('\n')
  }
  if (outcome.stage === 'failed')
    return `#${task.shortId} 失败: ${outcome.errorMessage ?? '未知错误'}`.slice(0, 600)
  if (outcome.stage === 'running')
    return `#${task.shortId} 执行中${outcome.branch ? ` (${outcome.branch})` : ''}`
  return `#${task.shortId} 已派发${outcome.branch ? ` (${outcome.branch})` : ''}`
}

export interface WecomSmartsheetAdapterOptions {
  config: SmartsheetChannelConfig
  execFn?: ExecSmartsheetFn
  secrets?: () => readonly string[]
}

/** Polls WeCom Smartsheet rows via `wecom-cli` and writes back status, MR URL, and summaries. */
export class WecomSmartsheetAdapter implements IngressAdapter {
  readonly channel = 'smartsheet' as const

  private readonly executable: string
  private readonly pollIntervalMs: number
  private readonly execFn: ExecSmartsheetFn
  private callbacks?: IngressAdapterCallbacks
  private timer?: ReturnType<typeof setInterval>
  private activePoll?: Promise<void>
  private stopped = false
  private health: ChannelHealth

  constructor(private readonly options: WecomSmartsheetAdapterOptions) {
    this.executable = options.config.executable || DEFAULT_EXECUTABLE
    this.pollIntervalMs = Math.max(1000, options.config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS)
    this.execFn = options.execFn ?? defaultExecSmartsheet
    this.health = {
      channel: 'smartsheet',
      enabled: options.config.enabled,
      status: options.config.enabled ? 'disconnected' : 'disabled',
      reconnectCount: 0,
    }
  }

  getHealth(): ChannelHealth {
    return { ...this.health }
  }

  async start(callbacks: IngressAdapterCallbacks): Promise<void> {
    this.callbacks = callbacks
    this.stopped = false
    if (!this.options.config.enabled) {
      this.updateHealth({ enabled: false, status: 'disabled' })
      return
    }
    this.updateHealth({ enabled: true, status: 'connecting' })
    void this.pollOnce()
    this.timer = setInterval(() => {
      void this.pollOnce()
    }, this.pollIntervalMs)
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    if (this.options.config.enabled)
      this.updateHealth({ status: 'disconnected' })
  }

  pollOnce(): Promise<void> {
    if (this.stopped || !this.options.config.enabled || !this.callbacks)
      return Promise.resolve()
    if (this.activePoll)
      return this.activePoll
    const run = this.runPoll().finally(() => {
      if (this.activePoll === run)
        this.activePoll = undefined
    })
    this.activePoll = run
    return run
  }

  private async runPoll(): Promise<void> {
    const callbacks = this.callbacks
    if (!callbacks)
      return
    try {
      let receivedAny = false
      for (const target of this.options.config.targets) {
        if (this.stopped)
          break
        const sql = buildSmartsheetQuerySql(target)
        const { stdout } = await this.execFn(
          this.executable,
          ['smartsheet', 'records', 'query', '--docid', target.docId, '--sql', sql],
          buildScrubbedWecomCliEnv(),
          30_000,
        )
        const payload = await parseCliJson(stdout)
        const rows = extractRows(payload)
        for (const row of rows) {
          if (this.stopped)
            break
          const recordId = formatCellValue(row.RECORD_ID)
          const title = formatCellValue(row[target.fields.title])
          if (!recordId || !title)
            continue
          receivedAny = true
          const description = target.fields.description ? formatCellValue(row[target.fields.description]) : ''
          const project = (target.fields.project ? formatCellValue(row[target.fields.project]) : '') || target.defaultProject || ''
          const owner = target.fields.owner ? formatCellValue(row[target.fields.owner]) : ''
          const status = target.fields.status ? formatCellValue(row[target.fields.status]) : ''
          const lines = [`${project ? `#${project} ` : ''}[智能表格 · ${target.sheetTitle}] ${title}`]
          if (status)
            lines.push(`状态：${status}`)
          if (description)
            lines.push('', description.slice(0, 2000))
          await callbacks.onTaskEvent({
            channel: 'smartsheet',
            externalMessageId: `smartsheet:${target.id}:${recordId}`,
            receivedAt: new Date().toISOString(),
            sender: {
              id: owner || 'smartsheet',
              ...(owner ? { name: owner } : {}),
            },
            chat: {
              type: 'dm',
              id: target.id,
            },
            text: lines.join('\n'),
            attachments: [],
            ...(target.docUrl ? { sourceUrl: target.docUrl } : {}),
            sourceMeta: {
              kind: 'smartsheet',
              targetId: target.id,
              docId: target.docId,
              sheetTitle: target.sheetTitle,
              recordId,
              ...(project ? { project } : {}),
            },
            reply: { replyText: async () => {} },
          })
        }
      }
      const now = new Date().toISOString()
      this.updateHealth({
        status: 'connected',
        lastHeartbeatAt: now,
        ...(receivedAny ? { lastEventAt: now } : {}),
        lastError: undefined,
      })
    }
    catch (error) {
      this.updateHealth({
        status: 'error',
        lastError: redactError(error, this.options.secrets?.()),
      })
    }
  }

  async reportOutcome(task: TaskRecord, outcome: TaskOutcomeEvent): Promise<void> {
    if (task.sourceMeta?.kind !== 'smartsheet')
      return
    const target = this.options.config.targets.find(item => item.id === task.sourceMeta?.targetId)
    if (!target || target.writeback === false)
      return
    const recordId = task.sourceMeta.recordId
    if (!recordId)
      return

    const values: Record<string, string> = {}
    const statusValue = target.statusValues?.[outcome.stage]
    if (target.fields.status && statusValue)
      values[target.fields.status] = statusValue
    if (target.fields.mrUrl && outcome.mrUrl)
      values[target.fields.mrUrl] = outcome.mrUrl
    if (target.fields.result && (outcome.stage === 'completed' || outcome.stage === 'failed'))
      values[target.fields.result] = formatWritebackResult(task, outcome)

    if (Object.keys(values).length === 0)
      return

    const requestJson = JSON.stringify({
      docid: target.docId,
      sheet_title: target.sheetTitle,
      records: [{ record_id: recordId, values }],
    })
    let stdout = ''
    let stderr = ''
    try {
      const result = await this.execFn(
        this.executable,
        ['smartsheet', 'records', 'update', '--json', requestJson],
        buildScrubbedWecomCliEnv(),
        30_000,
      )
      stdout = result.stdout
      stderr = result.stderr
    }
    catch (error) {
      const detail = redactError(error, this.options.secrets?.())
      if (/851003|no authority/i.test(detail))
        throw new Error('Smartsheet CLI writeback denied (851003 / no authority); configure Smartsheet Webhook fallback instead of retrying CLI.')
      throw new Error(`Smartsheet writeback failed: ${detail}`)
    }

    const combined = `${stdout}\n${stderr}`
    if (/851003|no authority/i.test(combined))
      throw new Error('Smartsheet CLI writeback denied (851003 / no authority); configure Smartsheet Webhook fallback instead of retrying CLI.')
    if (stdout.trim().startsWith('{')) {
      const parsed = await parseCliJson(stdout).catch(() => undefined)
      if (parsed && parsed.errcode !== undefined && Number(parsed.errcode) !== 0)
        throw new Error(`Smartsheet writeback error (${String(parsed.errcode)}): ${String(parsed.errmsg ?? 'unknown')}`)
    }
  }

  private updateHealth(patch: Partial<ChannelHealth>): void {
    this.health = { ...this.health, ...patch }
    this.callbacks?.onHealthChange({ ...this.health })
  }
}
