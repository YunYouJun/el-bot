import type { InboundContext } from './contracts'
import type { DispatchMenuSummary } from './menu'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DOWNSTREAM_COMMANDS, registerBuiltinQQCommands } from '../qq-commands/builtins'
import { QQCommandRegistry } from '../qq-commands/registry'
import { QQCommandRouter } from '../qq-commands/router'
import { buildHelpMenu, buildUnknownCommandCard, linkButton } from './menu'
import { QQPolicy } from './policy'
import { QQStateStore } from './store'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

function buttonList(card: any) {
  return card.keyboard.content.rows.flatMap((row: { buttons: any[] }) => row.buttons)
}

async function fixture(summary?: DispatchMenuSummary) {
  const dir = await mkdtemp(join(tmpdir(), 'qq-menu-'))
  dirs.push(dir)
  const commands = new QQCommandRegistry({ catalog: DOWNSTREAM_COMMANDS })
  registerBuiltinQQCommands(commands, {
    helpReply: query => buildHelpMenu({
      registry: commands,
      dispatch: () => summary,
      hasRestart: true,
      query,
    }),
    restart: async () => {},
  })
  commands.command('group-images').description('管理群读图权限').action(() => 'ok')
  commands.command('create').description('开启创造模式').action(() => 'ok')
  const policy = new QQPolicy({ appId: '123', ownerOpenId: 'owner' }, new QQStateStore(join(dir, 'state.json')), '/groups')
  const router = new QQCommandRouter(commands, {
    owner: 'owner',
    unknownReply: name => buildUnknownCommandCard(name, () => summary),
  })
  policy.command = ctx => router.handle(ctx)
  const cards: any[] = []
  const sent: string[] = []
  const next = vi.fn(async () => {})
  const bot = {
    appId: '123',
    sendText: vi.fn((_target: unknown, text: string) => sent.push(text)),
    sendMarkdown: vi.fn((_target: unknown, text: string) => sent.push(text)),
    send: vi.fn((payload: any) => {
      if (payload.keyboard)
        cards.push(payload)
      else
        sent.push(payload.content ?? payload.markdown?.content ?? '')
    }),
  } as unknown as InboundContext['bot']
  const dm = (content: string, messageId = content) => {
    const message = { kind: 'c2c' as const, senderId: 'owner', messageId, content }
    return policy.middleware({ bot, message, replyTarget: { scope: 'c2c', targetId: 'owner', msgId: messageId }, state: {}, stop: vi.fn() }, next)
  }
  const group = (content: string, messageId = `g-${content}`) => {
    const message = { kind: 'group' as const, groupOpenid: 'group-a', senderId: 'owner', messageId, content, rawEventType: 'GROUP_AT_MESSAGE_CREATE' }
    return policy.middleware({ bot, message, replyTarget: { scope: 'group', targetId: 'group-a', msgId: messageId }, state: {}, stop: vi.fn() }, next)
  }
  return { policy, router, commands, bot, cards, sent, next, dm, group }
}

const sampleSummary: DispatchMenuSummary = {
  connected: true,
  list: 'AI 自动化',
  projects: ['ylf-todo', 'el-bot'],
  projectAliases: { 云待办: 'ylf-todo', 小云: 'el-bot' },
  inboxEnabled: true,
  inboxCount: 3,
  inboxPending: 1,
  hasDraft: false,
}

describe('interactive QQ shortcut menu and guides', () => {
  it('opens the console card for help aliases and bare triggers while leaving normal phrases alone', async () => {
    const f = await fixture(sampleSummary)
    for (const [index, trigger] of ['/help', '/menu', '/?', '/帮助', '/菜单', '帮助', '菜单'].entries()) {
      await f.dm(trigger, `m-${index}`)
      const card = f.cards.at(-1)!
      expect(card.markdown.content).toContain('小云快捷控制台')
      expect(card.markdown.content).toContain('AI 自动化')
      const buttons = buttonList(card)
      expect(buttons.find((b: any) => b.render_data.label === '实现云待办')?.action).toMatchObject({ type: 2, data: '/fix ylf-todo ', enter: false })
      expect(buttons.find((b: any) => b.render_data.label === '分析云待办')?.action).toMatchObject({ type: 2, data: '/plan ylf-todo ', enter: false })
      expect(buttons.find((b: any) => b.render_data.label === '记待办')?.action).toMatchObject({ type: 2, data: '/dispatch save ', enter: false })
      expect(buttons.find((b: any) => b.render_data.label === '任务状态')?.action).toMatchObject({ type: 2, data: '/dispatch status', enter: true })
      expect(buttons.find((b: any) => b.render_data.label === '新对话')?.action.modal).toBeDefined()
      expect(buttons.find((b: any) => b.render_data.label === '项目列表')?.action).toMatchObject({ type: 2, data: '/help projects', enter: true })
    }
    expect(f.next).not.toHaveBeenCalled()

    await f.dm('帮助我修一下 todo', 'm-normal')
    expect(f.next).toHaveBeenCalledOnce()
  })

  it('renders guide, all, projects, command detail and unknown command cards with appropriate buttons', async () => {
    const f = await fixture(sampleSummary)
    await f.dm('/help guide', 'g1')
    expect(f.cards.at(-1).markdown.content).toContain('4 步引导')
    expect(buttonList(f.cards.at(-1)).some((b: any) => b.action.data === '/help')).toBe(true)

    await f.dm('/guide', 'g1-short')
    expect(f.cards.at(-1).markdown.content).toContain('4 步引导')

    await f.dm('/help all', 'g2')
    expect(f.cards.at(-1).markdown.content).toContain('小云可用指令')
    expect(buttonList(f.cards.at(-1)).some((b: any) => b.action.data === '/help guide')).toBe(true)

    await f.dm('/help projects', 'g3')
    expect(f.cards.at(-1).markdown.content).toContain('ylf-todo')
    expect(f.cards.at(-1).markdown.content).toContain('el-bot')
    expect(buttonList(f.cards.at(-1)).some((b: any) => b.action.data === '/fix el-bot ' && b.action.enter === false)).toBe(true)

    await f.dm('/projects', 'g3-short')
    expect(f.cards.at(-1).markdown.content).toContain('ylf-todo')

    await f.dm('/help restart', 'g4')
    expect(buttonList(f.cards.at(-1)).find((b: any) => b.render_data.label === '安全重启')?.action.modal).toBeDefined()

    await f.dm('/foo', 'g5')
    expect(f.cards.at(-1).markdown.content).toContain('未找到')
    expect(buttonList(f.cards.at(-1)).find((b: any) => b.render_data.label === '打开控制台')?.action).toMatchObject({ type: 2, data: '/help', enter: true })
  })

  it('shows multi-draft and staged forward counts on the console card', async () => {
    const f = await fixture({
      ...sampleSummary,
      hasDraft: true,
      draftCount: 2,
      stagedCount: 3,
    })
    await f.dm('/help', 'multi-1')
    const md = f.cards.at(-1).markdown.content
    expect(md).toContain('有 2 张待确认草稿')
    expect(md).toContain('暂存转发 3 条')
  })

  it('validates link buttons and enforces https only', () => {
    expect(linkButton('pr', '查看 PR', 'https://github.com/YunYouJun/el-bot/pull/1')?.action).toMatchObject({ type: 0, data: 'https://github.com/YunYouJun/el-bot/pull/1' })
    expect(linkButton('bad1', '坏链接', 'http://example.com')).toBeUndefined()
    expect(linkButton('bad2', '脚本', 'javascript:alert(1)')).toBeUndefined()
  })

  it('keeps group chats closed and falls back cleanly when bot.send rejects or is missing', async () => {
    const f = await fixture(sampleSummary)
    await f.group('帮助', 'grp-1')
    expect(f.cards).toHaveLength(0)

    vi.mocked(f.bot.send).mockRejectedValueOnce(Object.assign(new Error('rejected'), { bizCode: 304037 }))
    await f.dm('/help', 'fb-1')
    expect(f.sent.at(-1)).toContain('小云快捷控制台')

    const noSend = await fixture(sampleSummary)
    delete (noSend.bot as { send?: unknown }).send
    await noSend.dm('/help', 'fb-2')
    expect(noSend.sent.at(-1)).toContain('小云快捷控制台')
  })
})
