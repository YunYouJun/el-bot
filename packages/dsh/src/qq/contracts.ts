import type { ManagedQQ, PromptAssembly } from '../contracts'
import type { PeerRecord } from '../qq-workspaces/contracts'

export interface QQGroupImageCacheSettings {
  enabled?: boolean
  ttlHours?: number
  maxImageMiB?: number
  maxMiB?: number
  maxEntries?: number
  cleanupMinutes?: number
}

export interface QQSettings {
  appId: string
  ownerOpenId: string
  profileDirectory?: string
  timezone?: string
  commandMarkdown?: boolean
  groupImageCache?: QQGroupImageCacheSettings
  summary?: {
    provider?: string
    model?: string
    reasoningEffort?: string
    maxTokens?: number
    timeoutMs?: number
  }
}

export interface Target { scope: string, targetId: string, msgId?: string, eventId?: string }
export interface GroupMention {
  scope?: 'all' | 'single'
  id?: string
  member_openid?: string
  username?: string
  nickname?: string
  bot?: boolean
  is_you?: boolean
}
export interface Inbound {
  kind: string
  senderId: string
  groupOpenid?: string
  messageId: string
  content: string
  timestamp?: string
  senderName?: string
  senderIsBot?: boolean
  raw?: unknown
  rawEventType?: string
  mentions?: GroupMention[]
  msgIdx?: string
  refMsgIdx?: string
  msgType?: number
  msgElements?: unknown[]
  attachments?: unknown[]
}
export interface InboundContext {
  bot: Gateway
  message: Inbound
  replyTarget: Target
  state: Record<string, unknown>
  stop: (reason?: string) => void
}
export type Middleware = (ctx: InboundContext, next: () => Promise<void>) => Promise<void>
export interface Interaction {
  scene?: string
  id: string
  user_openid?: string
  group_openid?: string
  group_member_openid?: string
  guild_id?: string
  channel_id?: string
  data?: { resolved?: { button_id?: unknown, button_data?: unknown } }
}

export type QQInlineButtonAction
  = | { type: 0, permission: { type: 2 }, data: string, unsupport_tips?: string }
    | { type: 1, permission: { type: 2 }, data: string, unsupport_tips?: string }
    | {
      type: 2
      permission: { type: 2 }
      data: string
      enter: boolean
      modal?: { content: string, confirm_text?: string, cancel_text?: string }
      unsupport_tips?: string
    }

export interface QQInlineButton {
  id: string
  render_data: { label: string, visited_label?: string, style: 0 | 1 | 4 }
  action: QQInlineButtonAction
}

export interface QQInlineKeyboard {
  content: {
    rows: {
      buttons: QQInlineButton[]
    }[]
  }
}
export type InteractionHandler = (ctx: unknown, event: Interaction) => unknown
export interface Gateway {
  appId: string
  api?: { get: (path: string) => Promise<unknown>, getToken?: () => Promise<string> }
  apiClient?: { request: (token: string, method: string, path: string, body?: unknown, options?: { timeoutMs: number }) => Promise<unknown> }
  use: (...middleware: Middleware[]) => unknown
  start: (...args: unknown[]) => unknown
  stop?: (...args: unknown[]) => unknown
  on: (event: string, listener: InteractionHandler) => unknown
  off: (event: string, listener: InteractionHandler) => unknown
  send: (options: { target: Target, content?: string, markdown?: { content: string }, [key: string]: unknown }) => unknown
  sendText: (target: Target, content: string) => unknown
  sendMarkdown?: (target: Target, content: string) => unknown
  sendTextWithKeyboard: (target: Target, content: string, keyboard?: unknown) => unknown
  sendImage: (target: Target, ...args: unknown[]) => unknown
  sendVideo: (target: Target, ...args: unknown[]) => unknown
  sendVoice: (target: Target, ...args: unknown[]) => unknown
  sendFile: (target: Target, ...args: unknown[]) => unknown
  acknowledgeInteraction: (id: string, code: number) => Promise<unknown>
  messageApi?: Record<string, (...args: unknown[]) => Promise<unknown>>
  openStream?: (options: { target: Target }) => { cancel: () => void }
}
export interface ToolRuntime {
  guard: (check: (execution: { agent?: object }) => string | undefined) => () => void
  restrict: (filter: { allow: string[] }) => () => void
  register?: (definition: ToolDefinition) => () => void
}
export interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: {
    schema: Record<string, unknown>
    render: (args: unknown, value: unknown) => { type: 'text', text: string }[]
  }
  execute: (args: unknown, execution: { agent?: object, callId: string, signal: AbortSignal }) => Promise<unknown>
}
export type ProtectedAgent = PeerRecord['agent'] & {
  ctx: { tools: ToolRuntime }
}
export interface QQManager extends ManagedQQ {
  getSessionRecord?: (scope: 'c2c' | 'group', peer: string) => PeerRecord | undefined
  getEffectiveModel?: (scope: 'c2c' | 'group', peerId: string) => { provider: string, model: string, reasoningEffort?: string } | undefined
  config: {
    appId: string
    access: { c2cMode?: string, c2cAllow: string[], groupMode?: string }
    requireMention?: boolean
    historyLimit?: number
    textChunkLimit?: number
    processingTimeoutMs?: number
  }
}
export interface AgentPayload { agent: object, turn: number, step: number }
export interface GroupImageMessage {
  content: ({ type: 'text', text: string } | { type: 'image', attachment: unknown })[]
  source: { kind: 'user' }
}
export interface QQEvents {
  'agent/status': (payload: { agent: object, status: 'idle' | 'running' }) => void
  'schedule/resolve-agent': (sessionId: string, next: () => Promise<unknown>) => Promise<unknown>
  'system-prompt/assemble': (assembly: PromptAssembly, context: { agent?: object }, next: () => Promise<PromptAssembly>) => Promise<PromptAssembly>
  'agent/pre-step': (payload: AgentPayload, next: () => Promise<{ kind: string, [key: string]: unknown }>) => Promise<{ kind: string, [key: string]: unknown }>
  'agent/request': (payload: AgentPayload, next: () => Promise<{ maxTokens?: number, [key: string]: unknown }>) => Promise<{ maxTokens?: number, [key: string]: unknown }>
}
export interface QQContext {
  tools: ToolRuntime
  qqWorkspaceGrouping: { watchManager: (listener: (manager: QQManager) => void) => () => void }
  llm?: import('./schedule-types').ScheduleLlm
  logger?: {
    info?: (message: string) => void
    warn?: (message: string) => void
    error?: (message: string) => void
  }
  get: (name: string) => unknown
  provide: (name: string, service: unknown) => unknown
  on: <K extends keyof QQEvents>(name: K, listener: QQEvents[K], options?: { global?: boolean, prepend?: boolean }) => () => void
  effect: (install: () => (() => void | Promise<void>), label?: string) => unknown
  loader?: { internal?: { import: (specifier: string, baseUrl: string, options: object) => Promise<unknown> } }
  baseUrl?: string
  webServer: import('../contracts').PersonaContext['webServer']
  connection: import('../contracts').PersonaContext['connection']
  sessionController: {
    list: (request: object, signal: AbortSignal) => Promise<{ total?: number, items: { sessionId: string, running?: boolean, projections?: { values: Record<string, unknown> } }[] }>
  }
}
