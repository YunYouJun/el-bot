import type { PaseoClient } from './paseo'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertLoopbackHost, createDefaultDaemonConfig, resolveDaemonPaths } from './config'
import { DaemonEventBus } from './events'
import { DaemonEngine } from './pipeline'
import { startDaemonControlServer } from './server'
import { TaskStore } from './store'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse())
    await fn()
})

function mockPaseo(): PaseoClient {
  return {
    checkHealth: vi.fn(async () => ({ available: true, version: '0.22.4', lastCheckedAt: new Date().toISOString() })),
    listProjects: vi.fn(async () => [{ projectId: 'prj_1', name: 'demo', path: '/tmp/demo' }]),
    createWorktreeWorkspace: vi.fn(async () => ({ workspaceId: 'wks_1', branch: 'bot/demo-1' })),
    dispatchAgent: vi.fn(async () => ({ agentId: 'agt_1', workspaceId: 'wks_1' })),
    inspectAgent: vi.fn(async () => ({ agentId: 'agt_1', status: 'running', pendingPermissions: 0, needsInput: false })),
    listPermissions: vi.fn(async () => []),
    getAgentLogs: vi.fn(async () => ({ summary: '', changedFiles: [] })),
    sendFollowup: vi.fn(async () => {}),
    stopAgent: vi.fn(async () => {}),
    openAgent: vi.fn(async () => {}),
  }
}

async function setupServer(uiEnabled: boolean) {
  const dir = await mkdtemp(join(tmpdir(), 'el-bot-daemon-srv-'))
  const paths = resolveDaemonPaths({ baseDir: dir })
  const token = 'a'.repeat(64)
  const config = createDefaultDaemonConfig([{ name: 'demo', path: '/tmp/demo', paseoProjectId: 'prj_1' }])
  config.ui.enabled = uiEnabled
  config.craftHub = { enabled: false, dataDir: join(dir, 'craft-hub'), syncOnRoutingUpdate: false }
  const store = new TaskStore(paths.db)
  const eventBus = new DaemonEventBus(() => [token])
  const paseo = mockPaseo()
  const engine = new DaemonEngine({ config, paths, store, eventBus, paseo, uiEnabled })
  await engine.start()
  const server = await startDaemonControlServer({
    host: '127.0.0.1',
    port: 0,
    authToken: token,
    uiEnabled,
    engine,
    store,
    eventBus,
    paseo,
  })
  cleanups.push(async () => {
    await server.close()
    await engine.stop()
    await rm(dir, { recursive: true, force: true })
  })
  return { server, token, engine }
}

describe('daemonControlServer', () => {
  it('rejects non-loopback hosts', () => {
    expect(() => assertLoopbackHost('0.0.0.0')).toThrow(/127\.0\.0\.1/)
    expect(() => assertLoopbackHost('192.168.1.10')).toThrow(/127\.0\.0\.1/)
  })

  it('returns 404 on / in headless mode and enforces bearer token auth', async () => {
    const { server, token } = await setupServer(false)
    expect((await fetch(`${server.url}/`)).status).toBe(404)
    expect((await fetch(`${server.url}/api/v1/health`)).status).toBe(401)
    expect((await fetch(`${server.url}/api/v1/health`, {
      headers: { Authorization: `Bearer ${token}`, Origin: 'https://evil.example.com' },
    })).status).toBe(403)

    const healthRes = await fetch(`${server.url}/api/v1/health`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(healthRes.status).toBe(200)
    const health = await healthRes.json() as { ok: boolean, paused: boolean, paseo: { available: boolean } }
    expect(health.ok).toBe(true)
    expect(health.paused).toBe(false)
    expect(health.paseo.available).toBe(true)

    const pauseRes = await fetch(`${server.url}/api/v1/daemon/pause`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    })
    expect((await pauseRes.json() as { paused: boolean }).paused).toBe(true)
  })

  it('serves UI HTML without embedding the auth token and streams SSE events', async () => {
    const { server, token } = await setupServer(true)
    const html = await (await fetch(`${server.url}/`)).text()
    expect(html).toContain('el-bot 本地控制台')
    expect(html).toContain('AI / CLI 接入')
    expect(html).toContain('路由与策略配置')
    expect(html).not.toContain(token)

    const health = await (await fetch(`${server.url}/api/v1/health`, {
      headers: { Authorization: `Bearer ${token}` },
    })).json() as { ok: boolean, pid?: number, port?: number, tokenFile?: string }
    expect(health.pid).toBeGreaterThan(0)
    expect(health.port).toBe(server.port)
    expect(health.tokenFile).toContain('auth.token')
    expect(JSON.stringify(health)).not.toContain(token)

    const refreshRes = await fetch(`${server.url}/api/v1/paseo/refresh`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(refreshRes.status).toBe(200)
    expect((await refreshRes.json() as { ok: boolean }).ok).toBe(true)

    const sseController = new AbortController()
    const sseRes = await fetch(`${server.url}/api/v1/events`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: sseController.signal,
    })
    expect(sseRes.status).toBe(200)
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream')
    const reader = sseRes.body!.getReader()
    const firstChunk = await reader.read()
    const decoded = new TextDecoder().decode(firstChunk.value)
    expect(decoded).toContain('event: snapshot')
    sseController.abort()
  })

  it('exposes craft-hub project listing and sync routes with direction validation', async () => {
    const { server, token } = await setupServer(false)
    const listRes = await fetch(`${server.url}/api/v1/craft-hub/projects`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(listRes.status).toBe(200)
    const listBody = await listRes.json() as { ok: boolean, projects: unknown[] }
    expect(listBody.ok).toBe(true)
    expect(Array.isArray(listBody.projects)).toBe(true)

    const badSync = await fetch(`${server.url}/api/v1/craft-hub/sync`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ direction: 'invalid' }),
    })
    expect(badSync.status).toBe(400)
  })

  it('validates smartsheet inspect and bind route payloads', async () => {
    const { server, token } = await setupServer(false)
    const badInspect = await fetch(`${server.url}/api/v1/smartsheet/inspect`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(badInspect.status).toBe(400)

    const badBind = await fetch(`${server.url}/api/v1/smartsheet/bind`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: 'demo' }),
    })
    expect(badBind.status).toBe(400)

    const directBind = await fetch(`${server.url}/api/v1/smartsheet/bind`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        project: 'demo',
        docUrl: 'https://doc.weixin.qq.com/smartsheet/s3_testBind001',
        binding: {
          docUrl: 'https://doc.weixin.qq.com/smartsheet/s3_testBind001',
          docId: 's3_testBind001',
          sheetTitle: '走查问题',
          fields: { title: '问题' },
        },
      }),
    })
    expect(directBind.status).toBe(200)
    const bound = await directBind.json() as { ok: boolean, replaced: boolean, routing: { projects: Array<{ smartsheets?: Array<{ sheetTitle: string }> }> } }
    expect(bound.ok).toBe(true)
    expect(bound.replaced).toBe(false)
    expect(bound.routing.projects[0].smartsheets?.[0].sheetTitle).toBe('走查问题')
  })
})
