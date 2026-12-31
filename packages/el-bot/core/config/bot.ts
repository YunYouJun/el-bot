import { BotPlugin } from '../bot'

export interface BotConfig {
  /** Bot display name used for group command prefixes. */
  name: string

  /** Automatically load custom plugins from `pluginDir`. */
  autoloadPlugins: boolean
  /** Default custom plugin directory. @default 'bot/plugins' */
  pluginDir: string

  /** Configured plugins (including official platform adapter plugins). */
  plugins: BotPlugin[]

  /** Master account identifiers. */
  master: (string | number)[]
  /** Admin account identifiers. */
  admin: (string | number)[]

  /** Optional development group identifier. */
  devGroup?: string | number

  /** Additional plugin-specific options. */
  [propName: string]: any
}

export type BotUserConfig = Partial<BotConfig>
