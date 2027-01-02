import type { DispatchCapability, DispatchConfig, DispatchHello, DispatchNotice, DispatchProjectAliases, DispatchReceipt, DispatchRequest } from '@el-bot/commands'
import type { Socket } from 'node:net'
import type { DispatchInbox } from './dispatch-inbox'
import { chmod, lstat, readFile, unlink } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { dispatchDecoder, isDispatchConfig, isDispatchHello, isDispatchNotice, isDispatchReceipt } from '@el-bot/commands'
import { inboxBinding, openDispatchInbox } from './dispatch-inbox'

export interface DispatchNotifyConfig {
  readonly proactiveOwner: boolean
  readonly directTodo: boolean
  readonly monthlyLimit: number
}

/** Validate an optional HTTPS origin (no credentials, path, query or fragment) for Todo Web deep-links. */
export function parseTodoWebOrigin(raw: unknown): string | undefined {
  if (raw === undefined)
    return undefined
  if (typeof raw !== 'string' || !raw || raw !== raw.trim() || /[\p{Cc}\p{Cf}]/u.test(raw))
    throw new Error('Invalid QQ dispatch settings')
  let parsed: URL
  try {
    parsed = new URL(raw)
  }
  catch {
    throw new Error('Invalid QQ dispatch settings')
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password
    || (parsed.pathname !== '' && parsed.pathname !== '/') || parsed.search || parsed.hash
    || raw.replace(/\/$/u, '') !== parsed.origin) {
    throw new Error('Invalid QQ dispatch settings')
  }
  return parsed.origin
}

const DEFAULT_NOTIFY_CONFIG: DispatchNotifyConfig = {
  proactiveOwner: false,
  directTodo: false,
  monthlyLimit: 60,
}
const ALLOWED_NOTIFY_KEYS = new Set(['proactiveOwner', 'directTodo', 'monthlyLimit'])

function parseNotifyConfig(raw: unknown): DispatchNotifyConfig {
  if (raw === undefined)
    return DEFAULT_NOTIFY_CONFIG
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error('Invalid QQ dispatch settings')
  const record = raw as Record<string, unknown>
  if (!Object.keys(record).every(key => ALLOWED_NOTIFY_KEYS.has(key)))
    throw new Error('Invalid QQ dispatch settings')
  const proactiveOwner = record.proactiveOwner ?? false
  const directTodo = record.directTodo ?? false
  const monthlyLimit = record.monthlyLimit ?? DEFAULT_NOTIFY_CONFIG.monthlyLimit
  if (typeof proactiveOwner !== 'boolean' || typeof directTodo !== 'boolean'
    || typeof monthlyLimit !== 'number' || !Number.isInteger(monthlyLimit) || monthlyLimit < 1 || monthlyLimit > 1000) {
    throw new Error('Invalid QQ dispatch settings')
  }
  return { proactiveOwner, directTodo, monthlyLimit }
}

export interface DispatchLink {
  readonly inbox?: DispatchInbox
  readonly projects: string[]
  readonly projectAliases?: DispatchProjectAliases
  readonly todoWebOrigin?: string
  readonly hello?: DispatchHello
  readonly notifications?: DispatchNotifyConfig
  readonly negotiatedCapabilities?: readonly DispatchCapability[]
  send: (request: DispatchRequest) => boolean
  sendExternal?: (request: DispatchRequest, onReceipt?: (receipt: DispatchReceipt) => void) => boolean
  onReady?: () => void
  onReceipt?: (receipt: DispatchReceipt) => void
  onNotice?: (notice: DispatchNotice) => void
}

/** A private profile socket, accepting one paired SSH relay. No public route or bot login. */
export async function openDispatchLink(directory: string, appId: string, owner: string) {
  let config: DispatchConfig
  let enableInbox = false
  let notifications = DEFAULT_NOTIFY_CONFIG
  let todoWebOrigin: string | undefined
  try {
    const raw: unknown = JSON.parse(await readFile(join(directory, 'dispatch.json'), 'utf8'))
    if (!isDispatchConfig(raw) || !('appId' in raw) || raw.appId !== appId || !('owner' in raw) || raw.owner !== owner)
      throw new Error('Invalid QQ dispatch settings')
    config = raw
    enableInbox = 'inbox' in raw && raw.inbox === true
    notifications = parseNotifyConfig((raw as Record<string, unknown>).notifications)
    todoWebOrigin = parseTodoWebOrigin((raw as Record<string, unknown>).todoWebOrigin)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
    return
  }

  const path = join(directory, 'dispatch.sock')
  try {
    if (!(await lstat(path)).isSocket())
      throw new Error('QQ dispatch path is not a socket')
    await unlink(path)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
  }

  const serverCapabilities: DispatchCapability[] = notifications.directTodo ? ['cancelled', 'notices'] : ['cancelled']
  const externalListeners = new Map<string, (receipt: DispatchReceipt) => void>()
  let active: { socket: Socket, hello: DispatchHello, capabilities: DispatchCapability[] } | undefined
  const inbox = enableInbox ? await openDispatchInbox(directory, inboxBinding(appId, owner, config.channelId)) : undefined
  const link: DispatchLink = {
    inbox,
    projects: config.projects,
    ...(config.projectAliases ? { projectAliases: config.projectAliases } : {}),
    ...(todoWebOrigin ? { todoWebOrigin } : {}),
    notifications,
    get hello() { return active?.hello },
    get negotiatedCapabilities() { return active?.capabilities },
    send(request) {
      if (!active?.socket.writable || request.modelProfile !== active.hello.modelProfile)
        return false
      active.socket.write(`${JSON.stringify(request)}\n`)
      return true
    },
    sendExternal(request, onReceipt) {
      if (!active?.socket.writable
        || request.modelProfile !== active.hello.modelProfile
        || !config.projects.includes(request.project)
        || !active.hello.projects.includes(request.project)) {
        return false
      }
      externalListeners.set(request.id, onReceipt ?? (() => {}))
      if (externalListeners.size > 50) {
        const oldest = externalListeners.keys().next().value
        if (oldest !== undefined)
          externalListeners.delete(oldest)
      }
      active.socket.write(`${JSON.stringify(request)}\n`)
      return true
    },
  }
  const server = createServer((socket) => {
    socket.setTimeout(8000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      if (active?.socket === socket)
        active = undefined
    })
    socket.setEncoding('utf8')
    socket.on('data', dispatchDecoder((frame) => {
      if (!active) {
        if (!isDispatchHello(frame) || frame.channelId !== config.channelId
          || frame.projects.length !== config.projects.length || frame.projects.some(name => !config.projects.includes(name))) {
          throw new Error('Unpaired QQ runner')
        }
        const clientCapabilities = frame.capabilities ?? []
        const negotiated = serverCapabilities.filter(cap => clientCapabilities.includes(cap))
        active = { socket, hello: frame, capabilities: negotiated }
        // A sleeping Mac or a lost docker exec must not permanently occupy the only slot.
        socket.setTimeout(75_000)
        const readyFrame = negotiated.length > 0
          ? { type: 'ready', version: 1, capabilities: negotiated }
          : { type: 'ready', version: 1 }
        socket.write(`${JSON.stringify(readyFrame)}\n`)
        link.onReady?.()
        return
      }
      if (socket === active.socket && frame === 'ping') {
        socket.write('"pong"\n')
        return
      }
      if (socket === active.socket && isDispatchNotice(frame)) {
        if (!active.capabilities.includes('notices') || !config.projects.includes(frame.project))
          throw new Error('Unexpected dispatch notice')
        link.onNotice?.(frame)
        return
      }
      if (socket !== active.socket || !isDispatchReceipt(frame) || !config.projects.includes(frame.project))
        throw new Error('Unexpected dispatch receipt')
      if (externalListeners.has(frame.id)) {
        try {
          externalListeners.get(frame.id)?.(frame)
        }
        catch {}
        return
      }
      link.onReceipt?.(frame)
    }, () => socket.destroy()))
  })
  server.maxConnections = 2
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(path, resolve)
    })
    await chmod(path, 0o600)
  }
  catch (error) {
    inbox?.close()
    server.close()
    throw error
  }
  return {
    link,
    close() {
      externalListeners.clear()
      inbox?.close()
      server.close()
      active?.socket.destroy()
      active = undefined
    },
  }
}
