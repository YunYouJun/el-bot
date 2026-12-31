import type {
  ChannelHealth,
  IngressAdapter,
  IngressAdapterCallbacks,
  TapdChannelConfig,
  TapdWorkspaceConfig,
  TaskOutcomeEvent,
  TaskRecord,
} from '../types'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import process from 'node:process'
import { redactError } from '../redact'

const DEFAULT_API_BASE_URL = 'https://api.tapd.cn'
const DEFAULT_WEB_BASE_URL = 'https://www.tapd.cn'
const DEFAULT_POLL_INTERVAL_MS = 60_000
const DEFAULT_TOKEN_CACHE_MS = 300_000
const DEFAULT_LIMIT = 30

export type ExecTokenCommandFn = (
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
) => Promise<string>

function buildScrubbedTokenEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    const upper = key.toUpperCase()
    if (
      upper.startsWith('WECOM_')
      || upper.startsWith('QQ_BOT_')
      || upper === 'EL_BOT_DAEMON_TOKEN'
      || upper === 'EL_BOT_RUNNER_WEBHOOK_SECRET'
    ) {
      continue
    }
    if (value !== undefined)
      env[key] = value
  }
  return env
}

const defaultExecTokenCommand: ExecTokenCommandFn = (command, args, env, timeoutMs) => {
  return new Promise<string>((resolve, reject) => {
    execFile(
      command,
      args,
      { env, shell: false, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = (stderr || error.message).trim()
          reject(new Error(detail || error.message))
          return
        }
        resolve(stdout.trim())
      },
    )
  })
}

/** Build a TAPD bug detail URL, respecting optional custom templates and `/tapd_fe` web bases. */
export function formatTapdBugUrl(
  webBaseUrl: string,
  workspaceId: string,
  bugId: string,
  template?: string,
): string {
  const cleanBase = webBaseUrl.replace(/\/+$/, '')
  const encWorkspace = encodeURIComponent(workspaceId)
  const encBug = encodeURIComponent(bugId)
  if (template?.trim()) {
    return template
      .trim()
      .replaceAll('{webBaseUrl}', cleanBase)
      .replaceAll('{workspaceId}', encWorkspace)
      .replaceAll('{bugId}', encBug)
  }
  if (cleanBase.endsWith('/tapd_fe'))
    return `${cleanBase}/${encWorkspace}/bug/detail/${encBug}`
  return `${cleanBase}/${encWorkspace}/bugtrace/bugs/view?bug_id=${encBug}`
}

/** Normalize an ISO or `YYYY-MM-DD HH:mm:ss` timestamp into TAPD query format and epoch ms. */
export function normalizeTapdTimestamp(raw: string): { queryValue: string, epochMs: number } | undefined {
  const trimmed = raw.trim()
  if (!trimmed)
    return undefined
  const dateLike = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
    ? trimmed.replace(' ', 'T')
    : trimmed
  const epochMs = Date.parse(dateLike)
  if (!Number.isFinite(epochMs))
    return undefined
  const pad = (n: number) => String(n).padStart(2, '0')
  const d = new Date(epochMs)
  const queryValue = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
    ? trimmed
    : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  return { queryValue, epochMs }
}

function isTokenExpiredMessage(text: string): boolean {
  return /expired|unauthorized|invalid[\s_-]*token|access[\s_-]*token/i.test(text)
}

interface TapdBug {
  id: string
  title?: string
  description?: string
  reporter?: string
  status?: string
  current_owner?: string
  severity?: string
  priority?: string
  created?: string
  workspace_id?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key]
  if (typeof value === 'string' && value.trim())
    return value.trim()
  if (typeof value === 'number' && Number.isFinite(value))
    return String(value)
  return undefined
}

function decodeHtmlEntities(text: string): string {
  return text
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', '\'')
    .replaceAll('&amp;', '&')
}

/** Convert TAPD HTML bug descriptions into concise plain text while preserving image links. */
export function stripTapdHtml(html: string): string {
  if (!html)
    return ''
  const withImages = html.replace(/<img\b[^>]+\bsrc=["']([^"']+)["'][^>]*>/gi, '\n[图片: $1]\n')
  const withBreaks = withImages
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
  const withoutTags = withBreaks.replace(/<[^>]+>/g, '')
  return decodeHtmlEntities(withoutTags)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function buildAuthHeader(config: TapdChannelConfig): string {
  if (config.apiToken)
    return `Bearer ${config.apiToken}`
  if (config.apiUser && config.apiPassword) {
    const encoded = Buffer.from(`${config.apiUser}:${config.apiPassword}`, 'utf8').toString('base64')
    return `Basic ${encoded}`
  }
  throw new Error('TAPD credentials missing: set TAPD_API_TOKEN or TAPD_API_USER / TAPD_API_PASSWORD')
}

function extractBugs(payload: unknown): TapdBug[] {
  if (!isRecord(payload))
    return []
  if (payload.status !== undefined && Number(payload.status) !== 1) {
    const info = readString(payload, 'info') ?? 'unknown error'
    throw new Error(`TAPD API error: ${info}`)
  }
  const data = payload.data
  if (!Array.isArray(data))
    return []
  const bugs: TapdBug[] = []
  for (const item of data) {
    if (!isRecord(item))
      continue
    const raw = isRecord(item.Bug) ? item.Bug : item
    const id = readString(raw, 'id')
    if (!id)
      continue
    bugs.push({
      id,
      ...(readString(raw, 'title') ? { title: readString(raw, 'title') } : {}),
      ...(readString(raw, 'description') ? { description: readString(raw, 'description') } : {}),
      ...(readString(raw, 'reporter') ? { reporter: readString(raw, 'reporter') } : {}),
      ...(readString(raw, 'status') ? { status: readString(raw, 'status') } : {}),
      ...(readString(raw, 'current_owner') ? { current_owner: readString(raw, 'current_owner') } : {}),
      ...(readString(raw, 'severity') ? { severity: readString(raw, 'severity') } : {}),
      ...(readString(raw, 'priority') ? { priority: readString(raw, 'priority') } : {}),
      ...(readString(raw, 'created') ? { created: readString(raw, 'created') } : {}),
      ...(readString(raw, 'workspace_id') ? { workspace_id: readString(raw, 'workspace_id') } : {}),
    })
  }
  return bugs
}

function formatBugText(bug: TapdBug, workspace: TapdWorkspaceConfig): string {
  const prefix = workspace.project ? `#${workspace.project} ` : ''
  const title = bug.title || `TAPD 缺陷 ${bug.id}`
  const desc = stripTapdHtml(bug.description ?? '')
  const lines = [`${prefix}[TAPD #${bug.id}] ${title}`]
  if (bug.status)
    lines.push(`状态：${bug.status}`)
  if (bug.severity)
    lines.push(`严重程度：${bug.severity}`)
  if (desc)
    lines.push('', desc.slice(0, 2000))
  return lines.join('\n')
}

function formatOutcomeComment(task: TaskRecord, outcome: TaskOutcomeEvent): string {
  if (outcome.stage === 'completed') {
    const lines = [
      `el-bot 任务 #${task.shortId} 已完成处理（待人工 Review）`,
      ...(outcome.branch ? [`分支：${outcome.branch}`] : []),
      ...(outcome.mrUrl ? [`MR/PR：${outcome.mrUrl}`] : []),
      ...(outcome.changedFiles?.length ? [`变更文件（${outcome.changedFiles.length}）：${outcome.changedFiles.slice(0, 12).join(', ')}`] : []),
      ...(outcome.summary ? ['', outcome.summary.slice(0, 1500)] : []),
    ]
    return lines.join('\n')
  }
  return [
    `el-bot 任务 #${task.shortId} 执行失败`,
    ...(outcome.branch ? [`分支：${outcome.branch}`] : []),
    `原因：${outcome.errorMessage ?? '未知错误'}`,
  ].join('\n')
}

export interface TapdIngressAdapterOptions {
  config: TapdChannelConfig
  fetchFn?: typeof fetch
  execTokenCommandFn?: ExecTokenCommandFn
  shouldSkipBug?: (input: { workspaceId: string, bugId: string, sourceUrl: string }) => Promise<boolean>
  secrets?: () => readonly string[]
}

/** Polls TAPD bugs into the local daemon pipeline and writes back completion comments/status. */
export class TapdIngressAdapter implements IngressAdapter {
  readonly channel = 'tapd' as const

  private readonly fetchFn: typeof fetch
  private readonly execTokenCommandFn: ExecTokenCommandFn
  private readonly apiBaseUrl: string
  private readonly webBaseUrl: string
  private readonly pollIntervalMs: number
  private readonly tokenCacheMs: number
  private cachedToken?: { value: string, expiresAtMs: number }
  private readonly dynamicSecrets = new Set<string>()
  private callbacks?: IngressAdapterCallbacks
  private timer?: ReturnType<typeof setInterval>
  private activePoll?: Promise<void>
  private stopped = false
  private health: ChannelHealth

  constructor(private readonly options: TapdIngressAdapterOptions) {
    this.fetchFn = options.fetchFn ?? fetch
    this.execTokenCommandFn = options.execTokenCommandFn ?? defaultExecTokenCommand
    this.apiBaseUrl = (options.config.apiBaseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, '')
    this.webBaseUrl = (options.config.webBaseUrl || DEFAULT_WEB_BASE_URL).replace(/\/+$/, '')
    this.pollIntervalMs = Math.max(1000, options.config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS)
    this.tokenCacheMs = Math.max(1000, options.config.tokenCacheMs ?? DEFAULT_TOKEN_CACHE_MS)
    this.health = {
      channel: 'tapd',
      enabled: options.config.enabled,
      status: options.config.enabled ? 'disconnected' : 'disabled',
      reconnectCount: 0,
    }
  }

  private collectSecrets(): readonly string[] {
    const base = this.options.secrets?.() ?? []
    if (this.dynamicSecrets.size === 0)
      return base
    return [...base, ...this.dynamicSecrets]
  }

  private async resolveAuthHeader(forceRefresh = false): Promise<string> {
    if (this.options.config.tokenCommand?.length) {
      const now = Date.now()
      if (!forceRefresh && this.cachedToken && this.cachedToken.expiresAtMs > now)
        return `Bearer ${this.cachedToken.value}`
      const [exe, ...args] = this.options.config.tokenCommand
      const raw = (await this.execTokenCommandFn(exe, args, buildScrubbedTokenEnv(), 15_000)).trim()
      const token = raw.split(/\r?\n/).find(line => line.trim())?.trim() ?? ''
      if (!token)
        throw new Error('TAPD tokenCommand returned an empty token')
      this.dynamicSecrets.add(token)
      this.cachedToken = { value: token, expiresAtMs: now + this.tokenCacheMs }
      return `Bearer ${token}`
    }
    return buildAuthHeader(this.options.config)
  }

  private canRefreshToken(): boolean {
    return Boolean(this.options.config.tokenCommand?.length)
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
      for (const workspace of this.options.config.workspaces) {
        if (this.stopped)
          break
        const bugs = await this.fetchBugs(workspace, false)
        const cutoff = workspace.createdAfter ? normalizeTapdTimestamp(workspace.createdAfter) : undefined
        for (const bug of bugs) {
          if (this.stopped)
            break
          if (cutoff && bug.created) {
            const bugTs = normalizeTapdTimestamp(bug.created)
            if (bugTs && bugTs.epochMs <= cutoff.epochMs)
              continue
          }
          const workspaceId = bug.workspace_id ?? workspace.workspaceId
          const sourceUrl = formatTapdBugUrl(this.webBaseUrl, workspaceId, bug.id, this.options.config.bugUrlTemplate)
          if (this.options.shouldSkipBug) {
            const skipped = await this.options.shouldSkipBug({ workspaceId, bugId: bug.id, sourceUrl }).catch(() => false)
            if (skipped)
              continue
          }
          receivedAny = true
          await callbacks.onTaskEvent({
            channel: 'tapd',
            externalMessageId: `tapd:${workspaceId}:${bug.id}`,
            receivedAt: new Date().toISOString(),
            sender: {
              id: bug.reporter ?? 'tapd',
              ...(bug.reporter ? { name: bug.reporter } : {}),
            },
            chat: {
              type: 'dm',
              id: workspaceId,
            },
            text: formatBugText(bug, workspace),
            attachments: [],
            sourceUrl,
            sourceMeta: {
              kind: 'tapd',
              workspaceId,
              bugId: bug.id,
              ...(workspace.project ? { project: workspace.project } : {}),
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
        lastError: redactError(error, this.collectSecrets()),
      })
    }
  }

  private async fetchBugs(workspace: TapdWorkspaceConfig, forceRefresh: boolean): Promise<TapdBug[]> {
    const authHeader = await this.resolveAuthHeader(forceRefresh)
    const url = new URL(`${this.apiBaseUrl}/bugs`)
    url.searchParams.set('workspace_id', workspace.workspaceId)
    if (workspace.owners?.length)
      url.searchParams.set('current_owner', workspace.owners.join(','))
    if (workspace.statuses?.length)
      url.searchParams.set('status', workspace.statuses.join('|'))
    if (workspace.labels?.length)
      url.searchParams.set('label', workspace.labels.join(','))
    if (workspace.createdAfter) {
      const cutoff = normalizeTapdTimestamp(workspace.createdAfter)
      if (cutoff)
        url.searchParams.set('created', `>${cutoff.queryValue}`)
    }
    url.searchParams.set('order', 'created desc')
    url.searchParams.set('limit', String(workspace.limit ?? DEFAULT_LIMIT))

    const response = await this.fetchFn(url, {
      method: 'GET',
      headers: {
        Authorization: authHeader,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(15_000),
    })
    if (response.status === 401 && !forceRefresh && this.canRefreshToken()) {
      this.cachedToken = undefined
      return this.fetchBugs(workspace, true)
    }
    if (!response.ok)
      throw new Error(`TAPD HTTP ${response.status}`)
    const payload = await response.json() as unknown
    if (
      isRecord(payload)
      && payload.status !== undefined
      && Number(payload.status) !== 1
      && !forceRefresh
      && this.canRefreshToken()
      && isTokenExpiredMessage(`${readString(payload, 'info') ?? ''} ${readString(payload, 'message') ?? ''}`)
    ) {
      this.cachedToken = undefined
      return this.fetchBugs(workspace, true)
    }
    return extractBugs(payload)
  }

  private async postJsonWithRetry(url: string, body: Record<string, unknown>, label: string, forceRefresh = false): Promise<void> {
    const authHeader = await this.resolveAuthHeader(forceRefresh)
    const res = await this.fetchFn(url, {
      method: 'POST',
      headers: {
        'Authorization': authHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })
    if (res.status === 401 && !forceRefresh && this.canRefreshToken()) {
      this.cachedToken = undefined
      return this.postJsonWithRetry(url, body, label, true)
    }
    if (!res.ok)
      throw new Error(`TAPD ${label} HTTP ${res.status}`)
    const data = await res.json().catch(() => undefined) as Record<string, unknown> | undefined
    if (data && data.status !== undefined && Number(data.status) !== 1) {
      const info = readString(data, 'info') ?? readString(data, 'message') ?? 'unknown'
      if (!forceRefresh && this.canRefreshToken() && isTokenExpiredMessage(info)) {
        this.cachedToken = undefined
        return this.postJsonWithRetry(url, body, label, true)
      }
      throw new Error(`TAPD ${label} failed: ${info}`)
    }
  }

  async reportOutcome(task: TaskRecord, outcome: TaskOutcomeEvent): Promise<void> {
    if (this.options.config.writeback === false)
      return
    if (task.sourceMeta?.kind !== 'tapd')
      return
    if (outcome.stage !== 'completed' && outcome.stage !== 'failed')
      return
    const workspaceId = task.sourceMeta.workspaceId
    const bugId = task.sourceMeta.bugId
    if (!workspaceId || !bugId)
      return

    await this.postJsonWithRetry(
      `${this.apiBaseUrl}/comments`,
      {
        workspace_id: workspaceId,
        entry_id: bugId,
        entry_type: 'bug',
        author: this.options.config.commentAuthor || 'el-bot',
        description: formatOutcomeComment(task, outcome),
      },
      'comment writeback',
    )

    if (outcome.stage === 'completed' && this.options.config.resolvedStatus) {
      await this.postJsonWithRetry(
        `${this.apiBaseUrl}/bugs`,
        {
          workspace_id: workspaceId,
          id: bugId,
          status: this.options.config.resolvedStatus,
        },
        'status writeback',
      )
    }
  }

  private updateHealth(patch: Partial<ChannelHealth>): void {
    this.health = { ...this.health, ...patch }
    this.callbacks?.onHealthChange({ ...this.health })
  }
}
