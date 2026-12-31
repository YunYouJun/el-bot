import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { DaemonEventBus } from './events'
import type { PaseoClient } from './paseo'
import type { DaemonEngine } from './pipeline'
import type { TaskStore } from './store'
import type { ProjectSmartsheetBinding, TaskStatus } from './types'
import { Buffer } from 'node:buffer'
import { timingSafeEqual } from 'node:crypto'
import process from 'node:process'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { streamSSE } from 'hono/streaming'
import { assertLoopbackHost, validateRoutingConfig } from './config'
import { redactError } from './redact'
import { renderDaemonConsoleHtml } from './ui'

export interface DaemonControlServerOptions {
  host: string
  port: number
  authToken: string
  uiEnabled: boolean
  engine: DaemonEngine
  store: TaskStore
  eventBus: DaemonEventBus
  paseo: PaseoClient
  secrets?: () => readonly string[]
  onShutdown?: () => void
}

export interface RunningDaemonServer {
  host: '127.0.0.1'
  port: number
  url: string
  close: () => Promise<void>
}

function isTokenValid(provided: string | undefined, expected: string): boolean {
  if (!provided)
    return false
  const a = Buffer.from(provided, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length)
    return false
  return timingSafeEqual(a, b)
}

function extractToken(headerAuth: string | undefined, headerAlt: string | undefined): string | undefined {
  if (headerAlt?.trim())
    return headerAlt.trim()
  if (headerAuth?.startsWith('Bearer '))
    return headerAuth.slice(7).trim()
  return undefined
}

function isAllowedOrigin(origin: string | undefined, port: number): boolean {
  if (!origin)
    return true
  try {
    const url = new URL(origin)
    if (url.protocol !== 'http:')
      return false
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost')
      return false
    if (port > 0 && url.port && Number(url.port) !== port)
      return false
    return true
  }
  catch {
    return false
  }
}

export function createDaemonApp(options: Omit<DaemonControlServerOptions, 'host'>): Hono {
  const app = new Hono()
  let activePort = options.port

  const getPort = () => activePort

  // Attach setter for runtime port resolution when port is 0.
  ;(app as Hono & { __setPort?: (port: number) => void }).__setPort = (port: number) => {
    activePort = port
  }

  app.get('/', (c) => {
    if (!options.uiEnabled)
      return c.json({ ok: false, error: 'ui_disabled' }, 404)
    return c.html(renderDaemonConsoleHtml())
  })

  app.use('/api/*', bodyLimit({ maxSize: 256 * 1024 }))
  app.use('/api/*', async (c, next) => {
    const origin = c.req.header('origin')
    if (!isAllowedOrigin(origin, getPort()))
      return c.json({ ok: false, error: 'origin_forbidden' }, 403)
    const token = extractToken(c.req.header('authorization'), c.req.header('x-el-bot-token'))
    if (!isTokenValid(token, options.authToken))
      return c.json({ ok: false, error: 'unauthorized' }, 401)
    await next()
  })

  const safeErr = (error: unknown) => redactError(error, options.secrets?.())

  app.get('/api/v1/health', (c) => {
    const snapshot = options.engine.getSnapshot()
    return c.json({
      ok: true,
      startedAt: snapshot.startedAt,
      paused: snapshot.paused,
      ...(snapshot.pid !== undefined ? { pid: snapshot.pid } : {}),
      ...(snapshot.port !== undefined ? { port: snapshot.port } : {}),
      ...(snapshot.url ? { url: snapshot.url } : {}),
      ...(snapshot.tokenFile ? { tokenFile: snapshot.tokenFile } : {}),
      ...(snapshot.configPath ? { configPath: snapshot.configPath } : {}),
      uiEnabled: snapshot.uiEnabled,
      channels: snapshot.channels,
      paseo: snapshot.paseo,
      logs: snapshot.logs,
    })
  })

  app.get('/api/v1/events', (c) => {
    return streamSSE(c, async (stream) => {
      const sendEvent = async (event: unknown, eventName: string) => {
        await stream.writeSSE({
          event: eventName,
          data: JSON.stringify(event),
        })
      }

      await sendEvent({
        type: 'snapshot',
        timestamp: new Date().toISOString(),
        data: options.engine.getSnapshot(),
      }, 'snapshot')

      let queue = Promise.resolve()
      const unsubscribe = options.eventBus.subscribe((event) => {
        queue = queue.then(() => sendEvent(event, event.type)).catch(() => {})
      })

      const keepalive = setInterval(() => {
        queue = queue.then(async () => {
          await stream.write(': keepalive\n\n')
        }).catch(() => {})
      }, 15_000)

      await new Promise<void>((resolve) => {
        stream.onAbort(() => resolve())
        c.req.raw.signal.addEventListener('abort', () => resolve(), { once: true })
      })

      clearInterval(keepalive)
      unsubscribe()
      await queue
    })
  })

  app.get('/api/v1/tasks', (c) => {
    const statusParam = c.req.query('status') as TaskStatus | undefined
    const limitParam = Number(c.req.query('limit') ?? '100')
    const tasks = options.store.listTasks({
      ...(statusParam ? { status: statusParam } : {}),
      limit: Number.isFinite(limitParam) ? limitParam : 100,
    })
    return c.json({ ok: true, tasks })
  })

  app.get('/api/v1/tasks/:id', (c) => {
    const task = options.store.findTaskByShortId(c.req.param('id'))
    if (!task)
      return c.json({ ok: false, error: 'task_not_found' }, 404)
    const events = options.store.listEvents(task.id)
    return c.json({ ok: true, task, events })
  })

  app.post('/api/v1/tasks/:id/approve', async (c) => {
    try {
      const body = await c.req.json().catch(() => ({})) as { project?: string }
      const project = typeof body.project === 'string' && body.project.trim() ? body.project.trim() : undefined
      const task = await options.engine.approveTask(c.req.param('id'), project)
      return c.json({ ok: true, task })
    }
    catch (error) {
      return c.json({ ok: false, error: safeErr(error) }, 400)
    }
  })

  app.post('/api/v1/tasks/:id/reassign', async (c) => {
    try {
      const body = await c.req.json() as { project?: string }
      const project = typeof body.project === 'string' ? body.project.trim() : ''
      if (!project)
        return c.json({ ok: false, error: 'project is required' }, 400)
      const task = await options.engine.reassignTask(c.req.param('id'), project)
      return c.json({ ok: true, task })
    }
    catch (error) {
      return c.json({ ok: false, error: safeErr(error) }, 400)
    }
  })

  app.post('/api/v1/tasks/:id/todo-only', async (c) => {
    try {
      const task = await options.engine.markTodoOnly(c.req.param('id'))
      return c.json({ ok: true, task })
    }
    catch (error) {
      return c.json({ ok: false, error: safeErr(error) }, 400)
    }
  })

  app.post('/api/v1/tasks/:id/retry', async (c) => {
    try {
      const task = await options.engine.retryTask(c.req.param('id'))
      return c.json({ ok: true, task })
    }
    catch (error) {
      return c.json({ ok: false, error: safeErr(error) }, 400)
    }
  })

  app.post('/api/v1/tasks/:id/cancel', async (c) => {
    try {
      const task = await options.engine.cancelTask(c.req.param('id'))
      return c.json({ ok: true, task })
    }
    catch (error) {
      return c.json({ ok: false, error: safeErr(error) }, 400)
    }
  })

  app.post('/api/v1/tasks/:id/open-paseo', async (c) => {
    try {
      const result = await options.engine.openInPaseo(c.req.param('id'))
      return c.json({ ok: true, ...result })
    }
    catch (error) {
      return c.json({ ok: false, error: safeErr(error) }, 400)
    }
  })

  app.post('/api/v1/tasks/:id/followup', async (c) => {
    try {
      const body = await c.req.json() as { prompt?: string }
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
      if (!prompt)
        return c.json({ ok: false, error: 'prompt is required' }, 400)
      const task = await options.engine.followupTask(c.req.param('id'), prompt)
      return c.json({ ok: true, task })
    }
    catch (error) {
      return c.json({ ok: false, error: safeErr(error) }, 400)
    }
  })

  app.post('/api/v1/ingress/manual', async (c) => {
    try {
      const body = await c.req.json() as { text?: string, project?: string }
      const text = typeof body.text === 'string' ? body.text.trim() : ''
      if (!text)
        return c.json({ ok: false, error: 'text is required' }, 400)
      const project = typeof body.project === 'string' && body.project.trim() ? body.project.trim() : undefined
      const task = await options.engine.ingestManual({ text, project })
      return c.json({ ok: true, task })
    }
    catch (error) {
      return c.json({ ok: false, error: safeErr(error) }, 400)
    }
  })

  app.get('/api/v1/routing', (c) => {
    return c.json({ ok: true, routing: options.engine.getRouting() })
  })

  app.put('/api/v1/routing', async (c) => {
    try {
      const raw = await c.req.json()
      const validated = validateRoutingConfig(raw)
      const routing = await options.engine.updateRouting(validated)
      return c.json({ ok: true, routing })
    }
    catch (error) {
      return c.json({ ok: false, error: safeErr(error) }, 400)
    }
  })

  app.get('/api/v1/paseo/projects', async (c) => {
    try {
      const projects = await options.paseo.listProjects()
      return c.json({ ok: true, projects })
    }
    catch (error) {
      return c.json({ ok: false, error: safeErr(error) }, 502)
    }
  })

  app.post('/api/v1/paseo/refresh', async (c) => {
    try {
      const paseo = await options.engine.refreshPaseoHealth()
      return c.json({ ok: true, paseo })
    }
    catch (error) {
      return c.json({ ok: false, error: safeErr(error) }, 502)
    }
  })

  app.get('/api/v1/craft-hub/projects', async (c) => {
    try {
      const result = await options.engine.listCraftHubProjects()
      return c.json({ ok: true, ...result })
    }
    catch (error) {
      return c.json({ ok: false, error: safeErr(error) }, 500)
    }
  })

  app.post('/api/v1/craft-hub/sync', async (c) => {
    try {
      const raw = await c.req.json().catch(() => ({})) as { direction?: unknown, trustedOnly?: unknown }
      const direction = raw.direction === undefined ? 'both' : raw.direction
      if (direction !== 'import' && direction !== 'export' && direction !== 'both')
        return c.json({ ok: false, error: 'direction must be "import", "export", or "both"' }, 400)
      const trustedOnly = raw.trustedOnly === undefined ? undefined : Boolean(raw.trustedOnly)
      const result = await options.engine.syncCraftHubProjects({ direction, trustedOnly })
      return c.json({ ok: true, ...result })
    }
    catch (error) {
      return c.json({ ok: false, error: safeErr(error) }, 400)
    }
  })

  app.post('/api/v1/smartsheet/inspect', async (c) => {
    try {
      const body = await c.req.json().catch(() => ({})) as { docUrl?: unknown, sheetTitle?: unknown }
      const docUrl = typeof body.docUrl === 'string' ? body.docUrl.trim() : ''
      if (!docUrl)
        return c.json({ ok: false, error: 'docUrl is required' }, 400)
      const sheetTitle = typeof body.sheetTitle === 'string' && body.sheetTitle.trim() ? body.sheetTitle.trim() : undefined
      const inspection = await options.engine.inspectSmartsheet({ docUrlOrId: docUrl, sheetTitle })
      return c.json({ ok: true, ...inspection })
    }
    catch (error) {
      return c.json({ ok: false, error: safeErr(error) }, 400)
    }
  })

  app.post('/api/v1/smartsheet/bind', async (c) => {
    try {
      const body = await c.req.json().catch(() => ({})) as {
        project?: unknown
        docUrl?: unknown
        sheetTitle?: unknown
        whereSql?: unknown
        writeback?: unknown
        binding?: ProjectSmartsheetBinding
      }
      const project = typeof body.project === 'string' ? body.project.trim() : ''
      const docUrl = typeof body.docUrl === 'string' ? body.docUrl.trim() : ''
      if (!project || !docUrl)
        return c.json({ ok: false, error: 'project and docUrl are required' }, 400)
      const sheetTitle = typeof body.sheetTitle === 'string' && body.sheetTitle.trim() ? body.sheetTitle.trim() : undefined
      const whereSql = typeof body.whereSql === 'string' ? body.whereSql : undefined
      const writeback = typeof body.writeback === 'boolean' ? body.writeback : undefined
      const result = await options.engine.bindProjectSmartsheet({
        project,
        docUrlOrId: docUrl,
        ...(sheetTitle ? { sheetTitle } : {}),
        ...(whereSql !== undefined ? { whereSql } : {}),
        ...(writeback !== undefined ? { writeback } : {}),
        ...(body.binding ? { binding: body.binding } : {}),
      })
      return c.json({ ok: true, ...result })
    }
    catch (error) {
      return c.json({ ok: false, error: safeErr(error) }, 400)
    }
  })

  app.post('/api/v1/daemon/pause', (c) => {
    const paused = options.engine.setPaused(true)
    return c.json({ ok: true, paused })
  })

  app.post('/api/v1/daemon/resume', (c) => {
    const paused = options.engine.setPaused(false)
    return c.json({ ok: true, paused })
  })

  app.post('/api/v1/daemon/shutdown', (c) => {
    if (options.onShutdown) {
      setTimeout(() => options.onShutdown?.(), 50)
    }
    return c.json({ ok: true, shuttingDown: true })
  })

  return app
}

/** Start the localhost-only HTTP + SSE control server. */
export async function startDaemonControlServer(options: DaemonControlServerOptions): Promise<RunningDaemonServer> {
  assertLoopbackHost(options.host)
  const app = createDaemonApp(options)
  const server = serve({
    fetch: app.fetch,
    hostname: '127.0.0.1',
    port: options.port,
  }) as unknown as Server

  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve)
    server.once('error', reject)
  })
  const address = server.address() as AddressInfo
  const resolvedPort = address.port
  const url = `http://127.0.0.1:${resolvedPort}`
  ;(app as Hono & { __setPort?: (port: number) => void }).__setPort?.(resolvedPort)
  options.engine.setServerMetadata({ pid: process.pid, port: resolvedPort, url })

  return {
    host: '127.0.0.1',
    port: resolvedPort,
    url,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}
