import type { Bot } from '.'
import type { MessageContext } from '../adapter'

/** Commands consume matches; unmatched messages fan out to session and chat-scope hooks. */
export async function dispatchAdapterMessage(bot: Bot, message: MessageContext) {
  if (await bot._command.handleSession(message))
    return
  await bot.hooks.callHook('onSession', message)
  await bot.hooks.callHook('onMessage', message)
  if (message.chat.type === 'group')
    await bot.hooks.callHook('onGroupMessage', message)
  else
    await bot.hooks.callHook('onPrivateMessage', message)
}
