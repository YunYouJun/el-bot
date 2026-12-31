import type { MessageContext } from '../adapter'
import { currentInstance } from './lifecycle'

export interface LiteCycleHook {
  onSession: (message: MessageContext) => void | Promise<void>
  onMessage: (message: MessageContext) => void | Promise<void>
  onGroupMessage: (message: MessageContext) => void | Promise<void>
  onPrivateMessage: (message: MessageContext) => void | Promise<void>
}

/** Receive platform-independent messages from registered adapters. */
export function onSession(handler: (message: MessageContext) => void | Promise<void>) {
  currentInstance?.hooks.addHooks({ onSession: handler })
}

/** Alias for receiving all unmatched messages across official platforms. */
export function onMessage(handler: (message: MessageContext) => void | Promise<void>) {
  currentInstance?.hooks.addHooks({ onMessage: handler })
}

/** Listen to unmatched private (direct) messages. */
export function onPrivateMessage(handler: (message: MessageContext) => void | Promise<void>) {
  currentInstance?.hooks.addHooks({ onPrivateMessage: handler })
}

/** Listen to unmatched group messages. */
export function onGroupMessage(handler: (message: MessageContext) => void | Promise<void>) {
  currentInstance?.hooks.addHooks({ onGroupMessage: handler })
}
