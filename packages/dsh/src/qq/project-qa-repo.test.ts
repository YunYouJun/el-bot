import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import {
  isSensitiveOrExcludedPath,
  parseGitHubRepo,
  ProjectQARepoStore,
  redactSensitiveText,
  searchDocs,
  validateGitRef,
  validateProjectRepoUrl,
} from './project-qa-repo'

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, encoding: 'utf8' })
  return stdout.trim()
}

async function commitAll(repoDir: string, message: string): Promise<string> {
  await git(repoDir, ['add', '-A'])
  await git(repoDir, [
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
    message,
  ])
  return git(repoDir, ['rev-parse', 'HEAD'])
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('project QA repository validation & redaction', () => {
  it('validates HTTPS URLs strictly and blocks SSRF/local/private targets', () => {
    expect(validateProjectRepoUrl('https://github.com/YunLeFun/todo.git')).toBe('https://github.com/YunLeFun/todo.git')
    for (const bad of [
      'http://github.com/YunLeFun/todo.git',
      'file:///tmp/repo',
      'git@github.com:YunLeFun/todo.git',
      'https://user:pass@github.com/YunLeFun/todo.git',
      'https://github.com/YunLeFun/todo.git?token=1',
      'https://github.com/YunLeFun/todo.git#main',
      'https://localhost/repo.git',
      'https://service.local/repo.git',
      'https://db.internal/repo.git',
      'https://127.0.0.1/repo.git',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.1/repo.git',
      'https://172.16.0.5/repo.git',
      'https://192.168.1.1/repo.git',
      'https://100.64.0.1/repo.git',
      'https://[::1]/repo.git',
      'https://[::ffff:127.0.0.1]/repo.git',
      ' https://github.com/YunLeFun/todo.git',
    ]) {
      expect(() => validateProjectRepoUrl(bad), bad).toThrow()
    }
    expect(validateProjectRepoUrl('/tmp/local-repo', true)).toBe('/tmp/local-repo')
  })

  it('validates Git refs against option injection and unsafe syntax', () => {
    expect(validateGitRef('main')).toBe('main')
    expect(validateGitRef('release/v1.0')).toBe('release/v1.0')
    expect(validateGitRef('HEAD')).toBe('HEAD')
    for (const bad of ['--upload-pack=evil', '../main', 'main..dev', 'a//b', 'main.lock', 'foo bar', 'main@{1}']) {
      expect(() => validateGitRef(bad), bad).toThrow()
    }
  })

  it('excludes sensitive files, lockfiles, build outputs, and configured extra excludes', () => {
    for (const blocked of [
      '.env',
      '.env.local',
      '.env.production',
      'certs/private.pem',
      'server.key',
      'config/secrets.json',
      'app/credentials.yaml',
      'node_modules/pkg/index.js',
      'dist/bundle.js',
      'pnpm-lock.yaml',
      'data/app.sqlite',
      'id_ed25519',
      '.npmrc',
      'assets/logo.png',
      '../escape.ts',
    ]) {
      expect(isSensitiveOrExcludedPath(blocked), blocked).toBe(true)
    }
    expect(isSensitiveOrExcludedPath('docs/faq.md')).toBe(false)
    expect(isSensitiveOrExcludedPath('packages/sync/src/merge.ts')).toBe(false)
    expect(isSensitiveOrExcludedPath('internal/notes.md', ['internal/'])).toBe(true)
  })

  it('redacts tokens, private keys, auth headers, and inline secrets', () => {
    const fakeGh = `ghp_${'A'.repeat(24)}`
    const fakeSk = `sk-${'B'.repeat(24)}`
    const sample = [
      `token=${fakeGh}`,
      `openai=${fakeSk}`,
      'API_KEY="supersecretvalue12345"',
      'Authorization: Bearer my.secret.tokenvalue',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
      'url=https://alice:hunter2@example.com/repo.git',
    ].join('\n')
    const redacted = redactSensitiveText(sample)
    expect(redacted).not.toContain(fakeGh)
    expect(redacted).not.toContain(fakeSk)
    expect(redacted).not.toContain('supersecretvalue12345')
    expect(redacted).not.toContain('my.secret.tokenvalue')
    expect(redacted).not.toContain('MIIEowIBAAKCAQEA')
    expect(redacted).not.toContain('hunter2')
    expect(redacted).toContain('[REDACTED_PRIVATE_KEY]')
    expect(redacted).toContain('[REDACTED_TOKEN]')
    expect(redacted).toContain('[REDACTED]')
  })
})

describe('projectQARepoStore bare-git sync and retrieval', () => {
  it('syncs bare repos safely, handles Chinese paths, skips symlinks/sensitive/binary files, caches across reload, and searches docs/code', async () => {
    const origin = await makeTempDir('pqa-origin-')
    const reposDir = await makeTempDir('pqa-repos-')
    await git(origin, ['init', '--quiet', '-b', 'main'])
    await mkdir(join(origin, 'docs'), { recursive: true })
    await mkdir(join(origin, 'packages/sync/src'), { recursive: true })
    await writeFile(join(origin, 'README.md'), '# 云待办\n\n云待办支持离线使用与多端同步。\n')
    await writeFile(join(origin, 'docs/faq.md'), [
      '# 常见问题',
      '',
      '## 共享清单怎么使用',
      '可以从个人清单复制为共享清单，在分享与成员里生成邀请链接，原个人清单完整保留。',
      '',
      '## 离线同步冲突如何处理',
      '未登录也能纯本地离线使用，登录后支持一键合并去重并开启多端同步。',
      '',
      '## 桌面小组件提醒延迟怎么办',
      'Android 提供 3 个可拉伸桌面小组件，建议关闭省电限制并允许自启动防止提醒延迟。',
    ].join('\n'))
    await writeFile(join(origin, 'docs/常见问题.md'), '# 中文文件名说明\n\n这里记录云栈回链与标签颜色设置方法。\n')
    await writeFile(join(origin, 'packages/sync/src/merge.ts'), [
      'export interface SyncItem { id: string, updatedAt: number, title: string }',
      'const debugToken = "ghp_1234567890abcdefghijklmnop"',
      'export function resolveSyncConflict(local: SyncItem, remote: SyncItem): SyncItem {',
      '  // Last-write-wins strategy with local tie-breaker.',
      '  if (remote.updatedAt > local.updatedAt)',
      '    return remote',
      '  return local',
      '}',
      'export { debugToken }',
    ].join('\n'))
    await writeFile(join(origin, '.env'), 'SECRET_TOKEN=must-never-appear-env\n')
    await writeFile(join(origin, 'secrets.json'), '{"password":"must-never-appear-json"}\n')
    await writeFile(join(origin, 'private.pem'), '-----BEGIN PRIVATE KEY-----\nmust-never-appear-pem\n-----END PRIVATE KEY-----\n')
    await writeFile(join(origin, 'packages/sync/src/raw.bin'), Buffer.from([0x00, 0x01, 0x02, 0x61, 0x62]))
    try {
      await symlink(join(origin, '.env'), join(origin, 'docs/linked.md'))
    }
    catch {
      // Skip symlink creation if the platform disallows it.
    }
    const commit1 = await commitAll(origin, 'feat: initial docs and sync code')

    const store = new ProjectQARepoStore(reposDir, { allowLocalRepos: true })
    const project = {
      displayName: '云待办',
      repository: origin,
      ref: 'main',
      mode: 'hybrid' as const,
    }
    const snap1 = await store.sync('ylf-todo', project)
    expect(snap1.commit).toBe(commit1)
    expect((await stat(reposDir)).mode & 0o777).toBe(0o700)
    expect(snap1.docFiles).toContain('docs/faq.md')
    expect(snap1.docFiles).toContain('docs/常见问题.md')
    expect(snap1.docFiles).not.toContain('docs/linked.md')
    expect(snap1.codeFiles).toContain('packages/sync/src/merge.ts')
    expect(snap1.codeFiles.some(file => file.includes('.env') || file.includes('secrets') || file.includes('private.pem'))).toBe(false)

    // Bilingual doc search ranks the right sections first.
    const sharedHits = searchDocs([snap1], '共享清单怎么使用？')
    expect(sharedHits.hits[0]?.heading).toContain('共享清单')
    const widgetHits = searchDocs([snap1], 'Android 桌面小组件提醒延迟怎么办')
    expect(widgetHits.hits[0]?.heading).toContain('桌面小组件')
    const offlineHits = searchDocs([snap1], '离线同步怎么合并去重')
    expect(offlineHits.hits[0]?.heading).toContain('离线同步')
    const chineseFileHits = searchDocs([snap1], '云栈回链标签颜色')
    expect(chineseFileHits.hits[0]?.path).toBe('docs/常见问题.md')

    // Bounded grep + blob read finds source lines and redacts inline tokens.
    const excerpts = await store.searchCode('ylf-todo', snap1, ['resolveSyncConflict', 'must-never-appear'])
    expect(excerpts).toHaveLength(1)
    expect(excerpts[0]?.path).toBe('packages/sync/src/merge.ts')
    expect(excerpts[0]?.content).toContain('resolveSyncConflict')
    expect(excerpts[0]?.content).toContain('L3:')
    expect(excerpts[0]?.content).not.toContain('ghp_1234567890abcdefghijklmnop')
    expect(excerpts[0]?.content).toContain('[REDACTED_TOKEN]')
    expect(excerpts[0]?.content).not.toContain('must-never-appear')

    // Re-sync picks up new commits.
    await writeFile(join(origin, 'docs/faq.md'), `${await (await import('node:fs/promises')).readFile(join(origin, 'docs/faq.md'), 'utf8')}\n\n## Dot 墨水屏配置\n请前往网页版配置 Dot 墨水屏同步。\n`)
    const commit2 = await commitAll(origin, 'docs: add Dot e-ink faq')
    expect(commit2).not.toBe(commit1)
    const snap2 = await store.sync('ylf-todo', project)
    expect(snap2.commit).toBe(commit2)
    expect(searchDocs([snap2], 'Dot 墨水屏怎么配置').hits[0]?.heading).toContain('墨水屏')

    // Reload from cached bare repo without calling sync().
    const reloaded = new ProjectQARepoStore(reposDir, { allowLocalRepos: false })
    const cached = await reloaded.loadCached('ylf-todo', project)
    expect(cached?.commit).toBe(commit2)
    expect(searchDocs([cached!], '共享清单').hits[0]?.heading).toContain('共享清单')
  })

  it('syncs via GitHub API, skips symlinks/AGENTS.md/.env, short-circuits unchanged commits, caches offline, and searches code blobs', async () => {
    expect(parseGitHubRepo('https://github.com/YunLeFun/todo.git')).toEqual({ owner: 'YunLeFun', repo: 'todo' })
    expect(parseGitHubRepo('https://github.com/YunLeFun/todo')).toEqual({ owner: 'YunLeFun', repo: 'todo' })
    expect(parseGitHubRepo('https://gitlab.com/YunLeFun/todo.git')).toBeUndefined()
    expect(parseGitHubRepo('https://github.com/YunLeFun/todo/tree/main')).toBeUndefined()

    const reposDir = await makeTempDir('pqa-gh-')
    const commitSha = 'a'.repeat(40)
    const faqSha = 'b'.repeat(40)
    const agentsSha = 'c'.repeat(40)
    const envSha = 'd'.repeat(40)
    const linkSha = 'e'.repeat(40)
    const codeSha = 'f'.repeat(40)
    const fakeToken = `ghp_${'Z'.repeat(24)}`
    const calls: string[] = []

    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input)
      calls.push(url)
      if (url.endsWith('/commits/main'))
        return new Response(`${commitSha}\n`, { status: 200 })
      if (url.endsWith(`/git/trees/${commitSha}?recursive=1`)) {
        return Response.json({
          tree: [
            { path: 'docs/faq.md', mode: '100644', type: 'blob', sha: faqSha, size: 120 },
            { path: 'AGENTS.md', mode: '100644', type: 'blob', sha: agentsSha, size: 60 },
            { path: '.env', mode: '100644', type: 'blob', sha: envSha, size: 40 },
            { path: 'docs/symlink.md', mode: '120000', type: 'blob', sha: linkSha, size: 20 },
            { path: 'packages/sync/src/conflict.ts', mode: '100644', type: 'blob', sha: codeSha, size: 160 },
          ],
        })
      }
      if (url.endsWith(`/git/blobs/${faqSha}`))
        return new Response(`# 常见问题\n\n## 共享清单\n支持复制为共享清单，保留原清单。token=${fakeToken}\n`, { status: 200 })
      if (url.endsWith(`/git/blobs/${codeSha}`))
        return new Response(`export function resolveConflict() {\n  const key = "${fakeToken}"\n  return key ? 'remote' : 'local'\n}\n`, { status: 200 })
      return new Response('not found', { status: 404 })
    }) as typeof fetch

    const store = new ProjectQARepoStore(reposDir, { fetchImpl })
    const project = {
      displayName: '云待办',
      repository: 'https://github.com/YunLeFun/todo.git',
      ref: 'main',
      mode: 'hybrid' as const,
    }

    const snap1 = await store.sync('ylf-todo', project)
    expect(snap1.transport).toBe('github-api')
    expect(snap1.commit).toBe(commitSha)
    expect(snap1.docFiles).toEqual(['docs/faq.md'])
    expect(snap1.docFiles).not.toContain('AGENTS.md')
    expect(snap1.docFiles).not.toContain('docs/symlink.md')
    expect(snap1.codeFiles).toEqual(['packages/sync/src/conflict.ts'])
    const faqHit = searchDocs([snap1], '共享清单')
    expect(faqHit.hits[0]?.text).not.toContain(fakeToken)
    expect(faqHit.hits[0]?.text).toContain('[REDACTED_TOKEN]')

    // Unchanged commit short-circuits with only the commit SHA request.
    calls.length = 0
    const snap2 = await store.sync('ylf-todo', project)
    expect(snap2.commit).toBe(commitSha)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain('/commits/main')

    // Reload from disk cache with zero network calls.
    const noNet = new ProjectQARepoStore(reposDir, {
      fetchImpl: (async () => {
        throw new Error('must not call network')
      }) as typeof fetch,
    })
    const cached = await noNet.loadCached('ylf-todo', project)
    expect(cached?.transport).toBe('github-api')
    expect(cached?.commit).toBe(commitSha)
    expect(searchDocs([cached!], '共享清单').hits[0]?.path).toBe('docs/faq.md')

    // Tier 2 code lookup fetches blob once, redacts secrets, and reuses in-memory cache.
    calls.length = 0
    const excerpts1 = await store.searchCode('ylf-todo', snap1, ['conflict'], [], undefined, { project })
    expect(excerpts1).toHaveLength(1)
    expect(excerpts1[0]?.path).toBe('packages/sync/src/conflict.ts')
    expect(excerpts1[0]?.content).toContain('resolveConflict')
    expect(excerpts1[0]?.content).not.toContain(fakeToken)
    expect(excerpts1[0]?.content).toContain('[REDACTED_TOKEN]')
    const blobCalls = calls.filter(url => url.includes(`/git/blobs/${codeSha}`)).length
    expect(blobCalls).toBe(1)

    calls.length = 0
    const excerpts2 = await store.searchCode('ylf-todo', snap1, ['conflict'], [], undefined, { project })
    expect(excerpts2).toHaveLength(1)
    expect(calls.filter(url => url.includes(`/git/blobs/${codeSha}`))).toHaveLength(0)

    await store.remove('ylf-todo')
    expect(await noNet.loadCached('ylf-todo', project)).toBeUndefined()
  })
})
