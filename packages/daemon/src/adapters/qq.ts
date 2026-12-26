import type {
  ChannelHealth,
  IngressAdapter,
  IngressAdapterCallbacks,
} from '../types'

/** Structural subset of `el-bot/adapter`'s `BotAdapter` to avoid circular package dependencies. */
export interface BotAdapterLike {
  readonly id: string
  readonly platform: string
  start: (dispatch: (message: BotMessageContextLike) => Promise<void>) => void | Promise<void>
  stop: () => void | Promise<void>
  send?: (target: { id: string, type: 'dm' | 'group' }, content: string) => Promise<unknown>
}

export interface BotMessageContextLike {
  id: string
  text: string
  sender: { id: string, name?: string }
  chat: { id: string, type: 'dm' | 'group' }
  reply: (content: string) => Promise<unknown>
}

/** Bridge an existing `el-bot` QQ adapter (`OfficialQQAdapter` / `NapcatAdapter`) into the daemon pipeline. */
export class BotAdapterIngressBridge implements IngressAdapter {
  readonly channel = 'qq' as const
  private callbacks?: IngressAdapterCallbacks
  private health: ChannelHealth = {
    channel: 'qq',
    enabled: true,
    status: 'disconnected',
    reconnectCount: 0,
  }

  constructor(private readonly adapter: BotAdapterLike) {}

  getHealth(): ChannelHealth {
    return { ...this.health }
  }

  private updateHealth(patch: Partial<ChannelHealth>): void {
    this.health = { ...this.health, ...patch }
    this.callbacks?.onHealthChange(this.getHealth())
  }

  async start(callbacks: IngressAdapterCallbacks): Promise<void> {
    this.callbacks = callbacks
    this.updateHealth({ status: 'connecting', lastError: undefined })
    try {
      await this.adapter.start(async (msg) => {
        this.updateHealth({ lastEventAt: new Date().toISOString() })
        await callbacks.onTaskEvent({
          channel: 'qq',
          externalMessageId: msg.id,
          receivedAt: new Date().toISOString(),
          sender: msg.sender,
          chat: msg.chat,
          text: msg.text,
          attachments: [],
          reply: {
            replyText: async (content) => {
              await msg.reply(content)
            },
            ...(this.adapter.send
              ? {
                  sendProactive: async (content: string) => {
                    await this.adapter.send?.(msg.chat, content)
                  },
                }
              : {}),
          },
        })
      })
      this.updateHealth({ status: 'connected' })
    }
    catch (error) {
      this.updateHealth({
        status: 'error',
        lastError: error instanceof Error ? error.message : 'QQ adapter failed to start',
      })
    }
  }

  async stop(): Promise<void> {
    await this.adapter.stop()
    this.updateHealth({ status: 'disconnected' })
  }

  async sendProactive(chatId: string, content: string): Promise<void> {
    if (!this.adapter.send)
      throw new Error('QQ adapter does not support proactive send')
    await this.adapter.send({ id: chatId, type: 'dm' }, content)
  }
}
