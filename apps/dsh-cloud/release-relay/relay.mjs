import { Buffer } from 'node:buffer'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const MAX_BODY_BYTES = 32 * 1024
const MAX_CONCURRENCY = 8
const MAX_TIMESTAMP_SKEW_SEC = 300
const UPSTREAM_TIMEOUT_MS = 8_000

const PRODUCT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/u
const EVENT_ID_RE = /^[\w.:+/-]{1,128}$/u
const CONTROL_CHAR_RE = /\p{C}/u
const SIGNATURE_RE = /^sha256=([a-f0-9]{64})$/u
const PLATFORMS = new Set([
  'android',
  'ios',
  'macos',
  'windows',
  'web',
  'linux',
  'cli',
  'npm',
  'server',
])
const ALLOWED_EVENT_KEYS = new Set([
  'version',
  'eventId',
  'product',
  'productName',
  'platform',
  'releaseVersion',
  'tag',
  'build',
  'repo',
  'channel',
  'prerelease',
  'notes',
  'downloadUrl',
  'publishedAt',
])

function isObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function isCleanString(value, min, max) {
  return typeof value === 'string' && value.length >= min && value.length <= max && !CONTROL_CHAR_RE.test(value)
}

function isSafeHttpsUrl(value) {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password
  }
  catch {
    return false
  }
}

export function validateReleasePayload(raw) {
  if (!isObject(raw))
    return { ok: false, reason: 'Expected JSON object' }
  if (!Object.keys(raw).every(key => ALLOWED_EVENT_KEYS.has(key)))
    return { ok: false, reason: 'Unexpected event field' }
  if (raw.version !== 1)
    return { ok: false, reason: 'Unsupported event version' }
  if (typeof raw.eventId !== 'string' || !EVENT_ID_RE.test(raw.eventId))
    return { ok: false, reason: 'Invalid eventId' }
  if (typeof raw.product !== 'string' || !PRODUCT_RE.test(raw.product))
    return { ok: false, reason: 'Invalid product' }
  if (raw.productName !== undefined && !isCleanString(raw.productName, 1, 64))
    return { ok: false, reason: 'Invalid productName' }
  if (typeof raw.platform !== 'string' || !PLATFORMS.has(raw.platform))
    return { ok: false, reason: 'Invalid platform' }
  if (!isCleanString(raw.releaseVersion, 1, 64))
    return { ok: false, reason: 'Invalid releaseVersion' }
  if (raw.tag !== undefined && !isCleanString(raw.tag, 1, 96))
    return { ok: false, reason: 'Invalid tag' }
  if (raw.build !== undefined && !isCleanString(raw.build, 1, 32))
    return { ok: false, reason: 'Invalid build' }
  if (raw.repo !== undefined && !isCleanString(raw.repo, 1, 128))
    return { ok: false, reason: 'Invalid repo' }
  if (raw.channel !== undefined && !isCleanString(raw.channel, 1, 32))
    return { ok: false, reason: 'Invalid channel' }
  if (raw.prerelease !== undefined && typeof raw.prerelease !== 'boolean')
    return { ok: false, reason: 'Invalid prerelease flag' }
  if (raw.notes !== undefined && (typeof raw.notes !== 'string' || raw.notes.length > 4000))
    return { ok: false, reason: 'Invalid notes' }
  if (raw.downloadUrl !== undefined && (typeof raw.downloadUrl !== 'string' || raw.downloadUrl.length > 256 || !isSafeHttpsUrl(raw.downloadUrl)))
    return { ok: false, reason: 'Invalid downloadUrl' }
  if (typeof raw.publishedAt !== 'string' || !Number.isFinite(Date.parse(raw.publishedAt)))
    return { ok: false, reason: 'Invalid publishedAt' }
  return { ok: true }
}

export function verifySignature({ secret, timestampHeader, signatureHeader, rawBody, nowMs = Date.now() }) {
  if (typeof timestampHeader !== 'string' || !/^\d{1,12}$/u.test(timestampHeader))
    return false
  const timestampSec = Number(timestampHeader)
  if (!Number.isSafeInteger(timestampSec))
    return false
  const nowSec = Math.floor(nowMs / 1000)
  if (Math.abs(nowSec - timestampSec) > MAX_TIMESTAMP_SKEW_SEC)
    return false
  if (typeof signatureHeader !== 'string')
    return false
  const match = SIGNATURE_RE.exec(signatureHeader.trim())
  if (!match)
    return false
  const expectedHex = createHmac('sha256', secret)
    .update(`${timestampHeader}.`)
    .update(rawBody)
    .digest('hex')
  const provided = Buffer.from(match[1], 'hex')
  const expected = Buffer.from(expectedHex, 'hex')
  return provided.length === expected.length && timingSafeEqual(provided, expected)
}

function forwardToBridge(socketPath, bridgeToken, rawBody) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      socketPath,
      method: 'POST',
      path: '/event',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(rawBody),
        'x-release-bridge-token': bridgeToken,
      },
      timeout: UPSTREAM_TIMEOUT_MS,
    }, (res) => {
      const chunks = []
      let size = 0
      res.on('data', (chunk) => {
        size += chunk.length
        if (size <= MAX_BODY_BYTES)
          chunks.push(chunk)
      })
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 502,
          body: Buffer.concat(chunks).toString('utf8'),
        })
      })
    })
    req.on('timeout', () => {
      req.destroy(new Error('Bridge request timeout'))
    })
    req.on('error', reject)
    req.end(rawBody)
  })
}

function normalizeRelayPath(value) {
  const path = (value || '/webhooks/el-bot/release').trim()
  if (!path.startsWith('/') || path.endsWith('/') || path.includes('?') || path.includes('#') || path.includes('..'))
    throw new Error('Invalid RELEASE_RELAY_PATH')
  return path
}

export function createReleaseRelay({
  webhookSecret,
  bridgeToken,
  relayPath = '/webhooks/el-bot/release',
  socketPath = '/bridge/notify.sock',
  now = Date.now,
}) {
  if (typeof webhookSecret !== 'string' || webhookSecret.length < 32)
    throw new Error('RELEASE_WEBHOOK_SECRET must be at least 32 characters')
  if (typeof bridgeToken !== 'string' || bridgeToken.length < 32)
    throw new Error('RELEASE_BRIDGE_TOKEN must be at least 32 characters')
  const basePath = normalizeRelayPath(relayPath)
  const healthPath = `${basePath}/health`
  let active = 0

  const server = createServer(async (req, res) => {
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('referrer-policy', 'no-referrer')

    const sendJson = (status, body) => {
      if (res.destroyed || res.writableEnded)
        return
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
    }

    let url
    try {
      url = new URL(req.url ?? '/', 'http://relay.internal')
    }
    catch {
      sendJson(400, { ok: false, error: 'invalid_request_target' })
      return
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === healthPath) {
      if (req.method === 'HEAD') {
        res.writeHead(200)
        res.end()
        return
      }
      sendJson(200, { ok: true })
      return
    }

    if (req.method !== 'POST' || url.pathname !== basePath) {
      sendJson(404, { ok: false, error: 'not_found' })
      return
    }

    const contentType = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase()
    if (contentType !== 'application/json') {
      sendJson(415, { ok: false, error: 'unsupported_media_type' })
      return
    }

    let size = 0
    const chunks = []
    try {
      for await (const chunk of req) {
        size += chunk.length
        if (size > MAX_BODY_BYTES) {
          sendJson(413, { ok: false, error: 'payload_too_large' })
          req.resume()
          return
        }
        chunks.push(chunk)
      }
    }
    catch {
      sendJson(400, { ok: false, error: 'invalid_body' })
      return
    }

    const rawBody = Buffer.concat(chunks)
    const verified = verifySignature({
      secret: webhookSecret,
      timestampHeader: req.headers['x-release-timestamp'],
      signatureHeader: req.headers['x-release-signature-256'],
      rawBody,
      nowMs: now(),
    })
    if (!verified) {
      sendJson(401, { ok: false, error: 'unauthorized' })
      return
    }

    let payload
    try {
      payload = JSON.parse(rawBody.toString('utf8'))
    }
    catch {
      sendJson(400, { ok: false, error: 'invalid_json' })
      return
    }

    const validated = validateReleasePayload(payload)
    if (!validated.ok) {
      sendJson(400, { ok: false, error: 'invalid_event' })
      return
    }

    if (active >= MAX_CONCURRENCY) {
      sendJson(503, { ok: false, error: 'busy' })
      return
    }

    active++
    try {
      const upstream = await forwardToBridge(socketPath, bridgeToken, rawBody)
      let parsedBody
      try {
        parsedBody = JSON.parse(upstream.body)
      }
      catch {
        parsedBody = { ok: upstream.status >= 200 && upstream.status < 300 }
      }
      sendJson(upstream.status, parsedBody)
    }
    catch {
      sendJson(503, { ok: false, error: 'upstream_unavailable' })
    }
    finally {
      active--
    }
  })

  server.maxConnections = 32
  server.requestTimeout = 10_000
  server.headersTimeout = 5_000
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const port = Number(process.env.PORT || 8080)
    const host = process.env.HOST || '0.0.0.0'
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error('Invalid PORT')
    const server = createReleaseRelay({
      webhookSecret: process.env.RELEASE_WEBHOOK_SECRET,
      bridgeToken: process.env.RELEASE_BRIDGE_TOKEN,
      relayPath: process.env.RELEASE_RELAY_PATH || '/webhooks/el-bot/release',
      socketPath: process.env.RELEASE_BRIDGE_SOCKET || '/bridge/notify.sock',
    })
    server.listen(port, host, () => process.stdout.write('Release relay ready\n'))
    process.once('SIGTERM', () => server.close())
  }
  catch {
    console.error('Release relay configuration invalid')
    process.exitCode = 1
  }
}
