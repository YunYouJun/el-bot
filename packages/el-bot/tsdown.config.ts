import { fileURLToPath } from 'node:url'
import { defineConfig } from 'tsdown'
import packageJson from './package.json' with { type: 'json' }

export default defineConfig({
  entry: { 'index': 'index.ts', 'adapter': 'core/adapter.ts', 'nest': 'core/nest/index.ts', 'cli': 'bin/el-bot.ts', 'qq-sdk': '../qq-sdk/src/index.ts', 'plugin-qq': '../plugin-qq/src/index.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  fixedExtension: true,
  clean: true,
  dts: true,
  banner: { dts: '/// <reference path="../types/resty-client.d.ts" />' },
  alias: {
    '#plugin-qq': fileURLToPath(new URL('../plugin-qq/src/index.ts', import.meta.url)),
    '@el-bot/commands': fileURLToPath(new URL('../commands/src/index.ts', import.meta.url)),
    '@el-bot/daemon/cli': fileURLToPath(new URL('../daemon/src/cli.ts', import.meta.url)),
    '@el-bot/daemon': fileURLToPath(new URL('../daemon/src/index.ts', import.meta.url)),
    '@el-bot/plugin-wecom': fileURLToPath(new URL('../plugin-wecom/src/index.ts', import.meta.url)),
    'el-bot/adapter': fileURLToPath(new URL('core/adapter.ts', import.meta.url)),
    '@el-bot/qq-codex/cli': fileURLToPath(new URL('../../apps/qq-codex/src/cli.ts', import.meta.url)),
    'qq-sdk/official': fileURLToPath(new URL('../qq-sdk/src/official/index.ts', import.meta.url)),
    'qq-sdk': fileURLToPath(new URL('../qq-sdk/src/index.ts', import.meta.url)),
    '#qq-sdk': fileURLToPath(new URL('../qq-sdk/src/index.ts', import.meta.url)),
    '@el-bot/codex': fileURLToPath(new URL('../codex/src/index.ts', import.meta.url)),
    '@el-bot/persona': fileURLToPath(new URL('../persona/src/index.ts', import.meta.url)),
  },
  deps: {
    alwaysBundle: ['@el-bot/daemon', '@el-bot/plugin-wecom', '@el-bot/qq-codex', 'qq-sdk', '@el-bot/codex', '@el-bot/persona', '@el-bot/commands'],
    onlyImport: Object.keys(packageJson.dependencies).filter(name => name !== '@el-bot/commands'),
  },
})
