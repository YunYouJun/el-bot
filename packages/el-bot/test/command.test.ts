import type { MessageContext } from '../core/adapter'
import type { Bot } from '../core/bot'
import type { CommandContext } from '../core/bot/command'
import type { LiteCycleHook } from '../core/composition-api/hooks'
import { createHooks } from 'hookable'
import { describe, expect, it, vi } from 'vitest'
import { Command } from '../core/bot/command'
import { dispatchAdapterMessage } from '../core/bot/message'

function createBot() {
  const logger = { error: vi.fn() }
  const hooks = createHooks<LiteCycleHook>()
  const bot = { el: { bot: { name: '小云' } }, logger, hooks } as unknown as Bot
  bot._command = new Command(bot)
  return { bot, commands: bot._command, logger, hooks }
}

function session(text: string, options: Partial<MessageContext> = {}): MessageContext & { reply: ReturnType<typeof vi.fn> } {
  return {
    adapterId: 'qq:official:app',
    platform: 'qq',
    accountId: '100',
    id: 'msg-1',
    text,
    sender: { id: '200' },
    chat: { id: '200', type: 'dm' },
    addressed: true,
    reply: vi.fn().mockResolvedValue(undefined),
    ...options,
  } as MessageContext & { reply: ReturnType<typeof vi.fn> }
}

describe('user command registration and execution', () => {
  it('keeps definitions, descriptions and callbacks independent', async () => {
    const { commands } = createBot()
    const first = commands.command('早').description('早安').action(() => '早上好')
    const second = commands.command('晚').description('晚安').action(() => '晚安啦')
    expect(first).not.toBe(second)
    expect(first.name).toBe('早')
    expect(first.desc).toBe('早安')
    expect(second.desc).toBe('晚安')
    expect(await commands.execute('早')).toEqual({ matched: true, result: '早上好' })
    expect(await commands.execute('晚')).toEqual({ matched: true, result: '晚安啦' })
  })

  it('splits all whitespace while preserving the first callback argument', async () => {
    const { bot, commands } = createBot()
    const callback = vi.fn().mockResolvedValue('结果')
    commands.command('搜索').action(callback)
    expect(await commands.parse(' \n搜索\t百度　云游君\n ')).toEqual({ matched: true, result: '结果' })
    expect(callback).toHaveBeenCalledWith(['百度', '云游君'], expect.objectContaining({ bot, source: 'programmatic', session: undefined }))
  })

  it('distinguishes unknown commands from a matched void action', async () => {
    const { commands } = createBot()
    commands.command('静默').action(() => {})
    expect(await commands.execute('静默')).toEqual({ matched: true, result: undefined })
    expect(await commands.execute('未知')).toEqual({ matched: false })
    expect(await commands.execute(' \n ')).toEqual({ matched: false })
  })

  it('rejects duplicates without replacing the original callback', async () => {
    const { commands } = createBot()
    const deferred = commands.command('测试')
    const first = commands.command('测试').action(() => '原始结果')
    expect(() => commands.command('测试')).toThrow('already exists')
    expect(() => deferred.action(() => '覆盖')).toThrow('already exists')
    expect(() => first.action(() => '覆盖')).toThrow('already exists')
    expect(await commands.execute('测试')).toEqual({ matched: true, result: '原始结果' })
  })

  it.each(['', ' ', '两个 命令', '两个\t命令', 'help', '帮助'])('rejects invalid or reserved name %j', (name) => {
    const { commands } = createBot()
    expect(() => commands.command(name)).toThrow()
  })

  it('only lists definitions with an action and never executes actions to get help', () => {
    const { commands } = createBot()
    const callback = vi.fn()
    commands.command('未完成').description('不应出现')
    commands.command('搜索').description('返回搜索链接').usage('搜索 <引擎> <关键词>').example('搜索 百度 云游君').example('搜索 必应 el-bot').action(callback)
    expect(commands.getHelp()).toContain('搜索：返回搜索链接')
    expect(commands.getHelp()).not.toContain('未完成')
    expect(commands.getHelp('搜索')).toBe('搜索：返回搜索链接\n用法：搜索 <引擎> <关键词>\n示例：\n  搜索 百度 云游君\n  搜索 必应 el-bot')
    expect(commands.getHelp('未知')).toContain('未找到命令「未知」')
    expect(callback).not.toHaveBeenCalled()
  })

  it('keeps the children view and live metadata compatible after registration', () => {
    const { commands } = createBot()
    const command = commands.command('回声')
      .description('旧描述')
      .usage('回声 <文本>')
      .action(() => '结果')

    expect(commands.children.get('回声')).toBe(command)
    expect(commands.getHelp('回声')).toBe('回声：旧描述\n用法：回声 <文本>')
    command.description('新描述').usage('回声 [文本]').example('回声 你好')
    expect(commands.children.get('回声')).toBe(command)
    expect(commands.getHelp('回声')).toBe('回声：新描述\n用法：回声 [文本]\n示例：\n  回声 你好')
  })

  it('removes a command and its help on dispose without removing a later registration', async () => {
    const { commands } = createBot()
    const first = commands.command('临时').action(() => '旧结果')
    first.dispose()
    first.dispose()
    expect(await commands.execute('临时')).toEqual({ matched: false })
    expect(commands.getHelp()).not.toContain('临时')
    expect(commands.children.has('临时')).toBe(false)

    const second = commands.command('临时').action(() => '新结果')
    first.dispose()
    expect(await commands.execute('临时')).toEqual({ matched: true, result: '新结果' })
    second.dispose()
    expect(await commands.execute('临时')).toEqual({ matched: false })
  })

  it('keeps a cached children Map live through registration and removal', async () => {
    const { commands } = createBot()
    const children = commands.children
    const first = commands.command('first').action(() => 'first')
    expect(commands.children).toBe(children)
    expect(first.children).toBe(children)
    expect(children.get('first')).toBe(first)
    expect(children.delete('first')).toBe(true)
    expect(children.delete('first')).toBe(false)
    expect(await commands.execute('first')).toEqual({ matched: false })
    expect(commands.getHelp()).not.toContain('first')

    commands.command('second').action(() => 'second')
    children.clear()
    expect(children.size).toBe(0)
    expect(await commands.execute('second')).toEqual({ matched: false })
  })

  it('supports Map replacement, live iteration and registration-aware disposal', async () => {
    const { bot, commands } = createBot()
    const children = commands.children
    const first = commands.command('first').action(() => 'old')
    commands.command('second').action(() => 'second')
    const replacement = new Command(bot, 'first')
    replacement.callback = () => 'replacement'
    expect(children.set('first', replacement)).toBe(children)
    first.dispose()
    expect(await commands.execute('first')).toEqual({ matched: true, result: 'replacement' })
    expect([...children.keys()]).toEqual(['first', 'second'])

    const visited: string[] = []
    children.forEach((command, name, collection) => {
      expect(collection).toBe(children)
      expect(collection.get(name)).toBe(command)
      visited.push(name)
      if (name === 'first')
        commands.command('third').action(() => 'third')
    })
    expect(visited).toEqual(['first', 'second', 'third'])
    expect([...children].map(([name]) => name)).toEqual(visited)
  })

  it('provides built-in help with aliases even when the registry is empty', async () => {
    const { commands } = createBot()
    expect(await commands.execute('help')).toEqual(await commands.execute('帮助'))
    expect(await commands.execute('帮助 help')).toEqual({ matched: true, result: commands.getHelp('help') })
    commands.command('无描述').action(() => {})
    expect(commands.getHelp('无描述')).toBe('无描述：没有说明\n用法：无描述')
  })

  it('propagates programmatic errors and prevents context.reply from sending', async () => {
    const { commands } = createBot()
    const failure = new Error('callback failure')
    commands.command('失败').action(async () => {
      throw failure
    })
    commands.command('发送').action(async (_, context) => {
      await context.reply('不可发送')
    })
    await expect(commands.execute('失败')).rejects.toBe(failure)
    await expect(commands.execute('发送')).rejects.toThrow('Reply is unavailable')
  })

  it('replaces plugin commands on reload while keeping manual commands', async () => {
    const { commands } = createBot()
    commands.command('手动').action(() => '保留')
    await commands.reloadPlugins(async () => {
      commands.command('answer').action(() => '旧配置')
      commands.command('旧插件').action(() => '旧结果')
    })
    await commands.reloadPlugins(async () => {
      commands.command('answer').action(() => '新配置')
    })
    expect(await commands.execute('手动')).toEqual({ matched: true, result: '保留' })
    expect(await commands.execute('answer')).toEqual({ matched: true, result: '新配置' })
    expect(await commands.execute('旧插件')).toEqual({ matched: false })
  })

  it('tracks partial plugin registrations when setup fails', async () => {
    const { commands } = createBot()
    await expect(commands.reloadPlugins(async () => {
      commands.command('部分').action(() => '旧结果')
      throw new Error('setup failed')
    })).rejects.toThrow('setup failed')
    await commands.reloadPlugins(async () => {
      commands.command('部分').action(() => '新结果')
    })
    expect(await commands.execute('部分')).toEqual({ matched: true, result: '新结果' })
  })

  it('cleans plugin commands registered through the legacy Map', async () => {
    const { bot, commands } = createBot()
    commands.command('manual').action(() => 'manual')
    const plugin = new Command(bot, 'plugin')
    plugin.callback = () => 'plugin'
    await commands.reloadPlugins(async () => {
      commands.children.set('plugin', plugin)
    })
    expect(await commands.execute('plugin')).toEqual({ matched: true, result: 'plugin' })
    await commands.reloadPlugins(async () => {})
    expect(await commands.execute('plugin')).toEqual({ matched: false })
    expect(await commands.execute('manual')).toEqual({ matched: true, result: 'manual' })
  })
})

describe('platform session command messages', () => {
  it.each([
    ['DM', session('回声 测试')],
    ['DM nickname prefix', session('小云 回声 测试')],
    ['group nickname prefix', session('小云\t回声 测试', { chat: { id: 'g1', type: 'group' }, addressed: false })],
    ['addressed group message', session('回声 测试', { chat: { id: 'g1', type: 'group' }, addressed: true })],
  ])('executes %s command', async (_, incoming) => {
    const { commands } = createBot()
    commands.command('回声').action(args => args.join(' '))
    expect(await commands.handleSession(incoming)).toBe(true)
    expect(incoming.reply).toHaveBeenCalledExactlyOnceWith('测试')
  })

  it.each([
    ['unaddressed group message', session('回声 测试', { chat: { id: 'g1', type: 'group' }, addressed: false })],
    ['nickname without boundary', session('小云回声 测试', { chat: { id: 'g1', type: 'group' }, addressed: false })],
    ['nickname not at start', session('请 小云 回声 测试', { chat: { id: 'g1', type: 'group' }, addressed: false })],
    ['unknown command', session('小云 未知命令', { chat: { id: 'g1', type: 'group' }, addressed: false })],
    ['self-sent message', session('回声 测试', { sender: { id: '100' } })],
  ])('leaves %s unconsumed', async (_, incoming) => {
    const { commands } = createBot()
    const callback = vi.fn()
    commands.command('回声').action(callback)
    expect(await commands.handleSession(incoming)).toBe(false)
    expect(callback).not.toHaveBeenCalled()
    expect(incoming.reply).not.toHaveBeenCalled()
  })

  it('prefers a direct DM command when it is also the bot nickname', async () => {
    const { bot, commands } = createBot()
    bot.el.bot.name = 'help'
    const callback = vi.fn().mockReturnValue('应答结果')
    commands.command('answer').description('应答帮助').action(callback)
    const helpMessage = session('help answer')
    await commands.handleSession(helpMessage)
    expect(callback).not.toHaveBeenCalled()
    expect(helpMessage.reply).toHaveBeenCalledWith(commands.getHelp('answer'))
    bot.el.bot.name = 'answer'
    await commands.handleSession(session('answer 内容'))
    expect(callback).toHaveBeenCalledWith(['内容'], expect.anything())
  })

  it('allows multiple manual replies without an extra reply for void', async () => {
    const { commands } = createBot()
    const incoming = session('多条')
    commands.command('多条').action(async (_, context) => {
      expect(context.source).toBe('message')
      expect(context.session).toBe(incoming)
      await context.reply('一')
      await context.reply('二')
    })
    await commands.handleSession(incoming)
    expect(incoming.reply.mock.calls).toEqual([['一'], ['二']])
  })

  it('keeps automatic and manual replies bound to concurrent sessions', async () => {
    const { commands } = createBot()
    let release: () => void = () => {}
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const contexts: CommandContext[] = []
    commands.command('任务').action(async (args, context) => {
      contexts.push(context)
      if (args[0] === '一')
        await blocked
      await context.reply(`进度${args[0]}`)
      return `结果${args[0]}`
    })
    const first = session('任务 一', { id: '1', sender: { id: '200' } })
    const second = session('任务 二', { id: '2', sender: { id: '300' } })
    const pending = commands.handleSession(first)
    await commands.handleSession(second)
    release()
    await pending
    expect(contexts[0]).not.toBe(contexts[1])
    expect(second.reply.mock.calls).toEqual([['进度二'], ['结果二']])
    expect(first.reply.mock.calls).toEqual([['进度一'], ['结果一']])
  })

  it('consumes failures, logs details and replies without exposing the exception', async () => {
    const { commands, logger } = createBot()
    const failure = new Error('private details')
    commands.command('失败').action(async () => {
      throw failure
    })
    const incoming = session('失败')
    expect(await commands.handleSession(incoming)).toBe(true)
    expect(logger.error).toHaveBeenCalledWith('[command] Execution failed', failure)
    expect(incoming.reply).toHaveBeenCalledExactlyOnceWith('命令执行失败，请稍后重试。')
  })

  it('handles rejected replies without an unhandled rejection', async () => {
    const { commands, logger } = createBot()
    const incoming = session('发送', { reply: vi.fn().mockRejectedValue(new Error('send failed')) })
    commands.command('发送').action(() => '结果')
    expect(await commands.handleSession(incoming)).toBe(true)
    expect(incoming.reply).toHaveBeenCalledTimes(2)
    expect(logger.error).toHaveBeenCalledTimes(2)
  })
})

describe('adapter command and hook dispatch', () => {
  it('consumes commands and help before ordinary plugin hooks', async () => {
    const { bot, commands, hooks } = createBot()
    const hook = vi.fn()
    hooks.hook('onSession', hook)
    hooks.hook('onMessage', hook)
    commands.command('静默').action(() => {})
    const silent = session('静默')
    const help = session('帮助 静默')
    await dispatchAdapterMessage(bot, silent)
    await dispatchAdapterMessage(bot, help)
    expect(hook).not.toHaveBeenCalled()
    expect(help.reply).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['dm', session('小云 不存在'), ['onSession', 'onMessage', 'onPrivateMessage']],
    ['group', session('小云 不存在', { chat: { id: 'g1', type: 'group' }, addressed: false }), ['onSession', 'onMessage', 'onGroupMessage']],
  ])('dispatches unmatched %s messages to the correct hooks in order', async (_, incoming, expected) => {
    const { bot, hooks } = createBot()
    const calls: string[] = []
    const names: (keyof LiteCycleHook)[] = ['onSession', 'onMessage', 'onPrivateMessage', 'onGroupMessage']
    for (const name of names)
      hooks.hook(name, () => { calls.push(name) })
    await dispatchAdapterMessage(bot, incoming)
    expect(calls).toEqual(expected)
    expect(incoming.reply).not.toHaveBeenCalled()
  })
})
