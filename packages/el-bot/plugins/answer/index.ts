import type { AnswerOptions } from './utils'
import { defineBotPlugin, onSession } from '../../core'
import pkg from './package.json'
import { displayAnswerList } from './utils'

export * from './utils'

export default defineBotPlugin<AnswerOptions>((options) => {
  return {
    pkg,
    setup(ctx) {
      ctx.command('answer')
        .description('查看自动应答的使用帮助')
        .usage('answer')
        .example('answer')
        .action(() => displayAnswerList(options))

      onSession(async (session) => {
        for (const ans of options.list) {
          if (ans.at && session.chat.type === 'group' && !session.addressed)
            continue
          if (ans.receivedText?.includes(session.text) || ans.hit?.(session.text)) {
            await session.reply(ans.reply)
            break
          }
        }
      })
    },
  }
})
