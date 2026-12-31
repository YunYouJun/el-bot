import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const en = JSON.parse(await readFile(`${root}/packages/yun-apple/Sources/YunCore/Resources/en.json`, 'utf8'))
const zh = JSON.parse(await readFile(`${root}/packages/yun-apple/Sources/YunCore/Resources/zh-Hans.json`, 'utf8'))
assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), 'Keep YunCore en.json and zh-Hans.json keys in sync')
const identitySource = await readFile(`${root}/packages/yun-apple/Sources/YunCore/YunAppIdentity.swift`, 'utf8')
assert.equal(identitySource.match(/bundleIdentifier = "([^"]+)"/)?.[1], 'fun.yunle.bot', 'Keep YunAppIdentity bundle identifier stable')
if (process.platform === 'darwin' && !process.argv.includes('--catalog-only')) {
  const commands = process.argv.includes('--test')
    ? [['test', '--package-path', 'packages/yun-apple'], ['test', '--package-path', 'apps/macos']]
    : [['build', '--package-path', 'apps/macos']]
  for (const args of commands) {
    const result = spawnSync('swift', args, { cwd: root, stdio: 'inherit' })
    if (result.error)
      throw result.error
    assert.equal(result.status, 0, 'Apple validation failed')
  }
}
