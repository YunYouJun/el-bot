import type { DispatchLink } from './qq/dispatch-link'

const REGISTRY_KEY = Symbol.for('el-bot.dsh.dispatchLinks')

type GlobalWithRegistry = typeof globalThis & {
  [REGISTRY_KEY]?: Map<string, DispatchLink>
}

function normalizeProfileKey(profileDirectory: string): string {
  return profileDirectory.replace(/\/+$/, '')
}

function registry(): Map<string, DispatchLink> {
  const g = globalThis as GlobalWithRegistry
  if (!g[REGISTRY_KEY])
    g[REGISTRY_KEY] = new Map<string, DispatchLink>()
  return g[REGISTRY_KEY]
}

/** Register an active DispatchLink for a DSH profile across Cordis loader realms. */
export function registerDispatchLink(profileDirectory: string, link: DispatchLink): void {
  const key = normalizeProfileKey(profileDirectory)
  if (!key)
    return
  registry().set(key, link)
}

/** Unregister the profile's DispatchLink only when the exact instance still owns the slot. */
export function unregisterDispatchLink(profileDirectory: string, link: DispatchLink): void {
  const key = normalizeProfileKey(profileDirectory)
  const map = registry()
  if (map.get(key) === link)
    map.delete(key)
}

/** Retrieve the currently registered DispatchLink for a DSH profile, if any. */
export function getDispatchLink(profileDirectory: string): DispatchLink | undefined {
  return registry().get(normalizeProfileKey(profileDirectory))
}
