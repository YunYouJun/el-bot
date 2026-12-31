import type { BotAdapter, MessageContext } from '../core/adapter'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Bot } from '../core/bot'
import { unsetCurrentInstance } from '../core/composition-api/lifecycle'
import answerPlugin from '../plugins/answer/index'

vi.mock('../node/server', () => ({ createServer: () => ({ close: vi.fn() }) }))
vi.mock('../core/utils/misc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/utils/misc')>()
  return { ...actual, statement: vi.fn() }
})

afterEach(() => {
  unsetCurrentInstance()
})

describe('bot command lifecycle', () => {
  it('reloads answer commands and hooks across stop/start without duplicate replies', async () => {
    const options = { list: [{ receivedText: ['ping'], reply: 'pong', help: '旧帮助' }] }
    let dispatch: ((message: MessageContext) => Promise<void>) | undefined
    const adapter: BotAdapter = {
      id: 'qq:test',
      platform: 'qq',
      start(next) {
        dispatch = next
      },
      stop() {
        dispatch = undefined
      },
    }
    const bot = new Bot({
      bot: {
        name: '小云',
        autoloadPlugins: false,
        plugins: [
          {
            platform: 'qq',
            setup(ctx) {
              ctx.registerAdapter(adapter)
            },
          },
          answerPlugin(options),
        ],
      },
    })
    vi.spyOn(process, 'on').mockReturnValue(process)
    const reply = vi.fn().mockResolvedValue(undefined)
    bot.command('手动').action(() => '保留')
    const incoming = (text: string): MessageContext => ({
      adapterId: 'qq:test',
      platform: 'qq',
      accountId: '100',
      id: `msg-${text}`,
      text,
      sender: { id: '200' },
      chat: { id: '200', type: 'dm' },
      addressed: true,
      reply,
    })

    await bot.start()
    const staleDispatch = dispatch!
    await staleDispatch(incoming('answer'))
    expect(reply).toHaveBeenCalledTimes(1)
    expect(reply).toHaveBeenLastCalledWith('回答列表：\n- 旧帮助')
    await bot.stop()
    reply.mockClear()
    await staleDispatch(incoming('answer'))
    expect(reply).not.toHaveBeenCalled()

    options.list[0].help = '新帮助'
    await bot.start()
    expect(await bot.executeCommand('手动')).toEqual({ matched: true, result: '保留' })
    await dispatch!(incoming('answer'))
    expect(reply).toHaveBeenCalledTimes(1)
    expect(reply).toHaveBeenLastCalledWith('回答列表：\n- 新帮助')
    reply.mockClear()
    await dispatch!(incoming('ping'))
    expect(reply).toHaveBeenCalledTimes(1)
    expect(reply).toHaveBeenLastCalledWith('pong')
    await bot.stop()
  })
})
