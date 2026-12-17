import type { QQImageAttachment } from './types'
import { Buffer } from 'node:buffer'

const authenticatedHosts = new Set(['multimedia.nt.qq.com', 'multimedia.nt.qq.com.cn'])
const publicHosts = new Set(['gchat.qpic.cn', 'c2cpicdw.qpic.cn'])
const maxBytes = 4 * 1024 * 1024
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

/** Resolve only QQ media URLs. Never send a bot token to a redirected destination. */
export async function downloadQQImage(attachment: QQImageAttachment, token: () => Promise<string>) {
  const address = attachment.url
  if (/[\s\\]/.test(address))
    throw new Error('Invalid QQ image address')
  const url = new URL(address.startsWith('//') ? `https:${address}` : address.includes('://') ? address : `https://${address}`)
  const authenticated = authenticatedHosts.has(url.hostname)
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || (!authenticated && !publicHosts.has(url.hostname)))
    throw new Error('Invalid QQ image host')
  const response = await fetch(url, {
    headers: authenticated ? { Authorization: `QQBot ${await token()}` } : {},
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel()
    throw new Error('QQ image download failed or exceeds the size limit')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done)
        break
      size += value.byteLength
      if (size > maxBytes)
        throw new Error('QQ image exceeds the size limit')
      chunks.push(value)
    }
  }
  finally {
    await reader.cancel().catch(() => {})
  }
  const bytes = Buffer.concat(chunks, size)
  const mimeType = bytes.subarray(0, 8).equals(pngSignature)
    ? 'image/png'
    : bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF
      ? 'image/jpeg'
      : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
        ? 'image/webp'
        : undefined
  if (!mimeType)
    throw new Error('Unsupported QQ image format')
  return { data: bytes.toString('base64'), mimeType }
}
