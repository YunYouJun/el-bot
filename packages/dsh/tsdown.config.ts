import { fileURLToPath } from 'node:url'
import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { 'index': 'src/index.ts', 'cli': 'src/cli.ts', 'qq-workspaces': 'src/qq-workspaces/index.ts', 'qq': 'src/qq/index.ts', 'qq-runner': 'src/qq/dispatch-relay.ts', 'feishu': 'src/feishu/index.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  shims: true,
  fixedExtension: true,
  dts: true,
  clean: true,
  alias: {
    '@el-bot/persona': fileURLToPath(new URL('../persona/src/index.ts', import.meta.url)),
    '@el-bot/commands': fileURLToPath(new URL('../commands/src/index.ts', import.meta.url)),
  },
  deps: { alwaysBundle: ['@el-bot/persona', '@el-bot/commands', '@larksuiteoapi/node-sdk', 'js-yaml'] },
})
