import type { PaseoClient } from './paseo'
import type { IngressAdapter } from './types'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDefaultDaemonConfig, readDaemonConfig, resolveDaemonPaths } from './config'
import { DaemonEventBus } from './events'
import { DaemonEngine } from './pipeline'
import {
  assertSafeSshHost,
  buildRemoteProviderCommand,
  buildScrubbedSshEnv,
  CompositeExecutor,
  extractSentinelJson,
  formatSshHostTarget,
  JSON_BEGIN_MARKER,
  JSON_END_MARKER,
  parseSshHostTarget,
  SshCliExecutor,
} from './ssh-executor'
import { TaskStore } from './store'

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0))
    await rm(dir, { recursive: true, force: true })
})

function wrapJson(payload: unknown, banner = 'authz success\nWelcome to Linux\n'): string {
  return `${banner}\n${JSON_BEGIN_MARKER}\n${JSON.stringify(payload)}\n${JSON_END_MARKER}\n`
}

describe('sshCliExecutor and CompositeExecutor', () => {
  it('parses sentinel JSON across noisy SSH banners and rejects unsafe host or branch names', () => {
    expect(extractSentinelJson(wrapJson({ hostname: 'dev-vm', git: true }))).toEqual({ hostname: 'dev-vm', git: true })
    expect(() => extractSentinelJson('authz success\nno markers here')).toThrow(/sentinel/)

    expect(formatSshHostTarget('dev-box.internal')).toBe('ssh:dev-box.internal')
    expect(parseSshHostTarget('ssh:dev-box.internal')).toBe('dev-box.internal')
    expect(parseSshHostTarget('dev-box.internal:6767')).toBeUndefined()
    expect(() => assertSafeSshHost('-oProxyCommand=evil')).toThrow(/Invalid SSH host/)
    expect(() => assertSafeSshHost('host with spaces')).toThrow(/Invalid SSH host/)

    const scrubbed = buildScrubbedSshEnv({
      PATH: '/usr/bin',
      HOME: '/home/dev',
      WECOM_BOT_SECRET: 's1',
      WECOM_CLI_TOKEN: 's2',
      TAPD_API_TOKEN: 's3',
      QQ_BOT_APP_SECRET: 's4',
      EL_BOT_DAEMON_TOKEN: 's5',
    })
    expect(scrubbed.PATH).toBe('/usr/bin')
    expect(scrubbed.HOME).toBe('/home/dev')
    expect(scrubbed.WECOM_BOT_SECRET).toBeUndefined()
    expect(scrubbed.WECOM_CLI_TOKEN).toBeUndefined()
    expect(scrubbed.TAPD_API_TOKEN).toBeUndefined()
    expect(scrubbed.QQ_BOT_APP_SECRET).toBeUndefined()
    expect(scrubbed.EL_BOT_DAEMON_TOKEN).toBeUndefined()
  })

  it('builds provider commands for codex, codebuddy, agy, opencode, and claude', () => {
    expect(buildRemoteProviderCommand({ provider: 'codex/gpt-5.4', mode: 'workspace-write', workdirVar: 'WORKDIR', runDirVar: 'RUN_DIR', images: ['$HOME/img.png'] }))
      .toContain('codex exec -C "$WORKDIR" -s workspace-write -o "$RUN_DIR/last-message.txt" -m \'gpt-5.4\' -i \'$HOME/img.png\' - < "$RUN_DIR/prompt.txt"')
    expect(buildRemoteProviderCommand({ provider: 'codex', mode: 'workspace-write', workdirVar: 'WORKDIR', runDirVar: 'RUN_DIR', resumeLast: true }))
      .toContain('resume --last -')
    expect(buildRemoteProviderCommand({ provider: 'codebuddy', mode: 'plan', workdirVar: 'WORKDIR', runDirVar: 'RUN_DIR' }))
      .toContain('codebuddy -p --permission-mode plan')
    expect(buildRemoteProviderCommand({ provider: 'agy/gemini-neon', mode: 'auto', workdirVar: 'WORKDIR', runDirVar: 'RUN_DIR' }))
      .toContain('agy -p --mode auto --model \'gemini-neon\'')
    expect(buildRemoteProviderCommand({ provider: 'opencode/openai/gpt-5', workdirVar: 'WORKDIR', runDirVar: 'RUN_DIR', images: ['$HOME/a.png'] }))
      .toContain('opencode run --model \'openai/gpt-5\' -f \'$HOME/a.png\'')
    expect(buildRemoteProviderCommand({ provider: 'claude/sonnet', mode: 'acceptEdits', workdirVar: 'WORKDIR', runDirVar: 'RUN_DIR' }))
      .toContain('claude -p --permission-mode acceptEdits --model \'sonnet\'')
    expect(() => buildRemoteProviderCommand({ provider: 'unknown-cli', workdirVar: 'WORKDIR', runDirVar: 'RUN_DIR' }))
      .toThrow(/Unsupported SSH remote provider/)
  })

  it('runs SSH lifecycle with detached runner, base64 prompt, banner tolerance, and log/MR extraction', async () => {
    const scripts: Array<{ exe: string, args: string[], stdin?: string }> = []
    const terminalCalls: Array<{ host: string, cmd: string }> = []
    const executor = new SshCliExecutor({
      defaultHost: 'dev-box.internal',
      execFn: async (exe, args, _env, _timeout, stdin) => {
        scripts.push({ exe, args, stdin })
        const body = stdin ?? ''
        if (body.includes('HOSTNAME_VAL='))
          return { stdout: wrapJson({ hostname: 'dev-vm', git: true, clis: 'codex,codebuddy,opencode,agy' }), stderr: '' }
        if (body.includes('worktree add -B'))
          return { stdout: wrapJson({ workspaceId: 'sshws_123', branch: 'bot/app-1', cwd: '/data/home/dev/.el-bot/worktrees/bot-app-1-123' }), stderr: '' }
        if (body.includes('runner.sh'))
          return { stdout: wrapJson({ agentId: 'sshagt_456', workspaceId: 'sshws_123' }), stderr: '' }
        if (body.includes('last-message.txt') && body.includes('changed-files.txt'))
          return { stdout: wrapJson({ summary: '修复完成\nMR_URL: https://git.internal/team/app/-/merge_requests/12', porcelain: ' M src/index.ts\n?? test/a.test.ts\n' }), stderr: '' }
        if (body.includes('kill -0'))
          return { stdout: wrapJson({ agentId: 'sshagt_456', status: 'completed', workspaceId: 'sshws_123', cwd: '/data/wt', branch: 'bot/app-1' }), stderr: '' }
        return { stdout: 'authz success\n', stderr: '' }
      },
      openTerminalFn: async (host, cmd) => { terminalCalls.push({ host, cmd }) },
    })

    const health = await executor.checkHealth()
    expect(health).toMatchObject({ available: true, serverId: 'dev-vm', version: 'ssh:codex,codebuddy,opencode,agy' })

    await expect(executor.createWorktreeWorkspace({ path: '/data/app', branchName: '../bad-branch', title: 'bad' }))
      .rejects
      .toThrow(/Invalid branchName/)

    const ws = await executor.createWorktreeWorkspace({ path: '/data/app', branchName: 'bot/app-1', title: 'Fix bug' })
    expect(ws.workspaceId).toBe('sshws_123')
    expect(ws.branch).toBe('bot/app-1')

    const dispatched = await executor.dispatchAgent({
      workspaceId: 'sshws_123',
      provider: 'codex',
      mode: 'workspace-write',
      title: 'Fix bug',
      prompt: '修复标题换行 `with quotes`',
      images: ['/tmp/local-shot.png'],
    })
    expect(dispatched.agentId).toMatch(/^sshagt_[\w-]+$/)
    expect(dispatched.workspaceId).toBe('sshws_123')
    expect(scripts.some(call => call.exe === 'scp' && call.args.includes('/tmp/local-shot.png'))).toBe(true)
    const dispatchScript = scripts.find(call => (call.stdin ?? '').includes('runner.sh'))?.stdin ?? ''
    expect(dispatchScript).toContain('nohup setsid bash')
    expect(dispatchScript).toContain('base64 -d > "$RUN_DIR/prompt.txt"')

    const inspect = await executor.inspectAgent('sshagt_456')
    expect(inspect).toMatchObject({ agentId: 'sshagt_456', status: 'completed', branch: 'bot/app-1', needsInput: false })

    const logs = await executor.getAgentLogs('sshagt_456', 40)
    expect(logs.summary).toContain('merge_requests/12')
    expect(logs.changedFiles).toEqual(['src/index.ts', 'test/a.test.ts'])

    await executor.sendFollowup('sshagt_456', '补一个回归测试')
    expect(scripts.at(-1)?.stdin).toContain('followup.sh')

    await executor.stopAgent('sshagt_456')
    expect(scripts.at(-1)?.stdin).toContain('kill -TERM')

    await executor.openAgent('sshagt_456')
    expect(terminalCalls).toHaveLength(1)
    expect(terminalCalls[0].host).toBe('dev-box.internal')
  })

  it('routes ssh:* targets via CompositeExecutor and runs full SSH DaemonEngine E2E with MR writeback', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'el-bot-ssh-e2e-'))
    tempDirs.push(dir)
    const paths = resolveDaemonPaths({ baseDir: dir })

    const paseoMock: PaseoClient = {
      checkHealth: vi.fn(async () => ({ available: false, lastCheckedAt: new Date().toISOString(), lastError: 'Paseo daemon is not running' })),
      listProjects: vi.fn(async () => []),
      createWorktreeWorkspace: vi.fn(async () => ({ workspaceId: 'p_ws' })),
      dispatchAgent: vi.fn(async () => ({ agentId: 'p_agt', workspaceId: 'p_ws' })),
      inspectAgent: vi.fn(async () => ({ agentId: 'p_agt', status: 'idle', pendingPermissions: 0, needsInput: false })),
      listPermissions: vi.fn(async () => []),
      getAgentLogs: vi.fn(async () => ({ summary: '', changedFiles: [] })),
      sendFollowup: vi.fn(async () => {}),
      stopAgent: vi.fn(async () => {}),
      openAgent: vi.fn(async () => {}),
    }
    const sshMock: PaseoClient = {
      checkHealth: vi.fn(async () => ({ available: true, serverId: 'remote-vm', version: 'ssh:codex,codebuddy', lastCheckedAt: new Date().toISOString() })),
      listProjects: vi.fn(async () => []),
      createWorktreeWorkspace: vi.fn(async () => ({ workspaceId: 'sshws_1', branch: 'bot/web-ssh1' })),
      dispatchAgent: vi.fn(async () => ({ agentId: 'sshagt_1', workspaceId: 'sshws_1' })),
      inspectAgent: vi.fn(async () => ({ agentId: 'sshagt_1', status: 'completed', branch: 'bot/web-ssh1', pendingPermissions: 0, needsInput: false })),
      listPermissions: vi.fn(async () => []),
      getAgentLogs: vi.fn(async () => ({
        summary: '已完成走查修复\nMR_URL: https://git.internal/team/web/-/merge_requests/31',
        changedFiles: ['src/header.vue'],
      })),
      sendFollowup: vi.fn(async () => {}),
      stopAgent: vi.fn(async () => {}),
      openAgent: vi.fn(async () => {}),
    }

    const composite = new CompositeExecutor(paseoMock, sshMock)
    const cfgPath = join(dir, 'config.json')
    await writeFile(cfgPath, JSON.stringify({
      version: 1,
      server: { host: '127.0.0.1', port: 8790 },
      ui: { enabled: false },
      paseo: { executable: 'paseo' },
      ssh: { enabled: true, defaultHost: 'dev-box.internal', defaultProvider: 'codex', defaultMode: 'workspace-write' },
      routing: {
        defaultPolicy: 'require_approval',
        projects: [
          {
            name: 'web',
            path: '~/repos/web',
            executor: 'ssh',
            sshHost: 'dev-box.internal',
            delivery: { mode: 'create_pr_mr', verifyCommand: 'pnpm test' },
          },
        ],
        rules: [],
      },
    }))
    const parsedConfig = await readDaemonConfig(cfgPath)
    expect(parsedConfig.ssh?.defaultHost).toBe('dev-box.internal')

    const config = createDefaultDaemonConfig(parsedConfig.routing.projects)
    config.ssh = parsedConfig.ssh
    config.paseo.pollIntervalMs = 60_000

    const store = new TaskStore(paths.db)
    const eventBus = new DaemonEventBus()
    const writebacks: Array<{ stage: string, mrUrl?: string }> = []
    const tapdAdapter: IngressAdapter = {
      channel: 'tapd',
      start: async () => {},
      stop: async () => {},
      getHealth: () => ({ channel: 'tapd', enabled: true, status: 'connected', reconnectCount: 0 }),
      reportOutcome: async (_task, outcome) => { writebacks.push({ stage: outcome.stage, mrUrl: outcome.mrUrl }) },
    }
    const engine = new DaemonEngine({ config, paths, store, eventBus, paseo: composite, adapters: [tapdAdapter] })
    await engine.start()

    // Falls back to SSH health when local Paseo is stopped.
    expect(engine.getPaseoHealth()).toMatchObject({ available: true, serverId: 'remote-vm' })

    const pending = await engine.ingest({
      channel: 'tapd',
      externalMessageId: 'tapd:1:99',
      receivedAt: new Date().toISOString(),
      sender: { id: 'pm' },
      chat: { type: 'dm', id: '1' },
      text: '#web 修复导航对齐',
      attachments: [],
      sourceMeta: { kind: 'tapd', workspaceId: '1', bugId: '99' },
      reply: { replyText: async () => {} },
    })
    const dispatched = await engine.approveTask(pending.id)
    expect(dispatched.paseoHost).toBe('ssh:dev-box.internal')
    expect(paseoMock.dispatchAgent).not.toHaveBeenCalled()
    expect(sshMock.createWorktreeWorkspace).toHaveBeenCalledWith(expect.objectContaining({ host: 'ssh:dev-box.internal' }))
    expect(sshMock.dispatchAgent).toHaveBeenCalledWith(expect.objectContaining({ host: 'ssh:dev-box.internal', provider: 'codex', mode: 'workspace-write' }))

    await engine.pollPaseoNow()
    const done = store.getTask(pending.id)!
    expect(done.status).toBe('completed')
    expect(done.mrUrl).toBe('https://git.internal/team/web/-/merge_requests/31')
    expect(writebacks).toEqual([
      { stage: 'dispatched', mrUrl: undefined },
      { stage: 'completed', mrUrl: 'https://git.internal/team/web/-/merge_requests/31' },
    ])
    await engine.stop()
  })
})
