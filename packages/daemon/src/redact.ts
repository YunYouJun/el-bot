const BEARER_RE = /\bBearer\s+[\w.~+/=-]{6,}/gi
const COOKIE_RE = /\b((?:set-)?cookie\s*[:=])[^\r\n;]+/gi
const AUTH_HEADER_RE = /\b(authorization\s*[:=])[^\r\n]+/gi
const SECRET_KV_RE = /((?:secret|aeskey|aes_key|token|api[_-]?key|password)\s*[:=]\s*["']?)[^"',&\s}]+/gi
const QUERY_KEY_RE = /([?&](?:key|token|secret|aeskey|access_token)=)[^&\s"'#]+/gi

/** Redact explicit secrets, tokens, cookies, auth headers, and AES keys from log/error text. */
export function redactSensitiveText(input: string, secrets: readonly string[] = []): string {
  let output = input
  for (const secret of secrets) {
    if (secret && secret.length >= 4)
      output = output.split(secret).join('[REDACTED]')
  }
  return output
    .replace(BEARER_RE, 'Bearer [REDACTED]')
    .replace(AUTH_HEADER_RE, '$1 [REDACTED]')
    .replace(COOKIE_RE, '$1 [REDACTED]')
    .replace(SECRET_KV_RE, '$1[REDACTED]')
    .replace(QUERY_KEY_RE, '$1[REDACTED]')
}

/** Format an unknown error safely without leaking credentials or full sensitive bodies. */
export function redactError(error: unknown, secrets: readonly string[] = []): string {
  const raw = error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : 'Unexpected error'
  return redactSensitiveText(raw, secrets).slice(0, 500)
}

/** Produce a compact single-line preview suitable for diagnostic logs. */
export function safeSnippet(text: string, maxLen = 120, secrets: readonly string[] = []): string {
  const singleLine = text.replace(/\s+/g, ' ').trim()
  const redacted = redactSensitiveText(singleLine, secrets)
  if (redacted.length <= maxLen)
    return redacted
  return `${redacted.slice(0, Math.max(0, maxLen - 1))}…`
}
