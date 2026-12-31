import type { PaseoClient } from './paseo'
import type {
  LocalExecutorConfig,
  PaseoAgentInspection,
  PaseoHealth,
  PaseoProject,
  PaseoWorkspaceResult,
} from './types'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { redactError } from './redact'
import { buildCliProviderCommand } from './ssh-executor'

const DEFAULT_RUN_ROOT = '~/.el-bot/daemon/local-runs'
const DEFAULT_WORKTREE_ROOT = '~/.el-bot/daemon/worktrees'
const DEFAULT_PROVIDER = 'codex'
const DEFAULT_MODE = 'workspace-write'
const SUPPORTED_CLIS = ['codex', 'codebuddy', 'agy', 'opencode', 'claude'] as const
const SAFE_ID_RE = /^[\w.-]{1,80}$/
const SAFE_BRANCH_RE = /^[a-z0-9][\w./-]{0,120}$/i

export interface LocalCommandResult {
  stdout: string
  stderr: string
}

export type ExecLocalFn = (
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
) => Promise<LocalCommandResult>

export type SpawnDetachedFn = (
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv,
) => Promise<number | undefined>

function expandHome(rawPath: string, home = homedir()): string {
  if (rawPath === '~')
    return home
  if (rawPath.startsWith('~/'))
    return join(home, rawPath.slice(2))
  return resolve(rawPath)
}

function assertSafeId(value: string, label: string): string {
  if (!SAFE_ID_RE.test(value))
    throw new Error(`Invalid ${label}: "${value}"`)
  return value
}

function assertSafeBranch(value: string, label: string): string {
  if (!SAFE_BRANCH_RE.test(value) || value.includes('..') || value.endsWith('/') || value.endsWith('.lock'))
    throw new Error(`Invalid ${label}: "${value}"`)
  return value
}

function shellQuote(value: string): string {
  return `'${value.replaceAll('\'', '\'\\\'\'')}'`
}

function slugifyBranch(branch: string): string {
  return branch.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'task'
}

function parseChangedFiles(porcelain: string): string[] {
  const files: string[] = []
  for (const rawLine of porcelain.split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (!line || line.length < 4)
      continue
    files.push(line.slice(3).trim())
  }
  return files.slice(0, 40)
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0)
    return false
  try {
    process.kill(pid, 0)
    return true
  }
  catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Build a scrubbed environment for local coding CLI processes while enriching standard CLI PATH dirs. */
export function buildScrubbedLocalEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): NodeJS.ProcessEnv {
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
    if (value !== undefined)
      env[key] = value
  }
  const extraPaths = [
    join(home, '.local', 'bin'),
    join(home, '.opencode', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, 'Library', 'pnpm'),
    join(home, 'Library', 'pnpm', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  const current = (env.PATH || '/usr/bin:/bin').split(':').filter(Boolean)
  const merged = [...new Set([...extraPaths, ...current])]
  env.PATH = merged.join(':')
  return env
}

const defaultExecLocal: ExecLocalFn = (executable, args, env, timeoutMs) => {
  return new Promise<LocalCommandResult>((resolvePromise, reject) => {
    execFile(
      executable,
      args,
      { env, shell: false, timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = (stderr || stdout || error.message).trim()
          reject(new Error(detail || error.message))
          return
        }
        resolvePromise({ stdout, stderr })
      },
    )
  })
}

const defaultSpawnDetached: SpawnDetachedFn = async (executable, args, env) => {
  const child = spawn(executable, args, {
    detached: true,
    stdio: 'ignore',
    env,
  })
  const pid = child.pid
  child.unref()
  return pid
}

async function readOptionalFile(filePath: string): Promise<string> {
  try {
    return (await readFile(filePath, 'utf8')).trim()
  }
  catch {
    return ''
  }
}

export interface LocalCliExecutorOptions extends LocalExecutorConfig {
  home?: string
  execFn?: ExecLocalFn
  spawnFn?: SpawnDetachedFn
  openTerminalFn?: (logCommand: string) => Promise<void>
}

/**
 * Zero-idle-memory local Coding Agent executor.
 * Uses isolated `git worktree` directories and detached runner scripts so no agent server stays resident.
 */
export class LocalCliExecutor implements PaseoClient {
  private readonly home: string
  private readonly runRoot: string
  private readonly worktreeRoot: string
  private readonly defaultProvider: string
  private readonly defaultMode: string
  private readonly execFn: ExecLocalFn
  private readonly spawnFn: SpawnDetachedFn
  private readonly openTerminalFn?: (logCommand: string) => Promise<void>

  constructor(options: LocalCliExecutorOptions = {}) {
    this.home = options.home ?? homedir()
    this.runRoot = expandHome(options.runRoot || DEFAULT_RUN_ROOT, this.home)
    this.worktreeRoot = expandHome(options.worktreeRoot || DEFAULT_WORKTREE_ROOT, this.home)
    this.defaultProvider = options.defaultProvider || DEFAULT_PROVIDER
    this.defaultMode = options.defaultMode || DEFAULT_MODE
    this.execFn = options.execFn ?? defaultExecLocal
    this.spawnFn = options.spawnFn ?? defaultSpawnDetached
    this.openTerminalFn = options.openTerminalFn
  }

  private env(): NodeJS.ProcessEnv {
    return buildScrubbedLocalEnv(process.env, this.home)
  }

  async checkHealth(): Promise<PaseoHealth> {
    const lastCheckedAt = new Date().toISOString()
    const env = this.env()
    let hasGit = false
    try {
      await this.execFn('git', ['--version'], env, 5000)
      hasGit = true
    }
    catch {
      hasGit = false
    }
    const found: string[] = []
    for (const cli of SUPPORTED_CLIS) {
      try {
        await this.execFn('which', [cli], env, 3000)
        found.push(cli)
      }
      catch {
        // Ignore missing CLIs.
      }
    }
    const available = hasGit && found.length > 0
    return {
      available,
      serverId: hostname(),
      version: found.length ? `local:${found.join(',')}` : 'local:none',
      lastCheckedAt,
      ...(!available ? { lastError: hasGit ? 'No supported coding agent CLI found locally' : 'git not found locally' } : {}),
    }
  }

  async listProjects(): Promise<PaseoProject[]> {
    return []
  }

  private async resolveBaseRef(repoPath: string, baseBranch: string | undefined, env: NodeJS.ProcessEnv): Promise<string> {
    if (baseBranch)
      return assertSafeBranch(baseBranch, 'baseBranch')
    for (const candidate of ['origin/main', 'origin/master', 'main', 'master']) {
      try {
        await this.execFn('git', ['-C', repoPath, 'rev-parse', '--verify', candidate], env, 10_000)
        return candidate
      }
      catch {
        // Try next candidate.
      }
    }
    return 'HEAD'
  }

  async createWorktreeWorkspace(input: {
    projectId?: string
    path: string
    branchName: string
    baseBranch?: string
    title: string
    host?: string
  }): Promise<PaseoWorkspaceResult> {
    const repoPath = expandHome(input.path, this.home)
    const info = await stat(repoPath)
    if (!info.isDirectory())
      throw new Error(`Local project path is not a directory: ${repoPath}`)

    const branch = assertSafeBranch(input.branchName, 'branchName')
    const env = this.env()
    const baseRef = await this.resolveBaseRef(repoPath, input.baseBranch, env)
    const workspaceId = `locws_${randomUUID().slice(0, 12)}`
    const wtDir = join(this.worktreeRoot, `${slugifyBranch(branch)}-${workspaceId.slice(-6)}`)
    const wsDir = join(this.runRoot, 'workspaces')

    await mkdir(this.worktreeRoot, { recursive: true, mode: 0o700 })
    await mkdir(wsDir, { recursive: true, mode: 0o700 })
    await this.execFn('git', ['-C', repoPath, 'worktree', 'add', '-B', branch, wtDir, baseRef], env, 60_000)

    const wsFile = join(wsDir, `${workspaceId}.json`)
    await writeFile(wsFile, `${JSON.stringify({ workspaceId, repoPath, branch, cwd: wtDir, title: input.title }, null, 2)}\n`, { mode: 0o600 })
    await chmod(wsFile, 0o600)

    return { workspaceId, branch, cwd: wtDir }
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
    const workspaceId = assertSafeId(input.workspaceId, 'workspaceId')
    const wsFile = join(this.runRoot, 'workspaces', `${workspaceId}.json`)
    const wsMeta = JSON.parse(await readFile(wsFile, 'utf8')) as { cwd?: string }
    if (!wsMeta.cwd)
      throw new Error(`Workspace metadata missing cwd: ${workspaceId}`)

    const agentId = `locagt_${randomUUID().slice(0, 12)}`
    const provider = input.provider || this.defaultProvider
    const mode = input.mode || this.defaultMode
    const runDir = join(this.runRoot, 'runs', agentId)
    await mkdir(runDir, { recursive: true, mode: 0o700 })
    await chmod(runDir, 0o700)

    const providerCmd = buildCliProviderCommand({
      provider,
      mode,
      workdirVar: 'WORKDIR',
      runDirVar: 'RUN_DIR',
      images: input.images,
    })
    const runnerScript = [
      '#!/usr/bin/env bash',
      'set -u',
      'RUN_DIR="$1"',
      'WORKDIR="$2"',
      'echo "$$" > "$RUN_DIR/pid"',
      'echo "running" > "$RUN_DIR/status"',
      'cd "$WORKDIR" || { echo "failed" > "$RUN_DIR/status"; echo "1" > "$RUN_DIR/exit_code"; echo "Cannot cd into workdir" > "$RUN_DIR/output.log"; exit 1; }',
      `(${providerCmd}) >> "$RUN_DIR/output.log" 2>&1`,
      'RC=$?',
      'echo "$RC" > "$RUN_DIR/exit_code"',
      'git -C "$WORKDIR" status --porcelain=v1 > "$RUN_DIR/changed-files.txt" 2>/dev/null || true',
      'if [ "$RC" -eq 0 ]; then',
      '  echo "completed" > "$RUN_DIR/status"',
      'else',
      '  echo "failed" > "$RUN_DIR/status"',
      'fi',
      '',
    ].join('\n')

    await writeFile(join(runDir, 'prompt.txt'), input.prompt, { mode: 0o600 })
    await writeFile(join(runDir, 'meta.json'), `${JSON.stringify({ agentId, workspaceId, provider, mode, title: input.title, labels: input.labels ?? {} }, null, 2)}\n`, { mode: 0o600 })
    await writeFile(join(runDir, 'workdir'), wsMeta.cwd, { mode: 0o600 })
    await writeFile(join(runDir, 'status'), 'dispatched\n', { mode: 0o600 })
    await writeFile(join(runDir, 'output.log'), '', { mode: 0o600 })
    const runnerPath = join(runDir, 'runner.sh')
    await writeFile(runnerPath, runnerScript, { mode: 0o700 })
    await chmod(runnerPath, 0o700)

    const pid = await this.spawnFn('bash', [runnerPath, runDir, wsMeta.cwd], this.env())
    if (pid)
      await writeFile(join(runDir, 'pid'), `${pid}\n`, { mode: 0o600 })

    return { agentId, workspaceId }
  }

  async inspectAgent(agentId: string): Promise<PaseoAgentInspection> {
    const safeAgentId = assertSafeId(agentId, 'agentId')
    const runDir = join(this.runRoot, 'runs', safeAgentId)
    await stat(runDir)

    let status = (await readOptionalFile(join(runDir, 'status')) || 'unknown').toLowerCase()
    const pidText = await readOptionalFile(join(runDir, 'pid'))
    const pid = /^\d+$/.test(pidText) ? Number(pidText) : undefined
    const rc = await readOptionalFile(join(runDir, 'exit_code'))
    const workdir = await readOptionalFile(join(runDir, 'workdir'))
    let workspaceId: string | undefined
    try {
      const meta = JSON.parse(await readFile(join(runDir, 'meta.json'), 'utf8')) as { workspaceId?: string }
      workspaceId = meta.workspaceId
    }
    catch {
      workspaceId = undefined
    }

    let branch: string | undefined
    if (workdir) {
      try {
        const res = await this.execFn('git', ['-C', workdir, 'rev-parse', '--abbrev-ref', 'HEAD'], this.env(), 5000)
        branch = res.stdout.trim() || undefined
      }
      catch {
        branch = undefined
      }
    }

    if (status === 'running' && pid && !isPidAlive(pid)) {
      status = rc === '0' ? 'completed' : 'failed'
    }

    let lastError: string | undefined
    if (status === 'failed') {
      const output = await readOptionalFile(join(runDir, 'output.log'))
      if (output) {
        const tailLines = output.split(/\r?\n/).slice(-8).join('\n').trim()
        lastError = tailLines ? redactError(tailLines) : undefined
      }
    }

    return {
      agentId: safeAgentId,
      status,
      ...(workspaceId ? { workspaceId } : {}),
      ...(workdir ? { cwd: workdir } : {}),
      ...(branch ? { branch } : {}),
      pendingPermissions: 0,
      needsInput: false,
      ...(lastError ? { lastError } : {}),
    }
  }

  async listPermissions(): Promise<Array<{ agentId: string, requestId?: string, description?: string }>> {
    return []
  }

  async getAgentLogs(agentId: string, tail = 40): Promise<{ summary: string, changedFiles: string[] }> {
    const safeAgentId = assertSafeId(agentId, 'agentId')
    const safeTail = Math.max(1, Math.min(Math.trunc(tail), 400))
    const runDir = join(this.runRoot, 'runs', safeAgentId)
    await stat(runDir)

    let summary = await readOptionalFile(join(runDir, 'last-message.txt'))
    if (!summary) {
      const output = await readOptionalFile(join(runDir, 'output.log'))
      if (output)
        summary = output.split(/\r?\n/).slice(-safeTail).join('\n').trim()
    }
    const porcelain = await readOptionalFile(join(runDir, 'changed-files.txt'))
    return {
      summary: summary.slice(0, 1500),
      changedFiles: parseChangedFiles(porcelain),
    }
  }

  async sendFollowup(agentId: string, prompt: string): Promise<void> {
    const safeAgentId = assertSafeId(agentId, 'agentId')
    const runDir = join(this.runRoot, 'runs', safeAgentId)
    const workdir = await readOptionalFile(join(runDir, 'workdir'))
    if (!workdir)
      throw new Error(`Missing workdir for local agent: ${safeAgentId}`)

    let provider = this.defaultProvider
    try {
      const meta = JSON.parse(await readFile(join(runDir, 'meta.json'), 'utf8')) as { provider?: string }
      if (meta.provider)
        provider = meta.provider
    }
    catch {
      // Fallback to default provider.
    }

    await writeFile(join(runDir, 'prompt.txt'), prompt, { mode: 0o600 })
    await unlink(join(runDir, 'last-message.txt')).catch(() => {})
    await unlink(join(runDir, 'exit_code')).catch(() => {})
    await writeFile(join(runDir, 'status'), 'running\n', { mode: 0o600 })

    const codexResume = buildCliProviderCommand({
      provider: 'codex',
      mode: this.defaultMode,
      workdirVar: 'WORKDIR',
      runDirVar: 'RUN_DIR',
      resumeLast: true,
    })
    const followupScript = [
      '#!/usr/bin/env bash',
      'set -u',
      'RUN_DIR="$1"',
      'WORKDIR="$2"',
      'PROVIDER="$3"',
      'echo "$$" > "$RUN_DIR/pid"',
      'cd "$WORKDIR" || { echo "failed" > "$RUN_DIR/status"; exit 1; }',
      'if [ "$PROVIDER" = "codex" ]; then',
      `  (${codexResume}) >> "$RUN_DIR/output.log" 2>&1`,
      'else',
      '  printf "%s\\n" "Follow-up received; please inspect output.log" >> "$RUN_DIR/output.log"',
      'fi',
      'RC=$?',
      'echo "$RC" > "$RUN_DIR/exit_code"',
      'git -C "$WORKDIR" status --porcelain=v1 > "$RUN_DIR/changed-files.txt" 2>/dev/null || true',
      'if [ "$RC" -eq 0 ]; then',
      '  echo "completed" > "$RUN_DIR/status"',
      'else',
      '  echo "failed" > "$RUN_DIR/status"',
      'fi',
      '',
    ].join('\n')
    const followupPath = join(runDir, 'followup.sh')
    await writeFile(followupPath, followupScript, { mode: 0o700 })
    await chmod(followupPath, 0o700)

    const pid = await this.spawnFn('bash', [followupPath, runDir, workdir, provider], this.env())
    if (pid)
      await writeFile(join(runDir, 'pid'), `${pid}\n`, { mode: 0o600 })
  }

  async stopAgent(agentId: string): Promise<void> {
    const safeAgentId = assertSafeId(agentId, 'agentId')
    const runDir = join(this.runRoot, 'runs', safeAgentId)
    const pidText = await readOptionalFile(join(runDir, 'pid'))
    const pid = /^\d+$/.test(pidText) ? Number(pidText) : undefined
    if (pid) {
      try {
        process.kill(-pid, 'SIGTERM')
      }
      catch {
        try {
          process.kill(pid, 'SIGTERM')
        }
        catch {
          // Process may have already exited.
        }
      }
    }
    await writeFile(join(runDir, 'status'), 'failed\n', { mode: 0o600 }).catch(() => {})
  }

  async openAgent(agentId: string): Promise<void> {
    const safeAgentId = assertSafeId(agentId, 'agentId')
    const logPath = join(this.runRoot, 'runs', safeAgentId, 'output.log')
    const logCmd = `tail -n 120 -f ${shellQuote(logPath)}`
    if (this.openTerminalFn) {
      await this.openTerminalFn(logCmd)
      return
    }
    if (process.platform !== 'darwin')
      throw new Error(`Run manually: ${logCmd}`)
    const escaped = logCmd.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
    await this.execFn(
      'osascript',
      ['-e', `tell application "Terminal" to do script "${escaped}"`, '-e', 'tell application "Terminal" to activate'],
      this.env(),
      10_000,
    )
  }
}
