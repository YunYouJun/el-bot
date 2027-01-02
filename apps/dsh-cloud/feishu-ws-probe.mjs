import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import * as Lark from '@larksuiteoapi/node-sdk'

async function loadCredentials() {
  const envAppId = process.env.FEISHU_APP_ID?.trim()
  const envAppSecret = process.env.FEISHU_APP_SECRET?.trim()
  if (envAppId && envAppSecret)
    return { appId: envAppId, appSecret: envAppSecret }

  const secretsPath = process.env.FEISHU_SECRETS_FILE?.trim() || join(homedir(), '.el-bot', 'feishu-secrets.json')
  const raw = JSON.parse(await readFile(secretsPath, 'utf8'))
  const appId = typeof raw.appId === 'string' ? raw.appId.trim() : ''
  const appSecret = typeof raw.appSecret === 'string' ? raw.appSecret.trim() : ''
  if (!appId || !appSecret)
    throw new Error(`Missing appId/appSecret in env or ${secretsPath}`)
  return { appId, appSecret }
}

async function main() {
  const { appId, appSecret } = await loadCredentials()
  const dispatcher = new Lark.EventDispatcher({}).register({
    'im.message.receive_v1': async (data) => {
      const msgId = data?.message?.message_id ?? 'unknown'
      process.stdout.write(`[feishu-probe] received im.message.receive_v1 (${msgId})\n`)
    },
    'card.action.trigger': async () => {
      process.stdout.write('[feishu-probe] received card.action.trigger\n')
      return { toast: { type: 'info', content: '探测连接正常，正式插件尚未切换' } }
    },
  })

  const wsClient = new Lark.WSClient({
    appId,
    appSecret,
    domain: Lark.Domain.Feishu,
    loggerLevel: Lark.LoggerLevel.info,
  })

  const stop = () => {
    try {
      wsClient.close({ force: true })
    }
    catch {
      // ignore close errors on exit
    }
    process.exit(0)
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)

  await wsClient.start({ eventDispatcher: dispatcher })
  process.stdout.write(`Feishu WSClient connected for ${appId}\n`)
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err)
  console.error(`Feishu WSClient probe failed: ${msg}`)
  process.exit(1)
})
