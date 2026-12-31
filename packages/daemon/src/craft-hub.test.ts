import type { RoutingConfig } from './types'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  extractRepoTail,
  isWorkItemHandedOff,
  listCraftHubProjects,
  readCraftHubHandedOffKeys,
  resolveCraftHubDataDir,
  syncProjectsWithCraftHub,
  toSafeProjectSlug,
} from './craft-hub'

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0))
    await rm(dir, { recursive: true, force: true })
})

describe('craft-hub bidirectional sync', () => {
  it('prefers Craft Hub Native runtime directory on macOS when projects.json exists', async () => {
    const home = await mkdtemp(join(tmpdir(), 'el-bot-ch-home-'))
    tempDirs.push(home)
    const nativeRuntime = join(home, 'Library', 'Application Support', 'Craft Hub Native', 'runtime')
    await mkdir(nativeRuntime, { recursive: true })
    await writeFile(join(nativeRuntime, 'projects.json'), '[]')

    expect(await resolveCraftHubDataDir({ home, platform: 'darwin', env: {} })).toBe(nativeRuntime)
  })

  it('normalizes project slugs and deduplicates SSH mirror paths via repo tail', () => {
    const taken = new Set(['demo'])
    expect(toSafeProjectSlug('Demo', taken)).toBe('demo-2')
    expect(toSafeProjectSlug('My App!', taken)).toBe('my-app')
    expect(extractRepoTail('~/repos/example.com/org/MyRepo')).toBe('example.com/org/myrepo')
    expect(extractRepoTail('/Users/alice/repos/example.com/org/MyRepo')).toBe('example.com/org/myrepo')
  })

  it('imports only trusted projects, skips SSH mirrors, and exports new local dirs as untrusted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'el-bot-ch-sync-'))
    tempDirs.push(root)
    const dataDir = join(root, 'craft-hub-data')
    const trustedRepo = join(root, 'repos', 'example.com', 'org', 'alpha')
    const untrustedRepo = join(root, 'repos', 'example.com', 'org', 'beta')
    const mirrorRepo = join(root, 'repos', 'example.com', 'org', 'remote-app')
    const exportedRepo = join(root, 'repos', 'example.com', 'org', 'gamma')

    await mkdir(dataDir, { recursive: true })
    await mkdir(trustedRepo, { recursive: true })
    await mkdir(untrustedRepo, { recursive: true })
    await mkdir(mirrorRepo, { recursive: true })
    await mkdir(exportedRepo, { recursive: true })

    const realTrusted = await realpath(trustedRepo)
    const realMirror = await realpath(mirrorRepo)
    const realExported = await realpath(exportedRepo)

    await writeFile(join(dataDir, 'projects.json'), JSON.stringify([
      { id: 'id-alpha', name: 'Alpha App', path: realTrusted, trust: 'trusted', addedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'id-beta', name: 'Beta App', path: untrustedRepo, trust: 'untrusted', addedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'id-mirror', name: 'Remote App', path: realMirror, trust: 'trusted', addedAt: '2026-01-01T00:00:00.000Z' },
    ], null, 2))

    const routing: RoutingConfig = {
      defaultPolicy: 'require_approval',
      projects: [
        { name: 'remote-app', path: '~/repos/example.com/org/remote-app', executor: 'ssh', sshHost: 'dev-box' },
        { name: 'gamma', path: realExported, executor: 'local' },
      ],
      rules: [],
    }

    const listed = await listCraftHubProjects(routing, { dataDir })
    expect(listed.available).toBe(true)
    expect(listed.projects.find(p => p.id === 'id-mirror')?.alreadyBound).toBe(true)
    expect(listed.projects.find(p => p.id === 'id-alpha')?.alreadyBound).toBe(false)

    const result = await syncProjectsWithCraftHub({
      routing,
      direction: 'both',
      trustedOnly: true,
      defaultExecutor: 'local',
      dataDir,
    })

    expect(result.summary.imported).toEqual([{ name: 'alpha-app', path: realTrusted }])
    expect(result.summary.exported).toEqual([{ name: 'gamma', path: realExported }])
    expect(result.routing.projects.some(p => p.name === 'alpha-app' && p.executor === 'local')).toBe(true)
    expect(result.routing.projects.some(p => p.path === untrustedRepo)).toBe(false)
    expect(result.routing.projects.filter(p => p.path.toLowerCase().includes('remote-app'))).toHaveLength(1)

    const updatedHub = JSON.parse(await readFile(join(dataDir, 'projects.json'), 'utf8')) as Array<{ id: string, name: string, path: string, trust: string }>
    expect(updatedHub.find(p => p.id === 'id-alpha')?.trust).toBe('trusted')
    expect(updatedHub.find(p => p.path === realExported)?.trust).toBe('untrusted')
    expect(updatedHub.find(p => p.path === realExported)?.id).toMatch(/^[a-f0-9]{16}$/)
  })

  it('reads Craft Hub handoff receipts for cross-tool work item deduplication', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'el-bot-ch-handoff-'))
    tempDirs.push(dataDir)
    await writeFile(join(dataDir, 'handoff-receipts.json'), JSON.stringify({
      version: 1,
      receipts: [
        {
          id: 'r1',
          workItem: {
            title: 'Walkthrough issue',
            url: 'https://tapd.example/tapd_fe/100/bug/detail/1000000000000000123?from=craft',
            sourceKey: 'tapd:100:bug:1000000000000000123',
          },
        },
      ],
      links: [
        {
          target: 'codex',
          sessionId: 'sess-1',
          workItem: {
            title: 'Another issue',
            sourceKey: 'tapd:100:bug:1000000000000000456',
          },
        },
      ],
    }))

    const keys = await readCraftHubHandedOffKeys({ dataDir })
    expect(isWorkItemHandedOff(keys, { sourceUrl: 'https://tapd.example/tapd_fe/100/bug/detail/1000000000000000123' })).toBe(true)
    expect(isWorkItemHandedOff(keys, { bugId: '1000000000000000456' })).toBe(true)
    expect(isWorkItemHandedOff(keys, { bugId: '1000000000000000999' })).toBe(false)
  })
})
