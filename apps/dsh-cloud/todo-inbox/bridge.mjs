import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { chmod, lstat, readFile, unlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u
const digest = /^[a-f0-9]{64}$/u
const socket = '/bridge/write.sock'
const unauthorized = () => Object.assign(new Error('Account binding unavailable'), { status: 401 })

export function assertSubject(subject, session, config) {
  if (!session?.uid || createHash('sha256').update(session.uid).digest('hex') !== subject
    || session.apiOrigin !== config.apiOrigin || session.authOrigin !== config.authOrigin || session.clientId !== config.clientId
    || !session.scope?.split(/\s+/u).includes('todos:write')) {
    throw unauthorized()
  }
  return session
}

// No OAuth endpoints, generic proxy, list reads, arbitrary tags, task updates or agent controls on this socket.
export async function record(item, binding, client) {
  if (!item || !digest.test(binding) || item.binding !== binding)
    return 403
  if (Object.keys(item).sort().join(',') !== 'binding,id,text,title'
    || typeof item.id !== 'string' || !uuid.test(item.id)
    || typeof item.title !== 'string' || !item.title.trim() || item.title.length > 150 || /[\p{C}#]/u.test(item.title)
    || typeof item.text !== 'string' || !item.text.trim() || item.text.length > 1700) {
    return 400
  }
  const value = {
    title: `QQ · ${item.title}`,
    status: 'notStarted',
    importance: 'normal',
    body: { contentType: 'text', content: item.text },
  }
  const { record: result } = await client.createPersonalTask(value, { taskId: item.id, mutationId: item.id })
  if (!result || result.id !== item.id || result.kind !== 'task' || !result.value
    || result.value.listId || result.value.tags?.length || result.value.status !== 'notStarted') {
    return 409
  }
  return 201
}

const tagPattern = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,31}$/u

function isValidHttpsUrl(value) {
  if (typeof value !== 'string' || value.length > 1000)
    return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:'
  }
  catch {
    return false
  }
}

// Separate, fail-closed endpoint for the Feishu bot. Supports allowlisted shared lists and personal inbox only.
export async function recordFeishu(item, feishuConfig, client) {
  if (!feishuConfig || !digest.test(feishuConfig.binding) || !item || item.binding !== feishuConfig.binding)
    return { status: 403 }
  const allowedKeys = new Set(['binding', 'id', 'scope', 'listId', 'title', 'text', 'steps', 'links', 'tags'])
  if (typeof item !== 'object' || Object.keys(item).some(key => !allowedKeys.has(key)))
    return { status: 400 }
  if (typeof item.id !== 'string' || !uuid.test(item.id))
    return { status: 400 }
  if (item.scope !== 'shared' && item.scope !== 'inbox')
    return { status: 400 }
  if (typeof item.title !== 'string' || !item.title.trim() || item.title.length > 150 || /\p{C}/u.test(item.title))
    return { status: 400 }
  if (typeof item.text !== 'string' || item.text.length > 4000)
    return { status: 400 }

  let checklistItems
  if (item.steps !== undefined) {
    if (!Array.isArray(item.steps) || item.steps.length > 10)
      return { status: 400 }
    checklistItems = []
    for (const step of item.steps) {
      if (typeof step !== 'string' || !step.trim() || step.length > 200 || /\p{C}/u.test(step))
        return { status: 400 }
      checklistItems.push({ id: randomUUID(), displayName: step.trim(), isChecked: false })
    }
  }

  let linkedResources
  if (item.links !== undefined) {
    if (!Array.isArray(item.links) || item.links.length > 5)
      return { status: 400 }
    linkedResources = []
    for (const link of item.links) {
      if (!link || typeof link !== 'object' || !isValidHttpsUrl(link.url))
        return { status: 400 }
      const displayName = typeof link.title === 'string' && link.title.trim()
        ? link.title.trim().slice(0, 120)
        : undefined
      linkedResources.push({
        id: randomUUID(),
        webUrl: link.url,
        ...(displayName ? { displayName } : {}),
      })
    }
  }

  let tags
  if (item.tags !== undefined) {
    if (!Array.isArray(item.tags) || item.tags.length > 5)
      return { status: 400 }
    tags = []
    for (const tag of item.tags) {
      if (typeof tag !== 'string' || !tagPattern.test(tag))
        return { status: 400 }
      tags.push(tag)
    }
  }

  const value = {
    title: item.title.trim(),
    status: 'notStarted',
    importance: 'normal',
    body: { contentType: 'text', content: item.text },
    ...(checklistItems?.length ? { checklistItems } : {}),
    ...(linkedResources?.length ? { linkedResources } : {}),
    ...(tags?.length ? { tags } : {}),
  }

  if (item.scope === 'shared') {
    if (typeof item.listId !== 'string' || !uuid.test(item.listId))
      return { status: 400 }
    const allowlist = Array.isArray(feishuConfig.sharedLists) ? feishuConfig.sharedLists : []
    if (!allowlist.includes(item.listId))
      return { status: 403 }
    const result = await client.createSharedTask(item.listId, value, { mutationId: item.id })
    const createdId = result?.task?.id ?? result?.record?.id ?? result?.id
    if (typeof createdId !== 'string' || !createdId)
      return { status: 409 }
    return { status: 201, id: createdId }
  }

  const result = await client.createPersonalTask(value, { taskId: item.id, mutationId: item.id })
  const createdId = result?.record?.id
  if (createdId !== item.id)
    return { status: 409 }
  return { status: 201, id: createdId }
}

export function createBridge(binding, client, feishuConfig) {
  const writes = new Map()
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const end = (status, body) => {
      if (body !== undefined) {
        res.setHeader('content-type', 'application/json')
        res.writeHead(status).end(JSON.stringify(body))
        return
      }
      res.writeHead(status).end()
    }
    const isFeishu = req.url === '/record-feishu'
    if (req.method !== 'POST' || (!isFeishu && req.url !== '/record') || req.headers['content-type'] !== 'application/json')
      return end(404)
    const maxBytes = isFeishu ? 65_536 : 16_384
    let item
    try {
      const buffers = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > maxBytes)
          return end(413)
        buffers.push(chunk)
      }
      item = JSON.parse(Buffer.concat(buffers).toString('utf8'))
    }
    catch {
      return end(400)
    }
    try {
      if (isFeishu) {
        if (!feishuConfig || item?.binding !== feishuConfig.binding)
          return end(403)
        if (writes.size >= 4)
          return end(503)
        const key = `feishu:${JSON.stringify(item)}`
        if (!writes.has(key))
          writes.set(key, recordFeishu(item, feishuConfig, client).finally(() => writes.delete(key)))
        const outcome = await writes.get(key)
        if (outcome.status === 201) {
          res.setHeader('X-Task-Id', outcome.id)
          return end(201, { id: outcome.id })
        }
        return end(outcome.status)
      }
      if (item?.binding !== binding)
        return end(403)
      if (writes.size >= 4)
        return end(503)
      const key = JSON.stringify(item)
      if (!writes.has(key))
        writes.set(key, record(item, binding, client).finally(() => writes.delete(key)))
      const status = await writes.get(key)
      if (status === 201)
        res.setHeader('X-Inbox-Id', item.id)
      end(status)
    }
    catch (error) {
      if (['session_changed', 'subject_mismatch', 'not_logged_in', 'invalid_grant', 'reauth_required'].includes(error?.code))
        return end(401)
      end([400, 401, 402, 403, 409, 413, 422].includes(error?.status) ? error.status : 503)
    }
  })
  server.maxConnections = 8
  server.requestTimeout = 10_000
  server.headersTimeout = 5_000
  return server
}

async function main(command) {
  process.umask(0o077)
  const { binding, subject, feishuBinding, feishuSharedLists } = JSON.parse(await readFile('/config/binding.json', 'utf8'))
  if (!digest.test(binding) || !digest.test(subject))
    throw unauthorized()
  let feishuConfig
  if (feishuBinding !== undefined) {
    if (!digest.test(feishuBinding))
      throw new Error('Invalid Feishu binding')
    const sharedLists = Array.isArray(feishuSharedLists)
      ? feishuSharedLists.filter(id => typeof id === 'string' && uuid.test(id))
      : []
    feishuConfig = { binding: feishuBinding, sharedLists }
  }
  const sdk = await import('./sdk/index.js')
  const env = { YLF_TODO_CONFIG_DIR: '/session' }
  const config = sdk.resolveAuthConfig({}, env)
  const store = new sdk.FileCredentialStore({ env })
  const validate = session => assertSubject(subject, session, config)
  if (command === 'login') {
    // Pin the identity before committing the new OAuth grant, even on reauthorization.
    await sdk.loginWithPkce({
      config,
      store: { lockNamespace: store.lockNamespace, set: (key, session) => store.set(key, validate(session)) },
      env,
      open: false,
      timeoutMs: 600_000,
      onAuthorizeUrl: url => process.stdout.write(`${url}\n`),
    })
    process.stdout.write('Cloud authorization verified.\n')
    return
  }
  const getSession = async options => validate(await sdk.ensureValidSession({ ...options, config, env, store }))
  if (command === 'check') {
    const { accessToken, uid } = await getSession()
    if (await sdk.verifyAuthoritativeSubject({ apiOrigin: config.apiOrigin, accessToken }) !== uid)
      throw unauthorized()
    process.stdout.write('Cloud session and account binding verified.\n')
    return
  }
  if (command !== 'serve')
    throw new Error('Invalid operation')
  const client = new sdk.YunleTodoClient({ apiOrigin: config.apiOrigin, getSession })
  const server = createBridge(binding, client, feishuConfig)
  const existing = await lstat(socket).catch((error) => {
    if (error.code !== 'ENOENT')
      throw error
  })
  if (existing) {
    if (!existing.isSocket())
      throw new Error('Unexpected bridge path')
    await unlink(socket)
  }
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(socket, resolve)
  })
  await chmod(socket, 0o600)
  process.once('SIGTERM', () => server.close())
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2]).catch((error) => {
    const code = ['login_timeout', 'port_in_use', 'not_logged_in', 'auth_unavailable', 'invalid_grant', 'reauth_required'].includes(error?.code) ? error.code : 'check_configuration_or_account'
    console.error(`Cloud inbox operation failed (${code}).`)
    process.exitCode = 1
  })
}
