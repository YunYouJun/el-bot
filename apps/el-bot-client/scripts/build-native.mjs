import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { appDirectory, run } from './nsh.mjs'

const args = process.argv.slice(2)
const platformIndex = args.indexOf('--platform')
const target = platformIndex < 0 ? process.platform : args[platformIndex + 1]
if (args.includes('--nsh')) {
  run(process.execPath, ['scripts/build-nsh.mjs', ...args.filter(arg => arg !== '--nsh')])
}
else if (process.platform === 'darwin' && (target === 'darwin' || target.startsWith('darwin/'))) {
  run(process.execPath, ['../../scripts/build-apple.mjs', ...args])
}
else if (target === 'ios' || target === 'ios-simulator') {
  throw new Error('The native iOS app (fun.yunle.bot) has migrated to YunLeFun/bot (apps/ios) and is no longer built from YunYouJun/el-bot.')
}
else if (platformIndex >= 0) {
  throw new Error('Active native Apple builds in el-bot target macOS only (iOS migrated to YunLeFun/bot). Use nsh:build for the retained cross-platform preview.')
}
else {
  // Workspace builds still verify the portable controller on non-Apple CI hosts.
  const output = join(appDirectory, 'build/controller')
  await mkdir(output, { recursive: true })
  run('go', ['build', '-trimpath', '-o', join(output, `yun-controller${process.platform === 'win32' ? '.exe' : ''}`), '.'])
  console.log('Built the headless controller. Apple app bundles require macOS and Xcode.')
}
