/** Optional alias -> canonical project key map for smooth tag/name migration. */
export type DispatchProjectAliases = Record<string, string>

/** Wire contract for a single owner-approved request. No paths, credentials or command lines. */
export interface DispatchConfig {
  channelId: string
  projects: string[]
  projectAliases?: DispatchProjectAliases
}
export type DispatchAgent = 'agy' | 'codex'
export type DispatchAction = 'ai-fix' | 'ai-plan'

/** The Mac advertises a local policy. The chat cannot supply arbitrary model names or CLI arguments. */
export const DISPATCH_MODEL_PROFILE = 'neon-astra-medium' as const
export const dispatchModels = {
  agy: { model: 'gemini-pro-orchestrator-neon', label: 'Antigravity Orchestrator (Neon)' },
  codex: { model: 'gpt-6.3-astra', effort: 'medium', label: 'Codex · GPT-6.3 Astra Medium' },
} as const
export type DispatchModelProfile = typeof DISPATCH_MODEL_PROFILE

export const dispatchCapabilities = ['cancelled', 'notices'] as const
export type DispatchCapability = typeof dispatchCapabilities[number]

export interface DispatchHello extends DispatchConfig {
  modelProfile?: DispatchModelProfile
  type: 'hello'
  version: 1
  list: string
  listBinding?: string
  agent: DispatchAgent
  capabilities?: DispatchCapability[]
}
export interface DispatchReady {
  type: 'ready'
  version: 1
  capabilities?: DispatchCapability[]
}
export interface DispatchRoute {
  modelProfile?: DispatchModelProfile
  id: string
  project: string
  action: DispatchAction
  agent: DispatchAgent
}
export interface DispatchRequest extends DispatchRoute {
  type: 'create'
  text: string
  title?: string
  expiresAt: number
}
export const dispatchStages = ['creating', 'unconfirmed', 'queued', 'claim_failed', 'running', 'review', 'failed', 'cancelled', 'write_failed'] as const
export interface DispatchReceipt extends DispatchRoute {
  type: 'receipt'
  stage: typeof dispatchStages[number]
  createdAt: number
  runId?: string
  finishedAt?: number
  prUrl?: string
}
export const dispatchNoticeOutcomes = ['review', 'failed', 'cancelled', 'write_failed'] as const
export type DispatchNoticeOutcome = typeof dispatchNoticeOutcomes[number]
export interface DispatchNotice {
  type: 'notice'
  runId: string
  taskId: string
  project: string
  action: DispatchAction
  agent: DispatchAgent
  outcome: DispatchNoticeOutcome
  finishedAt: number
  prUrl?: string
}

export const MAX_DISPATCH_TEXT = 1280
export const DISPATCH_WINDOW = 120_000
export const DISPATCH_HISTORY = 12

const PR_URL_RE = /^https:\/\/github\.com\/[\w-]{1,64}\/[\w.-]{1,120}\/pull\/\d{1,12}$/u
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const uuid = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(x)
const anyUuid = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(x)
function project(x: unknown): x is string {
  return typeof x === 'string' && /^[a-z0-9][\w-]{0,47}$/u.test(x)
    && !['codex', 'agy', 'ai-fix', 'ai-plan'].includes(x)
}
const agent = (x: unknown): x is DispatchAgent => x === 'agy' || x === 'codex'
function validCapabilities(x: unknown): x is DispatchCapability[] | undefined {
  return x === undefined || (Array.isArray(x) && x.length <= 8
    && x.every(value => typeof value === 'string' && (dispatchCapabilities as readonly string[]).includes(value))
    && new Set(x).size === x.length)
}

const RESERVED_PROJECT_ALIASES = new Set([
  'codex',
  'agy',
  'ai-fix',
  'ai-plan',
  'astra',
  'chatgpt',
  'neon',
  'antigravity',
  'orchestrator',
])
const VALID_PROJECT_ALIAS = /^[\p{L}\p{N}](?:[^\p{C}<>@#/\s]{0,46}[\p{L}\p{N}])?$/u

function validProjectAliases(x: unknown, projects: readonly string[]): x is DispatchProjectAliases | undefined {
  if (x === undefined)
    return true
  if (!object(x))
    return false
  const entries = Object.entries(x)
  if (entries.length > 64)
    return false
  const canonicalLower = new Set(projects.map(name => name.toLowerCase()))
  const seenAliases = new Set<string>()
  for (const [alias, target] of entries) {
    if (typeof target !== 'string' || !projects.includes(target))
      return false
    if (alias.trim() !== alias || !VALID_PROJECT_ALIAS.test(alias))
      return false
    const lower = alias.toLowerCase()
    if (RESERVED_PROJECT_ALIASES.has(lower))
      return false
    if (canonicalLower.has(lower) || seenAliases.has(lower))
      return false
    seenAliases.add(lower)
  }
  return true
}

/** Resolve lowercase alias -> canonical project key from explicit configuration only. */
export function resolveProjectAliases(
  projects: readonly string[],
  aliases?: Readonly<Record<string, string>>,
): Map<string, string> {
  const map = new Map<string, string>()
  if (!aliases)
    return map
  for (const [rawAlias, target] of Object.entries(aliases)) {
    const trimmed = rawAlias.trim()
    const alias = trimmed.toLowerCase()
    if (!alias || !VALID_PROJECT_ALIAS.test(trimmed) || RESERVED_PROJECT_ALIASES.has(alias) || !projects.includes(target) || alias === target.toLowerCase())
      continue
    if (!map.has(alias))
      map.set(alias, target)
  }
  return map
}

export function isDispatchConfig(x: unknown): x is DispatchConfig {
  return object(x) && uuid(x.channelId) && Array.isArray(x.projects) && x.projects.length > 0 && x.projects.length <= 16
    && x.projects.every(project) && new Set(x.projects).size === x.projects.length
    && validProjectAliases(x.projectAliases, x.projects)
}

export function isDispatchHello(x: unknown): x is DispatchHello {
  return object(x) && x.type === 'hello' && x.version === 1 && agent(x.agent)
    && (x.modelProfile === undefined || x.modelProfile === DISPATCH_MODEL_PROFILE)
    && (x.listBinding === undefined || (typeof x.listBinding === 'string' && /^[a-f0-9]{64}$/u.test(x.listBinding)))
    && validCapabilities(x.capabilities)
    && typeof x.list === 'string' && /^[^\p{C}<>]{1,60}$/u.test(x.list) && isDispatchConfig(x)
}

export function isDispatchReady(x: unknown): x is DispatchReady {
  return object(x) && x.type === 'ready' && x.version === 1 && validCapabilities(x.capabilities)
}

function route(x: Record<string, unknown>) {
  if (x.modelProfile !== undefined && x.modelProfile !== DISPATCH_MODEL_PROFILE)
    return false
  return uuid(x.id) && project(x.project) && agent(x.agent) && (x.action === 'ai-plan' || x.action === 'ai-fix')
}

export function isDispatchRequest(x: unknown): x is DispatchRequest {
  return object(x) && x.type === 'create' && route(x) && Number.isSafeInteger(x.expiresAt)
    && (x.title === undefined || (typeof x.title === 'string' && /^[^\p{C}<>@#/]{1,64}$/u.test(x.title)))
    && typeof x.text === 'string' && x.text.length <= MAX_DISPATCH_TEXT && !!x.text.trim()
    && !/[\p{Cc}\p{Cf}]/u.test(x.text.replaceAll('\n', ''))
}

export function isDispatchReceipt(x: unknown): x is DispatchReceipt {
  return object(x) && x.type === 'receipt' && route(x) && Number.isSafeInteger(x.createdAt)
    && (x.runId === undefined || uuid(x.runId))
    && (x.finishedAt === undefined || (Number.isSafeInteger(x.finishedAt) && (x.finishedAt as number) > 0))
    && typeof x.stage === 'string' && (dispatchStages as readonly string[]).includes(x.stage)
    && (x.prUrl === undefined || (typeof x.prUrl === 'string' && PR_URL_RE.test(x.prUrl)))
}

const noticeKeys = new Set(['type', 'runId', 'taskId', 'project', 'action', 'agent', 'outcome', 'finishedAt', 'prUrl'])

export function isDispatchNotice(x: unknown): x is DispatchNotice {
  return object(x)
    && Object.keys(x).every(key => noticeKeys.has(key))
    && x.type === 'notice'
    && uuid(x.runId)
    && anyUuid(x.taskId)
    && project(x.project)
    && (x.action === 'ai-plan' || x.action === 'ai-fix')
    && agent(x.agent)
    && typeof x.outcome === 'string' && (dispatchNoticeOutcomes as readonly string[]).includes(x.outcome)
    && Number.isSafeInteger(x.finishedAt) && (x.finishedAt as number) > 0
    && (x.prUrl === undefined || (typeof x.prUrl === 'string' && PR_URL_RE.test(x.prUrl)))
}

/** Feed UTF-8 decoded chunks. A malformed or oversized frame terminates the channel. */
export function dispatchDecoder(receive: (frame: unknown) => void, fail: () => void) {
  let pending = ''
  let closed = false
  return (chunk: string) => {
    if (closed)
      return
    try {
      const parts = (pending + chunk).split('\n')
      if (parts.some(part => part.length > 4096))
        throw new Error('Oversized dispatch frame')
      pending = parts.pop()!
      for (const part of parts)
        receive(JSON.parse(part))
    }
    catch {
      closed = true
      fail()
    }
  }
}
