import { spawn } from 'node:child_process'
import process from 'node:process'
import { createInterface } from 'node:readline'

const host = process.argv[2]
if (!host || !/^[a-z0-9][\w.-]{0,63}$/iu.test(host))
  throw new Error('Usage: node login.mjs <trusted SSH alias>')
const ssh = spawn('ssh', [
  '-T',
  '-o',
  'BatchMode=yes',
  '-o',
  'StrictHostKeyChecking=yes',
  '-o',
  'ExitOnForwardFailure=yes',
  '-o',
  'ConnectTimeout=12',
  '-o',
  'ServerAliveInterval=15',
  '-o',
  'ServerAliveCountMax=3',
  '-L',
  '127.0.0.1:43821:127.0.0.1:43821',
  host,
  'sudo -n /srv/yunlefun/el-bot-dsh/todo-inbox/run.sh login',
], { stdio: ['ignore', 'pipe', 'inherit'] })

let opened = false
let verified = false
const output = createInterface({ input: ssh.stdout })
output.on('line', (line) => {
  if (line === 'Cloud authorization verified.') {
    verified = true
    return
  }
  if (opened || !line.startsWith('https://auth.yunle.fun/api/auth/oauth2/authorize?'))
    return
  const url = new URL(line)
  if (url.searchParams.get('client_id') !== 'todo-cli'
    || url.searchParams.get('resource') !== 'https://todo-api.yunle.fun'
    || url.searchParams.get('code_challenge_method') !== 'S256'
    || url.searchParams.get('scope') !== 'openid offline_access todos:read todos:write'
    || url.searchParams.get('redirect_uri') !== 'http://127.0.0.1:43821/oauth/callback') {
    ssh.kill()
    return
  }
  const browser = spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [line], { stdio: 'ignore' })
  browser.on('error', () => ssh.kill())
  browser.on('close', (code) => {
    if (code !== 0)
      return ssh.kill()
    opened = true
    process.stdout.write('Browser opened. Waiting for your YunLeFun authorization.\n')
  })
})
ssh.on('close', (status) => {
  if (verified && status === 0)
    process.stdout.write('Independent cloud inbox authorization verified.\n')
  else
    process.exitCode = 1
})
