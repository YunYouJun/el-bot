import type {
  CraftHubIntegrationConfig,
  DaemonConfig,
  DaemonNotificationsConfig,
  DaemonPaths,
  DaemonRuntimeInfo,
  ExecutionPolicy,
  ExecutorType,
  LocalExecutorConfig,
  ProjectDeliveryConfig,
  ProjectMapping,
  ProjectSmartsheetBinding,
  RoutingConfig,
  RoutingRule,
  SmartsheetChannelConfig,
  SmartsheetFieldMapping,
  SmartsheetStatusValues,
  SmartsheetTargetConfig,
  SshExecutorConfig,
  TapdChannelConfig,
  TapdWorkspaceConfig,
} from './types'
import { randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { extractSmartsheetDocId } from './adapters/smartsheet'

export const DEFAULT_DAEMON_PORT = 8790
export const DEFAULT_PASEO_POLL_INTERVAL_MS = 3000
export const DEFAULT_PASEO_TIMEOUT_MS = 20 * 60 * 1000
export const DEFAULT_PASEO_MAX_CONCURRENT = 2
export const DEFAULT_PASEO_PROVIDER = 'codex'

const VALID_POLICIES: readonly ExecutionPolicy[] = ['todo_only', 'require_approval', 'auto_dispatch']
const PROJECT_NAME_RE = /^[\w.-]{1,64}$/
const SUPPORTED_CHANNELS = new Set(['wecom', 'qq', 'tapd', 'smartsheet', 'clipboard', 'manual'])
const DEFAULT_POLL_INTERVAL_MS = 60_000
const DEFAULT_TAPD_API_BASE_URL = 'https://api.tapd.cn'
const DEFAULT_TAPD_WEB_BASE_URL = 'https://www.tapd.cn'
const DEFAULT_SMARTSHEET_EXECUTABLE = 'wecom-cli'
const DEFAULT_SSH_EXECUTABLE = 'ssh'
const DEFAULT_SCP_EXECUTABLE = 'scp'
const DEFAULT_SSH_REMOTE_RUN_ROOT = '~/.el-bot/ssh-runs'
const DEFAULT_SSH_REMOTE_WORKTREE_ROOT = '~/.el-bot/worktrees'
const DEFAULT_SSH_PROVIDER = 'codex'
const DEFAULT_SSH_MODE = 'workspace-write'
const DEFAULT_LOCAL_RUN_ROOT = '~/.el-bot/daemon/local-runs'
const DEFAULT_LOCAL_WORKTREE_ROOT = '~/.el-bot/daemon/worktrees'
const DEFAULT_LOCAL_PROVIDER = 'codex'
const DEFAULT_LOCAL_MODE = 'workspace-write'
const DEFAULT_TAPD_TOKEN_CACHE_MS = 300_000
const SAFE_SSH_HOST_RE = /^[a-z0-9][\w.@:-]*$/i

function assertSafeSshHostConfig(value: string, field: string): string {
  if (!SAFE_SSH_HOST_RE.test(value))
    throw new Error(`${field} contains invalid SSH host characters`)
  return value
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1F || code === 0x7F)
      return true
  }
  return false
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function assertHttpUrl(value: string, field: string): string {
  let parsed: URL
  try {
    parsed = new URL(value)
  }
  catch {
    throw new Error(`${field} must be a valid HTTP(S) URL`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    throw new Error(`${field} must use http or https`)
  return value.replace(/\/+$/, '')
}

function assertSafeSqlIdentifier(value: string, field: string): string {
  if (!value || value.includes('`') || hasControlChar(value))
    throw new Error(`${field} contains invalid characters`)
  return value
}

function validateProjectDelivery(raw: unknown, index: number): ProjectDeliveryConfig | undefined {
  if (raw === undefined)
    return undefined
  if (!isRecord(raw))
    throw new Error(`routing.projects[${index}].delivery must be an object`)
  const mode = raw.mode === undefined ? 'review_only' : raw.mode
  if (mode !== 'review_only' && mode !== 'create_pr_mr')
    throw new Error(`routing.projects[${index}].delivery.mode must be "review_only" or "create_pr_mr"`)
  const verifyCommand = readOptionalString(raw.verifyCommand)
  const prCommand = readOptionalString(raw.prCommand)
  const targetBranch = readOptionalString(raw.targetBranch)
  return {
    mode,
    ...(verifyCommand ? { verifyCommand } : {}),
    ...(prCommand ? { prCommand } : {}),
    ...(targetBranch ? { targetBranch } : {}),
  }
}

function validateSmartsheetFields(rawFields: unknown, prefix: string): SmartsheetFieldMapping {
  if (!isRecord(rawFields))
    throw new Error(`${prefix}.fields must be an object`)
  const titleField = readOptionalString(rawFields.title)
  if (!titleField)
    throw new Error(`${prefix}.fields.title is required`)
  const fields: SmartsheetFieldMapping = {
    title: assertSafeSqlIdentifier(titleField, `${prefix}.fields.title`),
  }
  for (const key of ['description', 'project', 'owner', 'status', 'mrUrl', 'result'] as const) {
    const value = readOptionalString(rawFields[key])
    if (value)
      fields[key] = assertSafeSqlIdentifier(value, `${prefix}.fields.${key}`)
  }
  return fields
}

function validateSmartsheetStatusValues(rawStatus: unknown, prefix: string): SmartsheetStatusValues | undefined {
  if (rawStatus === undefined)
    return undefined
  if (!isRecord(rawStatus))
    throw new Error(`${prefix}.statusValues must be an object`)
  const statusValues: SmartsheetStatusValues = {}
  for (const key of ['dispatched', 'running', 'completed', 'failed'] as const) {
    const value = readOptionalString(rawStatus[key])
    if (value)
      statusValues[key] = value
  }
  return statusValues
}

function validateSmartsheetWhereSql(rawWhere: unknown, prefix: string): string | undefined {
  const whereSql = readOptionalString(rawWhere)
  if (whereSql && (whereSql.includes(';') || whereSql.includes('--') || whereSql.includes('/*')))
    throw new Error(`${prefix}.whereSql contains disallowed SQL tokens`)
  return whereSql
}

function validateProjectSmartsheets(raw: unknown, projectIndex: number): ProjectSmartsheetBinding[] | undefined {
  if (raw === undefined)
    return undefined
  if (!Array.isArray(raw))
    throw new TypeError(`routing.projects[${projectIndex}].smartsheets must be an array`)
  return raw.map((item, idx) => {
    const prefix = `routing.projects[${projectIndex}].smartsheets[${idx}]`
    if (!isRecord(item))
      throw new Error(`${prefix} must be an object`)
    const sheetTitle = readOptionalString(item.sheetTitle)
    if (!sheetTitle)
      throw new Error(`${prefix}.sheetTitle is required`)
    assertSafeSqlIdentifier(sheetTitle, `${prefix}.sheetTitle`)
    const docUrl = readOptionalString(item.docUrl)
    if (docUrl)
      assertHttpUrl(docUrl, `${prefix}.docUrl`)
    const rawDocId = readOptionalString(item.docId)
    const docId = rawDocId && !hasControlChar(rawDocId)
      ? rawDocId
      : (docUrl ? extractSmartsheetDocId(docUrl) : undefined)
    if (!docId || hasControlChar(docId))
      throw new Error(`${prefix} requires a valid docId or docUrl`)
    const fields = validateSmartsheetFields(item.fields, prefix)
    const statusValues = validateSmartsheetStatusValues(item.statusValues, prefix)
    const whereSql = validateSmartsheetWhereSql(item.whereSql, prefix)
    const limit = item.limit === undefined ? undefined : item.limit
    if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 200))
      throw new Error(`${prefix}.limit must be an integer between 1 and 200`)
    const id = readOptionalString(item.id)
    const enabled = item.enabled === undefined ? undefined : Boolean(item.enabled)
    const writeback = item.writeback === undefined ? undefined : Boolean(item.writeback)
    return {
      ...(id ? { id } : {}),
      ...(enabled !== undefined ? { enabled } : {}),
      docId,
      ...(docUrl ? { docUrl } : {}),
      sheetTitle,
      ...(whereSql ? { whereSql } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(writeback !== undefined ? { writeback } : {}),
      fields,
      ...(statusValues ? { statusValues } : {}),
    }
  })
}

function validateProject(raw: unknown, index: number): ProjectMapping {
  if (!isRecord(raw))
    throw new Error(`routing.projects[${index}] must be an object`)
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  const path = typeof raw.path === 'string' ? raw.path.trim() : ''
  if (!PROJECT_NAME_RE.test(name))
    throw new Error(`routing.projects[${index}].name is invalid`)
  const paseoProjectId = readOptionalString(raw.paseoProjectId)
  const paseoHost = readOptionalString(raw.paseoHost)
  const executorRaw = readOptionalString(raw.executor)
  let executor: ExecutorType | undefined
  if (executorRaw !== undefined) {
    if (executorRaw !== 'paseo' && executorRaw !== 'ssh' && executorRaw !== 'local')
      throw new Error(`routing.projects[${index}].executor must be "paseo", "ssh", or "local"`)
    executor = executorRaw
  }
  const sshHostRaw = readOptionalString(raw.sshHost)
  const sshHost = sshHostRaw ? assertSafeSshHostConfig(sshHostRaw, `routing.projects[${index}].sshHost`) : undefined
  const allowRemoteTilde = (executor === 'ssh' || Boolean(sshHost)) && path.startsWith('~/')
  if (!path || (!isAbsolute(path) && !allowRemoteTilde))
    throw new Error(`routing.projects[${index}].path must be an absolute path${executor === 'ssh' || sshHost ? ' (or ~/... for SSH projects)' : ''}`)
  const provider = readOptionalString(raw.provider)
  const mode = readOptionalString(raw.mode)
  const baseBranch = readOptionalString(raw.baseBranch)
  const delivery = validateProjectDelivery(raw.delivery, index)
  const smartsheets = validateProjectSmartsheets(raw.smartsheets, index)
  return {
    name,
    path,
    ...(executor ? { executor } : {}),
    ...(sshHost ? { sshHost } : {}),
    ...(paseoProjectId ? { paseoProjectId } : {}),
    ...(paseoHost ? { paseoHost } : {}),
    ...(provider ? { provider } : {}),
    ...(mode ? { mode } : {}),
    ...(baseBranch ? { baseBranch } : {}),
    ...(delivery ? { delivery } : {}),
    ...(smartsheets ? { smartsheets } : {}),
  }
}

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
    if (!SUPPORTED_CHANNELS.has(ch))
      throw new Error(`routing.rules[${index}].channels contains unsupported channel "${ch}"`)
    return ch as RoutingRule['channels'] extends Array<infer T> | undefined ? T : never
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

function parseTapdConfig(rawTapd: Record<string, unknown> | undefined, env: NodeJS.ProcessEnv): TapdChannelConfig | undefined {
  const apiUser = env.TAPD_API_USER?.trim() || readOptionalString(rawTapd?.apiUser)
  const apiPassword = env.TAPD_API_PASSWORD?.trim() || readOptionalString(rawTapd?.apiPassword)
  const apiToken = env.TAPD_API_TOKEN?.trim() || readOptionalString(rawTapd?.apiToken)
  if (!rawTapd && !apiUser && !apiPassword && !apiToken)
    return undefined
  const enabled = rawTapd?.enabled === undefined
    ? false
    : Boolean(rawTapd.enabled)
  const apiBaseUrl = assertHttpUrl(
    env.TAPD_API_BASE_URL?.trim() || readOptionalString(rawTapd?.apiBaseUrl) || DEFAULT_TAPD_API_BASE_URL,
    'tapd.apiBaseUrl',
  )
  const webBaseUrl = assertHttpUrl(
    env.TAPD_WEB_BASE_URL?.trim() || readOptionalString(rawTapd?.webBaseUrl) || DEFAULT_TAPD_WEB_BASE_URL,
    'tapd.webBaseUrl',
  )
  const bugUrlTemplateRaw = readOptionalString(rawTapd?.bugUrlTemplate)
  let bugUrlTemplate: string | undefined
  if (bugUrlTemplateRaw) {
    if (hasControlChar(bugUrlTemplateRaw))
      throw new Error('tapd.bugUrlTemplate contains invalid control characters')
    if (
      !bugUrlTemplateRaw.startsWith('{webBaseUrl}')
      && !bugUrlTemplateRaw.startsWith('http://')
      && !bugUrlTemplateRaw.startsWith('https://')
    ) {
      throw new Error('tapd.bugUrlTemplate must start with "{webBaseUrl}", "http://", or "https://"')
    }
    bugUrlTemplate = bugUrlTemplateRaw
  }
  const tokenCommand = validateStringArray(rawTapd?.tokenCommand, 'tapd.tokenCommand')
  if (tokenCommand && (tokenCommand.length === 0 || tokenCommand.some(part => hasControlChar(part))))
    throw new Error('tapd.tokenCommand must be a non-empty array of strings without control characters')
  const tokenCacheMs = rawTapd?.tokenCacheMs === undefined ? DEFAULT_TAPD_TOKEN_CACHE_MS : rawTapd.tokenCacheMs
  if (typeof tokenCacheMs !== 'number' || !Number.isInteger(tokenCacheMs) || tokenCacheMs < 1000)
    throw new TypeError('tapd.tokenCacheMs must be an integer >= 1000')
  const pollIntervalMs = rawTapd?.pollIntervalMs === undefined ? DEFAULT_POLL_INTERVAL_MS : rawTapd.pollIntervalMs
  if (typeof pollIntervalMs !== 'number' || !Number.isInteger(pollIntervalMs) || pollIntervalMs < 1000)
    throw new Error('tapd.pollIntervalMs must be an integer >= 1000')
  const writeback = rawTapd?.writeback === undefined ? undefined : Boolean(rawTapd.writeback)
  const commentAuthor = readOptionalString(rawTapd?.commentAuthor)
  const resolvedStatus = readOptionalString(rawTapd?.resolvedStatus)
  const rawWorkspaces = rawTapd?.workspaces === undefined ? [] : rawTapd.workspaces
  if (!Array.isArray(rawWorkspaces))
    throw new TypeError('tapd.workspaces must be an array')
  const workspaces: TapdWorkspaceConfig[] = rawWorkspaces.map((item, idx) => {
    if (!isRecord(item))
      throw new Error(`tapd.workspaces[${idx}] must be an object`)
    const workspaceId = readOptionalString(item.workspaceId)
    if (!workspaceId)
      throw new Error(`tapd.workspaces[${idx}].workspaceId is required`)
    const project = readOptionalString(item.project)
    const owners = validateStringArray(item.owners, `tapd.workspaces[${idx}].owners`)
    const statuses = validateStringArray(item.statuses, `tapd.workspaces[${idx}].statuses`)
    const labels = validateStringArray(item.labels, `tapd.workspaces[${idx}].labels`)
    const createdAfterRaw = readOptionalString(item.createdAfter)
    if (createdAfterRaw) {
      if (hasControlChar(createdAfterRaw))
        throw new Error(`tapd.workspaces[${idx}].createdAfter contains invalid control characters`)
      const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(createdAfterRaw)
        ? createdAfterRaw.replace(' ', 'T')
        : createdAfterRaw
      if (!Number.isFinite(Date.parse(normalized)))
        throw new TypeError(`tapd.workspaces[${idx}].createdAfter must be a valid timestamp`)
    }
    const limit = item.limit === undefined ? undefined : item.limit
    if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 200))
      throw new Error(`tapd.workspaces[${idx}].limit must be an integer between 1 and 200`)
    return {
      workspaceId,
      ...(project ? { project } : {}),
      ...(owners ? { owners } : {}),
      ...(statuses ? { statuses } : {}),
      ...(labels ? { labels } : {}),
      ...(createdAfterRaw ? { createdAfter: createdAfterRaw } : {}),
      ...(limit !== undefined ? { limit } : {}),
    }
  })
  return {
    enabled,
    apiBaseUrl,
    webBaseUrl,
    ...(bugUrlTemplate ? { bugUrlTemplate } : {}),
    ...(apiUser ? { apiUser } : {}),
    ...(apiPassword ? { apiPassword } : {}),
    ...(apiToken ? { apiToken } : {}),
    ...(tokenCommand ? { tokenCommand } : {}),
    tokenCacheMs,
    pollIntervalMs,
    ...(writeback !== undefined ? { writeback } : {}),
    ...(commentAuthor ? { commentAuthor } : {}),
    ...(resolvedStatus ? { resolvedStatus } : {}),
    workspaces,
  }
}

function parseSmartsheetConfig(rawSheet: Record<string, unknown> | undefined): SmartsheetChannelConfig | undefined {
  if (!rawSheet)
    return undefined
  const enabled = rawSheet.enabled === undefined ? false : Boolean(rawSheet.enabled)
  const executable = readOptionalString(rawSheet.executable) ?? DEFAULT_SMARTSHEET_EXECUTABLE
  const pollIntervalMs = rawSheet.pollIntervalMs === undefined ? DEFAULT_POLL_INTERVAL_MS : rawSheet.pollIntervalMs
  if (typeof pollIntervalMs !== 'number' || !Number.isInteger(pollIntervalMs) || pollIntervalMs < 1000)
    throw new Error('smartsheet.pollIntervalMs must be an integer >= 1000')
  const rawTargets = rawSheet.targets === undefined ? [] : rawSheet.targets
  if (!Array.isArray(rawTargets))
    throw new TypeError('smartsheet.targets must be an array')
  const targets: SmartsheetTargetConfig[] = rawTargets.map((item, idx) => {
    const prefix = `smartsheet.targets[${idx}]`
    if (!isRecord(item))
      throw new Error(`${prefix} must be an object`)
    const id = readOptionalString(item.id)
    if (!id)
      throw new Error(`${prefix}.id is required`)
    const docUrl = readOptionalString(item.docUrl)
    if (docUrl)
      assertHttpUrl(docUrl, `${prefix}.docUrl`)
    const rawDocId = readOptionalString(item.docId)
    const docId = rawDocId && !hasControlChar(rawDocId)
      ? rawDocId
      : (docUrl ? extractSmartsheetDocId(docUrl) : undefined)
    if (!docId || hasControlChar(docId))
      throw new Error(`${prefix}.docId is invalid`)
    const sheetTitle = readOptionalString(item.sheetTitle)
    if (!sheetTitle)
      throw new Error(`${prefix}.sheetTitle is required`)
    assertSafeSqlIdentifier(sheetTitle, `${prefix}.sheetTitle`)
    const fields = validateSmartsheetFields(item.fields, prefix)
    const statusValues = validateSmartsheetStatusValues(item.statusValues, prefix)
    const whereSql = validateSmartsheetWhereSql(item.whereSql, prefix)
    const limit = item.limit === undefined ? undefined : item.limit
    if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 200))
      throw new Error(`${prefix}.limit must be an integer between 1 and 200`)
    return {
      id,
      docId,
      ...(docUrl ? { docUrl } : {}),
      sheetTitle,
      ...(readOptionalString(item.defaultProject) ? { defaultProject: readOptionalString(item.defaultProject) } : {}),
      ...(whereSql ? { whereSql } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(item.writeback !== undefined ? { writeback: Boolean(item.writeback) } : {}),
      fields,
      ...(statusValues ? { statusValues } : {}),
    }
  })
  return {
    enabled,
    executable,
    pollIntervalMs,
    targets,
  }
}

function parseSshConfig(rawSsh: Record<string, unknown> | undefined, env: NodeJS.ProcessEnv): SshExecutorConfig | undefined {
  const envHost = env.EL_BOT_SSH_HOST?.trim()
  const rawHost = readOptionalString(rawSsh?.defaultHost) ?? (envHost || undefined)
  if (!rawSsh && !rawHost)
    return undefined
  const enabled = rawSsh?.enabled === undefined ? Boolean(rawHost) : Boolean(rawSsh.enabled)
  const defaultHost = rawHost ? assertSafeSshHostConfig(rawHost, 'ssh.defaultHost') : undefined
  const sshExecutable = readOptionalString(rawSsh?.sshExecutable) ?? DEFAULT_SSH_EXECUTABLE
  const scpExecutable = readOptionalString(rawSsh?.scpExecutable) ?? DEFAULT_SCP_EXECUTABLE
  const remoteRunRoot = readOptionalString(rawSsh?.remoteRunRoot) ?? DEFAULT_SSH_REMOTE_RUN_ROOT
  const remoteWorktreeRoot = readOptionalString(rawSsh?.remoteWorktreeRoot) ?? DEFAULT_SSH_REMOTE_WORKTREE_ROOT
  const defaultProvider = readOptionalString(rawSsh?.defaultProvider) ?? DEFAULT_SSH_PROVIDER
  const defaultMode = readOptionalString(rawSsh?.defaultMode) ?? DEFAULT_SSH_MODE
  return {
    enabled,
    ...(defaultHost ? { defaultHost } : {}),
    sshExecutable,
    scpExecutable,
    remoteRunRoot,
    remoteWorktreeRoot,
    defaultProvider,
    defaultMode,
  }
}

function parseLocalConfig(rawLocal: Record<string, unknown> | undefined): LocalExecutorConfig | undefined {
  if (!rawLocal)
    return undefined
  const enabled = rawLocal.enabled === undefined ? true : Boolean(rawLocal.enabled)
  const runRoot = readOptionalString(rawLocal.runRoot) ?? DEFAULT_LOCAL_RUN_ROOT
  const worktreeRoot = readOptionalString(rawLocal.worktreeRoot) ?? DEFAULT_LOCAL_WORKTREE_ROOT
  const defaultProvider = readOptionalString(rawLocal.defaultProvider) ?? DEFAULT_LOCAL_PROVIDER
  const defaultMode = readOptionalString(rawLocal.defaultMode) ?? DEFAULT_LOCAL_MODE
  return {
    enabled,
    runRoot,
    worktreeRoot,
    defaultProvider,
    defaultMode,
  }
}

function parseCraftHubConfig(rawCraftHub: Record<string, unknown> | undefined): CraftHubIntegrationConfig | undefined {
  if (!rawCraftHub)
    return undefined
  const enabled = rawCraftHub.enabled === undefined ? true : Boolean(rawCraftHub.enabled)
  const dataDir = readOptionalString(rawCraftHub.dataDir)
  if (dataDir && hasControlChar(dataDir))
    throw new Error('craftHub.dataDir contains invalid control characters')
  const syncOnRoutingUpdate = rawCraftHub.syncOnRoutingUpdate === undefined ? true : Boolean(rawCraftHub.syncOnRoutingUpdate)
  const trustedOnly = rawCraftHub.trustedOnly === undefined ? true : Boolean(rawCraftHub.trustedOnly)
  const dedupHandoffs = rawCraftHub.dedupHandoffs === undefined ? true : Boolean(rawCraftHub.dedupHandoffs)
  return {
    enabled,
    ...(dataDir ? { dataDir } : {}),
    syncOnRoutingUpdate,
    trustedOnly,
    dedupHandoffs,
  }
}

function parseNotificationsConfig(rawNotifications: Record<string, unknown> | undefined): DaemonNotificationsConfig | undefined {
  if (!rawNotifications)
    return undefined
  const wecomChatId = readOptionalString(rawNotifications.wecomChatId)
  if (!wecomChatId)
    return undefined
  return { wecomChatId }
}

/** Read and validate daemon config JSON while applying optional WeCom/TAPD/Paseo environment overrides. */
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
  const paseoHost = readOptionalString(rawPaseo.host) ?? env.PASEO_HOST?.trim() ?? undefined
  const defaultProvider = typeof rawPaseo.defaultProvider === 'string' && rawPaseo.defaultProvider.trim() ? rawPaseo.defaultProvider.trim() : DEFAULT_PASEO_PROVIDER
  const defaultMode = readOptionalString(rawPaseo.defaultMode)
  const defaultBaseBranch = readOptionalString(rawPaseo.defaultBaseBranch)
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
    const wsUrl = envWsUrl || readOptionalString(rawWecom?.wsUrl)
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

  const ssh = parseSshConfig(isRecord(raw.ssh) ? raw.ssh : undefined, env)
  const local = parseLocalConfig(isRecord(raw.local) ? raw.local : undefined)
  const craftHub = parseCraftHubConfig(isRecord(raw.craftHub) ? raw.craftHub : undefined)
  const tapd = parseTapdConfig(isRecord(raw.tapd) ? raw.tapd : undefined, env)
  const smartsheet = parseSmartsheetConfig(isRecord(raw.smartsheet) ? raw.smartsheet : undefined)
  const notifications = parseNotificationsConfig(isRecord(raw.notifications) ? raw.notifications : undefined)
  const routing = validateRoutingConfig(raw.routing ?? {})

  return {
    version: 1,
    server: { host, port },
    ui: { enabled: uiEnabled },
    paseo: {
      executable,
      ...(paseoHost ? { host: paseoHost } : {}),
      defaultProvider,
      ...(defaultMode ? { defaultMode } : {}),
      ...(defaultBaseBranch ? { defaultBaseBranch } : {}),
      pollIntervalMs,
      maxConcurrent,
      timeoutMs,
    },
    ...(ssh ? { ssh } : {}),
    ...(local ? { local } : {}),
    ...(craftHub ? { craftHub } : {}),
    ...(wecom ? { wecom } : {}),
    ...(tapd ? { tapd } : {}),
    ...(smartsheet ? { smartsheet } : {}),
    ...(notifications ? { notifications } : {}),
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
  if (config.tapd?.apiPassword)
    secrets.push(config.tapd.apiPassword)
  if (config.tapd?.apiToken)
    secrets.push(config.tapd.apiToken)
  if (authToken)
    secrets.push(authToken)
  return secrets
}
