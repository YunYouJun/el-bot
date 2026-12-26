import { describe, expect, it, vi } from 'vitest'
import { buildScrubbedPaseoEnv, PaseoCliClient } from './paseo'

describe('paseoCliClient', () => {
  it('strips sensitive IM and daemon env vars before invoking paseo', () => {
    const env = buildScrubbedPaseoEnv({
      PATH: '/usr/bin',
      WECOM_BOT_SECRET: 'sec',
      QQ_BOT_APP_SECRET: 'qqsec',
      EL_BOT_DAEMON_TOKEN: 'tok',
      HOME: '/tmp/home',
    })
    expect(env.PATH).toBe('/usr/bin')
    expect(env.HOME).toBe('/tmp/home')
    expect(env.WECOM_BOT_SECRET).toBeUndefined()
    expect(env.QQ_BOT_APP_SECRET).toBeUndefined()
    expect(env.EL_BOT_DAEMON_TOKEN).toBeUndefined()
  })

  it('invokes createWorktreeWorkspace, dispatchAgent with images, inspectAgent PascalCase, and logs parsing', async () => {
    const calls: string[][] = []
    const execFn = vi.fn(async (_exe: string, args: string[]) => {
      calls.push(args)
      if (args[0] === 'workspace' && args[1] === 'create')
        return { stdout: JSON.stringify({ workspaceId: 'wks_1', branch: 'bot/app-123' }), stderr: '' }
      if (args[0] === 'run')
        return { stdout: JSON.stringify({ agentId: 'agt_1', workspaceId: 'wks_1' }), stderr: '' }
      if (args[0] === 'inspect') {
        return {
          stdout: JSON.stringify({
            Id: 'agt_1',
            Status: 'idle',
            WorkspaceId: 'wks_1',
            PendingPermissions: [{ id: 'perm_1' }],
            Worktree: { Branch: 'bot/app-123' },
          }),
          stderr: '',
        }
      }
      if (args[0] === 'logs') {
        return {
          stdout: JSON.stringify({
            items: [
              { type: 'tool_call', name: 'edit_file', detail: { input: { Path: 'src/index.ts' } } },
              { type: 'reasoning', text: 'Internal chain of thought should never be surfaced.' },
              { type: 'assistant_message', text: '已完成修复并通过测试。' },
            ],
          }),
          stderr: '',
        }
      }
      if (args[0] === 'permit')
        return { stdout: JSON.stringify([{ agentId: 'agt_1', id: 'perm_1', description: 'Run npm test' }]), stderr: '' }
      return { stdout: '{}', stderr: '' }
    })

    const client = new PaseoCliClient({ executable: 'paseo', execFn })
    const ws = await client.createWorktreeWorkspace({
      projectId: 'prj_1',
      path: '/tmp/app',
      branchName: 'bot/app-123',
      title: 'Fix bug',
    })
    expect(ws).toEqual({ workspaceId: 'wks_1', branch: 'bot/app-123' })

    const dispatched = await client.dispatchAgent({
      workspaceId: 'wks_1',
      provider: 'codex',
      mode: 'auto-review',
      title: 'Fix bug',
      prompt: 'Fix it',
      images: ['/tmp/shot.png'],
      labels: { 'el-bot.short-id': '12345678' },
    })
    expect(dispatched).toEqual({ agentId: 'agt_1', workspaceId: 'wks_1' })
    expect(calls[1]).toContain('--image')
    expect(calls[1]).toContain('/tmp/shot.png')
    expect(calls[1]).toContain('--no-wait')

    const inspect = await client.inspectAgent('agt_1')
    expect(inspect).toMatchObject({
      agentId: 'agt_1',
      status: 'idle',
      workspaceId: 'wks_1',
      branch: 'bot/app-123',
      pendingPermissions: 1,
      needsInput: true,
    })

    const logs = await client.getAgentLogs('agt_1', 20)
    expect(logs).toEqual({
      summary: '已完成修复并通过测试。',
      changedFiles: ['src/index.ts'],
    })

    const perms = await client.listPermissions()
    expect(perms).toEqual([{ agentId: 'agt_1', requestId: 'perm_1', description: 'Run npm test' }])

    await client.sendFollowup('agt_1', '请补充单测')
    expect(calls.at(-1)).toEqual(['send', 'agt_1', '--behavior', 'queue', '--no-wait', '--json', '请补充单测'])

    await client.openAgent('agt_1')
    expect(calls.at(-1)).toEqual(['agent', 'open', 'agt_1'])
  })
})
