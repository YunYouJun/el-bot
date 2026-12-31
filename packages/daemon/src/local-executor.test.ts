import type { PaseoClient } from './paseo'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildScrubbedLocalEnv, LocalCliExecutor } from './local-executor'
import { CompositeExecutor, LOCAL_HOST_TARGET } from './ssh-executor'

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0))
    await rm(dir, { recursive: true, force: true })
})

describe('localCliExecutor', () => {
  it('strips sensitive bot/daemon env vars and enriches PATH', () => {
    const env = buildScrubbedLocalEnv({
      PATH: '/usr/bin:/bin',
      WECOM_BOT_SECRET: 'secret',
      TAPD_API_TOKEN: 'tapd-secret',
      QQ_BOT_SECRET: 'qq-secret',
      EL_BOT_DAEMON_TOKEN: 'daemon-secret',
      KEEP_ME: 'ok',
    }, '/tmp/fake-home')

    expect(env.KEEP_ME).toBe('ok')
    expect(env.WECOM_BOT_SECRET).toBeUndefined()
    expect(env.TAPD_API_TOKEN).toBeUndefined()
    expect(env.QQ_BOT_SECRET).toBeUndefined()
    expect(env.EL_BOT_DAEMON_TOKEN).toBeUndefined()
    expect(env.PATH).toContain('/tmp/fake-home/.local/bin')
    expect(env.PATH).toContain('/tmp/fake-home/.opencode/bin')
  })

  it('reports health based on git and available CLIs', async () => {
    const executor = new LocalCliExecutor({
      execFn: async (exe, args) => {
        if (exe === 'git')
          return { stdout: 'git version 2.40.0', stderr: '' }
        if (exe === 'which' && (args[0] === 'codex' || args[0] === 'agy'))
          return { stdout: `/usr/local/bin/${args[0]}`, stderr: '' }
        throw new Error('not found')
      },
    })
    const health = await executor.checkHealth()
    expect(health.available).toBe(true)
    expect(health.version).toBe('local:codex,agy')
  })

  it('creates an isolated git worktree on a master repo and manages dispatch/inspect/logs/stop', async () => {
    const root = await mkdtemp(join(tmpdir(), 'el-bot-local-exec-'))
    tempDirs.push(root)
    const repoDir = join(root, 'repo')
    const runRoot = join(root, 'runs')
    const worktreeRoot = join(root, 'worktrees')

    await execFileAsync('git', ['init', '-b', 'master', repoDir])
    await execFileAsync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com'])
    await execFileAsync('git', ['-C', repoDir, 'config', 'user.name', 'Test User'])
    await execFileAsync('git', ['-C', repoDir, 'commit', '--allow-empty', '-m', 'init'])

    const spawned: Array<{ exe: string, args: string[] }> = []
    const executor = new LocalCliExecutor({
      runRoot,
      worktreeRoot,
      spawnFn: async (exe, args) => {
        spawned.push({ exe, args })
        return undefined
      },
    })

    const ws = await executor.createWorktreeWorkspace({
      path: repoDir,
      branchName: 'bot/demo-42',
      title: 'Fix local bug',
    })
    expect(ws.workspaceId).toMatch(/^locws_/)
    expect(ws.branch).toBe('bot/demo-42')
    expect((await stat(ws.cwd!)).isDirectory()).toBe(true)

    const dispatched = await executor.dispatchAgent({
      workspaceId: ws.workspaceId,
      provider: 'codex',
      mode: 'workspace-write',
      title: 'Fix local bug',
      prompt: 'Fix the button alignment',
      images: ['/tmp/shot.png'],
    })
    expect(dispatched.agentId).toMatch(/^locagt_/)
    expect(spawned).toHaveLength(1)
    expect(spawned[0].exe).toBe('bash')

    const runnerScript = await readFile(join(runRoot, 'runs', dispatched.agentId, 'runner.sh'), 'utf8')
    expect(runnerScript).toContain('codex exec')
    expect(runnerScript).toContain('/tmp/shot.png')

    const inspection = await executor.inspectAgent(dispatched.agentId)
    expect(inspection.status).toBe('dispatched')
    expect(inspection.branch).toBe('bot/demo-42')

    const logs = await executor.getAgentLogs(dispatched.agentId)
    expect(logs.changedFiles).toEqual([])

    await executor.stopAgent(dispatched.agentId)
    const stopped = await executor.inspectAgent(dispatched.agentId)
    expect(stopped.status).toBe('failed')
  })

  it('routes local, ssh:*, and default targets in CompositeExecutor', async () => {
    const makeStub = (label: string): PaseoClient => ({
      checkHealth: vi.fn(async () => ({ available: true, version: label, lastCheckedAt: '' })),
      listProjects: vi.fn(async () => []),
      createWorktreeWorkspace: vi.fn(async () => ({ workspaceId: label })),
      dispatchAgent: vi.fn(async () => ({ agentId: label, workspaceId: label })),
      inspectAgent: vi.fn(async () => ({ agentId: label, status: 'running', pendingPermissions: 0, needsInput: false })),
      listPermissions: vi.fn(async () => []),
      getAgentLogs: vi.fn(async () => ({ summary: label, changedFiles: [] })),
      sendFollowup: vi.fn(async () => {}),
      stopAgent: vi.fn(async () => {}),
      openAgent: vi.fn(async () => {}),
    })
    const paseo = makeStub('paseo')
    const ssh = makeStub('ssh')
    const local = makeStub('local')
    const composite = new CompositeExecutor(paseo, ssh, local)

    expect((await composite.checkHealth(LOCAL_HOST_TARGET)).version).toBe('local')
    expect((await composite.checkHealth('ssh:dev-host')).version).toBe('ssh')
    expect((await composite.checkHealth()).version).toBe('paseo')
  })
})
