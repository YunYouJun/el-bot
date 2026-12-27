import type { DispatchConfig, DispatchHello, DispatchReceipt, DispatchRequest } from '@el-bot/commands'
import type { Socket } from 'node:net'
import type { DispatchInbox } from './dispatch-inbox'
import { chmod, lstat, readFile, unlink } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { dispatchDecoder, isDispatchConfig, isDispatchHello, isDispatchReceipt } from '@el-bot/commands'
import { inboxBinding, openDispatchInbox } from './dispatch-inbox'

export interface DispatchLink {
  readonly inbox?: DispatchInbox
  readonly projects: string[]
  readonly hello?: DispatchHello
  send: (request: DispatchRequest) => boolean
  onReady?: () => void
  onReceipt?: (receipt: DispatchReceipt) => void
}

/** A private profile socket, accepting one paired SSH relay. No public route or bot login. */
export async function openDispatchLink(directory: string, appId: string, owner: string) {
  let config: DispatchConfig
  let enableInbox = false
  try {
    const raw: unknown = JSON.parse(await readFile(join(directory, 'dispatch.json'), 'utf8'))
    if (!isDispatchConfig(raw) || !('appId' in raw) || raw.appId !== appId || !('owner' in raw) || raw.owner !== owner)
      throw new Error('Invalid QQ dispatch settings')
    config = raw
    enableInbox = 'inbox' in raw && raw.inbox === true
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return
    throw error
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

  let active: { socket: Socket, hello: DispatchHello } | undefined
  const inbox = enableInbox ? await openDispatchInbox(directory, inboxBinding(appId, owner, config.channelId)) : undefined
  const link: DispatchLink = {
    inbox,
    projects: config.projects,
    get hello() { return active?.hello },
    send(request) {
      if (!active?.socket.writable || request.modelProfile !== active.hello.modelProfile)
        return false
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
        active = { socket, hello: frame }
        // A sleeping Mac or a lost docker exec must not permanently occupy the only slot.
        socket.setTimeout(75_000)
        socket.write('{"type":"ready","version":1}\n')
        link.onReady?.()
        return
      }
      if (socket === active.socket && frame === 'ping') {
        socket.write('"pong"\n')
        return
      }
      if (socket !== active.socket || !isDispatchReceipt(frame) || !config.projects.includes(frame.project))
        throw new Error('Unexpected dispatch receipt')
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
      inbox?.close()
      server.close()
      active?.socket.destroy()
      active = undefined
    },
  }
}
