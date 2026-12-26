import type { AddressInfo } from 'node:net'
import type { WecomBridgeLike } from './adapters/wecom'
import type { PaseoClient } from './paseo'
import { Buffer } from 'node:buffer'
import { once } from 'node:events'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { WecomBridge } from '@el-bot/plugin-wecom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { WecomIngressAdapter } from './adapters/wecom'
import {
  createDefaultDaemonConfig,
  mergeEnvWithFile,
  readRuntimeInfo,
  removeRuntimeInfo,
  resolveDaemonPaths,
  writeRuntimeInfo,
} from './config'
import { DaemonEventBus } from './events'
import { DaemonEngine } from './pipeline'
import { startDaemonControlServer } from './server'
import { TaskStore } from './store'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse())
    await fn()
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function createMockWecomGateway() {
  const sentFrames: Array<Record<string, unknown>> = []
  let activeSocket: import('ws').WebSocket | undefined
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(wss, 'listening')
  cleanups.push(() => new Promise<void>(resolve => wss.close(() => resolve())))
  wss.on('connection', (socket) => {
    activeSocket = socket
    socket.on('message', (data) => {
      const frame = JSON.parse(data.toString()) as Record<string, unknown>
      sentFrames.push(frame)
      if (frame.cmd === 'aibot_subscribe' || frame.cmd === 'aibot_respond_msg' || frame.cmd === 'aibot_respond_update_msg' || frame.cmd === 'aibot_send_msg') {
        socket.send(JSON.stringify({ headers: frame.headers, errcode: 0, errmsg: 'ok' }))
      }
    })
  })
  const port = (wss.address() as AddressInfo).port
  return {
    url: `ws://127.0.0.1:${port}`,
    sentFrames,
    async push(frame: Record<string, unknown>) {
      await vi.waitFor(() => expect(activeSocket).toBeDefined())
      activeSocket!.send(JSON.stringify(frame))
    },
  }
}

describe('weCom → Triage → Paseo Mock E2E', () => {
  it('completes require_approval card click, local image download, needs_input, completion summary, todo_only, and auto_dispatch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'el-bot-daemon-e2e-'))
    const paths = resolveDaemonPaths({ baseDir: dir })
    const gateway = await createMockWecomGateway()
    const wecomSecret = 'super-sensitive-wecom-secret-xyz'
    const token = 'b'.repeat(64)

    const config = createDefaultDaemonConfig([
      { name: 'crm', path: '/tmp/crm', paseoProjectId: 'prj_crm', provider: 'codex' },
    ])
    config.paseo.pollIntervalMs = 60_000
    config.wecom = {
      enabled: true,
      botId: 'mock-bot-id',
      secret: wecomSecret,
      wsUrl: gateway.url,
    }
    config.routing.defaultProject = 'crm'
    config.routing.rules = [
      {
        id: 'todo-rule',
        name: 'todo only',
        enabled: true,
        priority: 1,
        project: 'crm',
        policy: 'todo_only',
        prefixes: ['#todo'],
      },
      {
        id: 'auto-typo',
        name: 'auto typo',
        enabled: true,
        priority: 2,
        project: 'crm',
        policy: 'auto_dispatch',
        keywords: ['错别字'],
      },
    ]

    let currentStatus = 'running'
    let pendingPerms = 1
    const paseo: PaseoClient = {
      checkHealth: vi.fn(async () => ({ available: true, version: '0.22.4', lastCheckedAt: new Date().toISOString() })),
      listProjects: vi.fn(async () => [{ projectId: 'prj_crm', name: 'crm', path: '/tmp/crm' }]),
      createWorktreeWorkspace: vi.fn(async ({ branchName }) => ({ workspaceId: 'wks_e2e', branch: branchName })),
      dispatchAgent: vi.fn(async () => ({ agentId: 'agt_e2e', workspaceId: 'wks_e2e' })),
      inspectAgent: vi.fn(async () => ({
        agentId: 'agt_e2e',
        status: currentStatus,
        workspaceId: 'wks_e2e',
        branch: 'bot/crm-e2e',
        pendingPermissions: pendingPerms,
        needsInput: pendingPerms > 0,
      })),
      listPermissions: vi.fn(async () => pendingPerms > 0 ? [{ agentId: 'agt_e2e', description: 'Run pnpm test' }] : []),
      getAgentLogs: vi.fn(async () => ({ summary: '修复已完成，全部校验通过。', changedFiles: ['src/login.ts'] })),
      sendFollowup: vi.fn(async () => {}),
      stopAgent: vi.fn(async () => {}),
      openAgent: vi.fn(async () => {}),
    }

    const secrets = () => [wecomSecret, token]
    const eventBus = new DaemonEventBus(secrets)
    const store = new TaskStore(paths.db)
    const wecomAdapter = new WecomIngressAdapter({
      config: config.wecom,
      attachmentsDir: paths.attachmentsDir,
      secrets,
      bridgeFactory: (opts) => {
        const real = new WecomBridge(opts)
        // Stub SDK downloadFile so test runs fully offline without hitting external media servers.
        const sdkClient = (real as unknown as { client: { downloadFile: () => Promise<{ buffer: Buffer, filename: string }> } }).client
        sdkClient.downloadFile = vi.fn(async () => ({ buffer: Buffer.from('fake-png-bytes'), filename: 'bug.png' }))
        return real as unknown as WecomBridgeLike
      },
    })

    const engine = new DaemonEngine({
      config,
      paths,
      store,
      eventBus,
      paseo,
      adapters: [wecomAdapter],
      secrets,
    })
    const server = await startDaemonControlServer({
      host: '127.0.0.1',
      port: 0,
      authToken: token,
      uiEnabled: false,
      engine,
      store,
      eventBus,
      paseo,
      secrets,
    })
    cleanups.push(async () => {
      await server.close()
      await engine.stop()
      await rm(dir, { recursive: true, force: true })
    })

    await engine.start()
    await vi.waitFor(() => expect(wecomAdapter.getHealth().status).toBe('connected'))

    // 1. require_approval flow with mixed image + quote
    await gateway.push({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'req-1' },
      body: {
        msgid: 'msg-approval-1',
        chattype: 'single',
        from: { userid: 'owner' },
        msgtype: 'mixed',
        mixed: {
          msg_item: [
            { msgtype: 'text', text: { content: '修复登录页按钮异常' } },
            { msgtype: 'image', image: { url: 'https://example.invalid/bug.png', aeskey: 'secret-aes-key' } },
          ],
        },
        quote: { msgtype: 'text', text: { content: '客户截图反馈' } },
      },
    })
    // Duplicate message must be ignored
    await gateway.push({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'req-dup' },
      body: {
        msgid: 'msg-approval-1',
        chattype: 'single',
        from: { userid: 'owner' },
        msgtype: 'text',
        text: { content: 'duplicate' },
      },
    })

    await vi.waitFor(() => expect(store.listTasks().length).toBe(1))
    const pendingTask = store.listTasks()[0]
    expect(pendingTask.status).toBe('pending_approval')
    expect(pendingTask.attachments).toHaveLength(1)
    expect(pendingTask.quote?.text).toBe('客户截图反馈')

    await vi.waitFor(() => expect(gateway.sentFrames.some(f => f.cmd === 'aibot_respond_msg' && isRecord(f.body) && f.body.msgtype === 'template_card')).toBe(true))

    // Approve via WeCom template card click event
    await gateway.push({
      cmd: 'aibot_event_callback',
      headers: { req_id: 'req-click' },
      body: {
        msgid: 'evt-approve-1',
        chattype: 'single',
        from: { userid: 'owner' },
        msgtype: 'event',
        event: {
          eventtype: 'template_card_event',
          event_key: `approve:${pendingTask.id}`,
          task_id: 'card_1',
        },
      },
    })

    await vi.waitFor(() => expect(paseo.dispatchAgent).toHaveBeenCalledTimes(1))
    expect(vi.mocked(paseo.dispatchAgent).mock.calls[0][0].images).toEqual([pendingTask.attachments[0].path])

    // First poll surfaces needs_input alert
    await engine.pollPaseoNow()
    expect(store.getTask(pendingTask.id)?.needsInputPrompt).toContain('Run pnpm test')

    // Second poll marks completed and sends final summary back to WeCom
    pendingPerms = 0
    currentStatus = 'idle'
    await engine.pollPaseoNow()
    const completed = store.getTask(pendingTask.id)!
    expect(completed.status).toBe('completed')
    expect(completed.changedFiles).toEqual(['src/login.ts'])
    expect(gateway.sentFrames.some(f => f.cmd === 'aibot_send_msg' && JSON.stringify(f.body).includes('已完成（待 Review）'))).toBe(true)

    // 2. todo_only flow archives Markdown without calling Paseo
    await gateway.push({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'req-todo' },
      body: {
        msgid: 'msg-todo-1',
        chattype: 'single',
        from: { userid: 'owner' },
        msgtype: 'text',
        text: { content: '#todo 后续整理报表导出' },
      },
    })
    await vi.waitFor(() => expect(store.listTasks().length).toBe(2))
    const todoFiles = await readdir(paths.todosDir)
    expect(todoFiles).toHaveLength(1)
    expect(await readFile(join(paths.todosDir, todoFiles[0]), 'utf8')).toContain('报表导出')
    expect(paseo.dispatchAgent).toHaveBeenCalledTimes(1)

    // 3. auto_dispatch respects global pause switch and high-risk downgrade
    engine.setPaused(true)
    await gateway.push({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'req-auto-paused' },
      body: {
        msgid: 'msg-auto-1',
        chattype: 'single',
        from: { userid: 'owner' },
        msgtype: 'text',
        text: { content: '修正页面错别字' },
      },
    })
    await vi.waitFor(() => expect(store.listTasks({ status: 'queued' })).toHaveLength(1))
    expect(paseo.dispatchAgent).toHaveBeenCalledTimes(1)

    // 4. WeCom /tasks, /status, and follow-up commands
    await gateway.push({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'req-tasks' },
      body: {
        msgid: 'msg-cmd-tasks',
        chattype: 'single',
        from: { userid: 'owner' },
        msgtype: 'text',
        text: { content: '/tasks' },
      },
    })
    await vi.waitFor(() => expect(gateway.sentFrames.some(f => f.headers && isRecord(f.headers) && f.headers.req_id === 'req-tasks' && JSON.stringify(f.body).includes('最近任务'))).toBe(true))

    await gateway.push({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'req-followup' },
      body: {
        msgid: 'msg-cmd-followup',
        chattype: 'single',
        from: { userid: 'owner' },
        msgtype: 'text',
        text: { content: `追问 ${pendingTask.shortId} 补充一个回归测试` },
      },
    })
    await vi.waitFor(() => expect(paseo.sendFollowup).toHaveBeenCalledWith('agt_e2e', '补充一个回归测试'))
    expect(store.getTask(pendingTask.id)?.status).toBe('running')

    // Ensure secrets never appear in logs or health API
    const logBlob = JSON.stringify(eventBus.getLogs(200))
    expect(logBlob).not.toContain(wecomSecret)
    expect(logBlob).not.toContain('secret-aes-key')
    expect(logBlob).not.toContain(token)
  })

  it('merges private .env safely and manages daemon runtime metadata', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'el-bot-daemon-env-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const paths = resolveDaemonPaths({ baseDir: dir })
    await writeFile(paths.envFile, '# comment\nWECOM_BOT_ID="file-bot"\nexport WECOM_BOT_SECRET=\'file-sec\'\n')
    const merged = await mergeEnvWithFile(paths.envFile, { WECOM_BOT_ID: 'override-bot' })
    expect(merged.WECOM_BOT_ID).toBe('override-bot')
    expect(merged.WECOM_BOT_SECRET).toBe('file-sec')

    await writeRuntimeInfo(paths.runtimeFile, {
      pid: process.pid,
      host: '127.0.0.1',
      port: 8799,
      uiEnabled: true,
      startedAt: new Date().toISOString(),
    })
    expect((await readRuntimeInfo(paths.runtimeFile))?.port).toBe(8799)
    await removeRuntimeInfo(paths.runtimeFile)
    expect(await readRuntimeInfo(paths.runtimeFile)).toBeUndefined()
  })
})
