import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)
assert.equal(process.platform, 'darwin', 'Build Apple apps on macOS with Xcode')
const client = join(root, 'apps/el-bot-client')
const { version } = JSON.parse(await readFile(join(client, 'package.json'), 'utf8'))
function run(command, values, options = {}) {
  const result = spawnSync(command, values, { cwd: root, stdio: 'inherit', ...options })
  if (result.error)
    throw result.error
  assert.equal(result.status, 0, `${command} failed`)
}
run(process.execPath, ['scripts/check-apple.mjs', '--catalog-only'])
const index = args.indexOf('--platform')
const target = index >= 0 ? args[index + 1] : `darwin/${process.arch === 'x64' ? 'amd64' : process.arch}`
const configuration = args.includes('--release') ? 'Release' : 'Debug'
if (target === 'ios-simulator' || target === 'ios') {
  throw new Error('The native iOS app (fun.yunle.bot) has migrated to YunLeFun/bot (apps/ios) and is no longer built from YunYouJun/el-bot.')
}
else {
  const architecture = process.arch === 'x64' ? 'amd64' : process.arch
  const minimumMacOSVersion = '14.0'
  assert.equal(target, `darwin/${architecture}`, 'Build macOS installers on the target architecture')
  const mode = configuration.toLowerCase()
  const sdkPath = spawnSync('xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { encoding: 'utf8' })
  const sdkVersion = spawnSync('xcrun', ['--sdk', 'macosx', '--show-sdk-version'], { encoding: 'utf8' })
  assert.equal(sdkPath.status, 0, 'Select a macOS SDK from Xcode')
  assert.equal(sdkVersion.status, 0, 'Read the selected macOS SDK version')
  const swiftArgs = [
    '--package-path',
    'apps/macos',
    '--sdk',
    sdkPath.stdout.trim(),
    '-c',
    mode,
    '-Xlinker',
    '-platform_version',
    '-Xlinker',
    'macos',
    '-Xlinker',
    minimumMacOSVersion,
    '-Xlinker',
    sdkVersion.stdout.trim(),
  ]
  run('swift', ['build', ...swiftArgs])
  const bin = spawnSync('swift', ['build', ...swiftArgs, '--show-bin-path'], { cwd: root, encoding: 'utf8' })
  assert.equal(bin.status, 0)
  const output = join(root, 'apps/macos/build', `darwin-${architecture}`)
  const application = join(output, 'ElBot.app')
  const contents = join(application, 'Contents')
  const resources = join(contents, 'Resources')
  await rm(application, { recursive: true, force: true })
  await mkdir(join(contents, 'MacOS'), { recursive: true })
  await mkdir(resources, { recursive: true })
  await copyFile(join(bin.stdout.trim(), 'ElBotConsole'), join(contents, 'MacOS/ElBot'))
  const buildVersion = spawnSync('xcrun', ['vtool', '-show-build', join(contents, 'MacOS/ElBot')], { encoding: 'utf8' })
  assert.equal(buildVersion.status, 0, 'Inspect the linked macOS SDK')
  assert.equal(buildVersion.stdout.match(/^\s*minos\s+(\S+)/m)?.[1], minimumMacOSVersion, 'Preserve the minimum supported macOS version')
  assert.equal(buildVersion.stdout.match(/^\s*sdk\s+(\S+)/m)?.[1], sdkVersion.stdout.trim(), 'Link against the selected SDK so macOS enables its current system design')
  run('xcrun', ['actool', join(client, 'icons/ElBot.icon'), '--compile', resources, '--output-format', 'human-readable-text', '--platform', 'macosx', '--target-device', 'mac', '--minimum-deployment-target', '14.0', '--app-icon', 'ElBot', '--output-partial-info-plist', join(output, 'icon.plist')])
  await copyFile(join(client, 'icons/icon.icns'), join(resources, 'icon.icns'))
  const plist = {
    CFBundleExecutable: 'ElBot',
    CFBundleIdentifier: 'cn.elpsy.el-bot.app',
    CFBundleName: 'ElBot',
    CFBundleDisplayName: 'el-bot',
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    CFBundleIconName: 'ElBot',
    CFBundleIconFile: 'icon.icns',
    LSMinimumSystemVersion: minimumMacOSVersion,
    CFBundleDevelopmentRegion: 'zh_CN',
    CFBundleLocalizations: ['zh-Hans', 'en'],
    NSHighResolutionCapable: true,
    NSPrincipalClass: 'NSApplication',
  }
  const info = join(contents, 'Info.plist')
  await writeFile(info, JSON.stringify(plist))
  run('plutil', ['-convert', 'xml1', info])
  run('codesign', ['--force', '--deep', '--sign', '-', application])
  run('codesign', ['--verify', '--deep', '--strict', application])
  run(process.execPath, ['apps/el-bot-client/scripts/check-macos-icon.mjs', application])
  if (!args.includes('--skip-dmg')) {
    const stage = await mkdtemp(join(tmpdir(), 'el-bot-macos-dmg-'))
    try {
      await cp(application, join(stage, 'ElBot.app'), { recursive: true })
      await symlink('/Applications', join(stage, 'Applications'))
      run('hdiutil', ['create', '-volname', 'el-bot', '-srcfolder', stage, '-ov', '-format', 'UDZO', join(output, `el-bot_${version}_${architecture}.dmg`)])
    }
    finally { await rm(stage, { recursive: true, force: true }) }
  }
  if (args.includes('--run'))
    run('open', [application])
  console.log(`Built native macOS app: ${application}`)
}
