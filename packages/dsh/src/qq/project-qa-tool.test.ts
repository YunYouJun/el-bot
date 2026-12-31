import type { QQGroupDirectory } from './groups'
import type { QQPolicy } from './policy'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QQProjectQA } from './project-qa'
import { QQProjectQATool } from './project-qa-tool'

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function createSampleRepo(files: Record<string, string>): Promise<string> {
  const dir = await makeTempDir('pqa-tool-repo-')
  await execFileAsync('git', ['init', '--quiet', '-b', 'main'], { cwd: dir })
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(dir, relPath)
    await mkdir(join(full, '..'), { recursive: true })
    await writeFile(full, content)
  }
  await execFileAsync('git', ['add', '-A'], { cwd: dir })
  await execFileAsync('git', [
    '-c',
    'user.name=Test User',
    '-c',
    'user.email=test@example.com',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=/dev/null',
    'commit',
    '--quiet',
    '-m',
    'test: init',
  ], { cwd: dir })
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('qqProjectQATool', () => {
  it('registers qq_project_qa, enforces owner-only access, and runs the full management lifecycle', async () => {
    const dir = await makeTempDir('pqa-tool-')
    const repo = await createSampleRepo({
      'README.md': '# 云待办\n\n支持离线使用和多端同步。',
      'docs/faq.md': '# 常见问题\n\n## 共享清单怎么使用\n可以从个人清单复制为共享清单，原清单完整保留。',
    })
    const qa = new QQProjectQA({
      file: join(dir, 'project-qa.json'),
      reposDir: join(dir, 'repos'),
      appId: '123',
      owner: 'owner',
      allowLocalRepos: true,
    })
    await qa.load()

    const groupRecord = {
      id: 'GROUP_OPENID_TODO_1',
      membership: 'joined' as const,
      allowed: true,
      source: { name: '云待办内测群' } as any,
    }
    const groups = {
      candidates: () => [{ id: groupRecord.id, name: '云待办内测群', membership: 'joined' as const }],
      list: async () => [groupRecord],
    } as unknown as QQGroupDirectory

    const ownerAgent = { kind: 'owner' }
    const groupAgent = { kind: 'group' }
    let paused = false
    const policy = {
      owner: 'owner',
      deployment: { get paused() { return paused } },
      isOwnerDirect: (agent: object | undefined) => agent === ownerAgent,
      paused: () => paused,
    } as unknown as QQPolicy

    const tool = new QQProjectQATool(qa, groups, policy)
    let definition: { name?: string, parameters?: Record<string, unknown> } | undefined
    const unregister = tool.register({
      guard: () => () => {},
      restrict: () => () => {},
      register: vi.fn((def) => {
        definition = def
        return () => {}
      }),
    })
    expect(definition?.name).toBe('qq_project_qa')
    expect(definition?.parameters).toMatchObject({ required: ['operation'], additionalProperties: false })
    unregister()

    await expect(tool.execute(undefined, { operation: 'status' })).rejects.toThrow('Only the authenticated QQ owner')
    await expect(tool.execute(groupAgent, { operation: 'status' })).rejects.toThrow('Only the authenticated QQ owner')

    paused = true
    await expect(tool.execute(ownerAgent, { operation: 'status' })).rejects.toThrow('unavailable while paused')
    paused = false

    await expect(tool.execute(ownerAgent, { operation: 'status', unexpected: true })).rejects.toThrow('Unknown project Q&A argument')

    expect(await tool.execute(ownerAgent, { operation: 'list_groups' })).toMatchObject({
      ok: true,
      groups: [{ id: groupRecord.id, name: '云待办内测群', boundProjects: [] }],
    })

    expect(await tool.execute(ownerAgent, {
      operation: 'add_project',
      project: 'ylf-todo',
      repository: repo,
      ref: 'main',
      displayName: '云待办',
      aliases: ['todo', '云待办'],
      description: '云乐坊待办',
      mode: 'hybrid',
    })).toMatchObject({
      ok: true,
      project: 'ylf-todo',
      sync: { state: 'ok', docFileCount: 2 },
    })

    expect(await tool.execute(ownerAgent, {
      operation: 'update_project',
      project: 'todo',
      mode: 'docs',
      aliases: ['todo', '云待办', 'yuntodo'],
    })).toMatchObject({ ok: true, project: 'ylf-todo', mode: 'docs' })

    expect(await tool.execute(ownerAgent, {
      operation: 'bind_group',
      projects: ['云待办'],
      group: '云待办内测群',
    })).toMatchObject({
      ok: true,
      groupOpenid: groupRecord.id,
      boundProjects: ['ylf-todo'],
    })

    expect(await tool.execute(ownerAgent, { operation: 'status' })).toMatchObject({
      ok: true,
      projectCount: 1,
      boundGroupCount: 1,
    })

    expect(await tool.execute(ownerAgent, { operation: 'sync', project: 'ylf-todo' })).toMatchObject({
      ok: true,
      results: [{ project: 'ylf-todo', state: 'ok' }],
    })

    expect(await tool.execute(ownerAgent, {
      operation: 'test',
      group: groupRecord.id,
      question: '共享清单怎么使用？',
    })).toMatchObject({
      ok: true,
      matched: true,
      tier: 'docs',
      projects: ['ylf-todo'],
    })

    expect(await tool.execute(ownerAgent, {
      operation: 'unbind_group',
      project: 'ylf-todo',
      group: '内测群',
    })).toMatchObject({ ok: true, boundProjects: [] })

    expect(await tool.execute(ownerAgent, { operation: 'remove_project', project: 'ylf-todo' })).toMatchObject({
      ok: true,
      removed: 'ylf-todo',
    })
  })
})
