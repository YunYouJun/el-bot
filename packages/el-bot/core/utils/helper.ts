/** Check whether a string is an HTTP(S) URL. */
export function isUrl(url: string) {
  return /^https?:\/\/.+/.test(url)
}
