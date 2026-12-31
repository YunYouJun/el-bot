import type { RunnerConfig, RunnerNotifyConfig, RunnerPaths, RunnerWebhookConfig } from './runner-types'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { DISPATCH_MODEL_PROFILE, isDispatchConfig, isDispatchHello } from '@el-bot/commands'
import { isRecord } from 'qq-sdk/official'

export const DEFAULT_TASK_TIMEOUT_MS = 20 * 60 * 1000
export const DEFAULT_RECONCILE_FALLBACK_MS = 15 * 60 * 1000
export const DEFAULT_WORKTREE_ROOT = '/tmp/ai-todo-worktrees'

const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]*$/
const REPO_NAME_RE = /^[\w-]{1,64}$/

export function resolveRunnerPaths(options: { config?: string, state?: string } = {}, home = homedir()): RunnerPaths {
  const baseDir = join(home, '.el-bot', 'runner')
  const config = options.config ? resolve(options.config) : join(baseDir, 'config.json')
  const state = options.state ? resolve(options.state) : join(baseDir, 'state.json')
  return {
    config,
    state,
    log: `${state}.log`,
    socket: `${state}.sock`,
    lock: `${state}.lock`,
  }
}

function validateExecutable(value: unknown, field: string, fallback: string): string {
  if (value === undefined)
    return fallback
  if (typeof value !== 'string' || !value.trim() || value.includes('\0'))
    throw new Error(`${field} must be a nonempty string`)
  return value.trim()
}

function validateWebhook(raw: unknown, configDir: string): RunnerWebhookConfig | undefined {
  if (raw === undefined)
    return undefined
  if (!isRecord(raw))
    throw new Error('webhook must be an object')
  if (typeof raw.enabled !== 'boolean')
    throw new TypeError('webhook.enabled must be a boolean')
  const host = typeof raw.host === 'string' && raw.host.trim() ? raw.host.trim() : '127.0.0.1'
  const port = raw.port
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('webhook.port must be an integer between 1 and 65535')
  const secretEnv = raw.secretEnv
  if (typeof secretEnv !== 'string' || !ENV_NAME_RE.test(secretEnv))
    throw new Error(`webhook.secretEnv must be an environment variable name in ${configDir}`)
  return { enabled: raw.enabled, host, port, secretEnv }
}

function validateNotify(raw: unknown): RunnerNotifyConfig | undefined {
  if (raw === undefined)
    return undefined
  if (!isRecord(raw))
    throw new Error('notify must be an object')
  if (typeof raw.url !== 'string' || !raw.url.trim())
    throw new Error('notify.url must be a valid HTTP(S) URL')
  let parsed: URL
  try {
    parsed = new URL(raw.url.trim())
  }
  catch {
    throw new Error('notify.url must be a valid HTTP(S) URL')
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password)
    throw new Error('notify.url must be an HTTP(S) URL without embedded credentials')
  const secretHeader = raw.secretHeader !== undefined
    ? (typeof raw.secretHeader === 'string' && raw.secretHeader.trim() ? raw.secretHeader.trim() : undefined)
    : undefined
  if (raw.secretHeader !== undefined && !secretHeader)
    throw new Error('notify.secretHeader must be a nonempty string')
  const secretEnv = raw.secretEnv !== undefined ? raw.secretEnv : undefined
  if (secretEnv !== undefined && (typeof secretEnv !== 'string' || !ENV_NAME_RE.test(secretEnv)))
    throw new Error('notify.secretEnv must be an environment variable name')
  return {
    url: parsed.href,
    ...(secretHeader ? { secretHeader } : {}),
    ...(secretEnv ? { secretEnv } : {}),
  }
}

/** Read and validate a runner configuration file without exposing secrets. */
export async function readRunnerConfig(filename: string): Promise<RunnerConfig> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(filename, 'utf8'))
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new Error(`未找到 runner 配置：${filename}。请先运行 el-bot runner init。`)
    throw new Error(`无法读取有效的 runner JSON 配置：${filename}`)
  }
  return validateRunnerConfig(raw, dirname(filename))
}
/** Validate a parsed runner configuration object without touching disk. */
export async function validateRunnerConfig(raw: unknown, configDir: string): Promise<RunnerConfig> {
  if (!isRecord(raw))
    throw new Error('runner configuration must be a JSON object')
  if (typeof raw.listId !== 'string' || !raw.listId.trim())
    throw new Error('listId must be a nonempty string')
  const listScope = raw.listScope ?? 'personal'
  if (listScope !== 'personal' && listScope !== 'shared')
    throw new Error('listScope must be personal or shared')
  const defaultAgent = raw.defaultAgent ?? 'agy'
  if (defaultAgent !== 'agy' && defaultAgent !== 'codex')
    throw new Error('defaultAgent must be agy or codex')
  if (!isRecord(raw.repos) || !Object.keys(raw.repos).length)
    throw new Error('Configure at least one repository in repos')

  const repos: Record<string, string> = Object.create(null)
  for (const [name, value] of Object.entries(raw.repos)) {
    if (!REPO_NAME_RE.test(name) || typeof value !== 'string' || !value.trim())
      throw new Error('Repository names must match [\\w-]{1,64} and map to directory paths')
    const cwd = await realpath(isAbsolute(value) ? value : resolve(configDir, value))
    if (!(await stat(cwd)).isDirectory())
      throw new Error(`Repository ${name} is not a directory`)
    repos[name] = cwd
  }

  let repoAliases: Record<string, string> | undefined
  if (raw.repoAliases !== undefined) {
    if (!isRecord(raw.repoAliases))
      throw new Error('repoAliases must be a JSON object mapping alias names to repo keys')
    const canonicalLower = new Set(Object.keys(repos).map(name => name.toLowerCase()))
    const seenAliases = new Set<string>()
    const parsedAliases: Record<string, string> = Object.create(null)
    for (const [alias, target] of Object.entries(raw.repoAliases)) {
      if (!REPO_NAME_RE.test(alias) || typeof target !== 'string' || !Object.hasOwn(repos, target))
        throw new Error('repoAliases entries must map valid alias names ([\\w-]{1,64}) to configured repos keys')
      const lower = alias.toLowerCase()
      if (lower === 'ai-fix' || lower === 'ai-plan')
        throw new Error('repoAliases cannot use reserved action tags (ai-fix, ai-plan)')
      if (canonicalLower.has(lower) || seenAliases.has(lower))
        throw new Error('repoAliases must not collide with repo keys or duplicate another alias')
      seenAliases.add(lower)
      parsedAliases[alias] = target
    }
    if (Object.keys(parsedAliases).length)
      repoAliases = parsedAliases
  }

  const taskTimeoutMs = raw.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS
  if (typeof taskTimeoutMs !== 'number' || !Number.isInteger(taskTimeoutMs) || taskTimeoutMs < 10_000 || taskTimeoutMs > 7_200_000)
    throw new Error('taskTimeoutMs must be an integer between 10000 and 7200000')
  const reconcileFallbackMs = raw.reconcileFallbackMs ?? DEFAULT_RECONCILE_FALLBACK_MS
  if (typeof reconcileFallbackMs !== 'number' || !Number.isInteger(reconcileFallbackMs) || reconcileFallbackMs < 30_000 || reconcileFallbackMs > 86_400_000)
    throw new Error('reconcileFallbackMs must be an integer between 30000 and 86400000')

  const worktreeRoot = raw.worktreeRoot === undefined
    ? DEFAULT_WORKTREE_ROOT
    : (typeof raw.worktreeRoot === 'string' && raw.worktreeRoot.trim() && isAbsolute(raw.worktreeRoot.trim())
        ? raw.worktreeRoot.trim()
        : (() => { throw new Error('worktreeRoot must be an absolute directory path') })())

  const listTitle = typeof raw.listTitle === 'string' && raw.listTitle.trim() ? raw.listTitle.trim() : undefined
  const agyModel = typeof raw.agyModel === 'string' && raw.agyModel.trim() ? raw.agyModel.trim() : undefined
  const codexModel = typeof raw.codexModel === 'string' && raw.codexModel.trim() ? raw.codexModel.trim() : undefined
  if (raw.agyAutoApprove !== undefined && typeof raw.agyAutoApprove !== 'boolean')
    throw new Error('agyAutoApprove must be a boolean')
  const agyAutoApprove = raw.agyAutoApprove === true
  if (agyAutoApprove && listScope !== 'personal')
    throw new Error('agyAutoApprove is only allowed for personal lists')
  const webhook = validateWebhook(raw.webhook, configDir)
  const notify = validateNotify(raw.notify)
  let qq: RunnerConfig['qq']
  if (raw.qq !== undefined) {
    if (!isRecord(raw.qq) || typeof raw.qq.sshHost !== 'string' || !/^[a-z0-9][\w.-]{0,63}$/i.test(raw.qq.sshHost)
      || !isDispatchConfig(raw.qq) || raw.qq.projects.some(name => !Object.hasOwn(repos, name))
      || (raw.qq.notifyDirectTodo !== undefined && typeof raw.qq.notifyDirectTodo !== 'boolean')
      || listScope !== 'personal' || !isDispatchHello({ ...raw.qq, type: 'hello', version: 1, list: listTitle, agent: defaultAgent })) {
      throw new Error('QQ dispatch requires a paired SSH alias, allowed projects and a named personal list')
    }
    qq = { sshHost: raw.qq.sshHost, projects: raw.qq.projects, channelId: raw.qq.channelId }
    if (raw.qq.modelProfile === DISPATCH_MODEL_PROFILE)
      qq.modelProfile = DISPATCH_MODEL_PROFILE
    if (raw.qq.notifyDirectTodo === true)
      qq.notifyDirectTodo = true
  }

  return {
    listId: raw.listId.trim(),
    ...(listTitle ? { listTitle } : {}),
    listScope,
    defaultAgent,
    repos,
    ...(repoAliases ? { repoAliases } : {}),
    todoExecutable: validateExecutable(raw.todoExecutable, 'todoExecutable', 'ylf-todo'),
    agyExecutable: validateExecutable(raw.agyExecutable, 'agyExecutable', 'agy'),
    codexExecutable: validateExecutable(raw.codexExecutable, 'codexExecutable', 'codex'),
    ...(agyModel ? { agyModel } : {}),
    ...(codexModel ? { codexModel } : {}),
    ...(agyAutoApprove ? { agyAutoApprove: true } : {}),
    worktreeRoot,
    taskTimeoutMs,
    reconcileFallbackMs,
    ...(webhook ? { webhook } : {}),
    ...(notify ? { notify } : {}),
    ...(qq ? { qq } : {}),
  }
}

/** Write runner configuration with private permissions (0600). */
export async function writeRunnerConfig(filename: string, config: Record<string, unknown>, force = false): Promise<void> {
  await mkdir(dirname(filename), { recursive: true, mode: 0o700 })
  await writeFile(filename, `${JSON.stringify(config, null, 2)}\n`, {
    flag: force ? 'w' : 'wx',
    mode: 0o600,
  })
}

/** Atomically toggle agyAutoApprove while preserving all existing fields and 0600 permissions. */
export async function setRunnerAgyAutoApproveConfig(filename: string, enabled: boolean): Promise<RunnerConfig> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(filename, 'utf8'))
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new Error(`未找到 runner 配置：${filename}。请先运行 el-bot runner init。`)
    throw new Error(`无法读取有效的 runner JSON 配置：${filename}`)
  }
  if (!isRecord(raw))
    throw new Error('runner configuration must be a JSON object')
  const listScope = raw.listScope ?? 'personal'
  if (enabled && listScope !== 'personal')
    throw new Error('agyAutoApprove is only allowed for personal lists')
  const next = { ...raw, agyAutoApprove: enabled }
  const tmp = `${filename}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    })
    await rename(tmp, filename)
  }
  catch (error) {
    await unlink(tmp).catch(() => {})
    throw error
  }
  return readRunnerConfig(filename)
}
