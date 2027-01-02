import type { FeishuDraft, FeishuStoredDraft } from './types'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const DRAFT_TTL_MS = 24 * 60 * 60 * 1000
const MAX_DRAFTS = 100
const MAX_SEEN = 500

export interface FeishuSecrets {
  appSecret?: string
  githubToken?: string
  githubAppId?: string
  githubAppInstallationId?: string
  githubAppPrivateKey?: string
  todoBinding?: string
  imageUploadToken?: string
}

interface StoreSnapshot {
  version: 1
  seen: string[]
  drafts: FeishuStoredDraft[]
}

export interface FeishuDraftStore {
  load: () => Promise<void>
  markSeen: (key: string) => Promise<boolean>
  put: (draft: FeishuDraft) => Promise<void>
  get: (id: string) => FeishuStoredDraft | undefined
  update: (id: string, patch: Partial<Omit<FeishuStoredDraft, 'id' | 'createdAt'>>) => Promise<FeishuStoredDraft | undefined>
}

export function feishuStateDir(profileDirectory: string): string {
  return join(profileDirectory, 'el-bot-feishu')
}

function stripImages(draft: FeishuDraft): FeishuStoredDraft {
  const { imageAssets: _ignored, ...stored } = draft
  return stored
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function toIdString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0)
    return value.trim()
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
    return String(value)
  return undefined
}

/** Load optional secrets from `<profileDirectory>/el-bot-feishu/secrets.json` and `github-app.pem` without logging values. */
export async function loadFeishuSecrets(profileDirectory: string): Promise<FeishuSecrets> {
  const dir = feishuStateDir(profileDirectory)
  const secrets: FeishuSecrets = {}
  try {
    const raw = JSON.parse(await readFile(join(dir, 'secrets.json'), 'utf8')) as Record<string, unknown>
    if (isNonEmptyString(raw.appSecret))
      secrets.appSecret = raw.appSecret.trim()
    if (isNonEmptyString(raw.githubToken))
      secrets.githubToken = raw.githubToken.trim()
    const appId = toIdString(raw.githubAppId)
    if (appId)
      secrets.githubAppId = appId
    const installationId = toIdString(raw.githubAppInstallationId)
    if (installationId)
      secrets.githubAppInstallationId = installationId
    if (isNonEmptyString(raw.githubAppPrivateKey))
      secrets.githubAppPrivateKey = raw.githubAppPrivateKey.trim()
    if (isNonEmptyString(raw.todoBinding))
      secrets.todoBinding = raw.todoBinding.trim()
    if (isNonEmptyString(raw.imageUploadToken))
      secrets.imageUploadToken = raw.imageUploadToken.trim()
  }
  catch {
    // Missing or unreadable secrets.json falls through to optional PEM lookup.
  }

  if (!secrets.githubAppPrivateKey) {
    try {
      const pem = (await readFile(join(dir, 'github-app.pem'), 'utf8')).trim()
      if (pem)
        secrets.githubAppPrivateKey = pem
    }
    catch {
      // Optional GitHub App private key file not present.
    }
  }
  return secrets
}

/** Atomic, bounded local store for Feishu drafts and event deduplication. */
export function createFeishuDraftStore(profileDirectory: string, now: () => number = Date.now): FeishuDraftStore {
  const dir = feishuStateDir(profileDirectory)
  const filePath = join(dir, 'drafts.json')
  let loaded = false
  let seen: string[] = []
  let seenSet = new Set<string>()
  let drafts = new Map<string, FeishuStoredDraft>()
  let writeChain = Promise.resolve()

  function prune(): void {
    const cutoff = now() - DRAFT_TTL_MS
    const kept = [...drafts.values()]
      .filter(d => d.createdAt >= cutoff)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, MAX_DRAFTS)
    drafts = new Map(kept.map(d => [d.id, d]))
    if (seen.length > MAX_SEEN) {
      seen = seen.slice(seen.length - MAX_SEEN)
      seenSet = new Set(seen)
    }
  }

  async function ensureLoaded(): Promise<void> {
    if (loaded)
      return
    loaded = true
    try {
      const parsed = JSON.parse(await readFile(filePath, 'utf8')) as Partial<StoreSnapshot>
      if (Array.isArray(parsed.seen)) {
        seen = parsed.seen.filter((v): v is string => typeof v === 'string' && v.length > 0).slice(-MAX_SEEN)
        seenSet = new Set(seen)
      }
      if (Array.isArray(parsed.drafts)) {
        drafts = new Map(
          parsed.drafts
            .filter((d): d is FeishuStoredDraft => !!d && typeof d.id === 'string' && typeof d.createdAt === 'number')
            .map(d => [d.id, d]),
        )
      }
      prune()
    }
    catch {
      seen = []
      seenSet = new Set()
      drafts = new Map()
    }
  }

  async function persist(): Promise<void> {
    prune()
    const payload: StoreSnapshot = {
      version: 1,
      seen,
      drafts: [...drafts.values()],
    }
    const work = async () => {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const tmp = `${filePath}.${randomUUID()}.tmp`
      await writeFile(tmp, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 })
      await rename(tmp, filePath)
    }
    writeChain = writeChain.then(work, work)
    await writeChain
  }

  return {
    async load() {
      await ensureLoaded()
    },
    async markSeen(key: string) {
      await ensureLoaded()
      const normalized = key.trim()
      if (!normalized)
        return true
      if (seenSet.has(normalized))
        return false
      seen.push(normalized)
      seenSet.add(normalized)
      await persist()
      return true
    },
    async put(draft: FeishuDraft) {
      await ensureLoaded()
      drafts.set(draft.id, stripImages(draft))
      await persist()
    },
    get(id: string) {
      prune()
      return drafts.get(id)
    },
    async update(id: string, patch: Partial<Omit<FeishuStoredDraft, 'id' | 'createdAt'>>) {
      await ensureLoaded()
      const current = drafts.get(id)
      if (!current)
        return undefined
      const updated: FeishuStoredDraft = {
        ...current,
        ...patch,
        id: current.id,
        createdAt: current.createdAt,
        updatedAt: now(),
      }
      drafts.set(id, updated)
      await persist()
      return updated
    },
  }
}
