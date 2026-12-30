export const COOKIE = '__Host-yun-dsh-web'

// Only the gateway can validate the session against its live grants.
export function webSessionValue(header?: string) {
  const cookies = (header ?? '').split(';').map(value => value.trim())
  const matches = cookies.filter(value => value.startsWith(`${COOKIE}=`))
  if (matches.length !== 1)
    return
  const value = matches[0]!.slice(COOKIE.length + 1)
  if (!/^[\w-]{43}$/.test(value))
    return
  return value
}
