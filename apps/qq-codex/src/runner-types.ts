import type { DispatchConfig, DispatchModelProfile } from '@el-bot/commands'

export type RunnerAgent = 'agy' | 'codex'
export type RunnerAction = 'ai-fix' | 'ai-plan'
export type RunnerListScope = 'personal' | 'shared'

export interface RunnerPaths {
  config: string
  state: string
  log: string
  socket: string
  lock: string
}

export interface RunnerWebhookConfig {
  enabled: boolean
  host: string
  port: number
  secretEnv: string
}

export interface RunnerNotifyConfig {
  url: string
  secretHeader?: string
  secretEnv?: string
}

export interface RunnerConfig {
  listId: string
  listTitle?: string
  listScope: RunnerListScope
  defaultAgent: RunnerAgent
  repos: Record<string, string>
  repoAliases?: Record<string, string>
  todoExecutable: string
  agyExecutable: string
  codexExecutable: string
  agyModel?: string
  codexModel?: string
  agyAutoApprove?: boolean
  worktreeRoot: string
  taskTimeoutMs: number
  reconcileFallbackMs: number
  webhook?: RunnerWebhookConfig
  notify?: RunnerNotifyConfig
  qq?: DispatchConfig & { sshHost: string, modelProfile?: DispatchModelProfile, notifyDirectTodo?: boolean }
}

export interface RunnerTaskCandidate {
  taskId: string
  shortId: string
  title: string
  action: RunnerAction
  repoKey: string
  repoPath: string
  executor: RunnerAgent
}

export interface RunnerRecentRun {
  taskId: string
  shortId: string
  title: string
  project: string
  action: RunnerAction
  executor: RunnerAgent
  status: 'ok' | 'failed' | 'cancelled'
  branch?: string
  workdir?: string
  prUrl?: string
  startedAt: string
  finishedAt: string
  summary: string
}

export interface RunnerStatus {
  phase: 'stopped' | 'starting' | 'running' | 'stopping' | 'unmanaged'
  pid?: number
  startedAt?: string
  sse: 'disconnected' | 'connecting' | 'connected'
  webhook: 'disabled' | 'listening'
  qq?: 'connecting' | 'connected' | 'disconnected'
  qqModelProfile?: DispatchModelProfile
  creatingTask?: boolean
  paused: boolean
  agyAutoApprove: boolean
  busy: boolean
  currentTask?: {
    id: string
    title: string
    project: string
    action: RunnerAction
    executor: RunnerAgent
    startedAt?: string
    branch?: string
    workdir?: string
    outputPreview?: string
  }
  recentRuns?: RunnerRecentRun[]
  lastEventAt?: string
  lastReconcileAt?: string
  processedCount: number
  message?: string
}

export type ReconcileResult
  = | { matched: false, checkedCount: number }
    | { skipped: 'paused' }
    | { skipped: 'in_progress', inProgressId: string }
    | ({ matched: true } & RunnerTaskCandidate)
    | { executed: true, taskId: string, status: 'ok' | 'failed' | 'cancelled', prUrl?: string, exitCode: number | null }
