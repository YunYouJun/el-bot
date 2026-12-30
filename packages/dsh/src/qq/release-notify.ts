import type { Server } from 'node:http'
import type { QQCommandReply } from '../qq-commands/registry'
import type { Inbound, Interaction, QQInlineKeyboard } from './contracts'
import { Buffer } from 'node:buffer'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { monthKey } from './dispatch-notify'
import { isQuote } from './group-images'

export const RELEASE_PLATFORMS = [
  'android',
  'ios',
  'macos',
  'windows',
  'web',
  'linux',
  'cli',
  'npm',
  'server',
] as const

export type ReleasePlatform = (typeof RELEASE_PLATFORMS)[number]

export const DEFAULT_RELEASE_PLATFORMS: readonly ReleasePlatform[] = [
  'android',
  'ios',
  'macos',
  'windows',
  'web',
]

export interface ReleaseNotifyEvent {
  version: 1
  eventId: string
  product: string
  productName?: string
  platform: ReleasePlatform
  releaseVersion: string
  tag?: string
  build?: string
  repo?: string
  channel?: string
  prerelease?: boolean
  notes?: string
  downloadUrl?: string
  publishedAt: string
}

export type ReleaseMessageFormat = 'markdown' | 'text'

export interface FormattedReleaseNotification {
  text: string
  markdown: string
  markdownWithoutUrl: string
  hasMarkdownLink: boolean
}

export interface ReleaseProductConfig {
  displayName: string
  groups: string[]
  aliases?: string[]
  downloadHint?: string
  downloadUrl?: string
  messageFormat?: ReleaseMessageFormat
  platforms?: ReleasePlatform[]
  allowPrerelease?: boolean
  batchWindowSec?: number
}

export interface ReleaseNotifyConfig {
  version: 1
  appId: string
  owner: string
  bridgeToken: string
  batchWindowSec?: number
  maxDeferSec?: number
  monthlyLimitPerGroup?: number
  notifyOwnerOnFailure?: boolean
  messageFormat?: ReleaseMessageFormat
  defaultPlatforms?: ReleasePlatform[]
  products: Record<string, ReleaseProductConfig>
}

export interface ReleaseProductMetadata {
  readonly displayName: string
  readonly downloadHint?: string
  readonly downloadUrl?: string
}

export interface ReleaseNotifierBridge {
  readonly online: () => boolean
  readonly isDeploymentPaused: () => boolean
  readonly isGroupTakeoverPaused: (groupOpenid: string) => boolean
  readonly canChatGroup: (groupOpenid: string) => boolean
  readonly reserveGroupQuota: (groupOpenid: string) => Promise<boolean>
  readonly sendGroup: (groupOpenid: string, text: string) => Promise<unknown>
  readonly sendGroupMarkdown?: (groupOpenid: string, markdown: string) => Promise<unknown>
  readonly sendOwner: (text: string) => Promise<unknown>
  readonly resolveGroupName?: (groupOpenid: string) => string | undefined
  readonly lookupGroupName?: (groupOpenid: string) => Promise<string | undefined>
  readonly lookupProductMetadata?: (product: string) => Promise<ReleaseProductMetadata | undefined>
  readonly onWarn?: (message: string) => void
}

export interface ReleaseNotifierOptions {
  readonly file: string
  readonly configFile?: string
  readonly config: ReleaseNotifyConfig
  readonly bridge: ReleaseNotifierBridge
  readonly timezone?: string
  readonly now?: () => number
  readonly deferRetryMs?: number
}

export interface ReleaseBindButton {
  subject: 'release'
  action: 'confirm' | 'cancel'
  code: string
}

export interface ReleaseBindCard {
  markdown: string
  text: string
  keyboard: QQInlineKeyboard
}

export interface ReleaseBindDecision {
  accepted: boolean
  text: string
}

export interface ReleaseGroupIntent {
  action: 'bind' | 'unbind'
  product?: string
  displayName?: string
  missingProduct?: boolean
  invalidProduct?: boolean
}

interface PendingReleaseBind {
  action: 'bind' | 'unbind'
  product: string
  displayName?: string
  resolvedMetadata?: ReleaseProductMetadata
  group: string
  groupName?: string
  code: string
  until: number
}

type GroupDeliveryStatus = 'pending' | 'sent' | 'failed' | 'unknown' | 'suppressed'
type GroupDeliveryFormat = 'markdown' | 'markdown_no_url' | 'text'
type BatchStatus = 'batching' | 'deferred' | 'done'

interface GroupDeliveryRecord {
  status: GroupDeliveryStatus
  format?: GroupDeliveryFormat
  fallbackCode?: string
  code?: string
  messageId?: string
  updatedAt: number
}

interface ReleaseBatchRecord {
  id: string
  product: string
  status: BatchStatus
  events: ReleaseNotifyEvent[]
  createdAt: number
  flushAt: number
  expiresAt: number
  finishedAt?: number
  ownerAlerted?: boolean
  deliveries: Record<string, GroupDeliveryRecord>
}

interface SeenEventRecord {
  product: string
  platform: ReleasePlatform
  releaseVersion: string
  seenAt: number
  outcome: 'queued' | 'done'
}

interface ReleaseNotifyState {
  version: 1
  appId: string
  owner: string
  seenEvents: Record<string, SeenEventRecord>
  monthly: Record<string, { month: string, count: number }>
  batches: ReleaseBatchRecord[]
}

export type ReleaseIngestResult
  = | { ok: true, status: 'queued', batchId: string, flushAt: number }
    | { ok: true, status: 'duplicate' }
    | { ok: true, status: 'ignored', reason: 'unconfigured_product' | 'prerelease_filtered' | 'platform_filtered' | 'no_groups_bound' }
    | { ok: false, status: 'invalid', reason: string }
    | { ok: false, status: 'unavailable', reason: string }

const MAX_CONFIG_BYTES = 256 * 1024
const MAX_STATE_BYTES = 2 * 1024 * 1024
const MAX_BRIDGE_BODY_BYTES = 32 * 1024
const MAX_TEXT = 1200
const MAX_SEEN_EVENTS = 256
const MAX_HISTORY_BATCHES = 64
const DEFAULT_BATCH_WINDOW_SEC = 600
const DEFAULT_MAX_DEFER_SEC = 1800
const DEFAULT_DEFER_RETRY_MS = 60_000
const MAX_TIMER_MS = 2_147_000_000
const BIND_PENDING_MINUTES = 10
const RELEASE_BUTTON_PREFIX = 'el-release:'
const BIND_INTENT_RE = /^(?:请?(?:绑定|开启)发版通知|\/releases?\s+bind)(?:\s+(\S+))?(?:\s+(\S.*))?$/iu
const UNBIND_INTENT_RE = /^(?:请?(?:解绑|取消|关闭)发版通知|\/releases?\s+unbind)(?:\s+(\S+))?$/iu
// Offline fallback names synced with https://api.yunle.fun/v1/apps/public.
const DEFAULT_PRODUCT_NAMES: Record<string, string> = {
  'todo': '云待办',
  'saier': '云绘',
  'cook': '云食册',
  'life': '云生',
  'pad': '云板',
  'yunjian': '云栈',
  'wenta': '问 TA',
  'home': '云之彼端',
  'play': '云乐坊间',
  'yunmerch': '云造',
  'smap': 'SMAP 星际导航',
  'dayun-kicker': '暴力电驴',
  'ai-sfc': 'AI 春联',
  'everything-generator': 'Everything Generator',
  'http': '小云状态码',
  'paper-star': '星纸',
  'pachinko': '云乐弹珠',
  'advjs-studio': 'ADV.JS Studio',
  'bot': '小云 Bot',
  'el-bot': '小云 Bot',
}

const PRODUCT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/u
const EVENT_ID_RE = /^[\w.:+/-]{1,128}$/u
const GROUP_ID_RE = /^[\w-]{1,128}$/u
const MONTH_RE = /^\d{4}-\d{2}$/u
const CONTROL_CHAR_RE = /\p{C}/u
const PLATFORM_SET = new Set<string>(RELEASE_PLATFORMS)
const DELIVERY_STATUS_SET = new Set<string>(['pending', 'sent', 'failed', 'unknown', 'suppressed'])
const DELIVERY_FORMAT_SET = new Set<string>(['markdown', 'markdown_no_url', 'text'])
const BATCH_STATUS_SET = new Set<string>(['batching', 'deferred', 'done'])
const MARKDOWN_REJECTIONS = new Set([
  22006,
  50056,
  50059,
  304061,
  40034008,
  40034009,
  40034011,
  40034012,
  40034029,
  40034090,
  40034106,
  40034108,
  40034109,
  40034124,
  40034127,
  40054007,
  40054018,
])
const URL_REJECTIONS = new Set([40054010])
const NON_RETRYABLE_CODES = new Set([40034105, 40054005])
const ALLOWED_EVENT_KEYS = new Set([
  'version',
  'eventId',
  'product',
  'productName',
  'platform',
  'releaseVersion',
  'tag',
  'build',
  'repo',
  'channel',
  'prerelease',
  'notes',
  'downloadUrl',
  'publishedAt',
])
const ALLOWED_CONFIG_KEYS = new Set([
  'version',
  'appId',
  'owner',
  'bridgeToken',
  'batchWindowSec',
  'maxDeferSec',
  'monthlyLimitPerGroup',
  'notifyOwnerOnFailure',
  'messageFormat',
  'defaultPlatforms',
  'products',
])
const ALLOWED_PRODUCT_KEYS = new Set([
  'displayName',
  'groups',
  'aliases',
  'downloadHint',
  'downloadUrl',
  'messageFormat',
  'platforms',
  'allowPrerelease',
  'batchWindowSec',
])

const ERROR_HINTS: Record<string, string> = {
  40034012: '不允许发送原生 Markdown',
  40034090: '当前场景不支持原生 Markdown',
  40034105: '群未开启允许主动发送',
  40034124: 'Markdown 参数错误',
  40034127: '无 Markdown 模板权限',
  40054005: '消息被平台去重',
  40054010: '不允许发送 URL',
  50056: '当前机器人无 Markdown 权限',
  group_unavailable: '机器人不在群内或群不可用',
  monthly_budget: '已达本月发版通知上限',
  rate_limited: '触发群发送限流',
  offline_expired: '机器人离线超过延迟窗口',
  takeover_expired: '手动接管超过延迟窗口',
  deployment_expired: '部署暂停超过延迟窗口',
  delivery_unknown: '投递结果未知，未自动重发',
  platform_rejected: 'QQ 平台拒绝发送',
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(record).every(key => allowed.has(key))
}

function isCleanString(value: unknown, min: number, max: number): value is string {
  return typeof value === 'string' && value.length >= min && value.length <= max && !CONTROL_CHAR_RE.test(value)
}

function isSafeHttpsUrl(value: string): boolean {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password
  }
  catch {
    return false
  }
}

function isPlatformList(value: unknown): value is ReleasePlatform[] {
  return Array.isArray(value)
    && value.length > 0
    && value.every(item => typeof item === 'string' && PLATFORM_SET.has(item))
}

function classifyTransportError(error: unknown): { definitive: boolean, code: string } {
  const failure = error && typeof error === 'object' ? error as { bizCode?: unknown, httpStatus?: unknown } : undefined
  const code = typeof failure?.bizCode === 'number' || (typeof failure?.bizCode === 'string' && /^\d+$/u.test(failure.bizCode))
    ? String(failure.bizCode)
    : undefined
  const definitive = code !== undefined
    || (typeof failure?.httpStatus === 'number' && failure.httpStatus >= 400 && failure.httpStatus < 500)
  return {
    definitive,
    code: code ?? (definitive ? 'platform_rejected' : 'delivery_unknown'),
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : ''
}

function isUrlRejection(error: unknown, classified: { definitive: boolean, code: string }): boolean {
  if (!classified.definitive)
    return false
  const numeric = Number(classified.code)
  if (NON_RETRYABLE_CODES.has(numeric))
    return false
  return URL_REJECTIONS.has(numeric)
    || /不允许.*url|url.*不允许|不支持.*链接|非法.*链接/iu.test(errorMessage(error))
}

function isMarkdownRejection(error: unknown, classified: { definitive: boolean, code: string }): boolean {
  if (!classified.definitive)
    return false
  const numeric = Number(classified.code)
  if (NON_RETRYABLE_CODES.has(numeric))
    return false
  return MARKDOWN_REJECTIONS.has(numeric)
    || /不允许发送原生\s*markdown|\bmarkdown\b/iu.test(errorMessage(error))
}

function truncateChars(text: string, maxChars: number): string {
  const chars = Array.from(text)
  if (chars.length <= maxChars)
    return text
  if (maxChars <= 1)
    return '…'.slice(0, maxChars)
  return `${chars.slice(0, maxChars - 1).join('').trimEnd()}…`
}

/** Validate an incoming product release notification event payload. */
export function validateReleaseEvent(
  raw: unknown,
): { ok: true, event: ReleaseNotifyEvent } | { ok: false, reason: string } {
  if (!isObject(raw))
    return { ok: false, reason: 'Expected JSON object' }
  if (!hasOnlyKeys(raw, ALLOWED_EVENT_KEYS))
    return { ok: false, reason: 'Unexpected event field' }
  if (raw.version !== 1)
    return { ok: false, reason: 'Unsupported event version' }
  if (typeof raw.eventId !== 'string' || !EVENT_ID_RE.test(raw.eventId))
    return { ok: false, reason: 'Invalid eventId' }
  if (typeof raw.product !== 'string' || !PRODUCT_RE.test(raw.product))
    return { ok: false, reason: 'Invalid product' }
  if (raw.productName !== undefined && !isCleanString(raw.productName, 1, 64))
    return { ok: false, reason: 'Invalid productName' }
  if (typeof raw.platform !== 'string' || !PLATFORM_SET.has(raw.platform))
    return { ok: false, reason: 'Invalid platform' }
  if (!isCleanString(raw.releaseVersion, 1, 64))
    return { ok: false, reason: 'Invalid releaseVersion' }
  if (raw.tag !== undefined && !isCleanString(raw.tag, 1, 96))
    return { ok: false, reason: 'Invalid tag' }
  if (raw.build !== undefined && !isCleanString(raw.build, 1, 32))
    return { ok: false, reason: 'Invalid build' }
  if (raw.repo !== undefined && !isCleanString(raw.repo, 1, 128))
    return { ok: false, reason: 'Invalid repo' }
  if (raw.channel !== undefined && !isCleanString(raw.channel, 1, 32))
    return { ok: false, reason: 'Invalid channel' }
  if (raw.prerelease !== undefined && typeof raw.prerelease !== 'boolean')
    return { ok: false, reason: 'Invalid prerelease flag' }
  if (raw.notes !== undefined && (typeof raw.notes !== 'string' || raw.notes.length > 4000))
    return { ok: false, reason: 'Invalid notes' }
  if (raw.downloadUrl !== undefined && (typeof raw.downloadUrl !== 'string' || raw.downloadUrl.length > 256 || !isSafeHttpsUrl(raw.downloadUrl)))
    return { ok: false, reason: 'Invalid downloadUrl' }
  if (typeof raw.publishedAt !== 'string' || !Number.isFinite(Date.parse(raw.publishedAt)))
    return { ok: false, reason: 'Invalid publishedAt' }

  const event: ReleaseNotifyEvent = {
    version: 1,
    eventId: raw.eventId,
    product: raw.product,
    platform: raw.platform as ReleasePlatform,
    releaseVersion: raw.releaseVersion,
    publishedAt: raw.publishedAt,
  }
  if (raw.productName !== undefined)
    event.productName = raw.productName
  if (raw.tag !== undefined)
    event.tag = raw.tag
  if (raw.build !== undefined)
    event.build = raw.build
  if (raw.repo !== undefined)
    event.repo = raw.repo
  if (raw.channel !== undefined)
    event.channel = raw.channel
  if (raw.prerelease !== undefined)
    event.prerelease = raw.prerelease
  if (raw.notes !== undefined)
    event.notes = raw.notes
  if (raw.downloadUrl !== undefined)
    event.downloadUrl = raw.downloadUrl
  return { ok: true, event }
}

/** Load and strictly validate the private release notification configuration file. */
export async function loadReleaseNotifyConfig(
  file: string,
  appId: string,
  owner: string,
): Promise<ReleaseNotifyConfig | undefined> {
  let info: Awaited<ReturnType<typeof lstat>>
  try {
    info = await lstat(file)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return undefined
    throw error
  }
  if (!info.isFile() || info.size > MAX_CONFIG_BYTES || (info.mode & 0o077) !== 0)
    throw new Error('Unsafe QQ release notification config file')

  const raw: unknown = JSON.parse(await readFile(file, 'utf8'))
  if (!isObject(raw) || !hasOnlyKeys(raw, ALLOWED_CONFIG_KEYS))
    throw new Error('Invalid QQ release notification config')
  if (raw.version !== 1 || raw.appId !== appId || raw.owner !== owner)
    throw new Error('QQ release notification config identity mismatch')
  if (typeof raw.bridgeToken !== 'string' || raw.bridgeToken.length < 32 || raw.bridgeToken.length > 256 || CONTROL_CHAR_RE.test(raw.bridgeToken))
    throw new Error('Invalid QQ release notification bridgeToken')
  if (raw.batchWindowSec !== undefined && (typeof raw.batchWindowSec !== 'number' || !Number.isInteger(raw.batchWindowSec) || raw.batchWindowSec < 0 || raw.batchWindowSec > 3600))
    throw new Error('Invalid QQ release notification batchWindowSec')
  if (raw.maxDeferSec !== undefined && (typeof raw.maxDeferSec !== 'number' || !Number.isInteger(raw.maxDeferSec) || raw.maxDeferSec < 60 || raw.maxDeferSec > 7200))
    throw new Error('Invalid QQ release notification maxDeferSec')
  if (raw.monthlyLimitPerGroup !== undefined && (typeof raw.monthlyLimitPerGroup !== 'number' || !Number.isInteger(raw.monthlyLimitPerGroup) || raw.monthlyLimitPerGroup < 1 || raw.monthlyLimitPerGroup > 10_000))
    throw new Error('Invalid QQ release notification monthlyLimitPerGroup')
  if (raw.notifyOwnerOnFailure !== undefined && typeof raw.notifyOwnerOnFailure !== 'boolean')
    throw new Error('Invalid QQ release notification notifyOwnerOnFailure')
  if (raw.messageFormat !== undefined && raw.messageFormat !== 'markdown' && raw.messageFormat !== 'text')
    throw new Error('Invalid QQ release notification messageFormat')
  if (raw.defaultPlatforms !== undefined && !isPlatformList(raw.defaultPlatforms))
    throw new Error('Invalid QQ release notification defaultPlatforms')
  if (!isObject(raw.products))
    throw new Error('Invalid QQ release notification products')

  const products: Record<string, ReleaseProductConfig> = {}
  for (const [productKey, value] of Object.entries(raw.products)) {
    if (!PRODUCT_RE.test(productKey) || !isObject(value) || !hasOnlyKeys(value, ALLOWED_PRODUCT_KEYS))
      throw new Error(`Invalid QQ release notification product: ${productKey}`)
    if (!isCleanString(value.displayName, 1, 64))
      throw new Error(`Invalid displayName for product: ${productKey}`)
    if (!Array.isArray(value.groups) || !value.groups.every(group => typeof group === 'string' && GROUP_ID_RE.test(group)))
      throw new Error(`Invalid groups for product: ${productKey}`)
    if (value.aliases !== undefined && (!Array.isArray(value.aliases) || !value.aliases.every(alias => typeof alias === 'string' && PRODUCT_RE.test(alias))))
      throw new Error(`Invalid aliases for product: ${productKey}`)
    if (value.downloadHint !== undefined && !isCleanString(value.downloadHint, 1, 200))
      throw new Error(`Invalid downloadHint for product: ${productKey}`)
    if (value.downloadUrl !== undefined && (typeof value.downloadUrl !== 'string' || value.downloadUrl.length > 256 || !isSafeHttpsUrl(value.downloadUrl)))
      throw new Error(`Invalid downloadUrl for product: ${productKey}`)
    if (value.messageFormat !== undefined && value.messageFormat !== 'markdown' && value.messageFormat !== 'text')
      throw new Error(`Invalid messageFormat for product: ${productKey}`)
    if (value.platforms !== undefined && !isPlatformList(value.platforms))
      throw new Error(`Invalid platforms for product: ${productKey}`)
    if (value.allowPrerelease !== undefined && typeof value.allowPrerelease !== 'boolean')
      throw new Error(`Invalid allowPrerelease for product: ${productKey}`)
    if (value.batchWindowSec !== undefined && (typeof value.batchWindowSec !== 'number' || !Number.isInteger(value.batchWindowSec) || value.batchWindowSec < 0 || value.batchWindowSec > 3600))
      throw new Error(`Invalid batchWindowSec for product: ${productKey}`)

    const aliases = value.aliases
      ? [...new Set((value.aliases as string[]).filter(alias => alias !== productKey))]
      : undefined
    products[productKey] = {
      displayName: value.displayName,
      groups: [...new Set(value.groups)],
      ...(aliases && aliases.length > 0 ? { aliases } : {}),
      ...(value.downloadHint !== undefined ? { downloadHint: value.downloadHint } : {}),
      ...(value.downloadUrl !== undefined ? { downloadUrl: value.downloadUrl } : {}),
      ...(value.messageFormat !== undefined ? { messageFormat: value.messageFormat } : {}),
      ...(value.platforms !== undefined ? { platforms: [...new Set(value.platforms)] } : {}),
      ...(value.allowPrerelease !== undefined ? { allowPrerelease: value.allowPrerelease } : {}),
      ...(value.batchWindowSec !== undefined ? { batchWindowSec: value.batchWindowSec } : {}),
    }
  }

  const productKeys = new Set(Object.keys(products))
  const claimedAliases = new Map<string, string>()
  for (const [productKey, productConfig] of Object.entries(products)) {
    for (const alias of productConfig.aliases ?? []) {
      if (productKeys.has(alias) || claimedAliases.has(alias))
        throw new Error(`Conflicting alias for product: ${productKey}`)
      claimedAliases.set(alias, productKey)
    }
  }

  return {
    version: 1,
    appId,
    owner,
    bridgeToken: raw.bridgeToken,
    ...(raw.batchWindowSec !== undefined ? { batchWindowSec: raw.batchWindowSec } : {}),
    ...(raw.maxDeferSec !== undefined ? { maxDeferSec: raw.maxDeferSec } : {}),
    ...(raw.monthlyLimitPerGroup !== undefined ? { monthlyLimitPerGroup: raw.monthlyLimitPerGroup } : {}),
    ...(raw.notifyOwnerOnFailure !== undefined ? { notifyOwnerOnFailure: raw.notifyOwnerOnFailure } : {}),
    ...(raw.messageFormat !== undefined ? { messageFormat: raw.messageFormat } : {}),
    ...(raw.defaultPlatforms !== undefined ? { defaultPlatforms: [...new Set(raw.defaultPlatforms)] } : {}),
    products,
  }
}

function platformLabel(platform: ReleasePlatform, channel?: string): string {
  switch (platform) {
    case 'android': return 'Android'
    case 'ios': return channel === 'testflight' ? 'iOS TestFlight' : 'iOS'
    case 'macos': return 'macOS'
    case 'windows': return 'Windows'
    case 'web': return 'Web'
    case 'linux': return 'Linux'
    case 'cli': return 'CLI'
    case 'npm': return 'npm'
    case 'server': return '服务端'
  }
}

function stripPlatformPrefix(value: string, platform: ReleasePlatform): string {
  const prefix = `${platform}-`
  return value.toLowerCase().startsWith(prefix) ? value.slice(prefix.length) : value
}

function formatEventLabel(event: ReleaseNotifyEvent): string {
  const label = platformLabel(event.platform, event.channel)
  if (event.platform === 'ios' && event.build) {
    const versionText = stripPlatformPrefix(event.releaseVersion.trim(), event.platform)
    return versionText.includes(`(${event.build})`)
      ? `${label} ${versionText}`
      : `${label} ${versionText} (${event.build})`
  }
  const tagText = event.tag ? stripPlatformPrefix(event.tag.trim(), event.platform) : ''
  const rawVersion = tagText && /^v\d/iu.test(tagText)
    ? tagText
    : stripPlatformPrefix(event.releaseVersion.trim(), event.platform)
  return `${label} ${rawVersion}`
}

function stripMultilineControls(text: string): string {
  let out = ''
  for (const ch of text) {
    const code = ch.charCodeAt(0)
    if (code === 0x0A || code === 0x09 || (code >= 0x20 && code !== 0x7F))
      out += ch
  }
  return out
}

function sanitizeNotesLines(notes: string): string[] {
  const cleaned = stripMultilineControls(
    notes
      .replace(/\r\n?/gu, '\n')
      .replace(/<!--[\s\S]*?-->/gu, '')
      .replace(/<\/?qqbot-[^>]*>/giu, ''),
  )

  const lines: string[] = []
  for (const rawLine of cleaned.split('\n')) {
    let line = rawLine.trim()
    if (!line)
      continue
    const isBullet = /^(?:[-*•]|\d+\.)\s+/u.test(line)
    line = line
      .replace(/^#{1,6}\s+/u, '')
      .replace(/^>\s*/u, '')
      .replace(/\[([^\]]+)\]\(https?:\/\/[^)\s]+\)/giu, '$1')
      .replace(/https?:\/\/\S+/giu, '')
      .replace(/\*\*|__/gu, '')
      .replace(/`+/gu, '')
      .replace(/@/gu, '＠')
      .replace(/^(?:[-*•]|\d+\.)\s+/u, '')
      .replace(/\s+/gu, ' ')
      .trim()
    if (!line)
      continue
    lines.push(isBullet ? `• ${line}` : line)
  }
  return lines
}

function extractHostPath(downloadUrl?: string): string | undefined {
  if (!downloadUrl)
    return undefined
  try {
    const parsed = new URL(downloadUrl)
    if (parsed.protocol !== 'https:')
      return undefined
    const pathname = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/u, '')
    return `${parsed.host}${pathname}`
  }
  catch {
    return undefined
  }
}

function escapeReleaseMarkdown(value: string): string {
  // Keep parentheses unescaped: QQ interprets `\(` and `\)` as math delimiters.
  return value
    .replace(/@/gu, '＠')
    .replace(/</gu, '＜')
    .replace(/>/gu, '＞')
    .replace(/[\x5C`*_{}[\]~|!#]/gu, '\\$&')
}

function collectReleaseLabels(events: readonly ReleaseNotifyEvent[]): string[] {
  const labels: string[] = []
  const seenLabels = new Set<string>()
  for (const event of events) {
    const label = formatEventLabel(event)
    if (!seenLabels.has(label)) {
      seenLabels.add(label)
      labels.push(label)
    }
  }
  return labels
}

function collectReleaseNoteLines(events: readonly ReleaseNotifyEvent[]): string[] {
  const noteLines: string[] = []
  const seenNotes = new Set<string>()
  for (const event of events) {
    if (!event.notes)
      continue
    for (const line of sanitizeNotesLines(event.notes)) {
      const normalized = line.replace(/^•\s+/u, '').replace(/\s+/gu, ' ').trim().toLowerCase()
      if (!normalized || seenNotes.has(normalized))
        continue
      seenNotes.add(normalized)
      noteLines.push(line)
    }
  }
  return noteLines
}

function resolveReleaseDownloadUrl(
  productConfig: Pick<ReleaseProductConfig, 'downloadHint' | 'downloadUrl'>,
  events: readonly ReleaseNotifyEvent[],
): string | undefined {
  const fromEvent = events.find(event => event.downloadUrl && isSafeHttpsUrl(event.downloadUrl))?.downloadUrl
  if (fromEvent)
    return fromEvent
  if (productConfig.downloadUrl && isSafeHttpsUrl(productConfig.downloadUrl))
    return productConfig.downloadUrl
  if (productConfig.downloadHint) {
    const bareMatch = /\b((?:www\.)?yunle\.fun(?:\/[^\s<>"'`，。；、）】]*)?)/iu.exec(productConfig.downloadHint)
    if (bareMatch) {
      const candidate = `https://${bareMatch[1]!.replace(/[.,;!?]+$/u, '')}`
      if (isSafeHttpsUrl(candidate))
        return candidate
    }
  }
  return undefined
}

function markdownHref(url: string): string {
  return new URL(url).href.replace(/\(/gu, '%28').replace(/\)/gu, '%29')
}

/**
 * Format one or more release events of the same product into a QQ-safe plain-text group announcement.
 * Strips raw URLs, HTML comments, QQ control tags, and `@` mentions, and caps length at 1200 chars.
 */
export function formatReleaseNotification(
  productConfig: Pick<ReleaseProductConfig, 'displayName' | 'downloadHint'>,
  events: readonly ReleaseNotifyEvent[],
): string {
  const displayName = productConfig.displayName
  const labels = collectReleaseLabels(events)
  const headerLines = labels.length <= 1
    ? [`【${displayName}】${labels[0] ?? '新版本'} 已发布`]
    : [`【${displayName}】新版本已发布`, `本次更新：${labels.join(' · ')}`]
  const noteLines = collectReleaseNoteLines(events)

  const hint = productConfig.downloadHint?.replace(/@/gu, '＠').trim()
    || extractHostPath(events.find(event => event.downloadUrl)?.downloadUrl)
  const footer = hint ? `获取更新：${hint}` : undefined

  const assemble = (bodyLines: readonly string[]): string => {
    const sections = [headerLines.join('\n')]
    if (bodyLines.length > 0)
      sections.push(bodyLines.join('\n'))
    if (footer)
      sections.push(footer)
    return sections.join('\n\n')
  }

  const full = assemble(noteLines)
  if (Array.from(full).length <= MAX_TEXT)
    return full

  const overhead = Array.from(assemble([])).length + 2
  const budget = MAX_TEXT - overhead
  if (budget <= 1)
    return truncateChars(full, MAX_TEXT)

  const fitted: string[] = []
  let used = 0
  for (const line of noteLines) {
    const lineLen = Array.from(line).length
    const sep = fitted.length > 0 ? 1 : 0
    if (used + sep + lineLen + 1 <= budget) {
      fitted.push(line)
      used += sep + lineLen
      continue
    }
    const remaining = budget - used - sep
    if (fitted.length === 0 && remaining >= 2)
      fitted.push(truncateChars(line, remaining))
    else
      fitted.push('…')
    break
  }
  if (fitted.length > 0 && fitted.at(-1) !== '…' && fitted.length < noteLines.length)
    fitted[fitted.length - 1] = truncateChars(fitted.at(-1)!, Math.max(2, Array.from(fitted.at(-1)!).length - 1))

  const result = assemble(fitted)
  return Array.from(result).length <= MAX_TEXT ? result : truncateChars(result, MAX_TEXT)
}

function markdownLinkLabel(hint: string | undefined, downloadUrl: string): string {
  if (!hint)
    return '前往官网'
  const hostPath = extractHostPath(downloadUrl)
  if (!hostPath)
    return hint
  const escaped = hostPath.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const stripped = hint
    .replace(new RegExp(`(?:https?:\\/\\/)?${escaped}\\/?`, 'giu'), '')
    .replace(/[\s·|：:，,]+$/u, '')
    .replace(/^[\s·|：:，,]+/u, '')
    .trim()
  if (stripped !== hint)
    return stripped === '官网' || !stripped ? '前往官网' : stripped
  return hint
}

/**
 * Format one or more release events into QQ-safe custom Markdown (`msg_type: 2`).
 * Includes an explicit `https://` download link by default and omits URLs when `includeLink` is false.
 */
export function formatReleaseNotificationMarkdown(
  productConfig: Pick<ReleaseProductConfig, 'displayName' | 'downloadHint' | 'downloadUrl'>,
  events: readonly ReleaseNotifyEvent[],
  options: { includeLink?: boolean } = {},
): string {
  const displayName = productConfig.displayName
  const labels = collectReleaseLabels(events)
  const header = labels.length <= 1
    ? `### 🚀 ${escapeReleaseMarkdown(displayName)} · ${escapeReleaseMarkdown(labels[0] ?? '新版本')} 已发布`
    : [
        `### 🚀 ${escapeReleaseMarkdown(displayName)} · 新版本已发布`,
        '',
        `> **本次更新**：${labels.map(escapeReleaseMarkdown).join(' · ')}`,
      ].join('\n')

  const noteLines = collectReleaseNoteLines(events)
  const mdNoteLines: string[] = []
  for (let index = 0; index < noteLines.length; index++) {
    const line = noteLines[index]!
    if (line.startsWith('• ')) {
      if (index === 0)
        mdNoteLines.push('**更新内容**')
      mdNoteLines.push(`- ${escapeReleaseMarkdown(line.slice(2))}`)
    }
    else if (index === 0 && Array.from(line).length <= 20) {
      mdNoteLines.push(`**${escapeReleaseMarkdown(line)}**`)
    }
    else {
      mdNoteLines.push(escapeReleaseMarkdown(line))
    }
  }

  const downloadUrl = resolveReleaseDownloadUrl(productConfig, events)
  const hint = productConfig.downloadHint?.replace(/@/gu, '＠').trim()
    || extractHostPath(downloadUrl)
  const footer = options.includeLink !== false && downloadUrl
    ? `> 获取更新：[${escapeReleaseMarkdown(markdownLinkLabel(hint, downloadUrl))}](${markdownHref(downloadUrl)})`
    : hint
      ? `> 获取更新：${escapeReleaseMarkdown(hint)}`
      : undefined

  const renderBody = (lines: readonly string[]): string => {
    const parts: string[] = []
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!
      if (index > 0) {
        const prev = lines[index - 1]!
        parts.push(prev.startsWith('- ') && line.startsWith('- ') ? '\n' : '\n\n')
      }
      parts.push(line)
    }
    return parts.join('')
  }

  const assemble = (bodyLines: readonly string[]): string => {
    const sections = [header]
    const body = renderBody(bodyLines)
    if (body)
      sections.push(body)
    if (footer)
      sections.push(footer)
    return sections.join('\n\n')
  }

  const full = assemble(mdNoteLines)
  if (Array.from(full).length <= MAX_TEXT)
    return full

  const overhead = Array.from(assemble([])).length + 2
  const budget = MAX_TEXT - overhead
  if (budget <= 1)
    return truncateChars(full, MAX_TEXT)

  const fitted: string[] = []
  let used = 0
  for (const line of mdNoteLines) {
    const lineLen = Array.from(line).length
    const prev = fitted.at(-1)
    const sep = prev === undefined ? 0 : (prev.startsWith('- ') && line.startsWith('- ') ? 1 : 2)
    if (used + sep + lineLen + 3 <= budget) {
      fitted.push(line)
      used += sep + lineLen
      continue
    }
    const remaining = budget - used - sep
    if (fitted.length === 0 && remaining >= 2) {
      fitted.push(truncateChars(line, remaining))
    }
    else {
      while (fitted.length > 0 && Array.from(assemble([...fitted, '…'])).length > MAX_TEXT)
        fitted.pop()
      fitted.push('…')
    }
    break
  }
  if (fitted.length > 0 && fitted.at(-1) !== '…' && fitted.length < mdNoteLines.length)
    fitted[fitted.length - 1] = truncateChars(fitted.at(-1)!, Math.max(2, Array.from(fitted.at(-1)!).length - 1))

  const result = assemble(fitted)
  return Array.from(result).length <= MAX_TEXT ? result : truncateChars(result, MAX_TEXT)
}

/** Build the plain-text, Markdown-with-link, and no-URL Markdown variants for safe fallback delivery. */
export function formatReleasePayload(
  productConfig: Pick<ReleaseProductConfig, 'displayName' | 'downloadHint' | 'downloadUrl'>,
  events: readonly ReleaseNotifyEvent[],
): FormattedReleaseNotification {
  const text = formatReleaseNotification(productConfig, events)
  const markdown = formatReleaseNotificationMarkdown(productConfig, events, { includeLink: true })
  const markdownWithoutUrl = formatReleaseNotificationMarkdown(productConfig, events, { includeLink: false })
  return {
    text,
    markdown,
    markdownWithoutUrl,
    hasMarkdownLink: markdown !== markdownWithoutUrl,
  }
}

function validDeliveryRecord(value: unknown): value is GroupDeliveryRecord {
  return isObject(value)
    && typeof value.status === 'string' && DELIVERY_STATUS_SET.has(value.status)
    && (value.format === undefined || (typeof value.format === 'string' && DELIVERY_FORMAT_SET.has(value.format)))
    && (value.fallbackCode === undefined || (typeof value.fallbackCode === 'string' && value.fallbackCode.length <= 64))
    && (value.code === undefined || (typeof value.code === 'string' && value.code.length <= 64))
    && (value.messageId === undefined || (typeof value.messageId === 'string' && value.messageId.length <= 512))
    && Number.isSafeInteger(value.updatedAt) && (value.updatedAt as number) >= 0
}

function validBatchRecord(value: unknown): value is ReleaseBatchRecord {
  if (!isObject(value))
    return false
  if (typeof value.id !== 'string' || !value.id || value.id.length > 64)
    return false
  if (typeof value.product !== 'string' || !PRODUCT_RE.test(value.product))
    return false
  if (typeof value.status !== 'string' || !BATCH_STATUS_SET.has(value.status))
    return false
  if (!Array.isArray(value.events) || value.events.length === 0)
    return false
  if (!value.events.every(event => validateReleaseEvent(event).ok))
    return false
  if (!Number.isSafeInteger(value.createdAt) || (value.createdAt as number) < 0)
    return false
  if (!Number.isSafeInteger(value.flushAt) || (value.flushAt as number) < 0)
    return false
  if (!Number.isSafeInteger(value.expiresAt) || (value.expiresAt as number) < 0)
    return false
  if (value.finishedAt !== undefined && (!Number.isSafeInteger(value.finishedAt) || (value.finishedAt as number) < 0))
    return false
  if (value.ownerAlerted !== undefined && typeof value.ownerAlerted !== 'boolean')
    return false
  if (!isObject(value.deliveries))
    return false
  return Object.entries(value.deliveries).every(([groupId, entry]) => GROUP_ID_RE.test(groupId) && validDeliveryRecord(entry))
}

function validSeenEvent(value: unknown): value is SeenEventRecord {
  return isObject(value)
    && typeof value.product === 'string' && PRODUCT_RE.test(value.product)
    && typeof value.platform === 'string' && PLATFORM_SET.has(value.platform)
    && isCleanString(value.releaseVersion, 1, 64)
    && Number.isSafeInteger(value.seenAt) && (value.seenAt as number) >= 0
    && (value.outcome === 'queued' || value.outcome === 'done')
}

function pruneState(state: ReleaseNotifyState) {
  const seenEntries = Object.entries(state.seenEvents)
  if (seenEntries.length > MAX_SEEN_EVENTS) {
    seenEntries.sort((a, b) => a[1].seenAt - b[1].seenAt)
    state.seenEvents = Object.fromEntries(seenEntries.slice(seenEntries.length - MAX_SEEN_EVENTS))
  }
  const active = state.batches.filter(batch => batch.status !== 'done')
  const history = state.batches.filter(batch => batch.status === 'done')
  if (history.length > MAX_HISTORY_BATCHES) {
    history.sort((a, b) => (a.finishedAt ?? a.createdAt) - (b.finishedAt ?? b.createdAt))
    state.batches = [...active, ...history.slice(history.length - MAX_HISTORY_BATCHES)]
  }
}

function formatErrorReason(code?: string): string {
  if (!code)
    return '未知原因'
  return ERROR_HINTS[code] ? `${ERROR_HINTS[code]} (${code})` : code
}

function safeTokenEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

function escapeMarkdown(value: string): string {
  return value.replace(/[\x5C`*_{}[\]()~|]/gu, '\\$&')
}

function safeDisplayName(value?: string): string | undefined {
  return value?.replace(/[\p{Cc}\p{Cf}<>]/gu, ' ').trim().slice(0, 64) || undefined
}

function normalizeAppSlug(product: string): string {
  return product.startsWith('ylf-') && product.length > 4 ? product.slice(4) : product
}

function defaultProductName(product: string, override?: string): string {
  return override?.trim() || DEFAULT_PRODUCT_NAMES[product] || DEFAULT_PRODUCT_NAMES[normalizeAppSlug(product)] || product
}

function defaultProductDownloadHint(product: string): string {
  return `官网 www.yunle.fun/apps/${normalizeAppSlug(product)}`
}

/** Fetch public app display metadata from YunLeFun's catalog API, returning undefined on any miss or failure. */
export async function fetchYunLeFunAppMetadata(
  slug: string,
  options: { apiBaseUrl?: string, fetchImpl?: typeof fetch, timeoutMs?: number } = {},
): Promise<ReleaseProductMetadata | undefined> {
  const normalized = slug.trim().toLowerCase()
  if (!PRODUCT_RE.test(normalized))
    return undefined
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function')
    return undefined
  const baseUrl = (options.apiBaseUrl ?? 'https://api.yunle.fun').replace(/\/+$/u, '')
  const timeoutMs = options.timeoutMs ?? 3000
  try {
    const response = await fetchImpl(`${baseUrl}/v1/apps/public/${encodeURIComponent(normalized)}`, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok)
      return undefined
    const body: unknown = await response.json()
    if (!isObject(body) || !isObject(body.app))
      return undefined
    const app = body.app
    if (app.isPublic !== true)
      return undefined
    const appSlug = typeof app.slug === 'string' ? app.slug.trim().toLowerCase() : ''
    const shortName = typeof app.marketShortName === 'string' ? app.marketShortName.trim().toLowerCase() : ''
    if (appSlug !== normalized && shortName !== normalized)
      return undefined
    const displayName = safeDisplayName(typeof app.name === 'string' ? app.name : undefined)
    if (!displayName)
      return undefined
    return {
      displayName,
      downloadHint: `官网 www.yunle.fun/apps/${normalized}`,
      downloadUrl: `https://www.yunle.fun/apps/${normalized}`,
    }
  }
  catch {
    return undefined
  }
}

/** Parse owner inline button clicks for release notification binding confirmations. */
export function releaseNotifyButton(event: Interaction): ReleaseBindButton | 'invalid' | undefined {
  const { button_id: id, button_data: data } = event.data?.resolved ?? {}
  const ours = typeof data === 'string' && data.startsWith(RELEASE_BUTTON_PREFIX)
  if (!ours && (typeof id !== 'string' || !id.startsWith(RELEASE_BUTTON_PREFIX)))
    return
  const parsed = typeof data === 'string' && /^el-release:(confirm|cancel):([a-f0-9]{16})$/u.exec(data)
  if (!parsed || id !== RELEASE_BUTTON_PREFIX + parsed[1])
    return 'invalid'
  return {
    subject: 'release',
    action: parsed[1] === 'confirm' ? 'confirm' : 'cancel',
    code: parsed[2],
  }
}

/**
 * Durable batching and delivery coordinator for product release announcements to QQ groups.
 * Enforces idempotency, platform/prerelease filtering, per-group monthly limits, reserve-before-send,
 * deferred retries during offline/takeover/deployment pauses, and owner DM alerts on failures.
 */
export class QQReleaseNotifier {
  private readonly now: () => number
  private readonly timezone: string
  private readonly deferRetryMs: number
  private readonly batchWindowSec: number
  private readonly maxDeferSec: number
  private readonly monthlyLimitPerGroup?: number
  private readonly notifyOwnerOnFailure: boolean
  private readonly defaultPlatforms: readonly ReleasePlatform[]
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly flushingBatches = new Set<string>()
  private pendingBind?: PendingReleaseBind
  private state: ReleaseNotifyState
  private queue: Promise<unknown> = Promise.resolve()
  private unreadable = false
  private closed = false
  private inFlight = 0

  constructor(private readonly options: ReleaseNotifierOptions) {
    this.now = options.now ?? Date.now
    this.timezone = options.timezone ?? 'Asia/Shanghai'
    this.deferRetryMs = options.deferRetryMs ?? DEFAULT_DEFER_RETRY_MS
    this.batchWindowSec = options.config.batchWindowSec ?? DEFAULT_BATCH_WINDOW_SEC
    this.maxDeferSec = options.config.maxDeferSec ?? DEFAULT_MAX_DEFER_SEC
    this.monthlyLimitPerGroup = options.config.monthlyLimitPerGroup
    this.notifyOwnerOnFailure = options.config.notifyOwnerOnFailure ?? true
    this.defaultPlatforms = options.config.defaultPlatforms ?? DEFAULT_RELEASE_PLATFORMS
    this.state = {
      version: 1,
      appId: options.config.appId,
      owner: options.config.owner,
      seenEvents: {},
      monthly: {},
      batches: [],
    }
  }

  get active(): boolean {
    return this.inFlight > 0
  }

  get config(): ReleaseNotifyConfig {
    return this.options.config
  }

  private resolveProduct(rawProduct: string): { product: string, config: ReleaseProductConfig } | undefined {
    const normalized = rawProduct.trim().toLowerCase()
    const direct = this.options.config.products[normalized]
    if (direct)
      return { product: normalized, config: direct }
    for (const [product, config] of Object.entries(this.options.config.products)) {
      if (config.aliases?.includes(normalized))
        return { product, config }
    }
    return undefined
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation)
    this.queue = result.catch(() => {})
    return result
  }

  private async save(): Promise<void> {
    if (this.unreadable)
      return
    pruneState(this.state)
    const content = `${JSON.stringify(this.state)}\n`
    if (Buffer.byteLength(content) > MAX_STATE_BYTES)
      throw new Error('QQ release notification state is full')
    await mkdir(dirname(this.options.file), { recursive: true, mode: 0o700 })
    const tmp = `${this.options.file}.${randomUUID()}.tmp`
    try {
      await writeFile(tmp, content, { mode: 0o600, flag: 'wx' })
      await rename(tmp, this.options.file)
    }
    finally {
      await unlink(tmp).catch(() => {})
    }
  }

  private scheduleBatch(batchId: string, flushAt: number): void {
    const existing = this.timers.get(batchId)
    if (existing)
      clearTimeout(existing)
    if (this.closed)
      return
    const delay = Math.min(MAX_TIMER_MS, Math.max(0, flushAt - this.now()))
    const timer = setTimeout(() => {
      this.timers.delete(batchId)
      void this.flushBatch(batchId).catch(() => {
        this.options.bridge.onWarn?.(`QQ release notification flush failed for batch ${batchId.slice(0, 8)}`)
      })
    }, delay)
    timer.unref?.()
    this.timers.set(batchId, timer)
  }

  async load(): Promise<void> {
    await this.serial(async () => {
      try {
        if ((await stat(this.options.file)).size > MAX_STATE_BYTES)
          throw new Error('Oversized release notification state')
        const raw: unknown = JSON.parse(await readFile(this.options.file, 'utf8'))
        if (!isObject(raw) || raw.version !== 1
          || raw.appId !== this.options.config.appId
          || raw.owner !== this.options.config.owner
          || !isObject(raw.seenEvents)
          || !isObject(raw.monthly)
          || !Array.isArray(raw.batches)) {
          throw new Error('Invalid release notification state')
        }
        const seenEvents: Record<string, SeenEventRecord> = {}
        for (const [id, entry] of Object.entries(raw.seenEvents)) {
          if (!EVENT_ID_RE.test(id) || !validSeenEvent(entry))
            throw new Error('Invalid seen release event entry')
          seenEvents[id] = entry
        }
        const monthly: Record<string, { month: string, count: number }> = {}
        for (const [groupId, entry] of Object.entries(raw.monthly)) {
          if (!GROUP_ID_RE.test(groupId) || !isObject(entry)
            || typeof entry.month !== 'string' || !MONTH_RE.test(entry.month)
            || typeof entry.count !== 'number' || !Number.isSafeInteger(entry.count) || entry.count < 0) {
            throw new Error('Invalid release monthly counter entry')
          }
          monthly[groupId] = { month: entry.month, count: entry.count }
        }
        if (!raw.batches.every(validBatchRecord))
          throw new Error('Invalid release batch entry')

        const timestamp = this.now()
        let dirty = false
        const batches = (raw.batches as ReleaseBatchRecord[]).map((batch) => {
          const deliveries: Record<string, GroupDeliveryRecord> = {}
          for (const [groupId, record] of Object.entries(batch.deliveries)) {
            if (record.status === 'pending') {
              deliveries[groupId] = { ...record, status: 'unknown', code: 'delivery_unknown', updatedAt: timestamp }
              dirty = true
            }
            else {
              deliveries[groupId] = record
            }
          }
          return { ...batch, deliveries }
        })
        this.state = {
          version: 1,
          appId: this.options.config.appId,
          owner: this.options.config.owner,
          seenEvents,
          monthly,
          batches,
        }
        if (dirty)
          await this.save()
        for (const batch of this.state.batches) {
          if (batch.status !== 'done')
            this.scheduleBatch(batch.id, batch.flushAt)
        }
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          this.state = {
            version: 1,
            appId: this.options.config.appId,
            owner: this.options.config.owner,
            seenEvents: {},
            monthly: {},
            batches: [],
          }
          await this.save().catch(() => {
            this.unreadable = true
            this.options.bridge.onWarn?.('QQ release notification state could not be initialized')
          })
          return
        }
        this.unreadable = true
        this.options.bridge.onWarn?.('QQ release notification state is unreadable; delivery paused')
      }
    })
  }

  ingest(rawEvent: unknown): Promise<ReleaseIngestResult> {
    return this.serial(async () => {
      if (this.closed || this.unreadable)
        return { ok: false, status: 'unavailable', reason: this.unreadable ? 'state_unreadable' : 'closed' }
      const validated = validateReleaseEvent(rawEvent)
      if (!validated.ok)
        return { ok: false, status: 'invalid', reason: validated.reason }
      const { event } = validated
      const resolved = this.resolveProduct(event.product)
      if (!resolved)
        return { ok: true, status: 'ignored', reason: 'unconfigured_product' }
      const { product: canonicalProduct, config: productConfig } = resolved
      if (event.prerelease && !productConfig.allowPrerelease)
        return { ok: true, status: 'ignored', reason: 'prerelease_filtered' }
      const allowedPlatforms = productConfig.platforms ?? this.defaultPlatforms
      if (!allowedPlatforms.includes(event.platform))
        return { ok: true, status: 'ignored', reason: 'platform_filtered' }
      if (productConfig.groups.length === 0)
        return { ok: true, status: 'ignored', reason: 'no_groups_bound' }
      if (this.state.seenEvents[event.eventId])
        return { ok: true, status: 'duplicate' }

      const timestamp = this.now()
      const windowSec = productConfig.batchWindowSec ?? this.batchWindowSec
      let batch = this.state.batches.find(
        row => row.product === canonicalProduct && row.status === 'batching' && !this.flushingBatches.has(row.id),
      )
      const isNew = !batch
      if (!batch) {
        const flushAt = timestamp + windowSec * 1000
        batch = {
          id: randomUUID(),
          product: canonicalProduct,
          status: 'batching',
          events: [event],
          createdAt: timestamp,
          flushAt,
          expiresAt: flushAt + this.maxDeferSec * 1000,
          deliveries: {},
        }
        this.state.batches.push(batch)
      }
      else {
        batch.events.push(event)
      }
      this.state.seenEvents[event.eventId] = {
        product: canonicalProduct,
        platform: event.platform,
        releaseVersion: event.releaseVersion,
        seenAt: timestamp,
        outcome: 'queued',
      }
      try {
        await this.save()
      }
      catch {
        delete this.state.seenEvents[event.eventId]
        if (isNew)
          this.state.batches = this.state.batches.filter(row => row.id !== batch!.id)
        else
          batch.events.pop()
        return { ok: false, status: 'unavailable', reason: 'state_write_failed' }
      }

      if (windowSec === 0) {
        void this.flushBatch(batch.id).catch(() => {
          this.options.bridge.onWarn?.(`QQ release notification immediate flush failed for batch ${batch!.id.slice(0, 8)}`)
        })
      }
      else {
        this.scheduleBatch(batch.id, batch.flushAt)
      }
      return { ok: true, status: 'queued', batchId: batch.id, flushAt: batch.flushAt }
    })
  }

  private async deliverPayload(
    groupId: string,
    payload: FormattedReleaseNotification,
    messageFormat: ReleaseMessageFormat,
  ): Promise<GroupDeliveryRecord> {
    const sendPlain = async (fallbackCode?: string): Promise<GroupDeliveryRecord> => {
      try {
        const response = await this.options.bridge.sendGroup(groupId, payload.text) as { id?: unknown } | undefined
        return typeof response?.id === 'string' && response.id
          ? { status: 'sent', format: 'text', ...(fallbackCode ? { fallbackCode } : {}), messageId: response.id.slice(0, 512), updatedAt: this.now() }
          : { status: 'unknown', format: 'text', ...(fallbackCode ? { fallbackCode } : {}), code: 'delivery_unknown', updatedAt: this.now() }
      }
      catch (error) {
        const classified = classifyTransportError(error)
        return {
          status: classified.definitive ? 'failed' : 'unknown',
          format: 'text',
          ...(fallbackCode ? { fallbackCode } : {}),
          code: classified.code,
          updatedAt: this.now(),
        }
      }
    }

    if (messageFormat === 'text' || !this.options.bridge.sendGroupMarkdown)
      return sendPlain()

    const primaryFormat: GroupDeliveryFormat = payload.hasMarkdownLink ? 'markdown' : 'markdown_no_url'
    let fallbackCode: string | undefined
    let skipToPlain = false
    try {
      const response = await this.options.bridge.sendGroupMarkdown(groupId, payload.markdown) as { id?: unknown } | undefined
      return typeof response?.id === 'string' && response.id
        ? { status: 'sent', format: primaryFormat, messageId: response.id.slice(0, 512), updatedAt: this.now() }
        : { status: 'unknown', format: primaryFormat, code: 'delivery_unknown', updatedAt: this.now() }
    }
    catch (error) {
      const classified = classifyTransportError(error)
      if (!classified.definitive)
        return { status: 'unknown', format: primaryFormat, code: classified.code, updatedAt: this.now() }
      if (isUrlRejection(error, classified) && payload.hasMarkdownLink) {
        fallbackCode = classified.code
        this.options.bridge.onWarn?.(`QQ release notification Markdown link rejected (${classified.code}); retrying without URL`)
      }
      else if (isMarkdownRejection(error, classified) || isUrlRejection(error, classified)) {
        fallbackCode = classified.code
        skipToPlain = true
        this.options.bridge.onWarn?.(`QQ release notification Markdown rejected (${classified.code}); falling back to plain text`)
      }
      else {
        return { status: 'failed', format: primaryFormat, code: classified.code, updatedAt: this.now() }
      }
    }

    if (!skipToPlain) {
      try {
        const response = await this.options.bridge.sendGroupMarkdown(groupId, payload.markdownWithoutUrl) as { id?: unknown } | undefined
        return typeof response?.id === 'string' && response.id
          ? { status: 'sent', format: 'markdown_no_url', fallbackCode, messageId: response.id.slice(0, 512), updatedAt: this.now() }
          : { status: 'unknown', format: 'markdown_no_url', fallbackCode, code: 'delivery_unknown', updatedAt: this.now() }
      }
      catch (error) {
        const classified = classifyTransportError(error)
        if (!classified.definitive)
          return { status: 'unknown', format: 'markdown_no_url', fallbackCode, code: classified.code, updatedAt: this.now() }
        if (!isMarkdownRejection(error, classified) && !isUrlRejection(error, classified))
          return { status: 'failed', format: 'markdown_no_url', fallbackCode, code: classified.code, updatedAt: this.now() }
        fallbackCode = classified.code
        this.options.bridge.onWarn?.(`QQ release notification Markdown without URL rejected (${classified.code}); falling back to plain text`)
      }
    }

    return sendPlain(fallbackCode)
  }

  async flushBatch(batchId: string): Promise<void> {
    if (this.closed || this.unreadable || this.flushingBatches.has(batchId))
      return
    const timer = this.timers.get(batchId)
    if (timer) {
      clearTimeout(timer)
      this.timers.delete(batchId)
    }

    const setup = await this.serial(async () => {
      if (this.closed || this.unreadable)
        return undefined
      const batch = this.state.batches.find(row => row.id === batchId)
      if (!batch || batch.status === 'done')
        return undefined
      const resolved = this.resolveProduct(batch.product)
      if (!resolved) {
        batch.status = 'done'
        batch.finishedAt = this.now()
        await this.save()
        return undefined
      }
      const productConfig = resolved.config
      this.flushingBatches.add(batchId)
      return {
        product: batch.product,
        productConfig,
        events: [...batch.events],
        groups: [...productConfig.groups],
        payload: formatReleasePayload(productConfig, batch.events),
        messageFormat: productConfig.messageFormat ?? this.options.config.messageFormat ?? 'markdown',
      }
    })
    if (!setup)
      return

    let needsDefer = false
    try {
      for (const groupId of setup.groups) {
        if (this.closed) {
          needsDefer = true
          break
        }
        const decision = await this.serial(async (): Promise<
          | { action: 'skip' }
          | { action: 'defer' }
          | { action: 'send' }
        > => {
          const batch = this.state.batches.find(row => row.id === batchId)
          if (!batch || batch.status === 'done')
            return { action: 'skip' }
          if (batch.deliveries[groupId])
            return { action: 'skip' }

          const timestamp = this.now()
          let deferReason: string | undefined
          if (this.options.bridge.isDeploymentPaused())
            deferReason = 'deployment_expired'
          else if (!this.options.bridge.online())
            deferReason = 'offline_expired'
          else if (this.options.bridge.isGroupTakeoverPaused(groupId))
            deferReason = 'takeover_expired'

          if (deferReason) {
            if (timestamp < batch.expiresAt)
              return { action: 'defer' }
            batch.deliveries[groupId] = { status: 'suppressed', code: deferReason, updatedAt: timestamp }
            await this.save()
            return { action: 'skip' }
          }

          if (!this.options.bridge.canChatGroup(groupId)) {
            batch.deliveries[groupId] = { status: 'failed', code: 'group_unavailable', updatedAt: timestamp }
            await this.save()
            return { action: 'skip' }
          }

          const currentMonth = monthKey(timestamp, this.timezone)
          const existingMonth = this.state.monthly[groupId]
          const currentCount = existingMonth?.month === currentMonth ? existingMonth.count : 0
          if (this.monthlyLimitPerGroup !== undefined && currentCount >= this.monthlyLimitPerGroup) {
            batch.deliveries[groupId] = { status: 'suppressed', code: 'monthly_budget', updatedAt: timestamp }
            await this.save()
            return { action: 'skip' }
          }

          let reserved = false
          try {
            reserved = await this.options.bridge.reserveGroupQuota(groupId)
          }
          catch {
            reserved = false
          }
          if (!reserved) {
            batch.deliveries[groupId] = { status: 'suppressed', code: 'rate_limited', updatedAt: timestamp }
            await this.save()
            return { action: 'skip' }
          }

          const prevMonthly = existingMonth ? { ...existingMonth } : undefined
          this.state.monthly[groupId] = { month: currentMonth, count: currentCount + 1 }
          batch.deliveries[groupId] = { status: 'pending', updatedAt: timestamp }
          try {
            await this.save()
          }
          catch {
            if (prevMonthly)
              this.state.monthly[groupId] = prevMonthly
            else
              delete this.state.monthly[groupId]
            delete batch.deliveries[groupId]
            this.options.bridge.onWarn?.('Could not persist pending QQ release notification; send aborted')
            return { action: 'defer' }
          }
          return { action: 'send' }
        })

        if (decision.action === 'defer') {
          needsDefer = true
          continue
        }
        if (decision.action === 'skip')
          continue

        let outcome: GroupDeliveryRecord
        this.inFlight++
        try {
          outcome = await this.deliverPayload(groupId, setup.payload, setup.messageFormat)
        }
        finally {
          this.inFlight--
        }

        await this.serial(async () => {
          const batch = this.state.batches.find(row => row.id === batchId)
          if (batch) {
            batch.deliveries[groupId] = outcome
            await this.save().catch(() => {
              this.options.bridge.onWarn?.('Could not update QQ release notification delivery status')
            })
          }
        })
      }

      const ownerAlert = await this.serial(async (): Promise<string | undefined> => {
        const batch = this.state.batches.find(row => row.id === batchId)
        if (!batch)
          return undefined
        if (needsDefer) {
          batch.status = 'deferred'
          batch.flushAt = this.now() + this.deferRetryMs
          await this.save()
          this.scheduleBatch(batch.id, batch.flushAt)
          return undefined
        }
        batch.status = 'done'
        batch.finishedAt = this.now()
        for (const event of batch.events) {
          const seen = this.state.seenEvents[event.eventId]
          if (seen)
            seen.outcome = 'done'
        }
        const issues = Object.entries(batch.deliveries).filter(([, row]) =>
          row.status === 'failed' || row.status === 'unknown' || row.status === 'suppressed',
        )
        let alertText: string | undefined
        if (issues.length > 0 && this.notifyOwnerOnFailure && !batch.ownerAlerted) {
          batch.ownerAlerted = true
          const labels = setup.events.map(formatEventLabel).join(' · ')
          const lines = [
            `【发版通知异常】${setup.productConfig.displayName}`,
            `版本：${labels}`,
            ...issues.map(([groupId, record]) => {
              const name = this.options.bridge.resolveGroupName?.(groupId)
              const suffix = groupId.slice(-6)
              const target = name ? `${name} (${suffix})` : `群 ${suffix}`
              return `- ${target}：${formatErrorReason(record.code ?? record.status)}`
            }),
            '发送 /releases status 查看详情。',
          ]
          alertText = truncateChars(lines.join('\n'), MAX_TEXT)
        }
        await this.save()
        return alertText
      })

      if (ownerAlert && !this.closed) {
        this.inFlight++
        try {
          await this.options.bridge.sendOwner(ownerAlert)
        }
        catch {
          this.options.bridge.onWarn?.('Could not deliver QQ release failure alert to owner')
        }
        finally {
          this.inFlight--
        }
      }
    }
    finally {
      this.flushingBatches.delete(batchId)
    }
  }

  async flushNow(product?: string): Promise<{ flushed: number, skipped: number }> {
    const batchIds = await this.serial(async () => {
      if (this.unreadable || this.closed)
        return []
      const normalized = product?.trim().toLowerCase()
      const resolvedTarget = normalized ? (this.resolveProduct(normalized)?.product ?? normalized) : undefined
      return this.state.batches
        .filter(row => row.status !== 'done' && (!normalized || row.product === resolvedTarget || row.product === normalized))
        .map(row => row.id)
    })
    let flushed = 0
    let skipped = 0
    for (const batchId of batchIds) {
      if (this.flushingBatches.has(batchId)) {
        skipped++
        continue
      }
      await this.flushBatch(batchId)
      flushed++
    }
    return { flushed, skipped }
  }

  private previewContext(product: string): {
    productConfig: ReleaseProductConfig
    events: ReleaseNotifyEvent[]
    isPending: boolean
  } | string {
    const resolved = this.resolveProduct(product)
    if (!resolved) {
      const configured = Object.keys(this.options.config.products)
      return configured.length > 0
        ? `未找到产品「${product}」。已配置：${configured.join('、')}`
        : '当前未配置任何产品。'
    }
    const { product: canonicalProduct, config: productConfig } = resolved
    const pending = this.state.batches.find(row => row.product === canonicalProduct && row.status !== 'done')
    const downloadUrl = resolveReleaseDownloadUrl(productConfig, [])
    const events: ReleaseNotifyEvent[] = pending
      ? pending.events
      : [{
          version: 1,
          eventId: `preview:${canonicalProduct}`,
          product: canonicalProduct,
          platform: (productConfig.platforms ?? this.defaultPlatforms)[0] ?? 'android',
          releaseVersion: 'v0.0.0',
          notes: '- 示例更新说明（当前无待发送批次）',
          ...(downloadUrl ? { downloadUrl } : {}),
          publishedAt: new Date(this.now()).toISOString(),
        }]
    return { productConfig, events, isPending: Boolean(pending) }
  }

  preview(product: string): string {
    const context = this.previewContext(product)
    if (typeof context === 'string')
      return context
    const prefix = context.isPending ? '【预览 · 待发送批次】\n' : '【预览 · 示例模板】\n'
    return `${prefix}${formatReleaseNotification(context.productConfig, context.events)}`
  }

  previewReply(product: string): QQCommandReply {
    const context = this.previewContext(product)
    if (typeof context === 'string')
      return context
    const payload = formatReleasePayload(context.productConfig, context.events)
    const prefixText = context.isPending ? '【预览 · 待发送批次】\n' : '【预览 · 示例模板】\n'
    const prefixMarkdown = context.isPending ? '> 预览 · 待发送批次\n\n' : '> 预览 · 示例模板\n\n'
    return {
      markdown: truncateChars(`${prefixMarkdown}${payload.markdown}`, 1600),
      text: truncateChars(`${prefixText}${payload.text}`, 1600),
    }
  }

  async sendTestNotification(product: string, groupOpenid?: string): Promise<string> {
    if (this.closed || this.unreadable)
      return this.unreadable ? '发版通知状态文件不可读，已暂停发送。' : '发版通知已关闭。'
    const resolved = this.resolveProduct(product)
    if (!resolved) {
      const configured = Object.keys(this.options.config.products)
      return configured.length > 0
        ? `未找到产品「${product}」。已配置：${configured.join('、')}`
        : '当前未配置任何产品。'
    }
    const { product: canonicalProduct, config: productConfig } = resolved

    let targetGroup: string
    if (groupOpenid !== undefined) {
      if (!GROUP_ID_RE.test(groupOpenid))
        return '群 OpenID 格式不正确。'
      targetGroup = groupOpenid
    }
    else if (productConfig.groups.length === 1) {
      targetGroup = productConfig.groups[0]!
    }
    else if (productConfig.groups.length === 0) {
      return '当前产品未绑定任何群，请先发送 /releases groups 获取群 OpenID 并绑定或显式传入。'
    }
    else {
      return `该产品绑定了多个群，请指定目标群 OpenID：/releases test ${canonicalProduct} <group_openid>（可先发送 /releases groups 查看）。`
    }

    if (this.options.bridge.isDeploymentPaused())
      return '正在部署维护中，暂不发送测试发版通知。'
    if (!this.options.bridge.online())
      return '机器人当前离线，请稍后再试。'
    if (this.options.bridge.isGroupTakeoverPaused(targetGroup))
      return '目标群正在手动接管中，暂不发送测试发版通知。'
    if (!this.options.bridge.canChatGroup(targetGroup))
      return '目标群不可用或机器人未在群内。'
    let reserved = false
    try {
      reserved = await this.options.bridge.reserveGroupQuota(targetGroup)
    }
    catch {
      reserved = false
    }
    if (!reserved)
      return '触发群发送限流，请稍后再试。'
    if (this.closed || this.unreadable)
      return this.unreadable ? '发版通知状态文件不可读，已暂停发送。' : '发版通知已关闭。'

    const downloadUrl = resolveReleaseDownloadUrl(productConfig, [])
    const event: ReleaseNotifyEvent = {
      version: 1,
      eventId: `test:${canonicalProduct}:${randomUUID()}`,
      product: canonicalProduct,
      platform: (productConfig.platforms ?? this.defaultPlatforms)[0] ?? 'android',
      releaseVersion: 'v0.0.0-test',
      notes: '- 这是一条发版通知 Markdown 样式测试消息，可忽略',
      ...(downloadUrl ? { downloadUrl } : {}),
      publishedAt: new Date(this.now()).toISOString(),
    }
    const payload = formatReleasePayload(productConfig, [event])
    const messageFormat = productConfig.messageFormat ?? this.options.config.messageFormat ?? 'markdown'
    const name = this.options.bridge.resolveGroupName?.(targetGroup)
    const targetLabel = name ? `${name} (${targetGroup.slice(-6)})` : targetGroup.slice(-6)

    this.inFlight++
    let record: GroupDeliveryRecord
    try {
      record = await this.deliverPayload(targetGroup, payload, messageFormat)
    }
    finally {
      this.inFlight--
    }

    if (record.status === 'sent') {
      const detail = record.format === 'markdown'
        ? 'Markdown · 含 HTTPS 链接'
        : record.format === 'markdown_no_url'
          ? `Markdown · 无外链${record.fallbackCode ? `，原链接被拒 ${record.fallbackCode}` : ''}`
          : `纯文本${record.fallbackCode ? ` · Markdown 被拒 ${record.fallbackCode} 后已自动回退` : ''}`
      return `测试发版通知已发送（${detail}）\n目标群：${targetLabel}`
    }
    return `测试发版通知未确认送达：${formatErrorReason(record.code)}\n目标群：${targetLabel}`
  }

  statusSummary(groupNames?: ReadonlyMap<string, string>): string {
    if (this.unreadable)
      return '发版通知：状态文件损坏，已暂停发送。'
    const currentMonth = monthKey(this.now(), this.timezone)
    const productEntries = Object.entries(this.options.config.products)
    const quotaLabel = this.monthlyLimitPerGroup !== undefined
      ? `月度上限 ${this.monthlyLimitPerGroup}/群`
      : '跟随 QQ 平台与实例配额'
    const lines = [
      `发版通知：已启用（${productEntries.length} 个产品，合并窗口 ${this.batchWindowSec}s，${quotaLabel}）`,
    ]
    if (productEntries.length > 0) {
      lines.push(`已配置产品：${productEntries.map(([key, cfg]) => `${cfg.displayName} (${key}, ${cfg.groups.length} 群)`).join('、')}`)
    }
    const pending = this.state.batches.filter(row => row.status !== 'done')
    if (pending.length > 0) {
      lines.push(`待发送批次：${pending.length}`)
      for (const batch of pending.slice(0, 5)) {
        const remainSec = Math.max(0, Math.ceil((batch.flushAt - this.now()) / 1000))
        const stateText = batch.status === 'deferred' ? '延迟重试' : '合并中'
        lines.push(`- ${batch.product}（${batch.events.length} 条，${stateText}，${remainSec}s 后尝试）`)
      }
    }
    else {
      lines.push('待发送批次：无')
    }
    const groups = new Set(productEntries.flatMap(([, cfg]) => cfg.groups))
    if (groups.size > 0) {
      const usage = [...groups].map((groupId) => {
        const entry = this.state.monthly[groupId]
        const count = entry?.month === currentMonth ? entry.count : 0
        const name = groupNames?.get(groupId) ?? this.options.bridge.resolveGroupName?.(groupId)
        const label = name ? `${name} (${groupId.slice(-6)})` : groupId.slice(-6)
        return this.monthlyLimitPerGroup !== undefined
          ? `${label} ${count}/${this.monthlyLimitPerGroup}`
          : `${label} ${count} 条`
      })
      lines.push(`本月已发：${usage.join(' · ')}`)
    }
    const recentDone = [...this.state.batches]
      .filter(row => row.status === 'done')
      .sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt))
      .slice(0, 3)
    if (recentDone.length > 0) {
      lines.push('最近投递：')
      for (const batch of recentDone) {
        const values = Object.values(batch.deliveries)
        const sent = values.filter(row => row.status === 'sent').length
        const failed = values.length - sent
        const summary = failed > 0 ? `成功 ${sent} / 异常 ${failed}` : `成功 ${sent}`
        const formatCounts = new Map<string, number>()
        for (const row of values) {
          if (row.status !== 'sent' || !row.format)
            continue
          const label = row.format === 'markdown'
            ? 'Markdown'
            : row.format === 'markdown_no_url'
              ? 'Markdown·无外链'
              : row.fallbackCode
                ? `纯文本回退:${row.fallbackCode}`
                : '纯文本'
          formatCounts.set(label, (formatCounts.get(label) ?? 0) + 1)
        }
        const formatText = formatCounts.size > 0
          ? `，${[...formatCounts.entries()].map(([label, count]) => values.length > 1 ? `${label} ${count}` : label).join(' / ')}`
          : ''
        lines.push(`- ${batch.product}：${batch.events.map(formatEventLabel).join(' · ')}（${summary}${formatText}）`)
      }
    }
    return lines.join('\n')
  }

  private activePendingBind(): PendingReleaseBind | undefined {
    return this.pendingBind && this.pendingBind.until > this.now() ? this.pendingBind : undefined
  }

  private async saveConfig(): Promise<void> {
    if (!this.options.configFile)
      return
    const payload: ReleaseNotifyConfig = {
      version: 1,
      appId: this.options.config.appId,
      owner: this.options.config.owner,
      bridgeToken: this.options.config.bridgeToken,
      ...(this.options.config.batchWindowSec !== undefined ? { batchWindowSec: this.options.config.batchWindowSec } : {}),
      ...(this.options.config.maxDeferSec !== undefined ? { maxDeferSec: this.options.config.maxDeferSec } : {}),
      ...(this.options.config.monthlyLimitPerGroup !== undefined ? { monthlyLimitPerGroup: this.options.config.monthlyLimitPerGroup } : {}),
      ...(this.options.config.notifyOwnerOnFailure !== undefined ? { notifyOwnerOnFailure: this.options.config.notifyOwnerOnFailure } : {}),
      ...(this.options.config.messageFormat !== undefined ? { messageFormat: this.options.config.messageFormat } : {}),
      ...(this.options.config.defaultPlatforms !== undefined ? { defaultPlatforms: this.options.config.defaultPlatforms } : {}),
      products: this.options.config.products,
    }
    const content = `${JSON.stringify(payload, null, 2)}\n`
    if (Buffer.byteLength(content) > MAX_CONFIG_BYTES)
      throw new Error('QQ release notification config is too large')
    await mkdir(dirname(this.options.configFile), { recursive: true, mode: 0o700 })
    const tmp = `${this.options.configFile}.${randomUUID()}.tmp`
    try {
      await writeFile(tmp, content, { mode: 0o600, flag: 'wx' })
      await rename(tmp, this.options.configFile)
    }
    finally {
      await unlink(tmp).catch(() => {})
    }
  }

  private async buildBindCard(pending: PendingReleaseBind): Promise<ReleaseBindCard> {
    if (!pending.groupName) {
      pending.groupName = safeDisplayName(
        this.options.bridge.resolveGroupName?.(pending.group)
        ?? await this.options.bridge.lookupGroupName?.(pending.group).catch(() => undefined),
      )
    }
    if (pending.action === 'bind' && !this.options.config.products[pending.product] && !pending.resolvedMetadata)
      pending.resolvedMetadata = await this.options.bridge.lookupProductMetadata?.(pending.product).catch(() => undefined)
    const productConfig = this.options.config.products[pending.product]
    const productLabel = productConfig?.displayName ?? defaultProductName(pending.product, pending.displayName ?? pending.resolvedMetadata?.displayName)
    const groupText = pending.groupName ? escapeMarkdown(pending.groupName) : '未取得群名'
    const idNote = pending.groupName && pending.group.length > 8
      ? `群 ID 尾号：${escapeMarkdown(pending.group.slice(-6))}`
      : `群 ID：${escapeMarkdown(pending.group)}`
    const title = pending.action === 'bind' ? '发版通知群绑定' : '发版通知群解绑'
    const confirmLabel = pending.action === 'bind' ? '同意绑定' : '同意解绑'
    const actionDesc = pending.action === 'bind'
      ? `将「${escapeMarkdown(productLabel)}」（\`${pending.product}\`）的用户端发版通知绑定到该群。`
      : `将「${escapeMarkdown(productLabel)}」（\`${pending.product}\`）的发版通知从该群移除。`
    const tip = pending.action === 'bind'
      ? '\n\n请确保该群已在 QQ 群机器人设置中开启「允许主动发送消息」。'
      : ''
    const plainTarget = pending.groupName ? `${pending.groupName}（${pending.group.slice(-6)}）` : pending.group
    const text = `待确认${title}：${productLabel}（${pending.product}）→ 群 ${plainTarget}。核对后私聊发送 /releases confirm ${pending.code}，${BIND_PENDING_MINUTES} 分钟内有效。`
    return {
      markdown: `**${title}**\n\n**群聊**：${groupText}\n\n**操作**：${actionDesc}${tip}\n\n> ${idNote}\n> 发起后 ${BIND_PENDING_MINUTES} 分钟内有效。`,
      text,
      keyboard: {
        content: {
          rows: [{
            buttons: [
              {
                id: `${RELEASE_BUTTON_PREFIX}confirm`,
                render_data: { label: confirmLabel, visited_label: '已提交', style: 1 },
                action: { type: 1, permission: { type: 2 }, data: `${RELEASE_BUTTON_PREFIX}confirm:${pending.code}` },
              },
              {
                id: `${RELEASE_BUTTON_PREFIX}cancel`,
                render_data: { label: '取消', visited_label: '已提交', style: 0 },
                action: { type: 1, permission: { type: 2 }, data: `${RELEASE_BUTTON_PREFIX}cancel:${pending.code}` },
              },
            ],
          }],
        },
      },
    }
  }

  /** Detect explicit release-notification bind/unbind requests in a group message. */
  groupIntent(msg: Inbound): ReleaseGroupIntent | undefined {
    if (!['GROUP_AT_MESSAGE_CREATE', 'GROUP_MESSAGE_CREATE'].includes(msg.rawEventType ?? '')
      || typeof msg.content !== 'string' || msg.content.length > 2000 || isQuote(msg)) {
      return
    }
    const cleaned = msg.content.replace(/<@[^>]+>/gu, '').trim()
    if (!cleaned)
      return
    const bindMatch = BIND_INTENT_RE.exec(cleaned)
    const unbindMatch = bindMatch ? null : UNBIND_INTENT_RE.exec(cleaned)
    const match = bindMatch ?? unbindMatch
    if (!match)
      return
    const action: 'bind' | 'unbind' = bindMatch ? 'bind' : 'unbind'
    const rawProduct = match[1]?.trim().toLowerCase()
    if (!rawProduct)
      return { action, missingProduct: true }
    if (!PRODUCT_RE.test(rawProduct))
      return { action, invalidProduct: true }
    const displayName = bindMatch && match[2] ? match[2].trim() : undefined
    if (displayName && (displayName.length > 32 || CONTROL_CHAR_RE.test(displayName)))
      return { action, invalidProduct: true }
    return {
      action,
      product: rawProduct,
      ...(displayName ? { displayName } : {}),
    }
  }

  /** Create a short-lived owner-only confirmation request from a group message. */
  async requestGroupBinding(
    msg: Inbound,
    intent: ReleaseGroupIntent,
    notify?: (card: ReleaseBindCard) => Promise<unknown>,
  ): Promise<string> {
    const pending = await this.serial(async (): Promise<string | PendingReleaseBind> => {
      if (msg.senderIsBot || msg.senderId !== this.options.config.owner || !msg.groupOpenid || !GROUP_ID_RE.test(msg.groupOpenid))
        return '只有已绑定的主人可以发起发版通知群绑定。'
      if (intent.missingProduct || !intent.product) {
        return intent.action === 'bind'
          ? '请指定产品标识，例如：@小云 绑定发版通知 todo'
          : '请指定产品标识，例如：@小云 解绑发版通知 todo'
      }
      if (intent.invalidProduct)
        return '产品标识仅支持小写字母、数字和短横线，显示名不超过 32 字。'
      if (this.activePendingBind())
        return '已有发版通知绑定申请待确认，请主人私聊发送 /releases pending 查看。'
      const targetProduct = this.resolveProduct(intent.product)?.product ?? intent.product
      const current = this.options.config.products[targetProduct]
      const exists = Boolean(current?.groups.includes(msg.groupOpenid))
      if (intent.action === 'bind' && exists)
        return `当前群已经绑定了「${current!.displayName}」（${targetProduct}）的发版通知。`
      if (intent.action === 'unbind' && !exists)
        return `当前群尚未绑定「${targetProduct}」的发版通知。`
      const groupName = safeDisplayName(this.options.bridge.resolveGroupName?.(msg.groupOpenid))
      return this.pendingBind = {
        action: intent.action,
        product: targetProduct,
        ...(intent.displayName ? { displayName: intent.displayName } : {}),
        group: msg.groupOpenid,
        ...(groupName ? { groupName } : {}),
        code: randomBytes(8).toString('hex'),
        until: this.now() + BIND_PENDING_MINUTES * 60_000,
      }
    })
    if (typeof pending === 'string')
      return pending
    if (notify) {
      try {
        const card = await this.buildBindCard(pending)
        if (this.activePendingBind() !== pending)
          return '这条发版通知绑定申请已处理或过期。'
        await notify(card)
        return pending.action === 'bind'
          ? '已把发版通知绑定确认卡发到主人私聊，请在私聊核对并点击确认。'
          : '已把发版通知解绑确认卡发到主人私聊，请在私聊核对并点击确认。'
      }
      catch (error) {
        const code = (error as { bizCode?: unknown } | null)?.bizCode
        const detail = Number.isSafeInteger(code) ? ` (code ${code})` : ''
        this.options.bridge.onWarn?.(`QQ release notification: proactive bind card was not delivered${detail}`)
      }
    }
    return '已记录发版通知绑定申请。请主人私聊发送 /releases pending 打开确认卡。'
  }

  /** Return the active pending binding confirmation card for the owner private chat. */
  async pendingReply(): Promise<QQCommandReply> {
    const pending = await this.serial(async () => this.activePendingBind())
    if (!pending)
      return '当前没有待确认的发版通知绑定申请。'
    return this.buildBindCard(pending)
  }

  /** Confirm or cancel the pending group binding request and persist hot changes. */
  resolvePending(action: 'confirm' | 'cancel', code: string): Promise<ReleaseBindDecision> {
    return this.serial(async () => {
      const pending = this.activePendingBind()
      if (!pending || pending.code !== code)
        return { accepted: false, text: '这条发版通知绑定申请无效、已过期或已经处理。' }
      if (action === 'cancel') {
        this.pendingBind = undefined
        return { accepted: true, text: '已取消这条发版通知绑定申请。' }
      }
      if (pending.action === 'bind' && !this.options.config.products[pending.product] && !pending.resolvedMetadata)
        pending.resolvedMetadata = await this.options.bridge.lookupProductMetadata?.(pending.product).catch(() => undefined)
      const result = await this.applyBinding(pending.action, pending.product, pending.group, pending.displayName, pending.groupName, pending.resolvedMetadata)
      if (!result.ok)
        return { accepted: false, text: result.text }
      this.pendingBind = undefined
      return { accepted: true, text: result.text }
    })
  }

  /** Handle an inline button click from the owner private chat confirmation card. */
  button(button: ReleaseBindButton): Promise<ReleaseBindDecision> {
    return this.resolvePending(button.action, button.code)
  }

  /** Directly bind or unbind a group from an authenticated owner private-chat command. */
  directBind(action: 'bind' | 'unbind', product: string, groupOpenid: string, displayName?: string): Promise<string> {
    return this.serial(async () => {
      const normalizedProduct = product.trim().toLowerCase()
      if (!PRODUCT_RE.test(normalizedProduct))
        return '产品标识仅支持小写字母、数字和短横线。'
      if (!GROUP_ID_RE.test(groupOpenid))
        return '群 OpenID 格式不正确。'
      if (displayName && (displayName.length > 32 || CONTROL_CHAR_RE.test(displayName)))
        return '产品显示名不超过 32 字且不能含控制字符。'
      const groupName = safeDisplayName(
        this.options.bridge.resolveGroupName?.(groupOpenid)
        ?? await this.options.bridge.lookupGroupName?.(groupOpenid).catch(() => undefined),
      )
      const targetProduct = this.resolveProduct(normalizedProduct)?.product ?? normalizedProduct
      const resolvedMetadata = action === 'bind' && !this.options.config.products[targetProduct]
        ? await this.options.bridge.lookupProductMetadata?.(targetProduct).catch(() => undefined)
        : undefined
      const result = await this.applyBinding(action, targetProduct, groupOpenid, displayName, groupName, resolvedMetadata)
      return result.text
    })
  }

  private async applyBinding(
    action: 'bind' | 'unbind',
    product: string,
    groupOpenid: string,
    displayName?: string,
    groupName?: string,
    resolvedMetadata?: ReleaseProductMetadata,
  ): Promise<{ ok: boolean, text: string }> {
    const existing = this.options.config.products[product]
    const label = groupName ? `${groupName}（尾号 ${groupOpenid.slice(-6)}）` : groupOpenid
    const prevSnapshot = existing ? { ...existing, groups: [...existing.groups] } : undefined
    if (action === 'bind') {
      if (existing?.groups.includes(groupOpenid))
        return { ok: true, text: `群 ${label} 已绑定「${existing.displayName}」（${product}）的发版通知。` }
      const nextDisplayName = existing?.displayName ?? defaultProductName(product, displayName ?? resolvedMetadata?.displayName)
      const nextConfig: ReleaseProductConfig = existing
        ? {
            ...existing,
            ...(displayName ? { displayName: defaultProductName(product, displayName) } : {}),
            groups: [...existing.groups, groupOpenid],
          }
        : {
            displayName: nextDisplayName,
            groups: [groupOpenid],
            downloadHint: resolvedMetadata?.downloadHint ?? defaultProductDownloadHint(product),
            ...(resolvedMetadata?.downloadUrl && isSafeHttpsUrl(resolvedMetadata.downloadUrl) ? { downloadUrl: resolvedMetadata.downloadUrl } : {}),
          }
      this.options.config.products[product] = nextConfig
      try {
        await this.saveConfig()
      }
      catch {
        if (prevSnapshot)
          this.options.config.products[product] = prevSnapshot
        else
          delete this.options.config.products[product]
        this.options.bridge.onWarn?.('Could not persist QQ release notification config')
        return { ok: false, text: '绑定未保存，请检查云端配置文件权限。' }
      }
      return {
        ok: true,
        text: `已绑定发版通知并立即生效。\n产品：${nextConfig.displayName}（${product}）\n群聊：${label}\n请确保该群已在 QQ 群机器人设置中开启「允许主动发送消息」。`,
      }
    }

    if (!existing || !existing.groups.includes(groupOpenid))
      return { ok: true, text: `群 ${label} 当前未绑定「${product}」的发版通知。` }
    this.options.config.products[product] = {
      ...existing,
      groups: existing.groups.filter(id => id !== groupOpenid),
    }
    try {
      await this.saveConfig()
    }
    catch {
      this.options.config.products[product] = prevSnapshot!
      this.options.bridge.onWarn?.('Could not persist QQ release notification config')
      return { ok: false, text: '解绑未保存，请检查云端配置文件权限。' }
    }
    return {
      ok: true,
      text: `已解绑发版通知并立即生效。\n产品：${existing.displayName}（${product}）\n群聊：${label}`,
    }
  }

  close(): void {
    this.closed = true
    for (const timer of this.timers.values())
      clearTimeout(timer)
    this.timers.clear()
  }
}

/**
 * Start a private Unix socket HTTP server accepting only authenticated `POST /event` payloads.
 */
export async function serveReleaseBridge(
  socketPath: string,
  bridgeToken: string,
  notifier: Pick<QQReleaseNotifier, 'ingest'>,
): Promise<() => void> {
  if (!bridgeToken || bridgeToken.length < 32)
    throw new Error('Release bridge token must be at least 32 characters')
  await mkdir(dirname(socketPath), { recursive: true, mode: 0o700 })
  try {
    if (!(await lstat(socketPath)).isSocket())
      throw new Error('Release bridge path already exists and is not a socket')
    await unlink(socketPath)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
  }

  const server: Server = createServer(async (req, res) => {
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-content-type-options', 'nosniff')
    const json = (status: number, body: Record<string, unknown>) => {
      if (res.destroyed || res.writableEnded)
        return
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
    }
    if (req.method !== 'POST' || req.url !== '/event') {
      json(404, { ok: false, error: 'not_found' })
      return
    }
    const tokenHeader = req.headers['x-release-bridge-token']
    if (typeof tokenHeader !== 'string' || !safeTokenEqual(tokenHeader, bridgeToken)) {
      json(401, { ok: false, error: 'unauthorized' })
      return
    }
    const contentType = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase()
    if (contentType !== 'application/json') {
      json(415, { ok: false, error: 'unsupported_media_type' })
      return
    }

    let size = 0
    const chunks: Buffer[] = []
    try {
      for await (const chunk of req) {
        const buf = Buffer.from(chunk)
        size += buf.length
        if (size > MAX_BRIDGE_BODY_BYTES) {
          json(413, { ok: false, error: 'payload_too_large' })
          return
        }
        chunks.push(buf)
      }
    }
    catch {
      json(400, { ok: false, error: 'invalid_body' })
      return
    }

    let payload: unknown
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    }
    catch {
      json(400, { ok: false, error: 'invalid_json' })
      return
    }

    const result = await notifier.ingest(payload)
    if (!result.ok) {
      json(result.status === 'invalid' ? 400 : 503, { ok: false, error: result.reason })
      return
    }
    json(result.status === 'queued' ? 202 : 200, result)
  })
  server.maxConnections = 16
  server.requestTimeout = 10_000
  server.headersTimeout = 5_000

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, resolve)
  })
  await chmod(socketPath, 0o600)

  return () => {
    server.close()
  }
}

/**
 * Initialize the optional release notification runtime and private Unix socket bridge for a profile.
 */
export async function openReleaseNotifier(
  directory: string,
  appId: string,
  owner: string,
  bridge: ReleaseNotifierBridge,
  timezone?: string,
): Promise<{ notifier: QQReleaseNotifier, close: () => void } | undefined> {
  const configFile = join(directory, 'release-notify.json')
  const config = await loadReleaseNotifyConfig(configFile, appId, owner)
  if (!config)
    return undefined
  const notifier = new QQReleaseNotifier({
    file: join(directory, 'release-notify-state.json'),
    configFile,
    config,
    bridge,
    timezone,
  })
  await notifier.load()
  const closeBridge = await serveReleaseBridge(
    join(directory, 'release-bridge', 'notify.sock'),
    config.bridgeToken,
    notifier,
  )
  return {
    notifier,
    close() {
      notifier.close()
      closeBridge()
    },
  }
}
