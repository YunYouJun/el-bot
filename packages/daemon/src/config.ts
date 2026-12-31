import type { DaemonConfig, DaemonPaths, DaemonRuntimeInfo, ExecutionPolicy, ProjectMapping, RoutingConfig, RoutingRule } from './types'
import { randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'

export const DEFAULT_DAEMON_PORT = 8790
export const DEFAULT_PASEO_POLL_INTERVAL_MS = 3000
export const DEFAULT_PASEO_TIMEOUT_MS = 20 * 60 * 1000
export const DEFAULT_PASEO_MAX_CONCURRENT = 2
export const DEFAULT_PASEO_PROVIDER = 'codex'

const VALID_POLICIES: readonly ExecutionPolicy[] = ['todo_only', 'require_approval', 'auto_dispatch']
const PROJECT_NAME_RE = /^[\w.-]{1,64}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function resolveDaemonPaths(
  options: {
    baseDir?: string
    config?: string
    envFile?: string
    db?: string
    tokenFile?: string
  } = {},
  home = homedir(),
): DaemonPaths {
  const baseDir = options.baseDir ? resolve(options.baseDir) : join(home, '.el-bot', 'daemon')
  const config = options.config ? resolve(options.config) : join(baseDir, 'config.json')
  const configDir = dirname(config)
  const db = options.db ? resolve(options.db) : join(configDir, 'daemon.db')
  const tokenFile = options.tokenFile ? resolve(options.tokenFile) : join(configDir, 'auth.token')
  const envFile = options.envFile ? resolve(options.envFile) : join(configDir, '.env')
  return {
    baseDir: configDir,
    config,
    envFile,
    db,
    attachmentsDir: join(configDir, 'attachments'),
    todosDir: join(configDir, 'todos'),
    tokenFile,
    runtimeFile: join(configDir, 'daemon.runtime.json'),
    lockFile: join(configDir, 'daemon.lock'),
    logFile: join(configDir, 'daemon.log'),
  }
}

/** Parse a private `.env` file (`KEY=VALUE`) without logging or throwing when absent. */
export async function loadPrivateEnvFile(envFilePath: string): Promise<Record<string, string>> {
  let raw: string
  try {
    raw = await readFile(envFilePath, 'utf8')
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return {}
    throw error
  }
  const parsed: Record<string, string> = {}
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#'))
      continue
    const normalized = line.startsWith('export ') ? line.slice(7).trim() : line
    const eqIdx = normalized.indexOf('=')
    if (eqIdx <= 0)
      continue
    const key = normalized.slice(0, eqIdx).trim()
    if (!/^[A-Z_]\w*$/i.test(key))
      continue
    let value = normalized.slice(eqIdx + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith('\'') && value.endsWith('\'')))
      value = value.slice(1, -1)
    parsed[key] = value
  }
  return parsed
}

/** Merge optional private `.env` entries under the explicit process environment. */
export async function mergeEnvWithFile(
  envFilePath: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): Promise<NodeJS.ProcessEnv> {
  const fromFile = await loadPrivateEnvFile(envFilePath)
  const merged: NodeJS.ProcessEnv = { ...fromFile }
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined)
      merged[key] = value
  }
  return merged
}

/** Persist active daemon runtime metadata (PID, port, UI mode) with 0600 permissions. */
export async function writeRuntimeInfo(runtimeFile: string, info: DaemonRuntimeInfo): Promise<void> {
  await mkdir(dirname(runtimeFile), { recursive: true, mode: 0o700 })
  const tmp = `${runtimeFile}.${randomBytes(6).toString('hex')}.tmp`
  await writeFile(tmp, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 })
  await chmod(tmp, 0o600)
  await rename(tmp, runtimeFile)
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0)
    return false
  try {
    process.kill(pid, 0)
    return true
  }
  catch {
    return false
  }
}

/** Read runtime metadata if present and pointing to a live PID. */
export async function readRuntimeInfo(runtimeFile: string): Promise<DaemonRuntimeInfo | undefined> {
  try {
    const raw = JSON.parse(await readFile(runtimeFile, 'utf8')) as unknown
    if (!isRecord(raw))
      return undefined
    if (
      typeof raw.pid !== 'number'
      || typeof raw.port !== 'number'
      || !Number.isInteger(raw.port)
      || raw.port < 1
      || raw.port > 65535
      || raw.host !== '127.0.0.1'
      || typeof raw.uiEnabled !== 'boolean'
      || typeof raw.startedAt !== 'string'
    ) {
      return undefined
    }
    if (!isProcessAlive(raw.pid))
      return undefined
    return {
      pid: raw.pid,
      host: '127.0.0.1',
      port: raw.port,
      uiEnabled: raw.uiEnabled,
      startedAt: raw.startedAt,
    }
  }
  catch {
    return undefined
  }
}

export async function removeRuntimeInfo(runtimeFile: string): Promise<void> {
  await unlink(runtimeFile).catch(() => {})
}

export function assertLoopbackHost(host: string): asserts host is '127.0.0.1' {
  if (host !== '127.0.0.1')
    throw new Error(`Daemon control API must bind strictly to 127.0.0.1 (got "${host}")`)
}

/** Ensure a local 256-bit hex auth token exists with 0600 permissions. */
export async function ensureAuthToken(tokenPath: string): Promise<string> {
  await mkdir(dirname(tokenPath), { recursive: true, mode: 0o700 })
  try {
    const stat = await lstat(tokenPath)
    if (!stat.isFile())
      throw new Error('Auth token path must be a regular file')
    if (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))
      throw new Error('Auth token file permissions are insecure; expected owner-only 0600')
    const existing = (await readFile(tokenPath, 'utf8')).trim()
    if (!/^[a-f0-9]{64}$/.test(existing))
      throw new Error('Auth token file is invalid; remove it to regenerate')
    return existing
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
  }
  const token = randomBytes(32).toString('hex')
  const handle = await open(tokenPath, 'wx', 0o600)
  try {
    await handle.writeFile(`${token}\n`, 'utf8')
  }
  finally {
    await handle.close()
  }
  return token
}

function validateStringArray(value: unknown, field: string): string[] | undefined {
  if (value === undefined)
    return undefined
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && item.trim() !== ''))
    throw new Error(`${field} must be an array of non-empty strings`)
  return value.map(item => item.trim())
}

function validatePolicy(value: unknown, field: string): ExecutionPolicy {
  if (typeof value !== 'string' || !VALID_POLICIES.includes(value as ExecutionPolicy))
    throw new Error(`${field} must be one of: ${VALID_POLICIES.join(', ')}`)
  return value as ExecutionPolicy
}

function validateProject(raw: unknown, index: number): ProjectMapping {
  if (!isRecord(raw))
    throw new Error(`routing.projects[${index}] must be an object`)
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  const path = typeof raw.path === 'string' ? raw.path.trim() : ''
  if (!PROJECT_NAME_RE.test(name))
    throw new Error(`routing.projects[${index}].name is invalid`)
  if (!path || !isAbsolute(path))
    throw new Error(`routing.projects[${index}].path must be an absolute path`)
  const paseoProjectId = typeof raw.paseoProjectId === 'string' && raw.paseoProjectId.trim() ? raw.paseoProjectId.trim() : undefined
  const provider = typeof raw.provider === 'string' && raw.provider.trim() ? raw.provider.trim() : undefined
  const mode = typeof raw.mode === 'string' && raw.mode.trim() ? raw.mode.trim() : undefined
  const baseBranch = typeof raw.baseBranch === 'string' && raw.baseBranch.trim() ? raw.baseBranch.trim() : undefined
  return {
    name,
    path,
    ...(paseoProjectId ? { paseoProjectId } : {}),
    ...(provider ? { provider } : {}),
    ...(mode ? { mode } : {}),
    ...(baseBranch ? { baseBranch } : {}),
  }
}

function validateRule(raw: unknown, index: number): RoutingRule {
  if (!isRecord(raw))
    throw new Error(`routing.rules[${index}] must be an object`)
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : ''
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id
  const project = typeof raw.project === 'string' && raw.project.trim() ? raw.project.trim() : ''
  if (!id)
    throw new Error(`routing.rules[${index}].id is required`)
  if (!project)
    throw new Error(`routing.rules[${index}].project is required`)
  const enabled = raw.enabled === undefined ? true : Boolean(raw.enabled)
  const priority = raw.priority === undefined ? 100 : raw.priority
  if (typeof priority !== 'number' || !Number.isFinite(priority))
    throw new TypeError(`routing.rules[${index}].priority must be a finite number`)
  const channelsRaw = validateStringArray(raw.channels, `routing.rules[${index}].channels`)
  const channels = channelsRaw?.map((ch) => {
    if (ch !== 'wecom' && ch !== 'qq' && ch !== 'clipboard' && ch !== 'manual')
      throw new Error(`routing.rules[${index}].channels contains unsupported channel "${ch}"`)
    return ch
  })
  const prefixes = validateStringArray(raw.prefixes, `routing.rules[${index}].prefixes`)
  const keywords = validateStringArray(raw.keywords, `routing.rules[${index}].keywords`)
  const senderIds = validateStringArray(raw.senderIds, `routing.rules[${index}].senderIds`)
  const chatIds = validateStringArray(raw.chatIds, `routing.rules[${index}].chatIds`)
  const provider = typeof raw.provider === 'string' && raw.provider.trim() ? raw.provider.trim() : undefined
  const mode = typeof raw.mode === 'string' && raw.mode.trim() ? raw.mode.trim() : undefined
  return {
    id,
    name,
    enabled,
    priority,
    project,
    policy: validatePolicy(raw.policy, `routing.rules[${index}].policy`),
    ...(channels ? { channels } : {}),
    ...(prefixes ? { prefixes } : {}),
    ...(keywords ? { keywords } : {}),
    ...(senderIds ? { senderIds } : {}),
    ...(chatIds ? { chatIds } : {}),
    ...(provider ? { provider } : {}),
    ...(mode ? { mode } : {}),
  }
}

export function validateRoutingConfig(raw: unknown): RoutingConfig {
  if (!isRecord(raw))
    throw new Error('routing must be an object')
  const defaultPolicy = raw.defaultPolicy === undefined
    ? 'require_approval'
    : validatePolicy(raw.defaultPolicy, 'routing.defaultPolicy')
  const defaultProject = typeof raw.defaultProject === 'string' && raw.defaultProject.trim()
    ? raw.defaultProject.trim()
    : undefined
  const rawProjects = raw.projects === undefined ? [] : raw.projects
  if (!Array.isArray(rawProjects))
    throw new TypeError('routing.projects must be an array')
  const projects = rawProjects.map((item, idx) => validateProject(item, idx))
  const names = new Set<string>()
  for (const project of projects) {
    if (names.has(project.name))
      throw new Error(`Duplicate project mapping name "${project.name}"`)
    names.add(project.name)
  }
  if (defaultProject && projects.length > 0 && !names.has(defaultProject))
    throw new Error(`routing.defaultProject "${defaultProject}" is not defined in routing.projects`)
  const rawRules = raw.rules === undefined ? [] : raw.rules
  if (!Array.isArray(rawRules))
    throw new TypeError('routing.rules must be an array')
  const rules = rawRules.map((item, idx) => validateRule(item, idx))
  return {
    defaultPolicy,
    ...(defaultProject ? { defaultProject } : {}),
    projects,
    rules,
  }
}

export function createDefaultDaemonConfig(projects: ProjectMapping[] = []): DaemonConfig {
  return {
    version: 1,
    server: {
      host: '127.0.0.1',
      port: DEFAULT_DAEMON_PORT,
    },
    ui: {
      enabled: false,
    },
    paseo: {
      executable: 'paseo',
      defaultProvider: DEFAULT_PASEO_PROVIDER,
      pollIntervalMs: DEFAULT_PASEO_POLL_INTERVAL_MS,
      maxConcurrent: DEFAULT_PASEO_MAX_CONCURRENT,
      timeoutMs: DEFAULT_PASEO_TIMEOUT_MS,
    },
    routing: {
      defaultPolicy: 'require_approval',
      ...(projects[0] ? { defaultProject: projects[0].name } : {}),
      projects,
      rules: [],
    },
  }
}

/** Read and validate daemon config JSON while applying optional WeCom environment overrides. */
export async function readDaemonConfig(configPath: string, env: NodeJS.ProcessEnv = process.env): Promise<DaemonConfig> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(configPath, 'utf8'))
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new Error(`未找到 daemon 配置：${configPath}。请先运行 el-bot daemon init。`)
    throw new Error(`无法读取有效的 daemon JSON 配置：${configPath}`)
  }
  if (!isRecord(raw))
    throw new Error('Daemon configuration must be a JSON object')
  if (raw.version !== undefined && raw.version !== 1)
    throw new Error('Daemon configuration version must be 1')

  const rawServer = isRecord(raw.server) ? raw.server : {}
  const host = typeof rawServer.host === 'string' && rawServer.host.trim() ? rawServer.host.trim() : '127.0.0.1'
  assertLoopbackHost(host)
  const port = rawServer.port === undefined ? DEFAULT_DAEMON_PORT : rawServer.port
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('server.port must be an integer between 0 and 65535')

  const rawUi = isRecord(raw.ui) ? raw.ui : {}
  const uiEnabled = rawUi.enabled === undefined ? false : Boolean(rawUi.enabled)

  const rawPaseo = isRecord(raw.paseo) ? raw.paseo : {}
  const executable = typeof rawPaseo.executable === 'string' && rawPaseo.executable.trim() ? rawPaseo.executable.trim() : 'paseo'
  const defaultProvider = typeof rawPaseo.defaultProvider === 'string' && rawPaseo.defaultProvider.trim() ? rawPaseo.defaultProvider.trim() : DEFAULT_PASEO_PROVIDER
  const defaultMode = typeof rawPaseo.defaultMode === 'string' && rawPaseo.defaultMode.trim() ? rawPaseo.defaultMode.trim() : undefined
  const defaultBaseBranch = typeof rawPaseo.defaultBaseBranch === 'string' && rawPaseo.defaultBaseBranch.trim() ? rawPaseo.defaultBaseBranch.trim() : undefined
  const pollIntervalMs = rawPaseo.pollIntervalMs === undefined ? DEFAULT_PASEO_POLL_INTERVAL_MS : rawPaseo.pollIntervalMs
  const maxConcurrent = rawPaseo.maxConcurrent === undefined ? DEFAULT_PASEO_MAX_CONCURRENT : rawPaseo.maxConcurrent
  const timeoutMs = rawPaseo.timeoutMs === undefined ? DEFAULT_PASEO_TIMEOUT_MS : rawPaseo.timeoutMs
  if (typeof pollIntervalMs !== 'number' || !Number.isInteger(pollIntervalMs) || pollIntervalMs < 100)
    throw new Error('paseo.pollIntervalMs must be an integer >= 100')
  if (typeof maxConcurrent !== 'number' || !Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 16)
    throw new Error('paseo.maxConcurrent must be an integer between 1 and 16')
  if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs < 10_000)
    throw new Error('paseo.timeoutMs must be an integer >= 10000')

  const rawWecom = isRecord(raw.wecom) ? raw.wecom : undefined
  const envBotId = env.WECOM_BOT_ID?.trim()
  const envSecret = env.WECOM_BOT_SECRET?.trim()
  const envWsUrl = env.WECOM_WS_URL?.trim()
  const botId = envBotId || (typeof rawWecom?.botId === 'string' ? rawWecom.botId.trim() : '')
  const secret = envSecret || (typeof rawWecom?.secret === 'string' ? rawWecom.secret.trim() : '')
  const wecomEnabled = rawWecom?.enabled === undefined ? Boolean(botId && secret) : Boolean(rawWecom.enabled)
  let wecom: DaemonConfig['wecom']
  if (wecomEnabled || botId || secret) {
    const wsUrl = envWsUrl || (typeof rawWecom?.wsUrl === 'string' && rawWecom.wsUrl.trim() ? rawWecom.wsUrl.trim() : undefined)
    const heartbeatIntervalMs = typeof rawWecom?.heartbeatIntervalMs === 'number' && Number.isInteger(rawWecom.heartbeatIntervalMs) && rawWecom.heartbeatIntervalMs >= 1000
      ? rawWecom.heartbeatIntervalMs
      : undefined
    const allowedSenderIds = validateStringArray(rawWecom?.allowedSenderIds, 'wecom.allowedSenderIds')
    const allowedChatIds = validateStringArray(rawWecom?.allowedChatIds, 'wecom.allowedChatIds')
    wecom = {
      enabled: wecomEnabled,
      botId,
      secret,
      ...(wsUrl ? { wsUrl } : {}),
      ...(heartbeatIntervalMs ? { heartbeatIntervalMs } : {}),
      ...(allowedSenderIds ? { allowedSenderIds } : {}),
      ...(allowedChatIds ? { allowedChatIds } : {}),
    }
  }

  const routing = validateRoutingConfig(raw.routing ?? {})

  return {
    version: 1,
    server: { host, port },
    ui: { enabled: uiEnabled },
    paseo: {
      executable,
      defaultProvider,
      ...(defaultMode ? { defaultMode } : {}),
      ...(defaultBaseBranch ? { defaultBaseBranch } : {}),
      pollIntervalMs,
      maxConcurrent,
      timeoutMs,
    },
    ...(wecom ? { wecom } : {}),
    routing,
  }
}

/** Persist daemon config atomically with 0600 permissions. */
export async function writeDaemonConfig(configPath: string, config: DaemonConfig, options: { overwrite?: boolean } = {}): Promise<void> {
  assertLoopbackHost(config.server.host)
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 })
  const payload = `${JSON.stringify(config, null, 2)}\n`
  if (options.overwrite === false) {
    await writeFile(configPath, payload, { flag: 'wx', mode: 0o600 })
    return
  }
  const tmp = `${configPath}.${randomBytes(6).toString('hex')}.tmp`
  await writeFile(tmp, payload, { mode: 0o600 })
  await chmod(tmp, 0o600)
  await rename(tmp, configPath)
}

/** Collect secret values that must always be scrubbed from logs and API responses. */
export function collectConfigSecrets(config: DaemonConfig, authToken?: string): string[] {
  const secrets: string[] = []
  if (config.wecom?.secret)
    secrets.push(config.wecom.secret)
  if (authToken)
    secrets.push(authToken)
  return secrets
}
