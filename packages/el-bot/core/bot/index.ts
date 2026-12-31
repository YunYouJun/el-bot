import type mongoose from 'mongoose'
import type { BotAdapter, MessageContext, MessageTarget } from '../adapter'
import type { LiteCycleHook } from '../composition-api'
import type { ElConfig, ElUserConfig } from '../config/el'
import type { Plugin, PluginInstallFunction } from './plugins/class'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { Command as CliCommand } from 'commander'
import consola from 'consola'
import fs from 'fs-extra'
import { createHooks } from 'hookable'
import { BotServer, createServer } from '../../node/server'
import { setCurrentInstance } from '../composition-api/lifecycle'
import { resolveElConfig } from '../config/el'
import { connectDb } from '../db'
import { isFunction } from '../shared'
import { statement } from '../utils/misc'
import { AdapterRegistry } from './adapters'
import { Command } from './command'
import { logger } from './logger'
import { dispatchAdapterMessage } from './message'
import { createQQSDK } from './platform'
import { Plugins } from './plugins'
import { User } from './user'

export { AdapterRegistry } from './adapters'
export * from './command'
export * from './logger'
export * from './plugins'

/**
 * 创建机器人
 * @param el 用户配置 | el-bot.config.ts 所在目录
 */
export async function createBot(el: ElUserConfig | string = process.cwd()) {
  let elConfig: ElUserConfig

  if (typeof el === 'string') {
    const rootDir = el
    const elConfigFile = path.resolve(rootDir, 'el-bot.config.ts')
    if (!(await fs.exists(elConfigFile))) {
      consola.error('el-bot.config.ts not found')
      consola.error('Please create `el-bot.config.ts` in the root directory.')
    }
    const config = (await import(pathToFileURL(elConfigFile).href)).default as ElUserConfig
    elConfig = config
  }
  else if (typeof el === 'object') {
    elConfig = el
  }
  else {
    throw new TypeError('`createBot` option must be a string or object')
  }

  return new Bot(elConfig)
}

export class Bot {
  /** Global configuration. */
  el: ElConfig

  get webhook() {
    return this.server?.webhooks
  }

  active = true
  /** Optional MongoDB connection. */
  db?: mongoose.Connection

  /** Official QQ Guild SDK client (qq-guild-bot). */
  qq?: ReturnType<typeof createQQSDK>

  readonly adapters = new AdapterRegistry()
  private running = false
  private starting?: Promise<void>
  private stopping?: Promise<void>
  private readonly handleSignal = () => {
    if (process.stdin.isTTY)
      void this.stop().then(() => process.exit(0))
  }

  server?: BotServer
  user: User
  plugins: Plugins
  installedPlugins = new Set()
  hooks = createHooks<LiteCycleHook>()
  cli = new CliCommand('el').exitOverride()
  _command: Command
  logger = logger
  isDev = process.env.NODE_ENV !== 'production'
  rootDir = process.cwd()
  tmpDir = 'tmp/'

  constructor(el: ElUserConfig) {
    statement()

    setCurrentInstance(this)
    this.el = resolveElConfig(el)
    this.user = new User(this)
    this.plugins = new Plugins(this)
    this._command = new Command(this)

    this.server = createServer(this.el.server)

    if (this.el.qq)
      this.qq = createQQSDK(this.el.qq)
  }

  /** Reply to a normalized platform message context. */
  reply(message: MessageContext, content: string): Promise<unknown> {
    return message.reply(content)
  }

  start(): Promise<void> {
    if (this.stopping)
      return this.stopping.then(() => this.start())
    if (this.starting)
      return this.starting
    if (this.running)
      return Promise.resolve()
    this.starting = this.startRuntime().finally(() => {
      this.starting = undefined
    })
    return this.starting
  }

  private async startRuntime() {
    consola.log('')
    consola.debug('Starting el-bot...')

    if (this.el.db?.enable)
      await connectDb(this, this.el.db)

    this.hooks.removeAllHooks()
    consola.log('')
    setCurrentInstance(this)
    await this._command.reloadPlugins(async () => {
      await this.plugins.loadConfig()
      if (this.el.bot.autoloadPlugins)
        await this.plugins.loadCustom(this.el.bot.pluginDir)
    })

    consola.log('')
    consola.success('插件加载完成')
    consola.log('')

    try {
      await this.adapters.start(message => dispatchAdapterMessage(this, message))
      this.running = true
      process.on('SIGINT', this.handleSignal)
    }
    catch (error) {
      this.adapters.clear()
      throw error
    }
  }

  stop(): Promise<void> {
    if (this.stopping)
      return this.stopping
    this.stopping = this.stopRuntime().finally(() => {
      this.stopping = undefined
    })
    return this.stopping
  }

  private async stopRuntime() {
    await this.starting?.catch(() => {})
    process.off('SIGINT', this.handleSignal)
    try {
      await this.adapters.stop()
    }
    finally {
      this.adapters.clear()
      this.running = false
    }
    this.server?.close()

    if (this.db) {
      this.db.close()
      this.logger.info('[db] 关闭数据库连接')
    }

    this.logger.success('Bye, Master!')
    consola.log('')
  }

  registerAdapter(adapter: BotAdapter) {
    this.adapters.register(adapter)
  }

  send(adapterId: string, target: MessageTarget, content: string) {
    return this.adapters.send(adapterId, target, content)
  }

  /** Install a plugin function or object without registering it in the plugin list. */
  use(plugin: Plugin | PluginInstallFunction, ...options: any[]) {
    const installedPlugins = this.installedPlugins
    if (installedPlugins.has(plugin)) {
      if (this.isDev)
        this.logger.warn('插件已经被安装')
    }
    else if (plugin && isFunction(plugin)) {
      installedPlugins.add(plugin)
      plugin(this, ...options)
    }
    else if (isFunction(plugin.install)) {
      installedPlugins.add(plugin)
      plugin.install(this, ...options)
    }
    else if (this.isDev) {
      consola.info(plugin)
      this.logger.warn('插件必须是一个函数，或是带有 "install" 属性的对象。')
    }
    return this
  }

  /** Register a plugin dynamically. */
  plugin(name: string, plugin: Plugin | PluginInstallFunction, ...options: any[]) {
    const addedPlugin = isFunction(plugin)
      ? { install: plugin }
      : plugin

    this.plugins.add(name, addedPlugin, ...options)
    this.plugins.custom.add({ name })
  }

  /** Register a user-facing command. */
  command(name: string) {
    return this._command.command(name)
  }

  /** Execute a user command without sending a message to any platform. */
  executeCommand(text: string) {
    return this._command.execute(text)
  }

  /** Get user-facing help without executing an action. */
  getCommandHelp(name?: string) {
    return this._command.getHelp(name)
  }
}
