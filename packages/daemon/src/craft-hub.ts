import type { CraftHubProjectInfo, CraftHubSyncResult, ExecutorType, ProjectMapping, RoutingConfig } from './types'
import { createHash, randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'

interface RawCraftHubProject {
  id?: unknown
  name?: unknown
  path?: unknown
  trust?: unknown
  addedAt?: unknown
  [key: string]: unknown
}

export interface CraftHubLocationOptions {
  dataDir?: string
  env?: NodeJS.ProcessEnv
  home?: string
  platform?: NodeJS.Platform
}

export interface SyncCraftHubOptions extends CraftHubLocationOptions {
  routing: RoutingConfig
  direction?: 'import' | 'export' | 'both'
  trustedOnly?: boolean
  defaultExecutor?: ExecutorType
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  }
  catch {
    return false
  }
}

/** Resolve the active Craft Hub runtime data directory across macOS Native, desktop, Windows, and Linux. */
export async function resolveCraftHubDataDir(options: CraftHubLocationOptions = {}): Promise<string> {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  const platform = options.platform ?? process.platform
  if (options.dataDir?.trim())
    return resolve(options.dataDir.trim())
  if (env.CRAFT_HUB_DATA_DIR?.trim())
    return resolve(env.CRAFT_HUB_DATA_DIR.trim())

  if (platform === 'darwin') {
    const nativeRuntimeDir = join(home, 'Library', 'Application Support', 'Craft Hub Native', 'runtime')
    if (await fileExists(join(nativeRuntimeDir, 'projects.json')))
      return nativeRuntimeDir
    return join(home, 'Library', 'Application Support', 'Craft Hub')
  }
  if (platform === 'win32')
    return join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Craft Hub')
  return join(env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'craft-hub')
}

export function toSafeProjectSlug(rawName: string, taken: Set<string>): string {
  const base = rawName
    .trim()
    .toLowerCase()
    .replace(/[^\w.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56) || 'project'
  if (!taken.has(base)) {
    taken.add(base)
    return base
  }
  let suffix = 2
  while (taken.has(`${base}-${suffix}`))
    suffix += 1
  const unique = `${base.slice(0, 56 - String(suffix).length - 1)}-${suffix}`
  taken.add(unique)
  return unique
}

export async function canonicalizeLocalPath(rawPath: string, home = homedir()): Promise<string> {
  const expanded = rawPath === '~'
    ? home
    : rawPath.startsWith('~/')
      ? join(home, rawPath.slice(2))
      : resolve(rawPath)
  try {
    return await realpath(expanded)
  }
  catch {
    return expanded
  }
}

/** Extract the normalized repository suffix after `/repos/` for matching local and SSH mirrors. */
export function extractRepoTail(rawPath: string): string | undefined {
  const normalized = rawPath.replace(/\\/g, '/').replace(/\/+$/, '')
  const marker = '/repos/'
  const idx = normalized.toLowerCase().indexOf(marker)
  if (idx < 0)
    return undefined
  const tail = normalized.slice(idx + marker.length).trim().toLowerCase()
  return tail || undefined
}

function isSshProject(project: ProjectMapping): boolean {
  return project.executor === 'ssh' || Boolean(project.sshHost) || project.path.startsWith('~/')
}

function normalizeWorkItemUrl(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      return undefined
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '').toLowerCase()
  }
  catch {
    return undefined
  }
}

async function readProjectsFile(projectsFile: string): Promise<{ available: boolean, records: RawCraftHubProject[] }> {
  let raw: string
  try {
    raw = await readFile(projectsFile, 'utf8')
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { available: false, records: [] }
    throw error
  }
  const parsed = JSON.parse(raw) as unknown
  if (!Array.isArray(parsed))
    return { available: false, records: [] }
  return { available: true, records: parsed.filter((item): item is RawCraftHubProject => typeof item === 'object' && item !== null) }
}

async function writeProjectsFileAtomic(projectsFile: string, records: RawCraftHubProject[]): Promise<void> {
  await mkdir(resolve(projectsFile, '..'), { recursive: true, mode: 0o700 })
  const tmp = `${projectsFile}.${randomBytes(6).toString('hex')}.tmp`
  await writeFile(tmp, `${JSON.stringify(records, null, 2)}\n`, { mode: 0o600 })
  await chmod(tmp, 0o600)
  await rename(tmp, projectsFile)
}

async function buildBindingIndex(projects: readonly ProjectMapping[], home: string): Promise<{
  byCanonicalPath: Map<string, string>
  byRepoTail: Map<string, string>
}> {
  const byCanonicalPath = new Map<string, string>()
  const byRepoTail = new Map<string, string>()
  for (const project of projects) {
    const tail = extractRepoTail(project.path)
    if (tail && !byRepoTail.has(tail))
      byRepoTail.set(tail, project.name)
    if (!isSshProject(project) && isAbsolute(project.path)) {
      const canonical = await canonicalizeLocalPath(project.path, home)
      if (!byCanonicalPath.has(canonical))
        byCanonicalPath.set(canonical, project.name)
    }
  }
  return { byCanonicalPath, byRepoTail }
}

/** Read Craft Hub projects and annotate whether each directory is already bound in el-bot routing. */
export async function listCraftHubProjects(
  routing: RoutingConfig,
  options: CraftHubLocationOptions = {},
): Promise<{ available: boolean, dataDir: string, projectsFile: string, projects: CraftHubProjectInfo[] }> {
  const home = options.home ?? homedir()
  const dataDir = await resolveCraftHubDataDir(options)
  const projectsFile = join(dataDir, 'projects.json')
  const { available, records } = await readProjectsFile(projectsFile)
  if (!available)
    return { available: false, dataDir, projectsFile, projects: [] }

  const { byCanonicalPath, byRepoTail } = await buildBindingIndex(routing.projects, home)
  const projects: CraftHubProjectInfo[] = []
  for (const record of records) {
    const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : ''
    const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : ''
    const rawPath = typeof record.path === 'string' && record.path.trim() ? record.path.trim() : ''
    const trust = record.trust === 'trusted' ? 'trusted' : 'untrusted'
    if (!id || !name || !rawPath)
      continue
    const canonical = await canonicalizeLocalPath(rawPath, home)
    const tail = extractRepoTail(canonical)
    const boundProjectName = byCanonicalPath.get(canonical) ?? (tail ? byRepoTail.get(tail) : undefined)
    projects.push({
      id,
      name,
      path: canonical,
      trust,
      ...(typeof record.addedAt === 'string' && record.addedAt.trim() ? { addedAt: record.addedAt.trim() } : {}),
      alreadyBound: Boolean(boundProjectName),
      ...(boundProjectName ? { boundProjectName } : {}),
    })
  }
  return { available: true, dataDir, projectsFile, projects }
}

/**
 * Bidirectionally synchronize project bindings between Craft Hub and el-bot routing.
 * Exported local directories always enter Craft Hub as `trust: "untrusted"`.
 * Existing Craft Hub records and trust states are never overwritten.
 */
export async function syncProjectsWithCraftHub(options: SyncCraftHubOptions): Promise<{
  routing: RoutingConfig
  summary: CraftHubSyncResult
}> {
  const home = options.home ?? homedir()
  const direction = options.direction ?? 'both'
  const trustedOnly = options.trustedOnly ?? true
  const defaultExecutor = options.defaultExecutor ?? 'local'
  const dataDir = await resolveCraftHubDataDir(options)
  const projectsFile = join(dataDir, 'projects.json')
  const { available, records } = await readProjectsFile(projectsFile)

  const nextRouting: RoutingConfig = structuredClone(options.routing)
  const imported: Array<{ name: string, path: string }> = []
  const exported: Array<{ name: string, path: string }> = []
  const skipped: Array<{ name: string, path: string, reason: string }> = []

  if (direction === 'import' || direction === 'both') {
    if (available) {
      const takenNames = new Set(nextRouting.projects.map(project => project.name))
      const { byCanonicalPath, byRepoTail } = await buildBindingIndex(nextRouting.projects, home)
      for (const record of records) {
        const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : ''
        const rawPath = typeof record.path === 'string' && record.path.trim() ? record.path.trim() : ''
        const trust = record.trust === 'trusted' ? 'trusted' : 'untrusted'
        if (!name || !rawPath)
          continue
        if (trustedOnly && trust !== 'trusted') {
          skipped.push({ name, path: rawPath, reason: 'untrusted' })
          continue
        }
        const canonical = await canonicalizeLocalPath(rawPath, home)
        const tail = extractRepoTail(canonical)
        if (byCanonicalPath.has(canonical) || (tail && byRepoTail.has(tail))) {
          skipped.push({ name, path: canonical, reason: 'already_bound' })
          continue
        }
        const slug = toSafeProjectSlug(name, takenNames)
        nextRouting.projects.push({
          name: slug,
          path: canonical,
          executor: defaultExecutor,
        })
        byCanonicalPath.set(canonical, slug)
        if (tail)
          byRepoTail.set(tail, slug)
        imported.push({ name: slug, path: canonical })
      }
    }
  }

  let craftHubChanged = false
  const updatedRecords: RawCraftHubProject[] = records.map(record => ({ ...record }))
  if (direction === 'export' || direction === 'both') {
    const existingCanonical = new Set<string>()
    for (const record of updatedRecords) {
      if (typeof record.path === 'string' && record.path.trim())
        existingCanonical.add(await canonicalizeLocalPath(record.path.trim(), home))
    }
    for (const project of nextRouting.projects) {
      if (isSshProject(project) || !isAbsolute(project.path)) {
        skipped.push({ name: project.name, path: project.path, reason: 'remote_project' })
        continue
      }
      let realPath: string
      try {
        realPath = await realpath(project.path)
        if (!(await stat(realPath)).isDirectory()) {
          skipped.push({ name: project.name, path: project.path, reason: 'not_a_directory' })
          continue
        }
      }
      catch {
        skipped.push({ name: project.name, path: project.path, reason: 'path_missing' })
        continue
      }
      if (existingCanonical.has(realPath)) {
        skipped.push({ name: project.name, path: realPath, reason: 'already_in_craft_hub' })
        continue
      }
      const id = createHash('sha256').update(realPath).digest('hex').slice(0, 16)
      updatedRecords.push({
        id,
        name: project.name,
        path: realPath,
        trust: 'untrusted',
        addedAt: new Date().toISOString(),
      })
      existingCanonical.add(realPath)
      exported.push({ name: project.name, path: realPath })
      craftHubChanged = true
    }
    if (craftHubChanged)
      await writeProjectsFileAtomic(projectsFile, updatedRecords)
  }

  return {
    routing: nextRouting,
    summary: {
      available: available || craftHubChanged,
      dataDir,
      projectsFile,
      imported,
      exported,
      skipped,
    },
  }
}

/** Read Craft Hub handoff receipts and links into a normalized dedup key set. */
export async function readCraftHubHandedOffKeys(options: CraftHubLocationOptions = {}): Promise<Set<string>> {
  const keys = new Set<string>()
  const dataDir = await resolveCraftHubDataDir(options)
  const filePath = join(dataDir, 'handoff-receipts.json')
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(filePath, 'utf8'))
  }
  catch {
    return keys
  }
  if (typeof parsed !== 'object' || parsed === null)
    return keys
  const record = parsed as { receipts?: unknown, links?: unknown }
  const lists = [record.receipts, record.links]
  for (const list of lists) {
    if (!Array.isArray(list))
      continue
    for (const item of list) {
      if (typeof item !== 'object' || item === null)
        continue
      const workItem = (item as { workItem?: unknown }).workItem
      if (typeof workItem !== 'object' || workItem === null)
        continue
      const wi = workItem as { url?: unknown, sourceKey?: unknown }
      if (typeof wi.url === 'string' && wi.url.trim()) {
        const normalizedUrl = normalizeWorkItemUrl(wi.url)
        if (normalizedUrl)
          keys.add(normalizedUrl)
      }
      if (typeof wi.sourceKey === 'string' && wi.sourceKey.trim())
        keys.add(wi.sourceKey.trim().toLowerCase())
    }
  }
  return keys
}

/** Check whether a work item (by URL or bug ID) has already been handed off via Craft Hub. */
export function isWorkItemHandedOff(
  keys: ReadonlySet<string>,
  input: { sourceUrl?: string, bugId?: string },
): boolean {
  if (keys.size === 0)
    return false
  if (input.sourceUrl) {
    const normalized = normalizeWorkItemUrl(input.sourceUrl)
    if (normalized && keys.has(normalized))
      return true
  }
  if (input.bugId) {
    const idLower = input.bugId.trim().toLowerCase()
    if (idLower) {
      for (const key of keys) {
        if (key.endsWith(`/${idLower}`) || key.endsWith(`:${idLower}`))
          return true
      }
    }
  }
  return false
}
