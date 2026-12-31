import type { WebhooksOptions } from '../../node/server/webhook'
import type { BotConfig, BotUserConfig } from './bot'
import { resolve } from 'node:path'
import process from 'node:process'
import fs from 'fs-extra'
import { GetWsParam } from 'qq-guild-bot'
import { Target } from '../../types'
import { mergeConfig } from '../utils/config'

export interface dbConfig {
  /** Whether database connection is enabled. */
  enable: boolean
  /** Database connection URI. */
  uri?: string
  /** Whether analytics is enabled. */
  analytics?: boolean
}

export interface reportConfig {
  enable: boolean
  target?: Target
}

const packagePath = resolve(process.cwd(), 'package.json')
const pkg = fs.existsSync(packagePath) ? fs.readJsonSync(packagePath) : {}

export interface BotServerOptions {
  /** @default 7777 */
  port?: number
  /** Webhook configuration (GitHub via Octokit). */
  webhooks: WebhooksOptions
}

export interface ElConfig<T = BotConfig> {
  debug?: boolean
  db: dbConfig
  bot: T
  /** Optional official QQ Guild SDK configuration (qq-guild-bot). */
  qq?: GetWsParam
  server: BotServerOptions
  report: reportConfig
  pkg?: any
  base: string
}

export type ElUserConfig = Partial<ElConfig<BotUserConfig>>

/** Resolve user configuration with platform-agnostic defaults. */
export function resolveElConfig(userConfig: ElUserConfig) {
  const defaultElConfig: ElConfig = {
    db: {
      enable: false,
    },
    bot: {
      name: 'el-bot',
      plugins: [],
      autoloadPlugins: true,
      pluginDir: 'bot/plugins',
      master: [],
      admin: [],
    },
    server: {
      webhooks: {
        enable: true,
        port: 7777,
        octokit: {
          secret: 'el-psy-congroo',
          middlewareOptions: {},
        },
      },
    },
    report: {
      enable: false,
    },
    base: process.cwd(),
  }

  const config = mergeConfig(defaultElConfig, userConfig) as ElConfig
  config.pkg = pkg
  return config
}
