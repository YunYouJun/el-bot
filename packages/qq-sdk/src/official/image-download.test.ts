import { Buffer } from 'node:buffer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadQQImage } from './image-download'

afterEach(() => vi.unstubAllGlobals())

describe('qQ image downloads', () => {
  it('reads trusted QQ media as image bytes and never follows redirects', async () => {
    const image = Uint8Array.of(0xFF, 0xD8, 0xFF, 0xD9)
    const fetch = vi.fn(async () => new Response(image))
    vi.stubGlobal('fetch', fetch)
    const token = vi.fn(async () => 'fixture-token')
    await expect(downloadQQImage({ url: 'multimedia.nt.qq.com.cn/download?fileid=fixture' }, token)).resolves.toEqual({
      mimeType: 'image/jpeg',
      data: Buffer.from(image).toString('base64'),
    })
    expect(fetch).toHaveBeenCalledExactlyOnceWith(new URL('https://multimedia.nt.qq.com.cn/download?fileid=fixture'), expect.objectContaining({
      headers: { Authorization: 'QQBot fixture-token' },
      redirect: 'error',
    }))
    await downloadQQImage({ url: '//gchat.qpic.cn/fixture' }, token)
    expect(token).toHaveBeenCalledOnce()
    expect(fetch.mock.calls.at(-1)).toEqual([new URL('https://gchat.qpic.cn/fixture'), expect.objectContaining({ headers: {} })])
  })

  it('rejects non-QQ hosts and non-HTTPS origins before fetching a token or image', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const token = vi.fn()
    for (const url of ['https://multimedia.nt.qq.com.cn.example.test/image', 'http://gchat.qpic.cn/image', 'https://user@gchat.qpic.cn/image', 'https://127.0.0.1/image']) {
      await expect(downloadQQImage({ url }, token)).rejects.toThrow('Invalid QQ image host')
    }
    expect(fetch).not.toHaveBeenCalled()
    expect(token).not.toHaveBeenCalled()
  })

  it('rejects unrecognized content and caps bytes even with no content-length header', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('<svg/>', { headers: { 'content-type': 'image/png' } }))
      .mockResolvedValueOnce(new Response(new Uint8Array(4 * 1024 * 1024 + 1)))
    vi.stubGlobal('fetch', fetch)
    const attachment = { url: 'https://gchat.qpic.cn/image' }
    await expect(downloadQQImage(attachment, vi.fn())).rejects.toThrow('Unsupported QQ image format')
    await expect(downloadQQImage(attachment, vi.fn())).rejects.toThrow('size limit')
  })
})
