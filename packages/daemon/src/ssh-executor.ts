import type { PaseoClient } from './paseo'
import type {
  PaseoAgentInspection,
  PaseoHealth,
  PaseoProject,
  PaseoWorkspaceResult,
  SshExecutorConfig,
} from './types'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import process from 'node:process'
import { redactError } from './redact'

export const SSH_HOST_PREFIX = 'ssh:'
export const LOCAL_HOST_TARGET = 'local'
export const JSON_BEGIN_MARKER = '__ELBOT_JSON_BEGIN__'
export const JSON_END_MARKER = '__ELBOT_JSON_END__'

export function isLocalHostTarget(host?: string): boolean {
  return host?.trim().toLowerCase() === LOCAL_HOST_TARGET
}

const DEFAULT_SSH_EXECUTABLE = 'ssh'
const DEFAULT_SCP_EXECUTABLE = 'scp'
const DEFAULT_REMOTE_RUN_ROOT = '~/.el-bot/ssh-runs'
const DEFAULT_REMOTE_WORKTREE_ROOT = '~/.el-bot/worktrees'
const DEFAULT_PROVIDER = 'codex'
const DEFAULT_MODE = 'workspace-write'
const SAFE_SSH_HOST_RE = /^[a-z0-9][\w.@:-]*$/i
const SAFE_ID_RE = /^[\w.-]{1,80}$/
const SAFE_BRANCH_RE = /^[a-z0-9][\w./-]{0,120}$/i

export interface SshExecResult {
  stdout: string
  stderr: string
}

export type ExecSshFn = (
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  stdin?: string,
) => Promise<SshExecResult>

export function assertSafeSshHost(host: string): string {
  const trimmed = host.trim()
  if (!trimmed || !SAFE_SSH_HOST_RE.test(trimmed))
    throw new Error(`Invalid SSH host: "${trimmed}"`)
  return trimmed
}

export function formatSshHostTarget(host: string): string {
  const clean = parseSshHostTarget(host) ?? assertSafeSshHost(host)
  return `${SSH_HOST_PREFIX}${clean}`
}

export function parseSshHostTarget(host?: string): string | undefined {
  if (!host)
    return undefined
  const trimmed = host.trim()
  if (!trimmed.startsWith(SSH_HOST_PREFIX))
    return undefined
  const rawHost = trimmed.slice(SSH_HOST_PREFIX.length).trim()
  return assertSafeSshHost(rawHost)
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

function remotePathExpr(rawPath: string): string {
  if (rawPath === '~')
    return '"$HOME"'
  if (rawPath.startsWith('~/'))
    return `"$HOME/"${shellQuote(rawPath.slice(2))}`
  return shellQuote(rawPath)
}

function parseProviderAndModel(providerSpec: string): { cli: string, model?: string } {
  const trimmed = providerSpec.trim()
  const slashIdx = trimmed.indexOf('/')
  if (slashIdx <= 0)
    return { cli: trimmed.toLowerCase() }
  const cli = trimmed.slice(0, slashIdx).toLowerCase()
  const model = trimmed.slice(slashIdx + 1).trim()
  return { cli, ...(model ? { model } : {}) }
}

/** Extract JSON enclosed in sentinel markers, tolerating SSH login banners and MOTD lines. */
export function extractSentinelJson(stdout: string): unknown {
  const endIdx = stdout.lastIndexOf(JSON_END_MARKER)
  if (endIdx < 0)
    throw new Error('SSH command output missing JSON end sentinel')
  const beginIdx = stdout.lastIndexOf(JSON_BEGIN_MARKER, endIdx)
  if (beginIdx < 0)
    throw new Error('SSH command output missing JSON begin sentinel')
  const jsonText = stdout.slice(beginIdx + JSON_BEGIN_MARKER.length, endIdx).trim()
  return JSON.parse(jsonText) as unknown
}

export function buildScrubbedSshEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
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

const defaultExecSsh: ExecSshFn = (executable, args, env, timeoutMs, stdin) => {
  return new Promise<SshExecResult>((resolve, reject) => {
    const child = execFile(
      executable,
      args,
      { env, shell: false, timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = (stderr || stdout || error.message).trim()
          reject(new Error(detail || error.message))
          return
        }
        resolve({ stdout, stderr })
      },
    )
    if (stdin !== undefined && child.stdin) {
      child.stdin.on('error', () => {})
      child.stdin.end(stdin, 'utf8')
    }
  })
}

export function buildRemoteProviderCommand(input: {
  provider: string
  mode?: string
  workdirVar: string
  runDirVar: string
  images?: string[]
  resumeLast?: boolean
}): string {
  const { cli, model } = parseProviderAndModel(input.provider)
  const mode = input.mode?.trim()
  const modelFlag = model ? ` ${shellQuote(model)}` : ''
  const imgPaths = input.images ?? []

  if (cli === 'codex') {
    const sandbox = mode === 'read-only' || mode === 'danger-full-access' || mode === 'workspace-write'
      ? mode
      : DEFAULT_MODE
    const imgFlags = imgPaths.map(p => ` -i ${shellQuote(p)}`).join('')
    if (input.resumeLast)
      return `codex exec -C "$${input.workdirVar}" -s ${sandbox} -o "$${input.runDirVar}/last-message.txt"${model ? ` -m${modelFlag}` : ''} resume --last - < "$${input.runDirVar}/prompt.txt"`
    return `codex exec -C "$${input.workdirVar}" -s ${sandbox} -o "$${input.runDirVar}/last-message.txt"${model ? ` -m${modelFlag}` : ''}${imgFlags} - < "$${input.runDirVar}/prompt.txt"`
  }
  if (cli === 'codebuddy' || cli === 'cbc') {
    const permMode = mode === 'plan' || mode === 'auto' || mode === 'bypassPermissions' || mode === 'acceptEdits'
      ? mode
      : 'acceptEdits'
    return `codebuddy -p --permission-mode ${permMode} < "$${input.runDirVar}/prompt.txt"`
  }
  if (cli === 'agy' || cli === 'antigravity') {
    const agyMode = mode === 'plan' || mode === 'auto' || mode === 'accept-edits' ? mode : 'auto'
    return `agy -p --mode ${agyMode}${model ? ` --model${modelFlag}` : ''} "$(cat "$${input.runDirVar}/prompt.txt")"`
  }
  if (cli === 'opencode') {
    const fileFlags = imgPaths.map(p => ` -f ${shellQuote(p)}`).join('')
    return `opencode run${model ? ` --model${modelFlag}` : ''}${fileFlags} "$(cat "$${input.runDirVar}/prompt.txt")"`
  }
  if (cli === 'claude') {
    const permMode = mode === 'plan' || mode === 'bypassPermissions' || mode === 'acceptEdits'
      ? mode
      : 'acceptEdits'
    return `claude -p --permission-mode ${permMode}${model ? ` --model${modelFlag}` : ''} < "$${input.runDirVar}/prompt.txt"`
  }
  throw new Error(`Unsupported SSH remote provider: "${input.provider}". Expected codex, codebuddy, agy, opencode, or claude.`)
}

function buildJsonEmitScript(expr: string): string {
  return `printf '\\n${JSON_BEGIN_MARKER}\\n'\n${expr}\nprintf '\\n${JSON_END_MARKER}\\n'`
}

function sanitizeFilename(raw: string, index: number): string {
  const base = basename(raw).replace(/[^\w.-]/g, '_').slice(0, 64)
  return base || `image-${index}.png`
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export interface SshCliExecutorOptions extends SshExecutorConfig {
  execFn?: ExecSshFn
  openTerminalFn?: (sshHost: string, logCommand: string) => Promise<void>
}

/**
 * Zero-idle-memory remote Coding Agent executor over SSH.
 * Uses remote `git worktree` isolation and detached `nohup`/`setsid` runners so tasks survive Mac sleep.
 */
export class SshCliExecutor implements PaseoClient {
  private readonly defaultHost?: string
  private readonly sshExecutable: string
  private readonly scpExecutable: string
  private readonly remoteRunRoot: string
  private readonly remoteWorktreeRoot: string
  private readonly defaultProvider: string
  private readonly defaultMode: string
  private readonly execFn: ExecSshFn
  private readonly openTerminalFn?: (sshHost: string, logCommand: string) => Promise<void>

  constructor(options: SshCliExecutorOptions = {}) {
    this.defaultHost = options.defaultHost ? assertSafeSshHost(options.defaultHost) : undefined
    this.sshExecutable = options.sshExecutable || DEFAULT_SSH_EXECUTABLE
    this.scpExecutable = options.scpExecutable || DEFAULT_SCP_EXECUTABLE
    this.remoteRunRoot = options.remoteRunRoot || DEFAULT_REMOTE_RUN_ROOT
    this.remoteWorktreeRoot = options.remoteWorktreeRoot || DEFAULT_REMOTE_WORKTREE_ROOT
    this.defaultProvider = options.defaultProvider || DEFAULT_PROVIDER
    this.defaultMode = options.defaultMode || DEFAULT_MODE
    this.execFn = options.execFn ?? defaultExecSsh
    this.openTerminalFn = options.openTerminalFn
  }

  private resolveHost(host?: string): string {
    const parsed = parseSshHostTarget(host)
    if (parsed)
      return parsed
    if (host?.trim())
      return assertSafeSshHost(host)
    if (this.defaultHost)
      return this.defaultHost
    throw new Error('SSH host is not configured')
  }

  private async runRemoteScript(host: string, script: string, timeoutMs = 30_000): Promise<string> {
    const fullScript = [
      'export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"',
      'set -euo pipefail',
      script,
    ].join('\n')
    const { stdout } = await this.execFn(
      this.sshExecutable,
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', host, 'bash -l'],
      buildScrubbedSshEnv(),
      timeoutMs,
      `${fullScript}\n`,
    )
    return stdout
  }

  private async runRemoteJson(host: string, script: string, timeoutMs = 30_000): Promise<Record<string, unknown>> {
    const stdout = await this.runRemoteScript(host, script, timeoutMs)
    const parsed = extractSentinelJson(stdout)
    return isRecord(parsed) ? parsed : {}
  }

  async checkHealth(host?: string): Promise<PaseoHealth> {
    const lastCheckedAt = new Date().toISOString()
    try {
      const sshHost = this.resolveHost(host)
      const data = await this.runRemoteJson(sshHost, `
HOSTNAME_VAL="$(hostname 2>/dev/null || echo unknown)"
HAS_GIT="$(command -v git >/dev/null 2>&1 && echo true || echo false)"
FOUND=""
for c in codex codebuddy agy opencode claude; do
  if command -v "$c" >/dev/null 2>&1; then
    FOUND="\${FOUND:+$FOUND,}$c"
  fi
done
${buildJsonEmitScript(`printf '{"hostname":"%s","git":%s,"clis":"%s"}' "$HOSTNAME_VAL" "$HAS_GIT" "$FOUND"`)}
`, 15_000)
      const hostname = readString(data, 'hostname') ?? sshHost
      const hasGit = data.git === true
      const clis = readString(data, 'clis') ?? ''
      const available = hasGit && clis.length > 0
      return {
        available,
        serverId: hostname,
        version: clis ? `ssh:${clis}` : 'ssh:none',
        lastCheckedAt,
        ...(!available ? { lastError: hasGit ? 'No supported coding agent CLI found on remote host' : 'git not found on remote host' } : {}),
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

  async listProjects(): Promise<PaseoProject[]> {
    return []
  }

  async createWorktreeWorkspace(input: {
    projectId?: string
    path: string
    branchName: string
    baseBranch?: string
    title: string
    host?: string
  }): Promise<PaseoWorkspaceResult> {
    const sshHost = this.resolveHost(input.host)
    const branch = assertSafeBranch(input.branchName, 'branchName')
    const baseBranch = input.baseBranch ? assertSafeBranch(input.baseBranch, 'baseBranch') : ''
    const workspaceId = `sshws_${randomUUID().slice(0, 12)}`
    const slug = `${slugifyBranch(branch)}-${workspaceId.slice(-6)}`
    const metaJson = Buffer.from(JSON.stringify({ workspaceId, repoPath: input.path, branch, title: input.title }), 'utf8').toString('base64')

    const data = await this.runRemoteJson(sshHost, `
REPO=${remotePathExpr(input.path)}
WT_ROOT=${remotePathExpr(this.remoteWorktreeRoot)}
RUN_ROOT=${remotePathExpr(this.remoteRunRoot)}
WT_DIR="$WT_ROOT/${slug}"
WS_DIR="$RUN_ROOT/workspaces"
mkdir -p "$WT_ROOT" "$WS_DIR"
chmod 700 "$RUN_ROOT" "$WS_DIR"
test -d "$REPO"
BASE_REF=${shellQuote(baseBranch)}
if [ -z "$BASE_REF" ]; then
  if git -C "$REPO" rev-parse --verify origin/main >/dev/null 2>&1; then
    BASE_REF="origin/main"
  elif git -C "$REPO" rev-parse --verify origin/master >/dev/null 2>&1; then
    BASE_REF="origin/master"
  elif git -C "$REPO" rev-parse --verify main >/dev/null 2>&1; then
    BASE_REF="main"
  elif git -C "$REPO" rev-parse --verify master >/dev/null 2>&1; then
    BASE_REF="master"
  else
    BASE_REF="HEAD"
  fi
fi
git -C "$REPO" worktree add -B ${shellQuote(branch)} "$WT_DIR" "$BASE_REF" >&2
printf '%s' ${shellQuote(metaJson)} | base64 -d > "$WS_DIR/${workspaceId}.json"
chmod 600 "$WS_DIR/${workspaceId}.json"
node -e 'console.log(JSON.stringify({ workspaceId: process.argv[1], branch: process.argv[2], cwd: process.argv[3] }))' ${shellQuote(workspaceId)} ${shellQuote(branch)} "$WT_DIR" > "$WS_DIR/${workspaceId}.out"
mv "$WS_DIR/${workspaceId}.out" "$WS_DIR/${workspaceId}.json"
${buildJsonEmitScript(`cat "$WS_DIR/${workspaceId}.json"`)}
`, 60_000)

    return {
      workspaceId: readString(data, 'workspaceId') ?? workspaceId,
      branch: readString(data, 'branch') ?? branch,
      ...(readString(data, 'cwd') ? { cwd: readString(data, 'cwd') } : {}),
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
    const sshHost = this.resolveHost(input.host)
    const workspaceId = assertSafeId(input.workspaceId, 'workspaceId')
    const agentId = `sshagt_${randomUUID().slice(0, 12)}`
    const provider = input.provider || this.defaultProvider
    const mode = input.mode || this.defaultMode

    const remoteImages: string[] = []
    if (input.images?.length) {
      await this.runRemoteScript(sshHost, `
RUN_DIR=${remotePathExpr(this.remoteRunRoot)}/runs/${agentId}
mkdir -p "$RUN_DIR/images"
chmod 700 ${remotePathExpr(this.remoteRunRoot)} "$RUN_DIR" "$RUN_DIR/images"
`, 15_000)
      for (const [idx, localPath] of input.images.entries()) {
        const filename = sanitizeFilename(localPath, idx)
        const remoteRel = `${this.remoteRunRoot}/runs/${agentId}/images/${filename}`
        await this.execFn(
          this.scpExecutable,
          ['-B', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', localPath, `${sshHost}:${remoteRel}`],
          buildScrubbedSshEnv(),
          30_000,
        )
        remoteImages.push(`${this.remoteRunRoot.replace(/^~\//, '$HOME/')}/runs/${agentId}/images/${filename}`)
      }
    }

    const promptB64 = Buffer.from(input.prompt, 'utf8').toString('base64')
    const metaB64 = Buffer.from(JSON.stringify({
      agentId,
      workspaceId,
      provider,
      mode,
      title: input.title,
      labels: input.labels ?? {},
    }), 'utf8').toString('base64')
    const providerCmd = buildRemoteProviderCommand({
      provider,
      mode,
      workdirVar: 'WORKDIR',
      runDirVar: 'RUN_DIR',
      images: remoteImages,
    })
    const runnerScript = [
      '#!/usr/bin/env bash',
      'export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"',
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
    const runnerB64 = Buffer.from(runnerScript, 'utf8').toString('base64')

    await this.runRemoteJson(sshHost, `
RUN_ROOT=${remotePathExpr(this.remoteRunRoot)}
WS_FILE="$RUN_ROOT/workspaces/${workspaceId}.json"
RUN_DIR="$RUN_ROOT/runs/${agentId}"
test -f "$WS_FILE"
WORKDIR="$(node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).cwd)' "$WS_FILE")"
mkdir -p "$RUN_DIR"
chmod 700 "$RUN_ROOT" "$RUN_DIR"
printf '%s' ${shellQuote(promptB64)} | base64 -d > "$RUN_DIR/prompt.txt"
printf '%s' ${shellQuote(metaB64)} | base64 -d > "$RUN_DIR/meta.json"
printf '%s' ${shellQuote(runnerB64)} | base64 -d > "$RUN_DIR/runner.sh"
chmod 600 "$RUN_DIR/prompt.txt" "$RUN_DIR/meta.json"
chmod 700 "$RUN_DIR/runner.sh"
printf '%s' "$WORKDIR" > "$RUN_DIR/workdir"
echo "dispatched" > "$RUN_DIR/status"
: > "$RUN_DIR/output.log"
if command -v setsid >/dev/null 2>&1; then
  nohup setsid bash "$RUN_DIR/runner.sh" "$RUN_DIR" "$WORKDIR" </dev/null >/dev/null 2>&1 &
else
  nohup bash "$RUN_DIR/runner.sh" "$RUN_DIR" "$WORKDIR" </dev/null >/dev/null 2>&1 &
fi
echo "$!" > "$RUN_DIR/pid"
${buildJsonEmitScript(`printf '{"agentId":"%s","workspaceId":"%s"}' ${shellQuote(agentId)} ${shellQuote(workspaceId)}`)}
`, 30_000)

    return { agentId, workspaceId }
  }

  async inspectAgent(agentId: string, host?: string): Promise<PaseoAgentInspection> {
    const sshHost = this.resolveHost(host)
    const safeAgentId = assertSafeId(agentId, 'agentId')
    const data = await this.runRemoteJson(sshHost, `
RUN_DIR=${remotePathExpr(this.remoteRunRoot)}/runs/${safeAgentId}
test -d "$RUN_DIR"
STATUS="$(cat "$RUN_DIR/status" 2>/dev/null || echo unknown)"
PID="$(cat "$RUN_DIR/pid" 2>/dev/null || echo '')"
RC="$(cat "$RUN_DIR/exit_code" 2>/dev/null || echo '')"
WORKDIR="$(cat "$RUN_DIR/workdir" 2>/dev/null || echo '')"
WS_ID="$(node -e 'try{console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).workspaceId||"")}catch{}' "$RUN_DIR/meta.json")"
BRANCH="$(git -C "$WORKDIR" rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')"
if [ "$STATUS" = "running" ] && [ -n "$PID" ] && ! kill -0 "$PID" 2>/dev/null; then
  if [ -n "$RC" ] && [ "$RC" = "0" ]; then
    STATUS="completed"
  else
    STATUS="failed"
  fi
fi
ERR=""
if [ "$STATUS" = "failed" ]; then
  ERR="$(tail -n 8 "$RUN_DIR/output.log" 2>/dev/null || true)"
fi
${buildJsonEmitScript(`node -e 'console.log(JSON.stringify({agentId:process.argv[1],status:process.argv[2],workspaceId:process.argv[3]||undefined,cwd:process.argv[4]||undefined,branch:process.argv[5]||undefined,lastError:process.argv[6]||undefined}))' ${shellQuote(safeAgentId)} "$STATUS" "$WS_ID" "$WORKDIR" "$BRANCH" "$ERR"`)}
`, 20_000)

    const status = (readString(data, 'status') ?? 'unknown').toLowerCase()
    return {
      agentId: readString(data, 'agentId') ?? safeAgentId,
      status,
      ...(readString(data, 'workspaceId') ? { workspaceId: readString(data, 'workspaceId') } : {}),
      ...(readString(data, 'cwd') ? { cwd: readString(data, 'cwd') } : {}),
      ...(readString(data, 'branch') ? { branch: readString(data, 'branch') } : {}),
      pendingPermissions: 0,
      needsInput: false,
      ...(readString(data, 'lastError') ? { lastError: redactError(readString(data, 'lastError')) } : {}),
    }
  }

  async listPermissions(): Promise<Array<{ agentId: string, requestId?: string, description?: string }>> {
    return []
  }

  async getAgentLogs(agentId: string, tail = 40, host?: string): Promise<{ summary: string, changedFiles: string[] }> {
    const sshHost = this.resolveHost(host)
    const safeAgentId = assertSafeId(agentId, 'agentId')
    const safeTail = Math.max(1, Math.min(Math.trunc(tail), 400))
    const data = await this.runRemoteJson(sshHost, `
RUN_DIR=${remotePathExpr(this.remoteRunRoot)}/runs/${safeAgentId}
test -d "$RUN_DIR"
SUMMARY=""
if [ -s "$RUN_DIR/last-message.txt" ]; then
  SUMMARY="$(cat "$RUN_DIR/last-message.txt")"
elif [ -f "$RUN_DIR/output.log" ]; then
  SUMMARY="$(tail -n ${safeTail} "$RUN_DIR/output.log")"
fi
CHANGED=""
if [ -f "$RUN_DIR/changed-files.txt" ]; then
  CHANGED="$(cat "$RUN_DIR/changed-files.txt")"
fi
${buildJsonEmitScript(`node -e 'console.log(JSON.stringify({summary:process.argv[1].slice(0,2000),porcelain:process.argv[2]}))' "$SUMMARY" "$CHANGED"`)}
`, 20_000)

    return {
      summary: (readString(data, 'summary') ?? '').trim().slice(0, 1500),
      changedFiles: parseChangedFiles(typeof data.porcelain === 'string' ? data.porcelain : ''),
    }
  }

  async sendFollowup(agentId: string, prompt: string, host?: string): Promise<void> {
    const sshHost = this.resolveHost(host)
    const safeAgentId = assertSafeId(agentId, 'agentId')
    const promptB64 = Buffer.from(prompt, 'utf8').toString('base64')
    const codexResume = buildRemoteProviderCommand({
      provider: 'codex',
      mode: this.defaultMode,
      workdirVar: 'WORKDIR',
      runDirVar: 'RUN_DIR',
      resumeLast: true,
    })
    await this.runRemoteScript(sshHost, `
RUN_DIR=${remotePathExpr(this.remoteRunRoot)}/runs/${safeAgentId}
test -d "$RUN_DIR"
WORKDIR="$(cat "$RUN_DIR/workdir")"
PROVIDER="$(node -e 'try{console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).provider||"codex")}catch{console.log("codex")}' "$RUN_DIR/meta.json")"
printf '%s' ${shellQuote(promptB64)} | base64 -d > "$RUN_DIR/prompt.txt"
rm -f "$RUN_DIR/last-message.txt" "$RUN_DIR/exit_code"
echo "running" > "$RUN_DIR/status"
cat > "$RUN_DIR/followup.sh" <<'EOF'
#!/usr/bin/env bash
export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"
set -u
RUN_DIR="$1"
WORKDIR="$2"
PROVIDER="$3"
echo "$$" > "$RUN_DIR/pid"
cd "$WORKDIR" || { echo "failed" > "$RUN_DIR/status"; exit 1; }
if [ "$PROVIDER" = "codex" ]; then
  (${codexResume}) >> "$RUN_DIR/output.log" 2>&1
else
  printf '%s\n' "Follow-up received; please inspect output.log" >> "$RUN_DIR/output.log"
fi
RC=$?
echo "$RC" > "$RUN_DIR/exit_code"
git -C "$WORKDIR" status --porcelain=v1 > "$RUN_DIR/changed-files.txt" 2>/dev/null || true
if [ "$RC" -eq 0 ]; then
  echo "completed" > "$RUN_DIR/status"
else
  echo "failed" > "$RUN_DIR/status"
fi
EOF
chmod 700 "$RUN_DIR/followup.sh"
if command -v setsid >/dev/null 2>&1; then
  nohup setsid bash "$RUN_DIR/followup.sh" "$RUN_DIR" "$WORKDIR" "$PROVIDER" </dev/null >/dev/null 2>&1 &
else
  nohup bash "$RUN_DIR/followup.sh" "$RUN_DIR" "$WORKDIR" "$PROVIDER" </dev/null >/dev/null 2>&1 &
fi
echo "$!" > "$RUN_DIR/pid"
`, 20_000)
  }

  async stopAgent(agentId: string, host?: string): Promise<void> {
    const sshHost = this.resolveHost(host)
    const safeAgentId = assertSafeId(agentId, 'agentId')
    await this.runRemoteScript(sshHost, `
RUN_DIR=${remotePathExpr(this.remoteRunRoot)}/runs/${safeAgentId}
if [ -d "$RUN_DIR" ]; then
  PID="$(cat "$RUN_DIR/pid" 2>/dev/null || echo '')"
  if [ -n "$PID" ]; then
    kill -TERM -- "-$PID" 2>/dev/null || kill -TERM "$PID" 2>/dev/null || true
  fi
  echo "failed" > "$RUN_DIR/status"
fi
`, 15_000)
  }

  async openAgent(agentId: string, host?: string): Promise<void> {
    const sshHost = this.resolveHost(host)
    const safeAgentId = assertSafeId(agentId, 'agentId')
    const logCmd = `ssh ${shellQuote(sshHost)} ${shellQuote(`tail -n 120 -f ${this.remoteRunRoot.replace(/^~\//, '$HOME/')}/runs/${safeAgentId}/output.log`)}`
    if (this.openTerminalFn) {
      await this.openTerminalFn(sshHost, logCmd)
      return
    }
    if (process.platform !== 'darwin')
      throw new Error(`Run manually: ${logCmd}`)
    const escaped = logCmd.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
    await this.execFn(
      'osascript',
      ['-e', `tell application "Terminal" to do script "${escaped}"`, '-e', 'tell application "Terminal" to activate'],
      buildScrubbedSshEnv(),
      10_000,
    )
  }
}

export const buildCliProviderCommand = buildRemoteProviderCommand

/** Routes `local` to `LocalCliExecutor`, `ssh:*` to `SshCliExecutor`, and all other calls to `PaseoCliClient`. */
export class CompositeExecutor implements PaseoClient {
  constructor(
    private readonly paseo: PaseoClient,
    private readonly ssh: PaseoClient,
    private readonly local?: PaseoClient,
  ) {}

  private pick(host?: string): PaseoClient {
    if (this.local && isLocalHostTarget(host))
      return this.local
    return parseSshHostTarget(host) ? this.ssh : this.paseo
  }

  checkHealth(host?: string): Promise<PaseoHealth> {
    return this.pick(host).checkHealth(host)
  }

  listProjects(host?: string): Promise<PaseoProject[]> {
    return this.pick(host).listProjects(host)
  }

  createWorktreeWorkspace(input: Parameters<PaseoClient['createWorktreeWorkspace']>[0]): Promise<PaseoWorkspaceResult> {
    return this.pick(input.host).createWorktreeWorkspace(input)
  }

  dispatchAgent(input: Parameters<PaseoClient['dispatchAgent']>[0]): Promise<{ agentId: string, workspaceId: string }> {
    return this.pick(input.host).dispatchAgent(input)
  }

  inspectAgent(agentId: string, host?: string): Promise<PaseoAgentInspection> {
    return this.pick(host).inspectAgent(agentId, host)
  }

  listPermissions(host?: string): Promise<Array<{ agentId: string, requestId?: string, description?: string }>> {
    return this.pick(host).listPermissions(host)
  }

  getAgentLogs(agentId: string, tail?: number, host?: string): Promise<{ summary: string, changedFiles: string[] }> {
    return this.pick(host).getAgentLogs(agentId, tail, host)
  }

  sendFollowup(agentId: string, prompt: string, host?: string): Promise<void> {
    return this.pick(host).sendFollowup(agentId, prompt, host)
  }

  stopAgent(agentId: string, host?: string): Promise<void> {
    return this.pick(host).stopAgent(agentId, host)
  }

  openAgent(agentId: string, host?: string): Promise<void> {
    return this.pick(host).openAgent(agentId, host)
  }
}
