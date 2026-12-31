import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, posix } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'

const execute = promisify(execFile)

export type ProjectQAMode = 'docs' | 'hybrid' | 'code'

export interface ProjectQAProjectConfig {
  displayName: string
  repository: string
  ref?: string
  aliases?: string[]
  description?: string
  mode?: ProjectQAMode
  docsPaths?: string[]
  codePaths?: string[]
  excludePaths?: string[]
  tokenEnv?: string
  syncIntervalMinutes?: number
}

export interface DocChunk {
  projectId: string
  path: string
  heading: string
  text: string
  tokens: Map<string, number>
  tokenCount: number
  headingLower: string
  pathLower: string
}

export interface GitHubRepoSnapshotMeta {
  owner: string
  repo: string
  blobShas: Record<string, string>
  codeBlobCache: Map<string, string>
}

export interface ProjectRepoSnapshot {
  projectId: string
  commit: string
  syncedAt: number
  docFiles: string[]
  codeFiles: string[]
  docFileSet: Set<string>
  codeFileSet: Set<string>
  docChunks: DocChunk[]
  docFreq: Map<string, number>
  treeSummary: string
  transport?: 'bare-git' | 'github-api'
  github?: GitHubRepoSnapshotMeta
}

export interface ProjectSyncStatus {
  state: 'idle' | 'syncing' | 'ok' | 'error'
  commit?: string
  syncedAt?: number
  docFileCount: number
  docChunkCount: number
  codeFileCount: number
  lastError?: string
}

export interface DocSearchHit {
  projectId: string
  path: string
  heading: string
  text: string
  score: number
}

export interface CodeExcerpt {
  projectId: string
  path: string
  content: string
  hitCount: number
  distinctTerms: number
}

export const PROJECT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/u
export const GIT_REF_RE = /^[\w./-]{1,200}$/u
export const TOKEN_ENV_RE = /^(?:GITHUB_TOKEN|GH_TOKEN|(?:EL_BOT_QA|QA_GIT)_[A-Z0-9_]{1,48})$/u
export const DEFAULT_DOCS_PATHS = ['README.md', 'CHANGELOG.md', 'FAQ.md', 'GUIDE.md', 'docs/', 'doc/'] as const

const MAX_DOC_FILE_BYTES = 128 * 1024
const MAX_CODE_FILE_BYTES = 64 * 1024
const MAX_DOC_FILES = 60
const MAX_CHUNK_CHARS = 1400
const MAX_CHUNKS_PER_PROJECT = 300
const MAX_CODE_EXCERPT_CHARS = 1800
const MAX_CODE_TOTAL_CHARS = 5500
const MAX_TREE_PATHS = 120
const MAX_TREE_SUMMARY_CHARS = 1800
const MAX_GREP_TERMS = 4
const MAX_SELECTED_CODE_FILES = 4
const MAX_LINE_CHARS = 240
const FETCH_TIMEOUT_MS = 30_000
const GITHUB_FALLBACK_FETCH_TIMEOUT_MS = 15_000
const GITHUB_API_COMMIT_TIMEOUT_MS = 10_000
const GITHUB_API_TREE_TIMEOUT_MS = 12_000
const GITHUB_API_BLOB_TIMEOUT_MS = 10_000
const GITHUB_API_CODE_SEARCH_TIMEOUT_MS = 6_000
const GITHUB_API_CODE_BLOB_TIMEOUT_MS = 8_000
const GITHUB_UNAUTH_MAX_DOC_FILES = 30
const GITHUB_BLOB_CONCURRENCY = 4
const GITHUB_MAX_CODE_BLOB_CACHE = 40
const GITHUB_SEGMENT_RE = /^[\w.-]{1,100}$/u
const GREP_TIMEOUT_MS = 6_000
const GIT_CMD_TIMEOUT_MS = 10_000
const LS_TREE_MAX_BUFFER = 8 * 1024 * 1024
const GREP_MAX_BUFFER = 2 * 1024 * 1024

interface GitHubCacheDocument {
  version: 1
  projectId: string
  repository: string
  commit: string
  syncedAt: number
  filterSig: string
  docFiles: string[]
  codeFiles: string[]
  blobShas: Record<string, string>
  docContents: Record<string, string>
}

class GitHubApiError extends Error {
  constructor(message: string, readonly allowFallback: boolean) {
    super(message)
  }
}

/** Parse a strict public/private HTTPS GitHub repository URL into owner and repo names. */
export function parseGitHubRepo(input: string): { owner: string, repo: string } | undefined {
  let url: URL
  try {
    url = new URL(input)
  }
  catch {
    return undefined
  }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com' || url.port || url.username || url.password || url.search || url.hash)
    return undefined
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts.length !== 2)
    return undefined
  const owner = parts[0]!
  const repo = parts[1]!.replace(/\.git$/iu, '')
  if (!owner || !repo || owner === '.' || owner === '..' || repo === '.' || repo === '..')
    return undefined
  if (!GITHUB_SEGMENT_RE.test(owner) || !GITHUB_SEGMENT_RE.test(repo))
    return undefined
  return { owner, repo }
}

const CONTROL_CHAR_RE = /\p{Cc}|\p{Cf}/u
const COMMIT_SHA_RE = /^[a-f0-9]{40}$/u

const EXCLUDED_DIR_SEGMENTS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.git',
  '.next',
  '.nuxt',
  '.output',
  '.cache',
  '.turbo',
  'pods',
  'deriveddata',
  'target',
  'vendor',
  '.venv',
  'venv',
  '__pycache__',
  'secret',
  'secrets',
  'credential',
  'credentials',
  '.aws',
  '.ssh',
  '.gnupg',
])

const EXCLUDED_FILENAMES = new Set([
  '.npmrc',
  '.pypirc',
  '.netrc',
  'auth.token',
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'cargo.lock',
  'podfile.lock',
  'gemfile.lock',
  'poetry.lock',
  'uv.lock',
  'composer.lock',
  'go.sum',
])

const EXCLUDED_EXTENSIONS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.crt',
  '.der',
  '.sqlite',
  '.sqlite3',
  '.sqlite-wal',
  '.sqlite-shm',
  '.db',
  '.db-wal',
  '.db-shm',
  '.map',
  '.snap',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.svg',
  '.avif',
  '.bmp',
  '.tiff',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.pdf',
  '.zip',
  '.gz',
  '.tar',
  '.tgz',
  '.xz',
  '.7z',
  '.rar',
  '.bz2',
  '.jar',
  '.war',
  '.apk',
  '.aab',
  '.ipa',
  '.dmg',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.dat',
  '.wasm',
  '.mp3',
  '.mp4',
  '.wav',
  '.ogg',
  '.mov',
  '.avi',
  '.mkv',
  '.webm',
  '.flac',
  '.aac',
  '.psd',
  '.ai',
  '.sketch',
  '.fig',
  '.icns',
  '.pbxproj',
])

const DOC_EXTENSIONS = new Set(['.md', '.mdx', '.txt', '.rst', '.adoc'])
const DOC_BASENAMES = new Set(['readme', 'changelog', 'faq', 'guide'])

const SENSITIVE_NAME_RE = /secrets?|credentials?/iu
const PRIVATE_SSH_KEY_RE = /^id_(?:rsa|ed25519|ecdsa|dsa)(?:\.|$)/iu
const ENV_FILE_RE = /^\.env(?:\.|$)/iu
const MINIFIED_FILE_RE = /\.min\.(?:js|mjs|cjs|css)$/iu

const CJK_STOPWORDS = new Set([
  '请问',
  '一下',
  '帮我',
  '这个',
  '那个',
  '为什么',
  '怎么',
  '如何',
  '什么',
  '有没有',
  '是不是',
  '可以吗',
  '能不能',
  '我想',
  '想要',
  '知道',
  '问下',
  '看看',
  '说说',
  '一下吗',
  '吗呢',
  '什么意思',
  '怎么用',
])

const LATIN_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'what',
  'when',
  'where',
  'how',
  'why',
  'can',
  'does',
  'will',
  'are',
  'not',
  'but',
  'you',
  'your',
  'have',
  'has',
  'been',
  'into',
  'about',
])

const PEM_BLOCK_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gu
const TOKEN_PATTERNS: readonly RegExp[] = [
  /\bgh[pousr]_\w{20,}\b/gu,
  /\bgithub_pat_\w{20,}\b/gu,
  /\bsk-[\w-]{16,}\b/gu,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gu,
  /\bxox[baprs]-[\w-]{10,}\b/gu,
  /\bAIza[\w-]{30,}\b/gu,
  /\bglpat-[\w-]{20,}\b/gu,
  /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}\b/gu,
]
const AUTH_HEADER_RE = /(Authorization["']?\s*[:=]\s*["']?(?:Bearer|Basic)\s+)[^\s"'`]+/giu
const INLINE_SECRET_RE = /(\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|app[_-]?secret|secret[_-]?key|private[_-]?key|password|passwd|webhook[_-]?secret|signing[_-]?secret)["']?\s*[:=]\s*["']?)[\w+/=.-]{8,}/giu
const URL_CREDENTIALS_RE = /(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/giu

function isPrivateIpv4(hostname: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(hostname)
  if (!match)
    return false
  const octets = match.slice(1).map(Number)
  if (octets.some(n => !Number.isInteger(n) || n < 0 || n > 255))
    return true
  const [a, b] = octets
  return a === 0
    || a === 10
    || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || a >= 224
}

function isPrivateIpv6(rawHost: string): boolean {
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1).toLowerCase() : rawHost.toLowerCase()
  if (!host.includes(':'))
    return false
  if (host === '::' || host === '::1')
    return true
  if (host.startsWith('fc') || host.startsWith('fd') || /^fe[89ab]/u.test(host))
    return true
  const mapped = /^::ffff:(.+)$/u.exec(host)
  if (mapped) {
    if (isPrivateIpv4(mapped[1]!))
      return true
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(mapped[1]!)
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1]!, 16)
      const lo = Number.parseInt(hexMatch[2]!, 16)
      const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`
      return isPrivateIpv4(ipv4)
    }
  }
  return false
}

function isDisallowedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/u, '')
  if (!lower)
    return true
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local') || lower.endsWith('.internal'))
    return true
  if (isPrivateIpv4(lower) || isPrivateIpv6(lower))
    return true
  return false
}

/** Validate a Git repository URL (strict HTTPS in production, optional absolute local path for tests). */
export function validateProjectRepoUrl(input: string, allowLocalRepos = false): string {
  if (typeof input !== 'string' || !input || input !== input.trim() || input.length > 2048 || CONTROL_CHAR_RE.test(input))
    throw new Error('仓库地址格式无效。')
  if (allowLocalRepos && isAbsolute(input)) {
    if (input.startsWith('-'))
      throw new Error('仓库路径不能以 - 开头。')
    return input
  }
  let url: URL
  try {
    url = new URL(input)
  }
  catch {
    throw new Error('请输入有效的 HTTPS Git 仓库地址。')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('仓库地址仅支持不含凭据、查询参数和片段的 HTTPS 链接。')
  if (isDisallowedHostname(url.hostname))
    throw new Error('不允许绑定本地或内网地址的仓库。')
  return url.href
}

/** Validate a Git branch, tag, or commit ref safely against option injection and traversal. */
export function validateGitRef(ref: string): string {
  if (typeof ref !== 'string' || !GIT_REF_RE.test(ref))
    throw new Error('Git ref 只能包含字母、数字、点、斜杠、下划线和短横线。')
  if (ref.startsWith('-') || ref.startsWith('/') || ref.endsWith('/') || ref.endsWith('.lock') || ref.includes('..') || ref.includes('//') || ref.includes('@{'))
    throw new Error('Git ref 格式不安全。')
  return ref
}

/** Validate an optional relative repository path prefix used in docs/code/exclude filters. */
export function validateRelativeFilterPath(rawPath: string): string {
  if (typeof rawPath !== 'string' || !rawPath || rawPath.length > 256 || rawPath.startsWith('/') || rawPath.includes('\\') || rawPath.includes(':') || CONTROL_CHAR_RE.test(rawPath))
    throw new Error('过滤路径必须是仓库内的相对路径。')
  const trimmed = rawPath.replace(/\/+$/u, '')
  const segments = trimmed.split('/')
  if (segments.some(seg => !seg || seg === '.' || seg === '..'))
    throw new Error('过滤路径不能包含空段或上级目录引用。')
  return rawPath.endsWith('/') ? `${trimmed}/` : trimmed
}

/** Return true when a repository-relative path must never be indexed or read. */
export function isSensitiveOrExcludedPath(relPath: string, extraExcludes?: readonly string[]): boolean {
  if (!relPath || relPath.length > 512 || relPath.startsWith('/') || relPath.includes('\\') || relPath.includes(':') || CONTROL_CHAR_RE.test(relPath))
    return true
  const segments = relPath.split('/')
  if (segments.some(seg => !seg || seg === '.' || seg === '..'))
    return true
  const lowerSegments = segments.map(seg => seg.toLowerCase())
  for (let i = 0; i < lowerSegments.length - 1; i++) {
    const seg = lowerSegments[i]!
    if (EXCLUDED_DIR_SEGMENTS.has(seg) || seg.endsWith('.xcassets') || SENSITIVE_NAME_RE.test(seg))
      return true
  }
  const base = lowerSegments[lowerSegments.length - 1]!
  if (EXCLUDED_FILENAMES.has(base) || ENV_FILE_RE.test(base) || PRIVATE_SSH_KEY_RE.test(base) || MINIFIED_FILE_RE.test(base) || SENSITIVE_NAME_RE.test(base))
    return true
  const ext = posix.extname(base)
  if (ext && EXCLUDED_EXTENSIONS.has(ext))
    return true
  if (extraExcludes?.length) {
    const lowerPath = relPath.toLowerCase()
    for (const rawRule of extraExcludes) {
      const rule = rawRule.toLowerCase().replace(/^\.\//u, '').replace(/\/+$/u, '')
      if (!rule)
        continue
      if (lowerPath === rule || lowerPath.startsWith(`${rule}/`))
        return true
    }
  }
  return false
}

/** Redact common API keys, private keys, auth headers, and embedded URL credentials. */
export function redactSensitiveText(text: string): string {
  let out = text.replace(PEM_BLOCK_RE, '[REDACTED_PRIVATE_KEY]')
  for (const pattern of TOKEN_PATTERNS)
    out = out.replace(pattern, '[REDACTED_TOKEN]')
  out = out.replace(AUTH_HEADER_RE, '$1[REDACTED]')
  out = out.replace(INLINE_SECRET_RE, '$1[REDACTED]')
  out = out.replace(URL_CREDENTIALS_RE, '$1[REDACTED]:[REDACTED]@')
  return out
}

function matchesPathRule(relPath: string, rule: string): boolean {
  const lowerPath = relPath.toLowerCase()
  const lowerRule = rule.toLowerCase().replace(/^\.\//u, '')
  if (lowerRule.endsWith('/'))
    return lowerPath.startsWith(lowerRule)
  return lowerPath === lowerRule || lowerPath.startsWith(`${lowerRule}/`)
}

function isDocExtension(relPath: string): boolean {
  const base = posix.basename(relPath).toLowerCase()
  const ext = posix.extname(base)
  return DOC_EXTENSIONS.has(ext) || (!ext && DOC_BASENAMES.has(base))
}

function isContributorMetaDoc(relPath: string): boolean {
  const lower = relPath.toLowerCase()
  return lower === 'agents.md' || lower === 'claude.md'
}

function isDocCandidate(relPath: string, docsPaths: readonly string[]): boolean {
  if (!isDocExtension(relPath))
    return false
  if (docsPaths.some(rule => matchesPathRule(relPath, rule)))
    return true
  if (isContributorMetaDoc(relPath))
    return false
  const base = posix.basename(relPath).toLowerCase()
  const ext = posix.extname(base)
  return !relPath.includes('/') && (ext === '.md' || ext === '.mdx')
}

function docPriority(relPath: string): number {
  const base = posix.basename(relPath).toLowerCase()
  if (base.includes('faq') || base.includes('常见'))
    return 0
  if (base.startsWith('readme'))
    return 1
  if (base.includes('guide') || base.includes('intro') || base.includes('overview') || base.includes('start') || base.includes('指南'))
    return 2
  if (base.includes('changelog') || base.includes('release') || base.includes('更新'))
    return 3
  return 4
}

/** Tokenize mixed Chinese/English technical queries and documentation text. */
export function tokenizeBilingual(text: string): string[] {
  const result: string[] = []
  const latinMatches = text.match(/[A-Za-z][\w.-]{1,48}|\d{2,16}/gu) ?? []
  for (const raw of latinMatches) {
    const lower = raw.toLowerCase().replace(/^[._-]+|[._-]+$/gu, '')
    if (lower.length >= 2 && !LATIN_STOPWORDS.has(lower))
      result.push(lower)
    const splitCamel = raw.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').replace(/[_.-]+/gu, ' ')
    for (const part of splitCamel.split(/\s+/u)) {
      const token = part.toLowerCase()
      if (token.length >= 2 && token !== lower && !LATIN_STOPWORDS.has(token))
        result.push(token)
    }
  }
  const cjkMatches = text.match(/\p{Script=Han}{2,}/gu) ?? []
  for (const seq of cjkMatches) {
    if (seq.length <= 4 && !CJK_STOPWORDS.has(seq))
      result.push(seq)
    for (let i = 0; i < seq.length - 1; i++) {
      const bigram = seq.slice(i, i + 2)
      if (!CJK_STOPWORDS.has(bigram))
        result.push(bigram)
    }
    if (seq.length >= 3 && seq.length <= 16) {
      for (let i = 0; i < seq.length - 2; i++) {
        const trigram = seq.slice(i, i + 3)
        if (!CJK_STOPWORDS.has(trigram))
          result.push(trigram)
      }
    }
  }
  return result
}

function countTokens(tokens: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const token of tokens)
    counts.set(token, (counts.get(token) ?? 0) + 1)
  return counts
}

function splitLongBlock(text: string, maxChars: number): string[] {
  if (text.length <= maxChars)
    return [text]
  const parts: string[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + maxChars)
    if (end < text.length) {
      const newline = text.lastIndexOf('\n', end)
      if (newline > start + Math.floor(maxChars * 0.45))
        end = newline
    }
    const piece = text.slice(start, end).trim()
    if (piece)
      parts.push(piece)
    start = end
  }
  return parts
}

function chunkMarkdown(projectId: string, path: string, content: string): DocChunk[] {
  const normalized = content.replace(/\r\n?/gu, '\n').trim()
  if (!normalized)
    return []
  const lines = normalized.split('\n')
  const sections: { heading: string, body: string[] }[] = []
  let currentHeading = posix.basename(path)
  let currentBody: string[] = []
  const flush = () => {
    const body = currentBody.join('\n').trim()
    if (body)
      sections.push({ heading: currentHeading, body: splitLongBlock(body, MAX_CHUNK_CHARS) })
    currentBody = []
  }
  for (const line of lines) {
    const headingMatch = /^#{1,4}[ \t]+(\S[^\n]*)$/u.exec(line)
    if (headingMatch) {
      flush()
      currentHeading = headingMatch[1]!.replace(/[ \t]+#+$/u, '').trim().slice(0, 120)
      continue
    }
    currentBody.push(line)
  }
  flush()
  const chunks: DocChunk[] = []
  const pathLower = path.toLowerCase()
  for (const section of sections) {
    const headingLower = section.heading.toLowerCase()
    for (const body of section.body) {
      const tokenList = tokenizeBilingual(`${path}\n${section.heading}\n${body}`)
      const tokens = countTokens(tokenList)
      chunks.push({
        projectId,
        path,
        heading: section.heading,
        text: body,
        tokens,
        tokenCount: tokenList.length,
        headingLower,
        pathLower,
      })
    }
  }
  return chunks
}

function buildTreeSummary(docFiles: readonly string[], codeFiles: readonly string[]): string {
  const dirCounts = new Map<string, number>()
  for (const file of [...docFiles, ...codeFiles]) {
    const slash = file.indexOf('/')
    const top = slash === -1 ? '(root)' : `${file.slice(0, slash)}/`
    dirCounts.set(top, (dirCounts.get(top) ?? 0) + 1)
  }
  const lines: string[] = []
  const topDirs = [...dirCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 20)
  if (topDirs.length)
    lines.push(`Dirs: ${topDirs.map(([dir, count]) => `${dir}(${count})`).join(', ')}`)
  const picked: string[] = []
  const seen = new Set<string>()
  const add = (path: string) => {
    if (seen.has(path) || picked.length >= MAX_TREE_PATHS)
      return
    seen.add(path)
    picked.push(path)
  }
  for (const doc of docFiles.slice(0, 24))
    add(doc)
  // Sample code files evenly across top directories so the planner sees breadth, not one folder.
  const byDir = new Map<string, string[]>()
  for (const file of codeFiles) {
    const parts = file.split('/')
    const key = parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts[0]!
    let bucket = byDir.get(key)
    if (!bucket) {
      bucket = []
      byDir.set(key, bucket)
    }
    bucket.push(file)
  }
  const buckets = [...byDir.values()]
  let round = 0
  let added = true
  while (added && picked.length < MAX_TREE_PATHS) {
    added = false
    for (const bucket of buckets) {
      if (round < bucket.length && picked.length < MAX_TREE_PATHS) {
        add(bucket[round]!)
        added = true
      }
    }
    round++
  }
  if (picked.length)
    lines.push(`Files:\n${picked.join('\n')}`)
  const summary = lines.join('\n')
  return summary.length > MAX_TREE_SUMMARY_CHARS ? `${summary.slice(0, MAX_TREE_SUMMARY_CHARS - 1)}…` : summary
}

/** Rank indexed documentation chunks across one or more project snapshots. */
export function searchDocs(
  snapshots: readonly ProjectRepoSnapshot[],
  query: string,
  options: { maxChunks?: number, maxChars?: number } = {},
): { hits: DocSearchHit[], topScore: number } {
  const maxChunks = options.maxChunks ?? 6
  const maxChars = options.maxChars ?? 4500
  const queryTokens = [...new Set(tokenizeBilingual(query))]
  if (!queryTokens.length || !snapshots.length)
    return { hits: [], topScore: 0 }

  const totalDocs = snapshots.reduce((sum, snap) => sum + snap.docChunks.length, 0)
  if (!totalDocs)
    return { hits: [], topScore: 0 }

  const combinedDocFreq = new Map<string, number>()
  for (const snap of snapshots) {
    for (const [token, count] of snap.docFreq)
      combinedDocFreq.set(token, (combinedDocFreq.get(token) ?? 0) + count)
  }

  const cjkPhrases = (query.match(/\p{Script=Han}{2,12}/gu) ?? []).filter(phrase => !CJK_STOPWORDS.has(phrase))
  const latinPhrases = (query.match(/[A-Za-z][\w.-]{2,32}/gu) ?? []).map(p => p.toLowerCase()).filter(p => !LATIN_STOPWORDS.has(p))

  const scored: DocSearchHit[] = []
  for (const snap of snapshots) {
    for (const chunk of snap.docChunks) {
      let score = 0
      const textLower = chunk.text.toLowerCase()
      for (const token of queryTokens) {
        const tf = chunk.tokens.get(token)
        if (!tf)
          continue
        const df = combinedDocFreq.get(token) ?? 1
        const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5))
        let termScore = (tf / (tf + 1.2)) * idf
        if (chunk.headingLower.includes(token))
          termScore *= 2.2
        else if (chunk.pathLower.includes(token))
          termScore *= 1.5
        score += termScore
      }
      if (score <= 0)
        continue
      for (const phrase of cjkPhrases) {
        if (chunk.headingLower.includes(phrase))
          score += 2.4
        else if (textLower.includes(phrase))
          score += 1.2
      }
      for (const phrase of latinPhrases) {
        if (chunk.headingLower.includes(phrase))
          score += 2.0
        else if (chunk.pathLower.includes(phrase))
          score += 1.4
        else if (textLower.includes(phrase))
          score += 0.9
      }
      scored.push({
        projectId: chunk.projectId,
        path: chunk.path,
        heading: chunk.heading,
        text: chunk.text,
        score,
      })
    }
  }

  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
  const topScore = scored[0]?.score ?? 0
  const distinctFiles = new Set(scored.slice(0, maxChunks * 3).map(h => `${h.projectId}:${h.path}`)).size
  const perFileCap = distinctFiles > 1 ? 2 : maxChunks
  const fileCounts = new Map<string, number>()
  const hits: DocSearchHit[] = []
  let usedChars = 0

  for (const hit of scored) {
    if (hits.length >= maxChunks)
      break
    const fileKey = `${hit.projectId}:${hit.path}`
    const count = fileCounts.get(fileKey) ?? 0
    if (count >= perFileCap)
      continue
    const entryLength = hit.text.length + hit.heading.length + hit.path.length + 32
    if (hits.length > 0 && usedChars + entryLength > maxChars)
      continue
    const clippedText = hit.text.length > maxChars - usedChars && hits.length === 0
      ? `${hit.text.slice(0, Math.max(200, maxChars - 80))}…`
      : hit.text
    hits.push({ ...hit, text: clippedText })
    fileCounts.set(fileKey, count + 1)
    usedChars += clippedText.length + hit.heading.length + hit.path.length + 32
  }

  return { hits, topScore }
}

function sanitizeGrepTerm(raw: string): string | undefined {
  if (typeof raw !== 'string')
    return undefined
  const cleaned = raw.replace(CONTROL_CHAR_RE, '').trim()
  if (cleaned.length < 2 || cleaned.length > 48)
    return undefined
  return cleaned
}

function clipLine(line: string): string {
  return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS - 1)}…` : line
}

function extractLineWindows(content: string, hitLines: readonly number[], maxChars: number): string {
  const lines = content.replace(/\r\n?/gu, '\n').split('\n')
  if (!lines.length)
    return ''
  const windows: [number, number][] = []
  if (hitLines.length === 0) {
    windows.push([1, Math.min(lines.length, 100)])
  }
  else {
    const sorted = [...new Set(hitLines.filter(n => Number.isInteger(n) && n >= 1 && n <= lines.length))].sort((a, b) => a - b)
    for (const line of sorted) {
      const start = Math.max(1, line - 20)
      const end = Math.min(lines.length, line + 20)
      const prev = windows[windows.length - 1]
      if (prev && start <= prev[1] + 2)
        prev[1] = Math.max(prev[1], end)
      else
        windows.push([start, end])
    }
  }
  const chunks: string[] = []
  let totalChars = 0
  for (let i = 0; i < windows.length; i++) {
    const [start, end] = windows[i]!
    if (i > 0)
      chunks.push('...')
    for (let ln = start; ln <= end; ln++) {
      const formatted = `L${ln}: ${clipLine(lines[ln - 1] ?? '')}`
      if (totalChars + formatted.length + 1 > maxChars) {
        if (chunks.length > 0)
          chunks.push('...')
        return chunks.join('\n')
      }
      chunks.push(formatted)
      totalChars += formatted.length + 1
    }
  }
  return chunks.join('\n')
}

function decodeUtf8IfText(bytes: Buffer): string | undefined {
  if (bytes.includes(0))
    return undefined
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  }
  catch {
    return undefined
  }
}

function parseLsTreeZ(output: Buffer): { path: string, size: number }[] {
  const entries: { path: string, size: number }[] = []
  let offset = 0
  while (offset < output.length) {
    const nul = output.indexOf(0, offset)
    const slice = output.subarray(offset, nul === -1 ? output.length : nul)
    offset = nul === -1 ? output.length : nul + 1
    if (!slice.length)
      continue
    const tab = slice.indexOf(0x09)
    if (tab === -1)
      continue
    const meta = slice.subarray(0, tab).toString('ascii')
    const relPath = slice.subarray(tab + 1).toString('utf8')
    const match = /^(?:100644|100755) blob [a-f0-9]{40}\s+(\d+|-)$/u.exec(meta)
    if (!match || match[1] === '-')
      continue
    const size = Number(match[1])
    if (!Number.isSafeInteger(size) || size < 0)
      continue
    entries.push({ path: relPath, size })
  }
  return entries
}

function parseGrepZ(output: string, commit: string, codeFileSet: ReadonlySet<string>): { path: string, line: number }[] {
  const prefix = `${commit}:`
  const matches: { path: string, line: number }[] = []
  for (const row of output.split('\n')) {
    if (!row)
      continue
    const firstNul = row.indexOf('\0')
    if (firstNul === -1)
      continue
    const secondNul = row.indexOf('\0', firstNul + 1)
    if (secondNul === -1)
      continue
    const fileRef = row.slice(0, firstNul)
    if (!fileRef.startsWith(prefix))
      continue
    const relPath = fileRef.slice(prefix.length)
    if (!codeFileSet.has(relPath))
      continue
    const lineNum = Number(row.slice(firstNul + 1, secondNul))
    if (!Number.isInteger(lineNum) || lineNum < 1)
      continue
    matches.push({ path: relPath, line: lineNum })
  }
  return matches
}

function sanitizeSyncError(error: unknown): string {
  const msg = error instanceof Error ? error.message : 'sync_failed'
  if (msg.startsWith('仓库') || msg.startsWith('Git ') || msg.startsWith('环境变量') || msg.startsWith('找不到'))
    return msg
  const stderr = typeof (error as { stderr?: unknown } | null)?.stderr === 'string'
    ? String((error as { stderr: string }).stderr)
    : ''
  if (/Authentication failed|could not read Username|403|401/iu.test(stderr))
    return '仓库拉取鉴权失败，请检查私有仓库访问令牌环境变量配置。'
  if (/not found|does not appear to be a git repository|404/iu.test(stderr))
    return '无法访问仓库或目标分支，请检查地址与 ref。'
  if ((error as { killed?: boolean } | null)?.killed || /timed out|abort/iu.test(msg))
    return '仓库同步超时，请稍后重试。'
  return '仓库同步失败，请检查网络、Git 状态与仓库地址。'
}

function buildFilterSig(docsPaths: readonly string[], codePaths: readonly string[] | undefined, excludePaths: readonly string[] | undefined): string {
  return JSON.stringify({
    docsPaths: [...docsPaths],
    codePaths: codePaths ? [...codePaths] : null,
    excludePaths: excludePaths ? [...excludePaths] : null,
  })
}

function buildDocIndex(projectId: string, docFiles: readonly string[], docContents: Readonly<Record<string, string>>): { docChunks: DocChunk[], docFreq: Map<string, number> } {
  const docChunks: DocChunk[] = []
  const docFreq = new Map<string, number>()
  for (const relPath of docFiles) {
    if (docChunks.length >= MAX_CHUNKS_PER_PROJECT)
      break
    const raw = docContents[relPath]
    if (!raw)
      continue
    const chunks = chunkMarkdown(projectId, relPath, raw)
    for (const chunk of chunks) {
      if (docChunks.length >= MAX_CHUNKS_PER_PROJECT)
        break
      docChunks.push(chunk)
      for (const token of chunk.tokens.keys())
        docFreq.set(token, (docFreq.get(token) ?? 0) + 1)
    }
  }
  return { docChunks, docFreq }
}

function isValidGitHubCache(raw: unknown, projectId: string): raw is GitHubCacheDocument {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return false
  const row = raw as Record<string, unknown>
  return row.version === 1
    && row.projectId === projectId
    && typeof row.repository === 'string'
    && typeof row.commit === 'string'
    && COMMIT_SHA_RE.test(row.commit)
    && typeof row.syncedAt === 'number'
    && Number.isFinite(row.syncedAt)
    && typeof row.filterSig === 'string'
    && Array.isArray(row.docFiles)
    && row.docFiles.every(item => typeof item === 'string')
    && Array.isArray(row.codeFiles)
    && row.codeFiles.every(item => typeof item === 'string')
    && Boolean(row.blobShas && typeof row.blobShas === 'object' && !Array.isArray(row.blobShas))
    && Boolean(row.docContents && typeof row.docContents === 'object' && !Array.isArray(row.docContents))
}

function findSubstringHitLines(content: string, terms: readonly string[]): number[] {
  if (!terms.length)
    return []
  const lowerTerms = terms.map(term => term.toLowerCase())
  const lines = content.replace(/\r\n?/gu, '\n').split('\n')
  const hits: number[] = []
  for (let i = 0; i < lines.length && hits.length < 20; i++) {
    const lineLower = lines[i]!.toLowerCase()
    if (lowerTerms.some(term => lineLower.includes(term)))
      hits.push(i + 1)
  }
  return hits
}

async function readResponseBuffer(response: Response, maxBytes: number): Promise<Buffer | undefined> {
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => {})
    return undefined
  }
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer())
    return buf.length <= maxBytes ? buf : undefined
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return undefined
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks)
  }
  finally {
    reader.releaseLock()
  }
}

/** Bare-repository Git store supporting safe read-only sync, GitHub API fallback, doc indexing, and bounded grep/blob reads. */
export class ProjectQARepoStore {
  private readonly allowLocalRepos: boolean
  private readonly now: () => number
  private readonly env: NodeJS.ProcessEnv
  private readonly fetchImpl: typeof fetch
  private readonly emptyConfig: string
  private readonly emptyHooks: string

  constructor(
    readonly reposDir: string,
    options: { allowLocalRepos?: boolean, now?: () => number, env?: NodeJS.ProcessEnv, fetchImpl?: typeof fetch } = {},
  ) {
    this.allowLocalRepos = options.allowLocalRepos === true
    this.now = options.now ?? Date.now
    this.env = options.env ?? process.env
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.emptyConfig = join(reposDir, 'empty.gitconfig')
    this.emptyHooks = join(reposDir, 'empty-hooks')
  }

  private repoDir(projectId: string): string {
    if (!PROJECT_ID_RE.test(projectId))
      throw new Error('项目标识格式无效。')
    return join(this.reposDir, `${projectId}.git`)
  }

  private ghCachePath(projectId: string): string {
    if (!PROJECT_ID_RE.test(projectId))
      throw new Error('项目标识格式无效。')
    return join(this.reposDir, `${projectId}.gh-cache.json`)
  }

  private resolveProjectToken(project?: ProjectQAProjectConfig): string | undefined {
    if (!project?.tokenEnv || !TOKEN_ENV_RE.test(project.tokenEnv))
      return undefined
    const token = this.env[project.tokenEnv]
    if (!token || /[\r\n]/u.test(token))
      return undefined
    return token
  }

  private githubHeaders(project: ProjectQAProjectConfig | undefined, accept?: string): Record<string, string> {
    const headers: Record<string, string> = {
      'User-Agent': 'el-bot-project-qa',
      ...(accept ? { Accept: accept } : {}),
    }
    const token = this.resolveProjectToken(project)
    if (token)
      headers.Authorization = `Bearer ${token}`
    return headers
  }

  private async readGitHubCache(projectId: string): Promise<GitHubCacheDocument | undefined> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.ghCachePath(projectId), 'utf8'))
      return isValidGitHubCache(parsed, projectId) ? parsed : undefined
    }
    catch {
      return undefined
    }
  }

  private async writeGitHubCache(cache: GitHubCacheDocument): Promise<void> {
    await mkdir(this.reposDir, { recursive: true, mode: 0o700 })
    await chmod(this.reposDir, 0o700).catch(() => {})
    const target = this.ghCachePath(cache.projectId)
    const temp = `${target}.${randomUUID()}.tmp`
    try {
      await writeFile(temp, JSON.stringify(cache), { mode: 0o600, flag: 'wx' })
      await rename(temp, target)
      await chmod(target, 0o600).catch(() => {})
    }
    catch (error) {
      await unlink(temp).catch(() => {})
      throw error
    }
  }

  private snapshotFromGitHubCache(gh: { owner: string, repo: string }, cache: GitHubCacheDocument): ProjectRepoSnapshot {
    const { docChunks, docFreq } = buildDocIndex(cache.projectId, cache.docFiles, cache.docContents)
    return {
      projectId: cache.projectId,
      commit: cache.commit,
      syncedAt: cache.syncedAt,
      docFiles: cache.docFiles,
      codeFiles: cache.codeFiles,
      docFileSet: new Set(cache.docFiles),
      codeFileSet: new Set(cache.codeFiles),
      docChunks,
      docFreq,
      treeSummary: buildTreeSummary(cache.docFiles, cache.codeFiles),
      transport: 'github-api',
      github: {
        owner: gh.owner,
        repo: gh.repo,
        blobShas: cache.blobShas,
        codeBlobCache: new Map(),
      },
    }
  }

  private async fetchGitHubBlobText(
    gh: { owner: string, repo: string },
    sha: string,
    project: ProjectQAProjectConfig | undefined,
    maxBytes: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    if (!COMMIT_SHA_RE.test(sha))
      return undefined
    const reqSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs)
    const response = await this.fetchImpl(
      `https://api.github.com/repos/${gh.owner}/${gh.repo}/git/blobs/${sha}`,
      {
        headers: this.githubHeaders(project, 'application/vnd.github.raw+json'),
        signal: reqSignal,
      },
    )
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      return undefined
    }
    const bytes = await readResponseBuffer(response, maxBytes)
    if (!bytes)
      return undefined
    return decodeUtf8IfText(bytes)
  }

  private async syncViaGitHubApi(
    projectId: string,
    project: ProjectQAProjectConfig,
    gh: { owner: string, repo: string },
    signal?: AbortSignal,
  ): Promise<ProjectRepoSnapshot> {
    const ref = validateGitRef(project.ref ?? 'HEAD')
    const docsPaths = project.docsPaths?.length ? project.docsPaths : DEFAULT_DOCS_PATHS
    const codePaths = project.codePaths?.length ? project.codePaths : undefined
    const filterSig = buildFilterSig(docsPaths, codePaths, project.excludePaths)
    const makeSignal = (timeoutMs: number) => signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs)

    const commitRes = await this.fetchImpl(
      `https://api.github.com/repos/${gh.owner}/${gh.repo}/commits/${encodeURIComponent(ref)}`,
      {
        headers: this.githubHeaders(project, 'application/vnd.github.sha'),
        signal: makeSignal(GITHUB_API_COMMIT_TIMEOUT_MS),
      },
    )
    if (!commitRes.ok) {
      await commitRes.body?.cancel().catch(() => {})
      if (commitRes.status === 401)
        throw new GitHubApiError('仓库拉取鉴权失败，请检查私有仓库访问令牌环境变量配置。', false)
      if (commitRes.status === 404)
        throw new GitHubApiError('无法访问仓库或目标分支，请检查地址与 ref。', false)
      throw new GitHubApiError(`GitHub API 请求失败（HTTP ${commitRes.status}）。`, true)
    }
    const commit = (await commitRes.text()).trim()
    if (!COMMIT_SHA_RE.test(commit))
      throw new GitHubApiError('Git 提交哈希异常。', true)

    const prevCache = await this.readGitHubCache(projectId)
    if (prevCache && prevCache.commit === commit && prevCache.repository === project.repository && prevCache.filterSig === filterSig) {
      const updatedCache: GitHubCacheDocument = { ...prevCache, syncedAt: this.now() }
      await this.writeGitHubCache(updatedCache).catch(() => {})
      return this.snapshotFromGitHubCache(gh, updatedCache)
    }

    const treeRes = await this.fetchImpl(
      `https://api.github.com/repos/${gh.owner}/${gh.repo}/git/trees/${commit}?recursive=1`,
      {
        headers: this.githubHeaders(project, 'application/vnd.github+json'),
        signal: makeSignal(GITHUB_API_TREE_TIMEOUT_MS),
      },
    )
    if (!treeRes.ok) {
      await treeRes.body?.cancel().catch(() => {})
      if (treeRes.status === 401)
        throw new GitHubApiError('仓库拉取鉴权失败，请检查私有仓库访问令牌环境变量配置。', false)
      if (treeRes.status === 404)
        throw new GitHubApiError('无法访问仓库或目标分支，请检查地址与 ref。', false)
      throw new GitHubApiError(`GitHub 文件树请求失败（HTTP ${treeRes.status}）。`, true)
    }
    const treeData = await treeRes.json() as { tree?: unknown[] }
    if (!Array.isArray(treeData?.tree))
      throw new GitHubApiError('GitHub 文件树响应格式无效。', true)

    const docEntries: { path: string, size: number, sha: string }[] = []
    const codeFiles: string[] = []
    const blobShas: Record<string, string> = {}

    for (const rawEntry of treeData.tree) {
      if (!rawEntry || typeof rawEntry !== 'object')
        continue
      const entry = rawEntry as { path?: unknown, mode?: unknown, type?: unknown, sha?: unknown, size?: unknown }
      if (entry.type !== 'blob' || (entry.mode !== '100644' && entry.mode !== '100755'))
        continue
      if (typeof entry.path !== 'string' || typeof entry.sha !== 'string' || !COMMIT_SHA_RE.test(entry.sha))
        continue
      const size = typeof entry.size === 'number' && Number.isSafeInteger(entry.size) && entry.size >= 0 ? entry.size : -1
      if (size < 0 || isSensitiveOrExcludedPath(entry.path, project.excludePaths))
        continue
      const isDoc = isDocCandidate(entry.path, docsPaths)
      let included = false
      if (isDoc && size <= MAX_DOC_FILE_BYTES) {
        docEntries.push({ path: entry.path, size, sha: entry.sha })
        included = true
      }
      const inCodeScope = codePaths
        ? codePaths.some(rule => matchesPathRule(entry.path as string, rule))
        : !isDoc && !isContributorMetaDoc(entry.path)
      if (inCodeScope && size <= MAX_CODE_FILE_BYTES) {
        codeFiles.push(entry.path)
        included = true
      }
      if (included)
        blobShas[entry.path] = entry.sha
    }

    docEntries.sort((a, b) => {
      const pa = docPriority(a.path)
      const pb = docPriority(b.path)
      if (pa !== pb)
        return pa - pb
      const da = a.path.split('/').length
      const db = b.path.split('/').length
      if (da !== db)
        return da - db
      if (a.path.length !== b.path.length)
        return a.path.length - b.path.length
      return a.path.localeCompare(b.path)
    })

    const maxDocs = this.resolveProjectToken(project) ? MAX_DOC_FILES : GITHUB_UNAUTH_MAX_DOC_FILES
    const selectedDocs = docEntries.slice(0, maxDocs)
    const prevBySha = new Map<string, string>()
    if (prevCache) {
      for (const [path, sha] of Object.entries(prevCache.blobShas)) {
        const content = prevCache.docContents[path]
        if (typeof content === 'string' && COMMIT_SHA_RE.test(sha))
          prevBySha.set(sha, content)
      }
    }

    const docContents: Record<string, string> = {}
    let nextIndex = 0
    const worker = async () => {
      while (nextIndex < selectedDocs.length && !signal?.aborted) {
        const item = selectedDocs[nextIndex++]!
        const reused = prevBySha.get(item.sha)
        if (reused !== undefined) {
          docContents[item.path] = reused
          continue
        }
        try {
          const text = await this.fetchGitHubBlobText(gh, item.sha, project, MAX_DOC_FILE_BYTES, GITHUB_API_BLOB_TIMEOUT_MS, signal)
          if (text)
            docContents[item.path] = redactSensitiveText(text)
        }
        catch {
          // Skip individual failed doc blobs while preserving the rest of the snapshot.
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(GITHUB_BLOB_CONCURRENCY, selectedDocs.length) }, () => worker()))

    const docFiles = selectedDocs.map(item => item.path)
    const selectedSet = new Set(docFiles)
    const codeSet = new Set(codeFiles)
    const filteredBlobShas: Record<string, string> = {}
    for (const [path, sha] of Object.entries(blobShas)) {
      if (selectedSet.has(path) || codeSet.has(path))
        filteredBlobShas[path] = sha
    }

    const cache: GitHubCacheDocument = {
      version: 1,
      projectId,
      repository: project.repository,
      commit,
      syncedAt: this.now(),
      filterSig,
      docFiles,
      codeFiles,
      blobShas: filteredBlobShas,
      docContents,
    }
    await this.writeGitHubCache(cache)
    return this.snapshotFromGitHubCache(gh, cache)
  }

  private async ensureBase(): Promise<void> {
    await mkdir(this.reposDir, { recursive: true, mode: 0o700 })
    await chmod(this.reposDir, 0o700).catch(() => {})
    await mkdir(this.emptyHooks, { recursive: true, mode: 0o700 })
    await writeFile(this.emptyConfig, '', { mode: 0o600 }).catch(() => {})
  }

  private gitBaseArgs(): string[] {
    return [
      '-c',
      `core.hooksPath=${this.emptyHooks}`,
      '-c',
      'credential.helper=',
      '-c',
      'protocol.ext.allow=never',
      '-c',
      `protocol.file.allow=${this.allowLocalRepos ? 'always' : 'never'}`,
    ]
  }

  private gitEnv(project?: ProjectQAProjectConfig): NodeJS.ProcessEnv {
    const base: NodeJS.ProcessEnv = {
      PATH: this.env.PATH,
      SystemRoot: this.env.SystemRoot,
      TMPDIR: this.env.TMPDIR,
      LC_ALL: 'C',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: this.emptyConfig,
      GIT_TERMINAL_PROMPT: '0',
    }
    if (project?.tokenEnv && TOKEN_ENV_RE.test(project.tokenEnv) && project.repository.startsWith('https://')) {
      const token = this.env[project.tokenEnv]
      if (token && !/[\r\n]/u.test(token)) {
        const origin = new URL(project.repository).origin
        const encoded = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64')
        base.GIT_CONFIG_COUNT = '1'
        base.GIT_CONFIG_KEY_0 = `http.${origin}/.extraheader`
        base.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${encoded}`
      }
    }
    return base
  }

  private async gitText(cwd: string, args: string[], options: { timeout?: number, maxBuffer?: number, project?: ProjectQAProjectConfig, signal?: AbortSignal } = {}): Promise<string> {
    const { stdout } = await execute('git', [...this.gitBaseArgs(), ...args], {
      cwd,
      env: this.gitEnv(options.project),
      timeout: options.timeout ?? GIT_CMD_TIMEOUT_MS,
      maxBuffer: options.maxBuffer ?? 256 * 1024,
      encoding: 'utf8',
      signal: options.signal,
    })
    return stdout
  }

  private async gitBuffer(cwd: string, args: string[], options: { timeout?: number, maxBuffer?: number, signal?: AbortSignal } = {}): Promise<Buffer> {
    const { stdout } = await execute('git', [...this.gitBaseArgs(), ...args], {
      cwd,
      env: this.gitEnv(),
      timeout: options.timeout ?? GIT_CMD_TIMEOUT_MS,
      maxBuffer: options.maxBuffer ?? MAX_DOC_FILE_BYTES + 1024,
      encoding: 'buffer',
      signal: options.signal,
    })
    return stdout
  }

  /** Fetch the latest shallow commit via GitHub API (preferred for GitHub URLs) or bare Git repository. */
  async sync(projectId: string, project: ProjectQAProjectConfig, signal?: AbortSignal): Promise<ProjectRepoSnapshot> {
    const repository = validateProjectRepoUrl(project.repository, this.allowLocalRepos)
    const ref = validateGitRef(project.ref ?? 'HEAD')
    if (project.tokenEnv && !TOKEN_ENV_RE.test(project.tokenEnv))
      throw new Error('环境变量名不符合允许范围。')
    const normalizedProject: ProjectQAProjectConfig = { ...project, repository, ref }
    const gh = parseGitHubRepo(repository)
    let fetchTimeoutMs = FETCH_TIMEOUT_MS
    if (gh) {
      try {
        return await this.syncViaGitHubApi(projectId, normalizedProject, gh, signal)
      }
      catch (error) {
        if (error instanceof GitHubApiError && !error.allowFallback)
          throw new Error(error.message)
        if (signal?.aborted)
          throw new Error(sanitizeSyncError(error))
        fetchTimeoutMs = GITHUB_FALLBACK_FETCH_TIMEOUT_MS
      }
    }
    await this.ensureBase()
    const repoDir = this.repoDir(projectId)
    await mkdir(repoDir, { recursive: true, mode: 0o700 })
    await chmod(repoDir, 0o700).catch(() => {})
    try {
      const hasHead = await stat(join(repoDir, 'HEAD')).then(s => s.isFile()).catch(() => false)
      if (!hasHead)
        await this.gitText(repoDir, ['init', '--bare', '--quiet'], { signal })
      await this.gitText(repoDir, ['fetch', '--quiet', '--depth=1', '--no-tags', '--', repository, ref], {
        timeout: fetchTimeoutMs,
        project: normalizedProject,
        signal,
      })
      const commit = (await this.gitText(repoDir, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'], { signal })).trim()
      if (!COMMIT_SHA_RE.test(commit))
        throw new Error('Git 提交哈希异常。')
      return await this.buildSnapshot(projectId, repoDir, commit, normalizedProject, this.now(), signal)
    }
    catch (error) {
      throw new Error(sanitizeSyncError(error))
    }
  }

  /** Rebuild an in-memory snapshot from a cached bare repository or GitHub API cache without network access. */
  async loadCached(projectId: string, project: ProjectQAProjectConfig): Promise<ProjectRepoSnapshot | undefined> {
    if (!PROJECT_ID_RE.test(projectId))
      return undefined
    const repoDir = this.repoDir(projectId)
    const headStat = await stat(join(repoDir, 'HEAD')).catch(() => undefined)
    if (headStat?.isFile()) {
      try {
        await this.ensureBase()
        const commit = (await this.gitText(repoDir, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'])).trim()
        if (COMMIT_SHA_RE.test(commit)) {
          const fetchHeadStat = await stat(join(repoDir, 'FETCH_HEAD')).catch(() => undefined)
          return await this.buildSnapshot(projectId, repoDir, commit, project, fetchHeadStat?.mtimeMs ?? this.now())
        }
      }
      catch {
        // Fall through to GitHub API cache if bare repo cache is unavailable.
      }
    }
    const gh = parseGitHubRepo(project.repository)
    if (gh) {
      const ghCache = await this.readGitHubCache(projectId)
      if (ghCache && ghCache.repository === project.repository)
        return this.snapshotFromGitHubCache(gh, ghCache)
    }
    return undefined
  }

  /** Delete the local bare repository and GitHub API cache for a removed project. */
  async remove(projectId: string): Promise<void> {
    if (!PROJECT_ID_RE.test(projectId))
      return
    await rm(this.repoDir(projectId), { recursive: true, force: true })
    await rm(this.ghCachePath(projectId), { force: true })
  }

  private async buildSnapshot(
    projectId: string,
    repoDir: string,
    commit: string,
    project: ProjectQAProjectConfig,
    syncedAt: number,
    signal?: AbortSignal,
  ): Promise<ProjectRepoSnapshot> {
    const rawTree = await this.gitBuffer(repoDir, ['ls-tree', '-r', '-l', '--full-tree', '-z', commit], {
      maxBuffer: LS_TREE_MAX_BUFFER,
      signal,
    })
    const entries = parseLsTreeZ(rawTree)
    const docsPaths = project.docsPaths?.length ? project.docsPaths : DEFAULT_DOCS_PATHS
    const codePaths = project.codePaths?.length ? project.codePaths : undefined

    const docEntries: { path: string, size: number }[] = []
    const codeFiles: string[] = []
    for (const entry of entries) {
      if (isSensitiveOrExcludedPath(entry.path, project.excludePaths))
        continue
      const isDoc = isDocCandidate(entry.path, docsPaths)
      if (isDoc && entry.size <= MAX_DOC_FILE_BYTES)
        docEntries.push(entry)
      const inCodeScope = codePaths
        ? codePaths.some(rule => matchesPathRule(entry.path, rule))
        : !isDoc && !isContributorMetaDoc(entry.path)
      if (inCodeScope && entry.size <= MAX_CODE_FILE_BYTES)
        codeFiles.push(entry.path)
    }

    docEntries.sort((a, b) => {
      const pa = docPriority(a.path)
      const pb = docPriority(b.path)
      if (pa !== pb)
        return pa - pb
      const da = a.path.split('/').length
      const db = b.path.split('/').length
      if (da !== db)
        return da - db
      if (a.path.length !== b.path.length)
        return a.path.length - b.path.length
      return a.path.localeCompare(b.path)
    })
    const selectedDocs = docEntries.slice(0, MAX_DOC_FILES).map(entry => entry.path)
    const docChunks: DocChunk[] = []
    const docFreq = new Map<string, number>()

    for (const relPath of selectedDocs) {
      if (docChunks.length >= MAX_CHUNKS_PER_PROJECT || signal?.aborted)
        break
      let bytes: Buffer
      try {
        bytes = await this.gitBuffer(repoDir, ['cat-file', 'blob', `${commit}:${relPath}`], {
          maxBuffer: MAX_DOC_FILE_BYTES + 1024,
          signal,
        })
      }
      catch {
        continue
      }
      const rawText = decodeUtf8IfText(bytes)
      if (!rawText)
        continue
      const redacted = redactSensitiveText(rawText)
      const chunks = chunkMarkdown(projectId, relPath, redacted)
      for (const chunk of chunks) {
        if (docChunks.length >= MAX_CHUNKS_PER_PROJECT)
          break
        docChunks.push(chunk)
        for (const token of chunk.tokens.keys())
          docFreq.set(token, (docFreq.get(token) ?? 0) + 1)
      }
    }

    return {
      projectId,
      commit,
      syncedAt,
      docFiles: selectedDocs,
      codeFiles,
      docFileSet: new Set(selectedDocs),
      codeFileSet: new Set(codeFiles),
      docChunks,
      docFreq,
      treeSummary: buildTreeSummary(selectedDocs, codeFiles),
    }
  }

  /** Run bounded fixed-string search and read redacted line windows strictly from allowed blobs. */
  async searchCode(
    projectId: string,
    snapshot: ProjectRepoSnapshot,
    terms: readonly string[],
    candidateFiles: readonly string[] = [],
    signal?: AbortSignal,
    options: { codePaths?: readonly string[], maxTotalChars?: number, project?: ProjectQAProjectConfig } = {},
  ): Promise<CodeExcerpt[]> {
    if (!PROJECT_ID_RE.test(projectId) || !COMMIT_SHA_RE.test(snapshot.commit) || !snapshot.codeFiles.length)
      return []
    if (snapshot.transport === 'github-api' && snapshot.github)
      return this.searchCodeViaGitHubApi(projectId, snapshot, snapshot.github, terms, candidateFiles, signal, options)
    const repoDir = this.repoDir(projectId)
    const maxTotalChars = options.maxTotalChars ?? MAX_CODE_TOTAL_CHARS
    const fileHits = new Map<string, { lines: number[], terms: Set<string>, candidateBoost: number }>()

    const ensureFile = (relPath: string) => {
      let row = fileHits.get(relPath)
      if (!row) {
        row = { lines: [], terms: new Set(), candidateBoost: 0 }
        fileHits.set(relPath, row)
      }
      return row
    }

    for (const rawFile of candidateFiles) {
      if (typeof rawFile !== 'string')
        continue
      const normalized = rawFile.replace(/^\.\//u, '').trim()
      if (snapshot.codeFileSet.has(normalized))
        ensureFile(normalized).candidateBoost = 3
    }

    const cleanTerms = [...new Set(terms.map(sanitizeGrepTerm).filter((t): t is string => Boolean(t)))].slice(0, MAX_GREP_TERMS)
    const pathSpecs = options.codePaths?.length && options.codePaths.length <= 16 ? ['--', ...options.codePaths] : []

    for (const term of cleanTerms) {
      if (signal?.aborted)
        break
      try {
        const stdout = await this.gitText(
          repoDir,
          ['grep', '-n', '-I', '-F', '--max-count=5', '-z', '-e', term, snapshot.commit, ...pathSpecs],
          { timeout: GREP_TIMEOUT_MS, maxBuffer: GREP_MAX_BUFFER, signal },
        )
        for (const match of parseGrepZ(stdout, snapshot.commit, snapshot.codeFileSet)) {
          const row = ensureFile(match.path)
          row.lines.push(match.line)
          row.terms.add(term.toLowerCase())
        }
      }
      catch (error) {
        const exitCode = (error as { code?: unknown } | null)?.code
        // git grep exits with status 1 when no lines match.
        if (exitCode === 1)
          continue
        if (signal?.aborted)
          break
      }
    }

    const ranked = [...fileHits.entries()]
      .sort((a, b) => {
        const scoreA = a[1].candidateBoost + a[1].terms.size * 2 + Math.min(a[1].lines.length, 5)
        const scoreB = b[1].candidateBoost + b[1].terms.size * 2 + Math.min(b[1].lines.length, 5)
        return scoreB - scoreA || a[0].localeCompare(b[0])
      })
      .slice(0, MAX_SELECTED_CODE_FILES)

    const excerpts: CodeExcerpt[] = []
    let usedChars = 0
    for (const [relPath, meta] of ranked) {
      if (signal?.aborted || usedChars >= maxTotalChars)
        break
      let bytes: Buffer
      try {
        bytes = await this.gitBuffer(repoDir, ['cat-file', 'blob', `${snapshot.commit}:${relPath}`], {
          maxBuffer: MAX_CODE_FILE_BYTES + 1024,
          signal,
        })
      }
      catch {
        continue
      }
      const rawText = decodeUtf8IfText(bytes)
      if (!rawText)
        continue
      const budget = Math.min(MAX_CODE_EXCERPT_CHARS, maxTotalChars - usedChars)
      const windowed = extractLineWindows(rawText, meta.lines, budget)
      const content = redactSensitiveText(windowed).trim()
      if (!content)
        continue
      excerpts.push({
        projectId,
        path: relPath,
        content,
        hitCount: meta.lines.length,
        distinctTerms: meta.terms.size,
      })
      usedChars += content.length + relPath.length + 32
    }
    return excerpts
  }

  private async searchCodeViaGitHubApi(
    projectId: string,
    snapshot: ProjectRepoSnapshot,
    gh: GitHubRepoSnapshotMeta,
    terms: readonly string[],
    candidateFiles: readonly string[],
    signal?: AbortSignal,
    options: { maxTotalChars?: number, project?: ProjectQAProjectConfig } = {},
  ): Promise<CodeExcerpt[]> {
    const maxTotalChars = options.maxTotalChars ?? MAX_CODE_TOTAL_CHARS
    const cleanTerms = [...new Set(terms.map(sanitizeGrepTerm).filter((t): t is string => Boolean(t)))].slice(0, MAX_GREP_TERMS)
    const lowerTerms = cleanTerms.map(t => t.toLowerCase())
    const scores = new Map<string, number>()
    const bump = (relPath: string, delta: number) => {
      scores.set(relPath, (scores.get(relPath) ?? 0) + delta)
    }

    for (const rawFile of candidateFiles) {
      if (typeof rawFile !== 'string')
        continue
      const normalized = rawFile.replace(/^\.\//u, '').trim()
      if (snapshot.codeFileSet.has(normalized))
        bump(normalized, 5)
    }

    if (lowerTerms.length > 0) {
      for (const relPath of snapshot.codeFiles) {
        const lowerPath = relPath.toLowerCase()
        for (const term of lowerTerms) {
          if (lowerPath.includes(term))
            bump(relPath, 2)
        }
      }
    }

    if (scores.size < 2 && cleanTerms.length > 0 && !signal?.aborted) {
      try {
        const query = `${cleanTerms[0]} repo:${gh.owner}/${gh.repo}`
        const searchSignal = signal
          ? AbortSignal.any([signal, AbortSignal.timeout(GITHUB_API_CODE_SEARCH_TIMEOUT_MS)])
          : AbortSignal.timeout(GITHUB_API_CODE_SEARCH_TIMEOUT_MS)
        const response = await this.fetchImpl(
          `https://api.github.com/search/code?q=${encodeURIComponent(query)}&per_page=5`,
          {
            headers: this.githubHeaders(options.project, 'application/vnd.github+json'),
            signal: searchSignal,
          },
        )
        if (response.ok) {
          const data = await response.json() as { items?: unknown[] }
          if (Array.isArray(data?.items)) {
            for (const item of data.items) {
              const path = (item as { path?: unknown } | null)?.path
              if (typeof path === 'string' && snapshot.codeFileSet.has(path))
                bump(path, 4)
            }
          }
        }
        else {
          await response.body?.cancel().catch(() => {})
        }
      }
      catch {
        // Ignore unauthenticated/rate-limited/unavailable GitHub Code Search errors.
      }
    }

    const ranked = [...scores.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, MAX_SELECTED_CODE_FILES)

    const excerpts: CodeExcerpt[] = []
    let usedChars = 0
    for (const [relPath] of ranked) {
      if (signal?.aborted || usedChars >= maxTotalChars)
        break
      const sha = gh.blobShas[relPath]
      if (!sha)
        continue
      let rawText = gh.codeBlobCache.get(relPath)
      if (rawText === undefined) {
        try {
          rawText = await this.fetchGitHubBlobText(gh, sha, options.project, MAX_CODE_FILE_BYTES, GITHUB_API_CODE_BLOB_TIMEOUT_MS, signal)
        }
        catch {
          continue
        }
        if (rawText !== undefined) {
          if (gh.codeBlobCache.size >= GITHUB_MAX_CODE_BLOB_CACHE) {
            const oldestKey = gh.codeBlobCache.keys().next().value
            if (oldestKey !== undefined)
              gh.codeBlobCache.delete(oldestKey)
          }
          gh.codeBlobCache.set(relPath, rawText)
        }
      }
      if (!rawText)
        continue
      const hitLines = findSubstringHitLines(rawText, cleanTerms)
      const budget = Math.min(MAX_CODE_EXCERPT_CHARS, maxTotalChars - usedChars)
      const windowed = extractLineWindows(rawText, hitLines, budget)
      const content = redactSensitiveText(windowed).trim()
      if (!content)
        continue
      const lowerContent = rawText.toLowerCase()
      const distinctTerms = lowerTerms.filter(t => lowerContent.includes(t)).length
      excerpts.push({
        projectId,
        path: relPath,
        content,
        hitCount: hitLines.length,
        distinctTerms,
      })
      usedChars += content.length + relPath.length + 32
    }
    return excerpts
  }
}
