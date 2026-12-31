import type {
  PaseoAgentInspection,
  PaseoConfig,
  PaseoHealth,
  PaseoProject,
  PaseoWorkspaceResult,
  TaskRecord,
} from './types'
import { execFile } from 'node:child_process'
import process from 'node:process'
import { promisify } from 'node:util'
import { redactError } from './redact'

const execFileAsync = promisify(execFile)

export interface PaseoClient {
  checkHealth: (host?: string) => Promise<PaseoHealth>
  listProjects: (host?: string) => Promise<PaseoProject[]>
  createWorktreeWorkspace: (input: {
    projectId?: string
    path: string
    branchName: string
    baseBranch?: string
    title: string
    host?: string
  }) => Promise<PaseoWorkspaceResult>
  dispatchAgent: (input: {
    workspaceId: string
    provider: string
    mode?: string
    title: string
    prompt: string
    images?: string[]
    labels?: Record<string, string>
    host?: string
  }) => Promise<{ agentId: string, workspaceId: string }>
  inspectAgent: (agentId: string, host?: string) => Promise<PaseoAgentInspection>
  listPermissions: (host?: string) => Promise<Array<{ agentId: string, requestId?: string, description?: string }>>
  getAgentLogs: (agentId: string, tail?: number, host?: string) => Promise<{ summary: string, changedFiles: string[] }>
  sendFollowup: (agentId: string, prompt: string, host?: string) => Promise<void>
  stopAgent: (agentId: string, host?: string) => Promise<void>
  openAgent: (agentId: string, host?: string) => Promise<void>
}

export function buildScrubbedPaseoEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    const upper = key.toUpperCase()
    if (
      upper.startsWith('WECOM_')
      || upper.startsWith('WECOM_CLI_')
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'string' && value.trim())
      return value.trim()
  }
  return undefined
}

function extractSummaryAndFilesFromLogs(raw: unknown): { summary: string, changedFiles: string[] } {
  const assistantMessages: string[] = []
  const fallbackChunks: string[] = []
  const fileSet = new Set<string>()
  const items = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.items)
      ? raw.items
      : isRecord(raw) && Array.isArray(raw.entries)
        ? raw.entries
        : []

  for (const item of items) {
    if (!isRecord(item))
      continue
    if (item.type === 'reasoning')
      continue
    if (item.type === 'assistant_message') {
      const content = readString(item, 'text', 'content', 'message')
      if (content)
        assistantMessages.push(content)
    }
    else if (item.type === 'text' || item.type === 'message' || item.type === 'assistant') {
      const content = readString(item, 'text', 'content', 'message')
      if (content)
        fallbackChunks.push(content)
    }
    if (item.type === 'tool_call' && isRecord(item.detail) && isRecord(item.detail.input)) {
      const path = readString(item.detail.input, 'Path', 'path', 'file_path', 'filePath')
      const toolName = readString(item, 'name') ?? ''
      if (path && /edit|write|patch|create|modify/i.test(toolName))
        fileSet.add(path)
    }
  }

  const lastSummary = assistantMessages.at(-1) ?? fallbackChunks.at(-1) ?? ''
  return {
    summary: lastSummary.trim().slice(0, 1500),
    changedFiles: [...fileSet].slice(0, 30),
  }
}

export interface ExecCommandResult {
  stdout: string
  stderr: string
}

export type ExecPaseoFn = (executable: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<ExecCommandResult>

const defaultExecPaseo: ExecPaseoFn = async (executable, args, env, timeoutMs) => {
  const { stdout, stderr } = await execFileAsync(executable, args, {
    env,
    shell: false,
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024,
  })
  return { stdout, stderr }
}

/** Paseo CLI adapter using safe `execFile` invocations and defensive JSON parsing. */
export class PaseoCliClient implements PaseoClient {
  private readonly executable: string
  private readonly defaultHost?: string
  private readonly timeoutMs: number
  private readonly execFn: ExecPaseoFn

  constructor(
    options: Pick<PaseoConfig, 'executable' | 'host'> & { timeoutMs?: number, execFn?: ExecPaseoFn },
  ) {
    this.executable = options.executable || 'paseo'
    this.defaultHost = options.host?.trim() || undefined
    this.timeoutMs = options.timeoutMs ?? 60_000
    this.execFn = options.execFn ?? defaultExecPaseo
  }

  private withHostArgs(args: string[], host?: string): string[] {
    const effectiveHost = host?.trim() || this.defaultHost
    return effectiveHost ? ['--host', effectiveHost, ...args] : args
  }

  private async runJson(args: string[], timeoutMs = this.timeoutMs, host?: string): Promise<unknown> {
    const { stdout } = await this.execFn(this.executable, this.withHostArgs(args, host), buildScrubbedPaseoEnv(), timeoutMs)
    const trimmed = stdout.trim()
    if (!trimmed)
      return {}
    return JSON.parse(trimmed) as unknown
  }

  async checkHealth(host?: string): Promise<PaseoHealth> {
    const lastCheckedAt = new Date().toISOString()
    try {
      const data = await this.runJson(['status', '--json'], 10_000, host)
      const record = isRecord(data) ? data : {}
      const running = record.localDaemon === 'running' || record.connectedDaemon === 'reachable'
      return {
        available: running,
        ...(readString(record, 'serverId') ? { serverId: readString(record, 'serverId') } : {}),
        ...(readString(record, 'daemonVersion', 'version') ? { version: readString(record, 'daemonVersion', 'version') } : {}),
        lastCheckedAt,
        ...(!running ? { lastError: 'Paseo daemon is not running' } : {}),
      }
    }
    catch (error) {
      return {
        available: false,
        lastCheckedAt,
        lastError: redactError(error),
      }
    }
  }

  async listProjects(host?: string): Promise<PaseoProject[]> {
    const data = await this.runJson(['project', 'ls', '--json'], 15_000, host)
    if (!Array.isArray(data))
      return []
    return data
      .filter(isRecord)
      .map(item => ({
        projectId: readString(item, 'projectId', 'id') ?? '',
        name: readString(item, 'name') ?? '',
        path: readString(item, 'path') ?? '',
        ...(readString(item, 'kind') ? { kind: readString(item, 'kind') } : {}),
      }))
      .filter(project => project.projectId && project.path)
  }

  async createWorktreeWorkspace(input: {
    projectId?: string
    path: string
    branchName: string
    baseBranch?: string
    title: string
    host?: string
  }): Promise<PaseoWorkspaceResult> {
    const args = ['workspace', 'create', '--isolation', 'worktree', '--mode', 'branch-off', '--new-branch', input.branchName, '--title', input.title]
    if (input.projectId)
      args.push('--project', input.projectId)
    else
      args.push('--path', input.path)
    if (input.baseBranch)
      args.push('--base', input.baseBranch)
    args.push('--json')
    const data = await this.runJson(args, 60_000, input.host)
    const record = isRecord(data) ? data : {}
    const workspaceId = readString(record, 'workspaceId', 'WorkspaceId', 'id', 'Id')
    if (!workspaceId)
      throw new Error('Paseo workspace create did not return a workspaceId')
    return {
      workspaceId,
      branch: readString(record, 'branch', 'branchName', 'Branch') ?? input.branchName,
      ...(readString(record, 'cwd', 'Cwd', 'path') ? { cwd: readString(record, 'cwd', 'Cwd', 'path') } : {}),
    }
  }

  async dispatchAgent(input: {
    workspaceId: string
    provider: string
    mode?: string
    title: string
    prompt: string
    images?: string[]
    labels?: Record<string, string>
    host?: string
  }): Promise<{ agentId: string, workspaceId: string }> {
    const args = [
      'run',
      '--workspace',
      input.workspaceId,
      '--provider',
      input.provider,
      '--title',
      input.title,
      '--no-wait',
      '--json',
    ]
    if (input.mode)
      args.push('--mode', input.mode)
    for (const imagePath of input.images ?? [])
      args.push('--image', imagePath)
    for (const [key, value] of Object.entries(input.labels ?? {}))
      args.push('--label', `${key}=${value}`)
    args.push(input.prompt)

    const data = await this.runJson(args, 60_000, input.host)
    const record = isRecord(data) ? data : {}
    const agentId = readString(record, 'agentId', 'AgentId', 'id', 'Id')
    if (!agentId)
      throw new Error('Paseo run did not return an agentId')
    return {
      agentId,
      workspaceId: readString(record, 'workspaceId', 'WorkspaceId') ?? input.workspaceId,
    }
  }

  async inspectAgent(agentId: string, host?: string): Promise<PaseoAgentInspection> {
    const data = await this.runJson(['inspect', agentId, '--json'], 20_000, host)
    const record = isRecord(data) ? data : {}
    const rawStatus = readString(record, 'Status', 'status') ?? 'unknown'
    const lowerStatus = rawStatus.toLowerCase()
    const pendingList = Array.isArray(record.PendingPermissions)
      ? record.PendingPermissions
      : Array.isArray(record.pendingPermissions)
        ? record.pendingPermissions
        : []
    const pendingPermissions = pendingList.length
    const worktree = isRecord(record.Worktree) ? record.Worktree : isRecord(record.worktree) ? record.worktree : undefined
    return {
      agentId: readString(record, 'Id', 'id', 'agentId') ?? agentId,
      status: lowerStatus,
      ...(readString(record, 'WorkspaceId', 'workspaceId') ? { workspaceId: readString(record, 'WorkspaceId', 'workspaceId') } : {}),
      ...(readString(record, 'Cwd', 'cwd') ? { cwd: readString(record, 'Cwd', 'cwd') } : {}),
      ...(worktree && readString(worktree, 'Branch', 'branch') ? { branch: readString(worktree, 'Branch', 'branch') } : {}),
      pendingPermissions,
      needsInput: pendingPermissions > 0 || lowerStatus === 'needs_input' || lowerStatus === 'waiting',
      ...(readString(record, 'Error', 'error') ? { lastError: redactError(readString(record, 'Error', 'error')) } : {}),
    }
  }

  async listPermissions(host?: string): Promise<Array<{ agentId: string, requestId?: string, description?: string }>> {
    try {
      const data = await this.runJson(['permit', 'ls', '--json'], 15_000, host)
      if (!Array.isArray(data))
        return []
      return data
        .filter(isRecord)
        .map(item => ({
          agentId: readString(item, 'agentId', 'AgentId', 'agent') ?? '',
          ...(readString(item, 'requestId', 'id') ? { requestId: readString(item, 'requestId', 'id') } : {}),
          ...(readString(item, 'description', 'title', 'tool') ? { description: readString(item, 'description', 'title', 'tool') } : {}),
        }))
        .filter(item => item.agentId)
    }
    catch {
      return []
    }
  }

  async getAgentLogs(agentId: string, tail = 40, host?: string): Promise<{ summary: string, changedFiles: string[] }> {
    try {
      const data = await this.runJson(['logs', agentId, '--tail', String(tail), '--json'], 20_000, host)
      return extractSummaryAndFilesFromLogs(data)
    }
    catch {
      return { summary: '', changedFiles: [] }
    }
  }

  async sendFollowup(agentId: string, prompt: string, host?: string): Promise<void> {
    await this.execFn(
      this.executable,
      this.withHostArgs(['send', agentId, '--behavior', 'queue', '--no-wait', '--json', prompt], host),
      buildScrubbedPaseoEnv(),
      30_000,
    )
  }

  async stopAgent(agentId: string, host?: string): Promise<void> {
    await this.execFn(this.executable, this.withHostArgs(['stop', agentId], host), buildScrubbedPaseoEnv(), 20_000)
  }

  async openAgent(agentId: string, host?: string): Promise<void> {
    await this.execFn(this.executable, this.withHostArgs(['agent', 'open', agentId], host), buildScrubbedPaseoEnv(), 15_000)
  }
}

export interface PaseoMonitorCallbacks {
  onRunning: (taskId: string, inspection: PaseoAgentInspection) => Promise<void>
  onNeedsInput: (taskId: string, inspection: PaseoAgentInspection, prompt?: string) => Promise<void>
  onCompleted: (taskId: string, inspection: PaseoAgentInspection, summary: string, changedFiles: string[]) => Promise<void>
  onFailed: (taskId: string, errorMessage: string, inspection?: PaseoAgentInspection) => Promise<void>
}

interface TrackedAgent {
  taskId: string
  agentId: string
  paseoHost?: string
  notifiedRunning: boolean
  notifiedNeedsInput: boolean
  startedAtMs: number
}

/** Polls active Paseo agents for state transitions without duplicate notifications. */
export class PaseoTaskMonitor {
  private readonly tracked = new Map<string, TrackedAgent>()
  private timer?: ReturnType<typeof setInterval>
  private polling = false

  constructor(
    private readonly paseo: PaseoClient,
    private readonly callbacks: PaseoMonitorCallbacks,
    private readonly options: { pollIntervalMs: number, timeoutMs: number },
  ) {}

  track(task: Pick<TaskRecord, 'id' | 'paseoAgentId' | 'paseoHost' | 'status' | 'needsInputPrompt'>): void {
    if (!task.paseoAgentId)
      return
    if (this.tracked.has(task.id))
      return
    this.tracked.set(task.id, {
      taskId: task.id,
      agentId: task.paseoAgentId,
      ...(task.paseoHost ? { paseoHost: task.paseoHost } : {}),
      notifiedRunning: task.status === 'running',
      notifiedNeedsInput: Boolean(task.needsInputPrompt),
      startedAtMs: Date.now(),
    })
  }

  untrack(taskId: string): void {
    this.tracked.delete(taskId)
  }

  start(): void {
    if (this.timer)
      return
    this.timer = setInterval(() => {
      void this.pollOnce()
    }, this.options.pollIntervalMs)
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  async pollOnce(): Promise<void> {
    if (this.polling || this.tracked.size === 0)
      return
    this.polling = true
    try {
      const entries = [...this.tracked.values()]
      const distinctHosts = new Set<string | undefined>()
      for (const entry of entries)
        distinctHosts.add(entry.paseoHost)
      const permByHostAndAgent = new Map<string, { agentId: string, requestId?: string, description?: string }>()
      for (const host of distinctHosts) {
        const permissions = await this.paseo.listPermissions(host).catch(() => [])
        const hostKey = host ?? ''
        for (const perm of permissions)
          permByHostAndAgent.set(`${hostKey}:${perm.agentId}`, perm)
      }
      for (const entry of entries) {
        if (Date.now() - entry.startedAtMs > this.options.timeoutMs) {
          this.tracked.delete(entry.taskId)
          await this.paseo.stopAgent(entry.agentId, entry.paseoHost).catch(() => {})
          await this.callbacks.onFailed(entry.taskId, 'Paseo Agent 执行超时，已发送停止指令。')
          continue
        }
        let inspection: PaseoAgentInspection
        try {
          inspection = await this.paseo.inspectAgent(entry.agentId, entry.paseoHost)
        }
        catch (error) {
          await this.callbacks.onFailed(entry.taskId, `查询 Paseo 状态失败：${redactError(error)}`)
          this.tracked.delete(entry.taskId)
          continue
        }

        const perm = permByHostAndAgent.get(`${entry.paseoHost ?? ''}:${entry.agentId}`)
        const needsInput = inspection.needsInput || Boolean(perm)

        if (inspection.status === 'running' && !entry.notifiedRunning) {
          entry.notifiedRunning = true
          await this.callbacks.onRunning(entry.taskId, inspection)
        }

        if (needsInput) {
          if (!entry.notifiedNeedsInput) {
            entry.notifiedNeedsInput = true
            await this.callbacks.onNeedsInput(entry.taskId, inspection, perm?.description)
          }
          continue
        }
        else {
          entry.notifiedNeedsInput = false
        }

        if (inspection.status === 'error' || inspection.status === 'failed') {
          this.tracked.delete(entry.taskId)
          await this.callbacks.onFailed(entry.taskId, inspection.lastError ?? 'Paseo Agent 执行失败。', inspection)
          continue
        }

        if (inspection.status === 'idle' || inspection.status === 'done' || inspection.status === 'closed' || inspection.status === 'completed') {
          this.tracked.delete(entry.taskId)
          const logs = await this.paseo.getAgentLogs(entry.agentId, 40, entry.paseoHost)
          await this.callbacks.onCompleted(entry.taskId, inspection, logs.summary, logs.changedFiles)
        }
      }
    }
    finally {
      this.polling = false
    }
  }
}
