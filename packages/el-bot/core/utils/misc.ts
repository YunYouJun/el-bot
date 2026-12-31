import process from 'node:process'
import consola from 'consola'
import gradient from 'gradient-string'
import colors from 'picocolors'
import pkg from '../../package.json'

export const isDev = process.env.NODE_ENV !== 'production'

export async function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

const cyanBlue = gradient('cyan', 'blue')

export function statement() {
  const asciis = [
    ' _____ _   ____        _',
    '| ____| | | __ )  ___ | |_',
    '|  _| | | |  _ \\ / _ \\| __|',
    '| |___| | | |_) | (_) | |_',
    '|_____|_| |____/ \\___/ \\__|',
  ]
  // eslint-disable-next-line no-console
  console.log(cyanBlue(asciis.join('\n')))
  consola.log('')
  consola.debug(`${cyanBlue('Docs: ')} ${colors.dim(pkg.homepage)}`)
  consola.debug(`GitHub: ${colors.dim(pkg.repository.url)}`)
  consola.info(`el-bot: ${colors.cyan(`v${pkg.version}`)}`)
  // eslint-disable-next-line no-console
  console.log('')
}
