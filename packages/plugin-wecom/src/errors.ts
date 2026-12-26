import { isRecord } from './util'

/** Keep the server's error code without retaining credentials or message bodies. */
export class WecomApiError extends Error {
  readonly code: number | undefined

  constructor(operation: 'send' | 'reply' | 'update' | 'download', response: unknown) {
    const code = isRecord(response) && typeof response.errcode === 'number' && Number.isSafeInteger(response.errcode)
      ? response.errcode
      : undefined
    const label = operation === 'download' ? 'WeCom media download failed' : `WeCom message ${operation} failed`
    super(`${label}${code === undefined ? '' : ` (code ${code})`}`)
    this.name = 'WecomApiError'
    this.code = code
  }
}
