import type { PaseoClient } from './paseo'
import type { IncomingTaskEvent, IngressAdapter, TaskRecord } from './types'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildScrubbedWecomCliEnv,
  buildSmartsheetQuerySql,
  collectEffectiveSmartsheetTargets,
  extractSmartsheetDocId,
  inferSmartsheetBinding,
  inspectSmartsheetSchema,
  upsertProjectSmartsheetBinding,
  WecomSmartsheetAdapter,
} from './adapters/smartsheet'
import { stripTapdHtml, TapdIngressAdapter } from './adapters/tapd'
import { createDefaultDaemonConfig, readDaemonConfig, resolveDaemonPaths } from './config'
import { DaemonEventBus } from './events'
import { buildScrubbedPaseoEnv, PaseoCliClient, PaseoTaskMonitor } from './paseo'
import { DaemonEngine } from './pipeline'
import { TaskStore } from './store'
import { buildPaseoTaskPrompt, extractMrUrl } from './triage'

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0))
    await rm(dir, { recursive: true, force: true })
})

describe('remote Paseo, MR extraction, TAPD, and Smartsheet adapters', () => {
  it('prepends --host on PaseoCliClient calls and strips TAPD/WECOM_CLI env vars', async () => {
    const env = buildScrubbedPaseoEnv({
      PATH: '/usr/bin',
      TAPD_API_TOKEN: 'tapd-secret',
      WECOM_CLI_TOKEN: 'cli-secret',
      WECOM_BOT_SECRET: 'bot-secret',
    })
    expect(env.PATH).toBe('/usr/bin')
    expect(env.TAPD_API_TOKEN).toBeUndefined()
    expect(env.WECOM_CLI_TOKEN).toBeUndefined()
    expect(env.WECOM_BOT_SECRET).toBeUndefined()

    const calls: string[][] = []
    const client = new PaseoCliClient({
      executable: 'paseo',
      host: 'default-dev.internal:6767',
      execFn: async (_exe, args) => {
        calls.push(args)
        if (args.includes('status'))
          return { stdout: JSON.stringify({ connectedDaemon: 'reachable', version: '0.25.0' }), stderr: '' }
        if (args.includes('create'))
          return { stdout: JSON.stringify({ workspaceId: 'wks_r1', branch: 'bot/app-1' }), stderr: '' }
        if (args.includes('run'))
          return { stdout: JSON.stringify({ agentId: 'agt_r1', workspaceId: 'wks_r1' }), stderr: '' }
        if (args.includes('inspect'))
          return { stdout: JSON.stringify({ Id: 'agt_r1', Status: 'idle', WorkspaceId: 'wks_r1' }), stderr: '' }
        if (args.includes('permit'))
          return { stdout: '[]', stderr: '' }
        return { stdout: '{}', stderr: '' }
      },
    })

    const health = await client.checkHealth()
    expect(health.available).toBe(true)
    expect(calls[0]).toEqual(['--host', 'default-dev.internal:6767', 'status', '--json'])

    await client.createWorktreeWorkspace({
      path: '/data/app',
      branchName: 'bot/app-1',
      title: 'Fix QA issue',
      host: 'override-host.internal:6767',
    })
    expect(calls[1].slice(0, 2)).toEqual(['--host', 'override-host.internal:6767'])

    await client.openAgent('agt_r1', 'override-host.internal:6767')
    expect(calls.at(-1)).toEqual(['--host', 'override-host.internal:6767', 'agent', 'open', 'agt_r1'])

    const completed: string[] = []
    const monitor = new PaseoTaskMonitor(
      client,
      {
        onRunning: async () => {},
        onNeedsInput: async () => {},
        onCompleted: async (id) => { completed.push(id) },
        onFailed: async () => {},
      },
      { pollIntervalMs: 60_000, timeoutMs: 60_000 },
    )
    monitor.track({ id: 't1', paseoAgentId: 'agt_r1', paseoHost: 'override-host.internal:6767', status: 'dispatched' })
    await monitor.pollOnce()
    expect(completed).toEqual(['t1'])
    const permitCall = calls.find(args => args.includes('permit'))
    const inspectCall = calls.find(args => args.includes('inspect'))
    expect(permitCall?.slice(0, 2)).toEqual(['--host', 'override-host.internal:6767'])
    expect(inspectCall?.slice(0, 2)).toEqual(['--host', 'override-host.internal:6767'])
  })

  it('extracts MR/PR URLs and generates create_pr_mr prompts', () => {
    expect(extractMrUrl('完成修复\nMR_URL: https://git.internal/org/repo/-/merge_requests/88。')).toBe('https://git.internal/org/repo/-/merge_requests/88')
    expect(extractMrUrl('PR_URL：https://github.com/org/repo/pull/12)')).toBe('https://github.com/org/repo/pull/12')
    expect(extractMrUrl('已提交至 https://git.internal/team/app/merge_requests/5，待评审。')).toBe('https://git.internal/team/app/merge_requests/5')
    expect(extractMrUrl('未创建合并请求')).toBeUndefined()

    const task: TaskRecord = {
      id: 'id-1',
      shortId: 'id-1',
      channel: 'tapd',
      externalMessageId: 'tapd:100:200',
      senderId: 'alice',
      chatType: 'dm',
      chatId: '100',
      rawText: '修复标题换行',
      attachments: [],
      status: 'queued',
      title: '修复标题换行',
      summary: '修复标题换行',
      targetProject: 'web',
      suggestedAction: 'create mr',
      riskLevel: 'low',
      policy: 'require_approval',
      sourceUrl: 'https://www.tapd.cn/100/bugtrace/bugs/view?bug_id=200',
      changedFiles: [],
      createdAt: '2026-12-31T00:00:00.000Z',
      updatedAt: '2026-12-31T00:00:00.000Z',
    }
    const prompt = buildPaseoTaskPrompt(task, {
      name: 'web',
      path: '/data/web',
      paseoHost: 'dev-box.internal:6767',
      delivery: {
        mode: 'create_pr_mr',
        verifyCommand: 'pnpm lint && pnpm test',
        prCommand: 'gf mr create --draft',
        targetBranch: 'develop',
      },
    })
    expect(prompt).toContain('来源链接：https://www.tapd.cn/100/bugtrace/bugs/view?bug_id=200')
    expect(prompt).toContain('远端 Paseo 主机 dev-box.internal:6767')
    expect(prompt).toContain('pnpm lint && pnpm test')
    expect(prompt).toContain('gf mr create --draft')
    expect(prompt).toContain('develop')
    expect(prompt).toContain('MR_URL: <链接>')
  })

  it('strips TAPD HTML, polls bugs, and posts completion comment + optional status update', async () => {
    expect(stripTapdHtml('<p>复现步骤：<br/>1. 打开首页</p><img src="https://img.example/a.png"/><div>实际：&lt;错位&gt;</div>'))
      .toContain('[图片: https://img.example/a.png]')
    expect(stripTapdHtml('<div>实际：&lt;错位&gt;</div>')).toBe('实际：<错位>')

    const requests: Array<{ url: string, method: string, auth: string | null, body?: unknown }> = []
    const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const headers = new Headers(init?.headers)
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      requests.push({ url, method, auth: headers.get('authorization'), body })
      if (method === 'GET') {
        return new Response(JSON.stringify({
          status: 1,
          data: [
            {
              Bug: {
                id: '9001',
                title: '移动端按钮错位',
                description: '<p>走查问题</p><img src="https://img.example/shot.png">',
                reporter: 'pm_alice',
                status: 'new',
                severity: 'normal',
                workspace_id: '1001',
              },
            },
          ],
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ status: 1, data: {} }), { status: 200 })
    })

    const received: IncomingTaskEvent[] = []
    const adapter = new TapdIngressAdapter({
      config: {
        enabled: true,
        apiBaseUrl: 'https://api.tapd.cn',
        webBaseUrl: 'https://www.tapd.cn',
        apiUser: 'bot_user',
        apiPassword: 'bot_password',
        resolvedStatus: 'resolved',
        workspaces: [{ workspaceId: '1001', project: 'crm', owners: ['bob'], statuses: ['new', 'in_progress'] }],
      },
      fetchFn,
    })
    await adapter.start({
      onTaskEvent: async (ev) => { received.push(ev) },
      onApprovalAction: async () => {},
      onHealthChange: () => {},
    })
    await adapter.pollOnce()
    await adapter.stop()

    expect(received).toHaveLength(1)
    expect(received[0].externalMessageId).toBe('tapd:1001:9001')
    expect(received[0].sourceUrl).toBe('https://www.tapd.cn/1001/bugtrace/bugs/view?bug_id=9001')
    expect(received[0].text).toContain('#crm [TAPD #9001] 移动端按钮错位')
    expect(received[0].text).toContain('[图片: https://img.example/shot.png]')
    expect(requests[0].auth).toMatch(/^Basic /)
    expect(requests[0].url).toContain('current_owner=bob')
    expect(requests[0].url).toContain('status=new%7Cin_progress')

    await adapter.reportOutcome({
      id: 't1',
      shortId: 'abcd1234',
      channel: 'tapd',
      externalMessageId: 'tapd:1001:9001',
      senderId: 'pm_alice',
      chatType: 'dm',
      chatId: '1001',
      rawText: 'bug',
      attachments: [],
      status: 'completed',
      title: '移动端按钮错位',
      summary: '已修复',
      suggestedAction: 'review',
      riskLevel: 'low',
      policy: 'require_approval',
      sourceMeta: { kind: 'tapd', workspaceId: '1001', bugId: '9001' },
      changedFiles: ['src/btn.ts'],
      createdAt: '',
      updatedAt: '',
    }, {
      stage: 'completed',
      branch: 'bot/crm-abcd1234',
      mrUrl: 'https://git.internal/team/crm/-/merge_requests/19',
      summary: '已修复按钮对齐',
      changedFiles: ['src/btn.ts'],
    })

    const commentCall = requests.find(r => r.url.endsWith('/comments'))
    const statusCall = requests.find(r => r.method === 'POST' && r.url.endsWith('/bugs'))
    expect(commentCall?.body).toMatchObject({ workspace_id: '1001', entry_id: '9001', entry_type: 'bug' })
    expect(String((commentCall?.body as { description: string }).description)).toContain('merge_requests/19')
    expect(statusCall?.body).toEqual({ workspace_id: '1001', id: '9001', status: 'resolved' })
  })

  it('builds safe Smartsheet SQL, reads spilled JSON, writes back once, and surfaces 851003 clearly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'el-bot-ss-'))
    tempDirs.push(dir)
    const spilledFile = join(dir, 'rows.json')
    await writeFile(spilledFile, JSON.stringify({
      errcode: 0,
      values: [JSON.stringify({
        rows: [
          {
            RECORD_ID: 'rec_1',
            问题描述: '弹窗遮挡按钮',
            补充说明: 'iOS 小屏复现',
            项目: 'mobile-web',
            提单人: [{ name: '产品小王', id: 'wx_wang' }],
            状态: '待处理',
          },
        ],
      })],
    }))

    const target = {
      id: 'walkthrough',
      docId: 's3_test_doc',
      docUrl: 'https://doc.weixin.qq.com/smartsheet/s3_test_doc',
      sheetTitle: '走查问题',
      whereSql: '`状态` = "待处理"',
      writeback: true,
      fields: {
        title: '问题描述',
        description: '补充说明',
        project: '项目',
        owner: '提单人',
        status: '状态',
        mrUrl: 'MR链接',
        result: '处理结果',
      },
      statusValues: {
        dispatched: '处理中',
        completed: '待验收',
        failed: '处理失败',
      },
    }
    const sql = buildSmartsheetQuerySql(target)
    expect(sql).toBe('SELECT RECORD_ID, `问题描述`, `补充说明`, `项目`, `提单人`, `状态`, `MR链接`, `处理结果` FROM `走查问题` WHERE `状态` = "待处理" LIMIT 50')
    expect(() => buildSmartsheetQuerySql({ ...target, sheetTitle: 'bad`title' })).toThrow()
    expect(() => buildSmartsheetQuerySql({ ...target, whereSql: '1=1; DROP TABLE x' })).toThrow()

    const scrubbed = buildScrubbedWecomCliEnv({ PATH: '/usr/bin', WECOM_BOT_SECRET: 's', TAPD_API_TOKEN: 't' })
    expect(scrubbed.PATH).toBe('/usr/bin')
    expect(scrubbed.WECOM_BOT_SECRET).toBeUndefined()
    expect(scrubbed.TAPD_API_TOKEN).toBeUndefined()

    const calls: string[][] = []
    let failWrite851003 = false
    const adapter = new WecomSmartsheetAdapter({
      config: { enabled: true, executable: 'wecom-cli', targets: [target] },
      execFn: async (_exe, args) => {
        calls.push(args)
        if (args[2] === 'query')
          return { stdout: `Output saved to ${spilledFile}`, stderr: '' }
        if (failWrite851003)
          return { stdout: JSON.stringify({ errcode: 851003, errmsg: 'no authority' }), stderr: '' }
        return { stdout: JSON.stringify({ errcode: 0 }), stderr: '' }
      },
    })
    const events: IncomingTaskEvent[] = []
    await adapter.start({
      onTaskEvent: async (ev) => { events.push(ev) },
      onApprovalAction: async () => {},
      onHealthChange: () => {},
    })
    await adapter.pollOnce()
    expect(events).toHaveLength(1)
    expect(events[0].externalMessageId).toBe('smartsheet:walkthrough:rec_1')
    expect(events[0].sender.name).toBe('产品小王')
    expect(events[0].text).toContain('#mobile-web [智能表格 · 走查问题] 弹窗遮挡按钮')

    const baseTask: TaskRecord = {
      id: 's1',
      shortId: 'ss123456',
      channel: 'smartsheet',
      externalMessageId: 'smartsheet:walkthrough:rec_1',
      senderId: '产品小王',
      chatType: 'dm',
      chatId: 'walkthrough',
      rawText: '弹窗遮挡按钮',
      attachments: [],
      status: 'completed',
      title: '弹窗遮挡按钮',
      summary: '',
      suggestedAction: '',
      riskLevel: 'low',
      policy: 'require_approval',
      sourceMeta: { kind: 'smartsheet', targetId: 'walkthrough', docId: 's3_test_doc', sheetTitle: '走查问题', recordId: 'rec_1' },
      changedFiles: [],
      createdAt: '',
      updatedAt: '',
    }
    await adapter.reportOutcome(baseTask, {
      stage: 'completed',
      branch: 'bot/mobile-web-ss123456',
      mrUrl: 'https://git.internal/team/mobile-web/-/merge_requests/7',
      summary: '修复完成',
    })
    const updatePayload = JSON.parse(calls[1][4]) as { docid: string, records: Array<{ record_id: string, values: Record<string, string> }> }
    expect(updatePayload.docid).toBe('s3_test_doc')
    expect(updatePayload.records[0].record_id).toBe('rec_1')
    expect(updatePayload.records[0].values.状态).toBe('待验收')
    expect(updatePayload.records[0].values.MR链接).toBe('https://git.internal/team/mobile-web/-/merge_requests/7')

    failWrite851003 = true
    await expect(adapter.reportOutcome(baseTask, { stage: 'failed', errorMessage: 'boom' }))
      .rejects
      .toThrow(/851003|Webhook/)
    await adapter.stop()
  })

  it('migrates legacy SQLite tasks schema and runs full TAPD -> WeCom notify -> remote Paseo -> MR writeback E2E', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'el-bot-walkthrough-e2e-'))
    tempDirs.push(dir)
    const paths = resolveDaemonPaths({ baseDir: dir })

    // Create a legacy tasks table without the 4 new columns.
    const legacy = new DatabaseSync(paths.db)
    legacy.exec(`
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        short_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        external_message_id TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        sender_name TEXT,
        chat_type TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        raw_text TEXT NOT NULL,
        quote_json TEXT,
        attachments_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        target_project TEXT,
        suggested_action TEXT NOT NULL DEFAULT '',
        risk_level TEXT NOT NULL DEFAULT 'medium',
        policy TEXT NOT NULL DEFAULT 'require_approval',
        matched_rule_id TEXT,
        downgraded_reason TEXT,
        provider TEXT,
        mode TEXT,
        todo_path TEXT,
        paseo_workspace_id TEXT,
        paseo_agent_id TEXT,
        paseo_branch TEXT,
        paseo_state TEXT,
        result_summary TEXT,
        changed_files_json TEXT NOT NULL DEFAULT '[]',
        error_message TEXT,
        needs_input_prompt TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );
      CREATE UNIQUE INDEX idx_tasks_dedup ON tasks (channel, external_message_id);
      CREATE TABLE task_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE daemon_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)
    legacy.close()

    const config = createDefaultDaemonConfig([
      {
        name: 'crm',
        path: '/data/repos/crm',
        paseoHost: 'remote-dev.internal:6767',
        provider: 'codex',
        delivery: { mode: 'create_pr_mr', verifyCommand: 'pnpm test', targetBranch: 'main' },
      },
    ])
    config.notifications = { wecomChatId: 'qa-group-1' }
    config.paseo.pollIntervalMs = 60_000

    const store = new TaskStore(paths.db)
    const eventBus = new DaemonEventBus()
    const wecomMessages: Array<{ chatId: string, content: string }> = []
    const wecomAdapter: IngressAdapter = {
      channel: 'wecom',
      start: async () => {},
      stop: async () => {},
      getHealth: () => ({ channel: 'wecom', enabled: true, status: 'connected', reconnectCount: 0 }),
      sendProactive: async (chatId, content) => { wecomMessages.push({ chatId, content }) },
    }
    const outcomes: Array<{ stage: string, mrUrl?: string }> = []
    const tapdAdapter: IngressAdapter = {
      channel: 'tapd',
      start: async () => {},
      stop: async () => {},
      getHealth: () => ({ channel: 'tapd', enabled: true, status: 'connected', reconnectCount: 0 }),
      reportOutcome: async (_task, outcome) => { outcomes.push({ stage: outcome.stage, mrUrl: outcome.mrUrl }) },
    }
    const paseo: PaseoClient = {
      checkHealth: vi.fn(async () => ({ available: true, version: '0.25.0', lastCheckedAt: new Date().toISOString() })),
      listProjects: vi.fn(async () => []),
      createWorktreeWorkspace: vi.fn(async () => ({ workspaceId: 'wks_9', branch: 'bot/crm-test' })),
      dispatchAgent: vi.fn(async () => ({ agentId: 'agt_9', workspaceId: 'wks_9' })),
      inspectAgent: vi.fn(async () => ({ agentId: 'agt_9', status: 'idle', pendingPermissions: 0, needsInput: false })),
      listPermissions: vi.fn(async () => []),
      getAgentLogs: vi.fn(async () => ({
        summary: '已完成修复。\nMR_URL: https://git.internal/team/crm/-/merge_requests/99',
        changedFiles: ['src/view.ts'],
      })),
      sendFollowup: vi.fn(async () => {}),
      stopAgent: vi.fn(async () => {}),
      openAgent: vi.fn(async () => {}),
    }

    const engine = new DaemonEngine({ config, paths, store, eventBus, paseo, adapters: [wecomAdapter, tapdAdapter] })
    await engine.start()

    const pending = await engine.ingest({
      channel: 'tapd',
      externalMessageId: 'tapd:1001:555',
      receivedAt: new Date().toISOString(),
      sender: { id: 'pm_bob', name: 'PM Bob' },
      chat: { type: 'dm', id: '1001' },
      text: '#crm [TAPD #555] 表格列宽溢出',
      attachments: [],
      sourceUrl: 'https://www.tapd.cn/1001/bugtrace/bugs/view?bug_id=555',
      sourceMeta: { kind: 'tapd', workspaceId: '1001', bugId: '555' },
      reply: { replyText: async () => {} },
    })
    expect(pending.status).toBe('pending_approval')
    expect(wecomMessages.some(m => m.chatId === 'qa-group-1' && m.content.includes(`批准 ${pending.shortId}`))).toBe(true)

    const dispatched = await engine.approveTask(pending.id)
    expect(dispatched.status).toBe('dispatched')
    expect(dispatched.paseoHost).toBe('remote-dev.internal:6767')
    expect(paseo.createWorktreeWorkspace).toHaveBeenCalledWith(expect.objectContaining({ host: 'remote-dev.internal:6767' }))
    expect(paseo.dispatchAgent).toHaveBeenCalledWith(expect.objectContaining({
      host: 'remote-dev.internal:6767',
      prompt: expect.stringContaining('MR_URL: <链接>'),
    }))

    await engine.pollPaseoNow()
    const completed = store.getTask(pending.id)!
    expect(completed.status).toBe('completed')
    expect(completed.mrUrl).toBe('https://git.internal/team/crm/-/merge_requests/99')
    expect(completed.sourceUrl).toBe('https://www.tapd.cn/1001/bugtrace/bugs/view?bug_id=555')
    expect(outcomes).toEqual([
      { stage: 'dispatched', mrUrl: undefined },
      { stage: 'completed', mrUrl: 'https://git.internal/team/crm/-/merge_requests/99' },
    ])
    expect(wecomMessages.some(m => m.chatId === 'qa-group-1' && m.content.includes('merge_requests/99'))).toBe(true)
    expect(store.listEvents(pending.id).some(ev => ev.type === 'writeback')).toBe(true)

    // Verify duplicate event is ignored cleanly.
    const dup = await engine.ingest({
      channel: 'tapd',
      externalMessageId: 'tapd:1001:555',
      receivedAt: new Date().toISOString(),
      sender: { id: 'pm_bob' },
      chat: { type: 'dm', id: '1001' },
      text: 'dup',
      attachments: [],
      reply: { replyText: async () => {} },
    })
    expect(dup.id).toBe(pending.id)

    await engine.stop()

    // Validate config reader accepts full walkthrough config with env secrets.
    const cfgPath = join(dir, 'config.json')
    await writeFile(cfgPath, JSON.stringify({
      version: 1,
      server: { host: '127.0.0.1', port: 8790 },
      ui: { enabled: false },
      paseo: { executable: 'paseo', host: 'remote-dev.internal:6767' },
      notifications: { wecomChatId: 'qa-group-1' },
      tapd: { enabled: true, workspaces: [{ workspaceId: '1001', project: 'crm' }] },
      smartsheet: {
        enabled: true,
        targets: [{ id: 's1', docId: 's3_abc', sheetTitle: '走查', fields: { title: '标题' } }],
      },
      routing: {
        defaultPolicy: 'require_approval',
        projects: [{ name: 'crm', path: '/data/crm', paseoHost: 'remote-dev.internal:6767', delivery: { mode: 'create_pr_mr' } }],
        rules: [{ id: 'r1', name: 'TAPD', project: 'crm', policy: 'require_approval', channels: ['tapd', 'smartsheet'] }],
      },
    }))
    const parsed = await readDaemonConfig(cfgPath, { TAPD_API_TOKEN: 'secret-tok' })
    expect(parsed.tapd?.apiToken).toBe('secret-tok')
    expect(parsed.smartsheet?.targets[0].sheetTitle).toBe('走查')
    expect(parsed.notifications?.wecomChatId).toBe('qa-group-1')
  })

  it('supports TAPD tokenCommand refresh, bugUrlTemplate, createdAfter cutoff, and shouldSkipBug dedup', async () => {
    let tokenCalls = 0
    const seenUrls: string[] = []
    const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      seenUrls.push(url)
      const auth = new Headers(init?.headers).get('authorization')
      if (auth === 'Bearer expired-token')
        return new Response(JSON.stringify({ status: 401, info: 'The access token provided has expired' }), { status: 401 })
      return new Response(JSON.stringify({
        status: 1,
        data: [
          { Bug: { id: '2001', title: 'Old bug', created: '2026-12-01 10:00:00', workspace_id: '1001' } },
          { Bug: { id: '2002', title: 'Already handed off', created: '2026-12-31 12:00:00', workspace_id: '1001' } },
          { Bug: { id: '2003', title: 'Fresh bug', created: '2026-12-31 13:00:00', workspace_id: '1001' } },
        ],
      }), { status: 200 })
    })

    const received: IncomingTaskEvent[] = []
    const adapter = new TapdIngressAdapter({
      config: {
        enabled: true,
        apiBaseUrl: 'https://api.tapd.example',
        webBaseUrl: 'https://tapd.example/tapd_fe',
        bugUrlTemplate: '{webBaseUrl}/{workspaceId}/bug/detail/{bugId}',
        tokenCommand: ['node', 'get-token.mjs'],
        tokenCacheMs: 60_000,
        workspaces: [{ workspaceId: '1001', createdAfter: '2026-12-31 11:00:00' }],
      },
      fetchFn,
      execTokenCommandFn: async () => {
        tokenCalls += 1
        return tokenCalls === 1 ? 'expired-token' : 'fresh-token'
      },
      shouldSkipBug: async ({ bugId }) => bugId === '2002',
    })

    await adapter.start({
      onTaskEvent: async (ev) => { received.push(ev) },
      onApprovalAction: async () => {},
      onHealthChange: () => {},
    })
    await adapter.pollOnce()
    await adapter.stop()

    expect(tokenCalls).toBe(2)
    expect(seenUrls[0]).toContain('created=%3E2026-12-31+11%3A00%3A00')
    expect(received).toHaveLength(1)
    expect(received[0].externalMessageId).toBe('tapd:1001:2003')
    expect(received[0].sourceUrl).toBe('https://tapd.example/tapd_fe/1001/bug/detail/2003')
  })

  it('supports per-project Smartsheet bindings, docUrl extraction, and isolated polling errors', async () => {
    expect(extractSmartsheetDocId('https://doc.weixin.qq.com/smartsheet/s3_demoDoc12345?tab=t1')).toBe('s3_demoDoc12345')
    expect(extractSmartsheetDocId('https://doc.weixin.qq.com/smartsheet/view?docid=s3_queryDoc678')).toBe('s3_queryDoc678')
    expect(extractSmartsheetDocId('s3_rawDoc999')).toBe('s3_rawDoc999')
    expect(extractSmartsheetDocId('invalid doc id')).toBeUndefined()

    const merged = collectEffectiveSmartsheetTargets({
      smartsheet: {
        enabled: false,
        executable: 'wecom-cli',
        pollIntervalMs: 60_000,
        targets: [
          { id: 'shared', docId: 's3_shared001', sheetTitle: '总表', fields: { title: '标题' } },
        ],
      },
      routing: {
        defaultPolicy: 'require_approval',
        projects: [
          {
            name: 'app-a',
            path: '/tmp/app-a',
            smartsheets: [
              {
                docUrl: 'https://doc.weixin.qq.com/smartsheet/s3_appASheet01',
                sheetTitle: 'A走查',
                fields: { title: '问题', status: '状态', mrUrl: 'MR', result: '结果' },
              },
              {
                enabled: false,
                docId: 's3_disabled001',
                sheetTitle: '已停用',
                fields: { title: '问题' },
              },
            ],
          },
          {
            name: 'app-b',
            path: '/tmp/app-b',
            smartsheets: [
              {
                docUrl: 'https://doc.weixin.qq.com/smartsheet/s3_appBSheet02',
                sheetTitle: 'B走查',
                fields: { title: '问题', status: '状态', mrUrl: 'MR', result: '结果' },
              },
            ],
          },
        ],
        rules: [],
      },
    })
    expect(merged.map(t => [t.id, t.docId, t.defaultProject])).toEqual([
      ['shared', 's3_shared001', undefined],
      ['project:app-a:1', 's3_appASheet01', 'app-a'],
      ['project:app-b:1', 's3_appBSheet02', 'app-b'],
    ])

    const received: IncomingTaskEvent[] = []
    const healthUpdates: Array<{ status: string, lastError?: string }> = []
    const adapter = new WecomSmartsheetAdapter({
      config: { enabled: false, executable: 'wecom-cli', pollIntervalMs: 60_000, targets: [] },
      getTargets: () => merged.filter(t => t.defaultProject),
      execFn: async (_exe, args) => {
        if (args.includes('s3_appASheet01'))
          throw new Error('errcode 851003 no authority')
        return {
          stdout: JSON.stringify({
            errcode: 0,
            values: [
              JSON.stringify({
                rows: [{ RECORD_ID: 'rec-b1', 问题: 'B端排版错位', 状态: '待处理' }],
              }),
            ],
          }),
          stderr: '',
        }
      },
    })
    await adapter.start({
      onTaskEvent: async (ev) => { received.push(ev) },
      onApprovalAction: async () => {},
      onHealthChange: (h) => { healthUpdates.push({ status: h.status, lastError: h.lastError }) },
    })
    await adapter.pollOnce()
    await adapter.stop()

    expect(received).toHaveLength(1)
    expect(received[0].text).toContain('#app-b [智能表格 · B走查] B端排版错位')
    expect(received[0].sourceMeta?.targetId).toBe('project:app-b:1')
    expect(healthUpdates.at(-2)?.lastError).toContain('[project:app-a:1]')

    const dir = await mkdtemp(join(tmpdir(), 'el-bot-proj-ss-'))
    tempDirs.push(dir)
    const cfgPath = join(dir, 'config.json')
    await writeFile(cfgPath, JSON.stringify({
      version: 1,
      server: { host: '127.0.0.1', port: 8790 },
      ui: { enabled: false },
      paseo: { executable: 'paseo' },
      routing: {
        defaultPolicy: 'require_approval',
        projects: [{
          name: 'app-a',
          path: '/tmp/app-a',
          smartsheets: [{
            docUrl: 'https://doc.weixin.qq.com/smartsheet/s3_appASheet01',
            sheetTitle: 'A走查',
            fields: { title: '问题' },
          }],
        }],
        rules: [],
      },
    }))
    const parsed = await readDaemonConfig(cfgPath, {})
    expect(parsed.routing.projects[0].smartsheets?.[0].docId).toBe('s3_appASheet01')

    await writeFile(cfgPath, JSON.stringify({
      version: 1,
      server: { host: '127.0.0.1', port: 8790 },
      ui: { enabled: false },
      paseo: { executable: 'paseo' },
      routing: {
        defaultPolicy: 'require_approval',
        projects: [{
          name: 'app-a',
          path: '/tmp/app-a',
          smartsheets: [{
            docUrl: 'https://doc.weixin.qq.com/smartsheet/s3_appASheet01',
            sheetTitle: 'A走查',
            whereSql: '1=1; DROP TABLE x',
            fields: { title: '问题' },
          }],
        }],
        rules: [],
      },
    }))
    await expect(readDaemonConfig(cfgPath, {})).rejects.toThrow()
  })

  it('infers Smartsheet bindings, inspects multi-sheet schemas, and deduplicates project bindings', async () => {
    const inferred = inferSmartsheetBinding({
      docId: 's3_auto12345',
      docUrl: 'https://doc.weixin.qq.com/smartsheet/s3_auto12345',
      sheetTitle: '走查问题',
      fields: [
        { title: '问题描述', type: 'text' },
        { title: '补充说明', type: 'text' },
        { title: '提单人', type: 'user' },
        { title: '状态', type: 'single_select', options: ['待处理', '处理中', '待验收', '处理失败'] },
        { title: 'MR链接', type: 'url' },
        { title: '处理结果', type: 'text' },
      ],
    })
    expect(inferred.fields).toEqual({
      title: '问题描述',
      description: '补充说明',
      owner: '提单人',
      status: '状态',
      mrUrl: 'MR链接',
      result: '处理结果',
    })
    expect(inferred.whereSql).toBe('`状态` = "待处理"')
    expect(inferred.statusValues).toEqual({
      dispatched: '处理中',
      running: '处理中',
      completed: '待验收',
      failed: '处理失败',
    })

    const inspected = await inspectSmartsheetSchema({
      docUrlOrId: 'https://doc.weixin.qq.com/smartsheet/s3_multi67890',
      execFn: async (_exe, args) => {
        if (args.includes('sheets')) {
          return {
            stdout: JSON.stringify({
              name: '项目走查总册',
              sheets: [
                { sheet_id: 'sh1', title: '概览仪表盘', type: 'dashboard', chart_count: 2 },
                { sheet_id: 'sh2', title: '移动端走查', type: 'smartsheet', field_count: 3, record_count: 12 },
              ],
            }),
            stderr: '',
          }
        }
        return {
          stdout: JSON.stringify({
            errcode: 0,
            fields: [
              { field_title: '缺陷标题', field_type: 'text' },
              {
                field_title: '解决状态',
                field_type: 'single_select',
                property_single_select: { options: [{ text: '新建' }, { text: '修复中' }, { text: '已解决' }] },
              },
              { field_title: '代码链接', field_type: 'url' },
            ],
          }),
          stderr: '',
        }
      },
    })
    expect(inspected.docName).toBe('项目走查总册')
    expect(inspected.sheets).toHaveLength(1)
    expect(inspected.sheets[0].title).toBe('移动端走查')
    expect(inspected.sheets[0].suggestedBinding.whereSql).toBe('`解决状态` = "新建"')
    expect(inspected.sheets[0].suggestedBinding.fields.mrUrl).toBe('代码链接')

    const initialRouting = {
      defaultPolicy: 'require_approval' as const,
      projects: [{ name: 'demo', path: '/tmp/demo' }],
      rules: [],
    }
    const first = upsertProjectSmartsheetBinding(initialRouting, 'demo', { ...inferred, id: 'custom-id' })
    expect(first.replaced).toBe(false)
    expect(first.routing.projects[0].smartsheets).toHaveLength(1)

    const second = upsertProjectSmartsheetBinding(first.routing, 'demo', {
      ...inferred,
      whereSql: '`状态` = "新建"',
    })
    expect(second.replaced).toBe(true)
    expect(second.routing.projects[0].smartsheets).toHaveLength(1)
    expect(second.routing.projects[0].smartsheets?.[0].id).toBe('custom-id')
    expect(second.routing.projects[0].smartsheets?.[0].whereSql).toBe('`状态` = "新建"')
  })
})
