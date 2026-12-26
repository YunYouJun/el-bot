import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const outDir = join(root, 'apps/daemon-macos/Resources')

const markSvg = await readFile(join(root, 'assets/brand/el-bot-mark.svg'), 'utf8')
const pathMatch = markSvg.match(/<path fill="(#[\dA-Fa-f]{6})" fill-rule="evenodd" d="([^"]+)"/)
if (!pathMatch)
  throw new Error('Expected canonical robot path in assets/brand/el-bot-mark.svg')

const [, brandDark, robotPath] = pathMatch
const brandTop = '#4B86C8'
const scale = 0.68

const macRobotIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="elbot-bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${brandTop}"/>
      <stop offset="100%" stop-color="${brandDark}"/>
    </linearGradient>
    <linearGradient id="elbot-rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.04"/>
    </linearGradient>
    <clipPath id="elbot-mask">
      <rect x="4" y="4" width="56" height="56" rx="12.5"/>
    </clipPath>
  </defs>
  <g clip-path="url(#elbot-mask)">
    <rect x="4" y="4" width="56" height="56" fill="url(#elbot-bg)"/>
    <g transform="translate(32 33.4) scale(${scale}) translate(-32 -32)">
      <path fill="#1B3556" fill-opacity="0.24" fill-rule="evenodd" d="${robotPath}"/>
    </g>
    <g transform="translate(32 32) scale(${scale}) translate(-32 -32)">
      <path fill="#FFFFFF" fill-rule="evenodd" d="${robotPath}"/>
    </g>
  </g>
  <rect x="4.5" y="4.5" width="55" height="55" rx="12" fill="none" stroke="url(#elbot-rim)" stroke-width="1"/>
</svg>
`

function renderPng(svg, size) {
  return new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng()
}

await mkdir(outDir, { recursive: true })
await writeFile(join(outDir, 'ElBot-512.png'), renderPng(macRobotIcon, 512))

const temp = await mkdtemp(join(tmpdir(), 'elbot-icns-'))
const iconsetDir = join(temp, 'ElBot.iconset')
try {
  await mkdir(iconsetDir, { recursive: true })
  const entries = [
    ['icon_16x16.png', 16],
    ['icon_16x16@2x.png', 32],
    ['icon_32x32.png', 32],
    ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128],
    ['icon_128x128@2x.png', 256],
    ['icon_256x256.png', 256],
    ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512],
    ['icon_512x512@2x.png', 1024],
  ]
  for (const [name, size] of entries) {
    await writeFile(join(iconsetDir, name), renderPng(macRobotIcon, size))
  }
  const result = spawnSync('iconutil', ['-c', 'icns', iconsetDir, '-o', join(outDir, 'ElBot.icns')], { encoding: 'utf8' })
  if (result.error || result.status !== 0)
    throw result.error ?? new Error(result.stderr || 'iconutil failed')
  console.log('Generated apps/daemon-macos/Resources/ElBot.icns and ElBot-512.png')
}
finally {
  await rm(temp, { recursive: true, force: true })
}
