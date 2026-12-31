import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { acquireLock, buildLaunchdPlist } from './cli'
import { resolveDaemonPaths } from './config'

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0))
    await rm(dir, { recursive: true, force: true })
})

describe('daemon cli helpers', () => {
  it('builds XML-escaped launchd plist with HOME, deduplicated PATH, and crash-only KeepAlive', () => {
    const paths = resolveDaemonPaths({ baseDir: '/Users/dev & qa/.el-bot/daemon' })
    const plist = buildLaunchdPlist(paths, {
      nodePath: '/opt/homebrew/bin/node',
      entryPath: '/Users/dev & qa/el-bot/cli.mjs',
      homeDir: '/Users/dev & qa',
    })

    expect(plist).toContain('<key>Label</key>\n  <string>fun.elbot.daemon</string>')
    expect(plist).toContain('<string>/Users/dev &amp; qa/el-bot/cli.mjs</string>')
    expect(plist).toContain('<string>/Users/dev &amp; qa/.el-bot/daemon/config.json</string>')
    expect(plist).toContain('<key>HOME</key>\n    <string>/Users/dev &amp; qa</string>')
    expect(plist).toContain('<key>RunAtLoad</key>\n  <true/>')
    expect(plist).toContain('<key>KeepAlive</key>\n  <dict>\n    <key>SuccessfulExit</key>\n    <false/>\n  </dict>')
    expect(plist).not.toContain('<key>KeepAlive</key>\n  <true/>')

    const pathMatch = plist.match(/<key>PATH<\/key>\n\s*<string>([^<]+)<\/string>/)
    expect(pathMatch).not.toBeNull()
    const entries = pathMatch![1].split(':')
    expect(entries).toContain('/opt/homebrew/bin')
    expect(entries).toContain('/Users/dev &amp; qa/.local/bin')
    expect(new Set(entries).size).toBe(entries.length)
  })

  it('recovers stale dead-PID locks, blocks live-PID locks, and releases cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'el-bot-lock-test-'))
    tempDirs.push(dir)
    const lockFile = join(dir, 'daemon.lock')

    // Stale lock referencing a non-existent PID should be reclaimed.
    await writeFile(lockFile, '99999999', { mode: 0o600 })
    const unlock = await acquireLock(lockFile)
    expect((await readFile(lockFile, 'utf8')).trim()).toBe(String(process.pid))

    // Live lock referencing current PID must reject a second acquirer.
    await expect(acquireLock(lockFile)).rejects.toThrow(/already locked/)

    await unlock()
    // Re-acquiring after unlock should succeed cleanly.
    const unlockAgain = await acquireLock(lockFile)
    await unlockAgain()
  })
})
