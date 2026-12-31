import type { Bot } from '..'
import type { MessageContext } from '../../adapter'

export type CommandReply = string
export type CommandResult = CommandReply | void

export interface CommandContext {
  bot: Bot
  source: 'message' | 'programmatic'
  session?: MessageContext
  /** Bound to this invocation; rejects when no incoming message is available. */
  reply: (content: CommandReply) => Promise<unknown>
}

export type CommandAction = (args: string[], context: CommandContext) => CommandResult | Promise<CommandResult>

export type CommandExecution =
  | { matched: false }
  | { matched: true, result: CommandResult }
