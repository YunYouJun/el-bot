import type nodeSchdule from 'node-schedule'
import type * as Config from '../../types/config'
import axios from 'axios'
import { renderString } from '../../core/utils'

export type ReplyContent = string

interface BaseAnswerOptions {
  listen?: string | Config.ListenTarget
  unListen?: Config.ListenTarget
  cron?: nodeSchdule.RecurrenceRule
  target?: Config.Target
  api?: string
  /**
   * Custom predicate for matching message text.
   * @example
   * ```ts
   * hit: text => text === 'ping'
   * ```
   */
  hit?: (msg: string) => boolean
  receivedText?: string[]
  reply: ReplyContent
  /** Only reply when addressed in group chats. */
  at?: boolean
  else?: ReplyContent
  help?: string
}

export interface AnswerOptions {
  list: BaseAnswerOptions[]
}

export function displayAnswerList(options: AnswerOptions) {
  let content = '回答列表：'
  options.list.forEach((option) => {
    if (option.help)
      content += `\n- ${option.help}`
  })
  return content
}

export async function renderStringByApi(api: string, content: ReplyContent) {
  const { data } = await axios.get(api)
  return renderString(content, data, 'data')
}
