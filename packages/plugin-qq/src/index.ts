import type { AdapterPlugin } from 'el-bot/adapter'
import type { OfficialQQAdapterOptions } from './official'
import { OfficialQQAdapter } from './official'

export * from './official'
export * from './qq-guild'

export type QQPluginOptions = { type?: 'official' } & OfficialQQAdapterOptions

export function qqPlugin(options: QQPluginOptions): AdapterPlugin {
  return {
    pkg: { name: '@el-bot/plugin-qq' },
    platform: 'qq',
    setup(host) {
      host.registerAdapter(new OfficialQQAdapter(options))
    },
  }
}

export default qqPlugin
