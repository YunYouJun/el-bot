import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { stageClientRelease } from '../scripts/stage-client-release.mjs'

let root: string

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'el-bot-macos-release-'))
  const app = path.join(root, 'apps/macos')
  await mkdir(app, { recursive: true })
  await writeFile(path.join(app, 'package.json'), JSON.stringify({ version: '0.1.0' }))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function installer(target: string, filename: string, content = 'abc') {
  const directory = path.join(root, 'apps/macos/build', target.replace('/', '-'))
  await mkdir(directory, { recursive: true })
  await writeFile(path.join(directory, filename), content)
}

describe('desktop release artifacts', () => {
  it.each([
    ['darwin/arm64', 'macos-arm64', 'dmg', ['.dmg']],
    ['darwin/amd64', 'macos-x64', 'dmg', ['.dmg']],
  ])('stages %s installers with distinct names and known SHA-256 checksums', async (target, label, bundles, extensions) => {
    const formats = (bundles as string).split(',')
    for (const [index] of formats.entries())
      await installer(target as string, `yun-bot_0.1.0_test${extensions[index]}`)
    const output = await stageClientRelease(target, label, bundles, root)
    const names = (extensions as string[]).map(extension => `yun-bot_0.1.0_${label}${extension}`)
    expect((await readdir(output)).sort()).toEqual([...names, `SHA256SUMS-${label}.txt`].sort())
    for (const name of names)
      expect(await readFile(path.join(output, name), 'utf8')).toBe('abc')
    const checksum = await readFile(path.join(output, `SHA256SUMS-${label}.txt`), 'utf8')
    expect(checksum).toBe(`${names.map(name => `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  ${name}`).join('\n')}\n`)
  })

  it('rejects target mismatches and unknown formats before writing output', async () => {
    await expect(stageClientRelease('darwin/amd64', 'macos-arm64', 'dmg', root)).rejects.toThrow('mismatched')
    await expect(stageClientRelease('darwin/arm64', 'macos-arm64', 'exe', root)).rejects.toThrow('mismatched')
    await expect(readdir(path.join(root, 'dist'))).rejects.toThrow()
  })

  it('rejects invalid manifest versions', async () => {
    await writeFile(path.join(root, 'apps/macos/package.json'), JSON.stringify({ version: '../../invalid' }))
    await expect(stageClientRelease('darwin/arm64', 'macos-arm64', 'dmg', root)).rejects.toThrow()
  })

  it.each([
    ['old version', 'el-bot Client_0.0.9_arm64.dmg', 'abc', 'client version'],
    ['empty installer', 'el-bot Client_0.1.0_arm64.dmg', '', 'not be empty'],
  ])('rejects an %s', async (_, filename, content, error) => {
    await installer('darwin/arm64', filename, content)
    await expect(stageClientRelease('darwin/arm64', 'macos-arm64', 'dmg', root)).rejects.toThrow(error)
  })

  it('rejects ambiguous installers instead of uploading an arbitrary file', async () => {
    await installer('darwin/arm64', 'el-bot Client_0.1.0_arm64.dmg')
    await installer('darwin/arm64', 'el-bot Client_0.0.9_arm64.dmg')
    await expect(stageClientRelease('darwin/arm64', 'macos-arm64', 'dmg', root)).rejects.toThrow('Expected one dmg installer')
  })
})
