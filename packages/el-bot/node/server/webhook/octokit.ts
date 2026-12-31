import { Webhooks } from '@octokit/webhooks'
import consola from 'consola'
import colors from 'picocolors'
import { OctokitOptions } from './types'

/**
 * @see https://github.com/octokit/webhooks.js#local-development
 * @see https://smee.io/ Start a new channel
 */
export function localDevForWebhook(webhooks: Webhooks) {
  const webhookProxyUrl = 'https://smee.io/IrqK0nopGAOc847' // replace with your own Webhook Proxy URL
  const source = new EventSource(webhookProxyUrl)
  source.onmessage = (event) => {
    const webhookEvent = JSON.parse(event.data)
    webhooks
      .verifyAndReceive({
        id: webhookEvent['x-request-id'],
        name: webhookEvent['x-github-event'],
        signature: webhookEvent['x-hub-signature'],
        payload: JSON.stringify(webhookEvent.body),
      })
      .catch(console.error)
  }
}

export function createOctokitWebhooks(octokitOptions: OctokitOptions) {
  const webhooks = new Webhooks({
    secret: octokitOptions.secret || 'el-psy-congroo',
  })

  webhooks.onAny(({ id, name, payload }) => {
    consola.debug(payload)
    consola.box(`🪝  ${colors.green(name)} event received: ${colors.dim(id)}`)
  })

  webhooks.on('push', ({ payload }) => {
    const compareDiffCommit = payload.compare.split('/').pop()
    const messages = [
      `🔗: ${`${colors.dim(payload.repository.url)}/compare/${colors.yellow(compareDiffCommit)}`}`,
      `🤺: ${colors.green(payload.pusher.username || payload.pusher.name)}<${colors.dim(payload.pusher.email)}>`,
      `📦: ${colors.cyan(payload.repository.url)}`,
      `💬: ${payload.head_commit?.message} ${colors.dim('by')} ${colors.dim(payload.head_commit?.author.username)}`,
    ]
    consola.box(messages.join('\n'))
  })

  return webhooks
}
