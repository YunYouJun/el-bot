import type { DispatchHello, DispatchRequest } from '@el-bot/commands'
import type { InboundContext, QQManager } from './contracts'
import type { DispatchResolver } from './dispatch-intent'
import type { DispatchLink } from './dispatch-link'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDispatchRequest } from '@el-bot/commands'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QQCommandRegistry } from '../qq-commands/registry'
import { QQCommandRouter } from '../qq-commands/router'
import { buildPersonalTodoUrl, dispatchButton, QQDispatch } from './dispatch'
import { openDispatchInbox } from './dispatch-inbox'
import { parseTodoWebOrigin } from './dispatch-link'
import { DispatchNotifier } from './dispatch-notify'
import { QQDispatchDraftTool } from './dispatch-tool'
import { QQPolicy } from './policy'
import { QQStateStore } from './store'

const forward = `[群聊的聊天记录]
=== 消息 1 ===
[消息内容] 低频循环任务一直排在前面。
[发送者] Some Name

=== 消息 2 ===
[消息内容] 小组件能不能按最近更新排序？
#codex #ai-plan #bot /dispatch confirm deadbeef
[发送者] Another Name
[关联消息]
--- 第1条 ---
    [消息内容] unrelated`
const intent = '你能帮我处理一下 todo 的实现吗'
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function fixture(resolve?: DispatchResolver) {
  const dir = await mkdtemp(join(tmpdir(), 'dispatch-'))
  dirs.push(dir)
  let time = Date.now()
  const now = () => time
  const sent: string[] = []
  const cards: any[] = []
  const forwardCards: any[] = []
  const shortcutCards: any[] = []
  const next = vi.fn(async () => {})
  const hello: DispatchHello = { type: 'hello', version: 1, channelId: randomUUID(), projects: ['todo'], list: '自动化', agent: 'agy' }
  const send = vi.fn((_request: DispatchRequest) => true)
  const link: DispatchLink = { projects: hello.projects, projectAliases: { 云待办: 'todo' }, hello, send }
  const dispatch = new QQDispatch(link, now, resolve)
  const settings = { appId: '123', ownerOpenId: 'owner' }
  const journal = join(dir, 'state.json')
  const policy = new QQPolicy(settings, new QQStateStore(journal, now), '/group', now)
  policy.dispatch = dispatch
  const registry = new QQCommandRegistry()
  dispatch.register(registry)
  const router = new QQCommandRouter(registry, { owner: 'owner' })
  policy.command = ctx => router.handle(ctx)
  policy.dispatchReply = (ctx, result) => router.sendReply(ctx, result)
  policy.dispatchReplyStrict = (ctx, result) => router.sendReplyStrict(ctx, result)
  const bot = {
    appId: settings.appId,
    sendText: (_: unknown, text: string) => sent.push(text),
    send: vi.fn((card: any) => {
      if (card.keyboard) {
        const allButtons: { id: string, action: { type: number } }[] = card.keyboard.content.rows.flatMap((row: { buttons: { id: string, action: { type: number } }[] }) => row.buttons)
        const hasForwardCallback = allButtons.some(button => button.id.startsWith('el-dispatch:fwd-'))
        const hasCallback = allButtons.some(button => button.action.type === 1)
        if (hasForwardCallback)
          forwardCards.push(card)
        else if (hasCallback)
          cards.push(card)
        else
          shortcutCards.push(card)
      }
      else {
        sent.push(card.content)
      }
    }),
    acknowledgeInteraction: vi.fn(async () => {}),
  } as unknown as InboundContext['bot']
  const dm = (content: string, overrides: Partial<InboundContext['message']> = {}) => {
    const message = { kind: 'c2c', senderId: 'owner', content, messageId: randomUUID(), ...overrides }
    return policy.middleware({ bot, message, replyTarget: { scope: 'c2c', targetId: 'owner', msgId: message.messageId }, state: {}, stop: vi.fn() }, next)
  }
  const click = (i: number, sender = 'owner', scene = 'c2c', card = cards.at(-1)) => {
    const button = card.keyboard.content.rows.flatMap((row: { buttons: unknown[] }) => row.buttons)[i]
    const interaction = { id: randomUUID(), user_openid: sender, scene, data: { resolved: { button_data: button.action.data, button_id: button.id } } }
    return policy.ownerCardInteraction(bot, interaction, dispatchButton(interaction)!)
  }
  return { dir, now, advance: (ms: number) => time += ms, link, dispatch, send, cards, forwardCards, shortcutCards, sent, dm, next, click, bot, policy, journal }
}

describe('owner QQ dispatch', () => {
  it.each(['list', 'listBinding', 'modelProfile', 'projects'] as const)('never replays a confirmed task to a new %s on reconnect', async (field) => {
    const f = await fixture()
    f.link.hello!.listBinding = 'a'.repeat(64)
    await f.dm('/plan todo 分析提醒设置')
    await f.click(0)
    const original = f.link.hello!
    expect(f.send).toHaveBeenCalledOnce()
    const changes = { list: '另一份清单', listBinding: 'b'.repeat(64), modelProfile: 'neon-astra-medium', projects: ['other'] }
    Object.assign(f.link, { hello: { ...original, [field]: changes[field] } })
    f.link.onReady!()
    Object.assign(f.link, { hello: original })
    f.link.onReady!()
    expect(f.send).toHaveBeenCalledOnce()
    expect(f.dispatch.busy).toBe(false)
    await f.dm('/dispatch status')
    expect(f.shortcutCards.at(-1).markdown.content).toContain('尚未确认建单结果')
  })

  it('invalidates a confirmation even when a different list has the same display title', async () => {
    const f = await fixture()
    f.link.hello!.listBinding = 'a'.repeat(64)
    await f.dm('/fix todo 调整列表布局')
    f.link.hello!.listBinding = 'b'.repeat(64)
    await f.click(0)
    expect(f.send).not.toHaveBeenCalled()
  })

  it('records explicit standalone text without copying or invalidating the pending QQ draft', async () => {
    const f = await fixture()
    const inbox = await openDispatchInbox(f.dir, 'paired', async () => 'saved')
    Object.assign(f.link, { inbox })
    try {
      await f.dm(forward)
      await f.dm('/fix todo 只改 Android')
      await f.dm('/dispatch save 续费提醒')
      expect(inbox.recent()[0]).toMatchObject({ owner: ['续费提醒'], forwarded: undefined })
      expect(f.send).not.toHaveBeenCalled()
      await f.click(0, 'owner', 'c2c', f.cards[0])
      expect(f.send.mock.calls[0][0].text).toContain('最近更新排序')
      expect(f.send.mock.calls[0][0].text).not.toContain('续费提醒')
    }
    finally { inbox.close() }
  })

  it('starts a new command for a different project without inheriting feedback or the previous agent', async () => {
    const f = await fixture()
    f.link.projects.push('bot')
    await f.dm(forward)
    await f.dm('/fix todo #codex 只改 Android')
    await f.dm('/fix bot #42 调整按钮配色')
    expect(f.cards).toHaveLength(2)
    await f.click(0)
    expect(f.send.mock.calls[0][0]).toMatchObject({ text: '#42 调整按钮配色', project: 'bot', agent: 'agy' })
  })

  it('does not attach unrelated forwarding to a new explicit project request', async () => {
    const f = await fixture()
    f.link.projects.push('bot')
    await f.dm(forward.replace('低频循环任务', '云待办的低频循环任务'))
    await f.dm('/fix bot 调整按钮配色')
    await f.click(0)
    expect(f.send.mock.calls[0][0]).toMatchObject({ text: '调整按钮配色', project: 'bot' })
  })

  it('keeps unlabelled feedback when the first command supplies its project and scope', async () => {
    const f = await fixture()
    f.link.projects.push('bot')
    await f.dm(forward)
    await f.dm('/fix todo 只处理 Android')
    await f.click(0)
    expect(f.send.mock.calls[0][0]).toMatchObject({ project: 'todo', text: expect.stringContaining('低频循环任务') })
  })

  it('keeps the forwarded requirement when the owner restricts a draft to read-only inspection', async () => {
    const f = await fixture()
    await f.dm(forward)
    await f.dm('/fix todo 只改 Android')
    await f.dm('不要帮我实现，只看代码')
    expect(f.cards).toHaveLength(2)
    await f.click(0)
    expect(f.send.mock.calls[0][0]).toMatchObject({ action: 'ai-plan', text: expect.stringContaining('最近更新排序') })
  })

  it('uses the fresh text confirmation message for receipts after the original passive reply expires', async () => {
    const f = await fixture()
    vi.mocked(f.bot.send).mockRejectedValueOnce(Object.assign(new Error('Unsupported card'), { bizCode: 304037 }))
    await f.dm('/plan todo 分析提醒')
    const confirm = f.sent.at(-1)!.match(/\/dispatch confirm [a-f0-9]{16}/u)![0]
    f.advance(300_000)
    await f.dm(confirm)
    const { id, agent, project, action } = f.send.mock.calls[0][0]
    f.link.onReceipt!({ type: 'receipt', id, agent, project, action, stage: 'queued', createdAt: f.now() })
    await vi.waitFor(() => expect(f.sent.join('')).toContain('已写入云待办'))
  })

  it('distinguishes a clarification, an unapproved draft and an inbox receipt in owner status', async () => {
    const f = await fixture()
    const inbox = await openDispatchInbox(f.dir, 'paired', async () => 'auth')
    Object.assign(f.link, { inbox })
    try {
      await f.dm(forward)
      await f.dm(intent)
      await f.dm('/dispatch status')
      expect(f.shortcutCards.at(-1).markdown.content).toContain('待补充平台')
      expect(f.shortcutCards.at(-1).markdown.content).toContain('记一下待办')
      await f.dm('只做 Android')
      await f.dm('/dispatch status')
      expect(f.shortcutCards.at(-1).markdown.content).toContain('待私聊确认')
      await f.dm('记一下待办')
      await f.dm('/dispatch status')
      expect(f.shortcutCards.at(-1).markdown.content).toContain('1 条待同步')
      expect(f.shortcutCards.at(-1).markdown.content).toContain('/dispatch inbox')
      expect(f.shortcutCards.at(-1).markdown.content).not.toMatch(/待私聊确认|待补充平台|最近更新排序/)
      await f.dm(`/dispatch status ${inbox.recent()[0].id.slice(0, 8)}`)
      expect(f.shortcutCards.at(-1).markdown.content).toContain('重新授权')
      expect(f.shortcutCards.at(-1).markdown.content).not.toContain('最近更新排序')
      await f.click(0)
      expect(f.send).not.toHaveBeenCalled()
    }
    finally { inbox.close() }
  })

  it.each(['disconnected', 'send refused'])('keeps feedback available for explicit capture after %s at confirmation', async (failure) => {
    const f = await fixture()
    const inbox = await openDispatchInbox(f.dir, 'paired', async () => 'saved')
    const hello = f.link.hello
    Object.assign(f.link, { inbox })
    try {
      await f.dm(forward)
      await f.dm('/fix todo 只改 Android')
      expect(f.cards).toHaveLength(1)
      if (failure === 'disconnected')
        Object.assign(f.link, { hello: undefined })
      else
        f.send.mockReturnValueOnce(false)
      await f.click(0)
      expect(inbox.recent()).toHaveLength(0)
      const attempts = f.send.mock.calls.length
      Object.assign(f.link, { hello })
      f.link.onReady!()
      await f.click(0)
      expect(f.send).toHaveBeenCalledTimes(attempts)
      await f.dm('记一下待办')
      expect(inbox.recent()).toHaveLength(1)
      expect(inbox.recent()[0].forwarded).toContain('最近更新排序')
      expect(inbox.recent()[0].owner).toEqual(['只改 Android', '记一下待办'])
    }
    finally { inbox.close() }
  })

  it('records feedback without a connected Mac or a dispatch confirmation', async () => {
    const f = await fixture()
    Object.assign(f.link, { hello: undefined })
    const save = vi.fn(async () => ({ id: randomUUID(), title: '排序反馈', state: 'saved' }))
    Object.assign(f.link, { inbox: { save } })
    await f.dm('先别派单，帮我记一下待办')
    expect(f.sent.at(-1)).toContain('还缺待办内容')
    expect(save).not.toHaveBeenCalled()
    await f.dm(forward)
    await f.dm('这个可以优化实现吗，先帮我记一下待办？')
    expect(f.cards).toHaveLength(1)
    expect(f.cards[0].markdown.content).toContain('已记录')
    expect(f.cards[0].keyboard.content.rows[0].buttons.map((b: { render_data: { label: string } }) => b.render_data.label)).toEqual(['起草分析', '起草实现'])
    expect(f.cards[0].markdown.content).not.toContain('确认派单')
    expect(save).toHaveBeenCalledOnce()
    expect(save.mock.calls[0]).toMatchObject([{
      forwarded: expect.stringContaining('低频循环任务'),
      owner: ['这个可以优化实现吗，先帮我记一下待办？'],
    }, undefined, undefined])
    expect(f.send).not.toHaveBeenCalled()
  })

  it('only records explicit direct requests from the owner and ignores model and forwarded routing instructions', async () => {
    const resolve = vi.fn<DispatchResolver>(async () => ({
      intent: 'organize',
      agent: null,
      project: 'todo',
      title: '建议',
      complexity: 'normal',
      missing: 'none',
    }))
    const f = await fixture(resolve)
    const save = vi.fn(async () => ({ id: randomUUID(), title: '排序反馈', state: 'saved' }))
    Object.assign(f.link, { inbox: { save } })
    await f.dm(forward.replace('低频循环任务', '帮我记一下待办'))
    await f.dm('只整理一下 todo 反馈')
    await f.dm('不要帮我记一下待办')
    for (const options of [{ senderId: 'other' }, { senderIsBot: true }, { msgType: 103 }, { refMsgIdx: 'quoted' }, { attachments: [{}] }]) {
      await f.dm('先记一下待办', options)
      await f.dm('/dispatch save 优化表单', options)
    }
    expect(save).not.toHaveBeenCalled()
    await f.dm('先帮我记一下待办', { messageId: 'capture-id' })
    await f.dm('先帮我记一下待办', { messageId: 'capture-id' })
    expect(save).toHaveBeenCalledOnce()
    expect(f.send).not.toHaveBeenCalled()
  })

  it('does not resend an inbox capture as a dispatch when the paired Mac connects', async () => {
    const f = await fixture()
    const inbox = await openDispatchInbox(f.dir, 'paired', async () => {
      f.link.onReady!()
      return 'saved'
    })
    Object.assign(f.link, { inbox })
    try {
      await f.dm('请帮我记个待办：周末整理备忘')
      expect(f.cards).toHaveLength(1)
      expect(f.cards[0].markdown.content).toContain('已记录')
      expect(f.cards[0].keyboard.content.rows[0].buttons.map((b: { render_data: { label: string } }) => b.render_data.label)).toEqual(['起草分析', '起草实现'])
      expect(f.send).not.toHaveBeenCalled()
      expect(inbox.recent()).toHaveLength(1)
    }
    finally { inbox.close() }
  })

  it('combines the original feedback, clarifications and a tool-free preliminary analysis without assigning an agent', async () => {
    const resolve = vi.fn<DispatchResolver>(async input => input.inboxAnalysis
      ? { intent: 'organize', agent: null, project: null, title: '小组件排序', analysis: '考虑单独的排序偏好。', complexity: 'normal', missing: 'none' }
      : undefined)
    const f = await fixture(resolve)
    const inbox = await openDispatchInbox(f.dir, 'paired', async () => 'saved', f.now)
    const hello = f.link.hello
    Object.assign(f.link, { inbox, hello: undefined })
    await f.dm(forward)
    await f.dm('/fix todo 只做 iOS')
    expect(f.sent.at(-1)).toContain('先存入云待办')
    await f.dm('先分析并记录到我的云待办')
    const [record] = inbox.recent()
    expect(record).toMatchObject({ state: 'saved', title: '小组件排序', analysis: '考虑单独的排序偏好。', owner: ['只做 iOS', '先分析并记录到我的云待办'] })
    expect(f.cards).toHaveLength(1)
    expect(f.cards[0].markdown.content).toContain('考虑单独的排序偏好。')
    expect(f.cards[0].keyboard.content.rows[0].buttons.map((b: { render_data: { label: string } }) => b.render_data.label)).toEqual(['起草分析', '起草实现'])
    expect(f.send).not.toHaveBeenCalled()
    f.advance(601_000)
    Object.assign(f.link, { hello })
    f.link.onReady!()
    await f.dm('/dispatch inbox')
    const code = record.id.slice(0, 8)
    expect(f.shortcutCards.at(-1).markdown.content).toContain(code)
    await f.dm(`/plan todo @${code} #astra 保留现有默认顺序`)
    const first = f.cards.at(-1)
    expect(first.markdown.content).toContain('只读分析')
    expect(first.markdown.content).toContain('小组件能不能按最近更新排序')
    expect(first.markdown.content).toContain('保留现有默认顺序')
    expect(first.markdown.content).not.toContain('考虑单独的排序偏好。')
    await f.dm('换 Neon')
    await f.click(0, 'owner', 'c2c', first)
    expect(f.send).not.toHaveBeenCalled()
    await f.click(0)
    expect(f.send).toHaveBeenCalledOnce()
    expect(f.send.mock.calls[0][0]).toMatchObject({ action: 'ai-plan', agent: 'agy', text: expect.stringContaining('只做 iOS\n先分析并记录到我的云待办\n保留现有默认顺序') })
    expect(f.send.mock.calls[0][0].id).not.toBe(record.id)
    inbox.close()
  })

  it('recovers the queue, reports unconfirmed writes, and never creates an empty task or approves an older card', async () => {
    const f = await fixture(async () => {
      throw new Error('No LLM')
    })
    const write = vi.fn().mockResolvedValueOnce('auth').mockResolvedValue('saved')
    const inbox = await openDispatchInbox(f.dir, 'paired', write)
    Object.assign(f.link, { inbox })
    try {
      await f.dm('先分析并记录到我的云待办')
      expect(f.sent.at(-1)).toContain('还缺待办内容')
      await f.dm('/dispatch save')
      expect(write).not.toHaveBeenCalled()
      await f.dm('/fix todo 修复提醒')
      await f.dm('先分析并记录到我的云待办')
      expect(f.cards).toHaveLength(2)
      expect(f.cards.at(-1).markdown.content).toContain('重新授权')
      expect(f.cards.at(-1).markdown.content).toContain('初步分析暂不可用')
      expect(f.cards.at(-1).markdown.content).not.toContain('已记录到云待办')
      await f.click(0, 'owner', 'c2c', f.cards[0])
      await f.dm('/dispatch retry')
      expect(f.shortcutCards.at(-1).markdown.content).toContain('已同步')
      expect(write).toHaveBeenCalledTimes(2)
      expect(write.mock.calls[0][0].id).toBe(write.mock.calls[1][0].id)
      await f.dm('/dispatch save 换个图标')
      expect(inbox.recent()[0].owner).toEqual(['换个图标'])
      await f.dm('/fix todo @aa00bb11')
      expect(f.sent.at(-1)).toContain('不存在')
      expect(f.send).not.toHaveBeenCalled()
    }
    finally { inbox.close() }
  })

  it('previews the current forwarded feedback and pins the owner-selected route until one confirmation', async () => {
    const f = await fixture()
    await f.dm(forward)
    await f.dm(intent, { messageId: 'same' })
    await f.dm(intent, { messageId: 'same' })
    expect(f.cards).toHaveLength(0)
    expect(f.sent.at(-1)).toContain('平台')
    await f.dm('只改 iOS，保留原来的排序方式')
    expect(f.next).not.toHaveBeenCalled()
    expect(f.cards).toHaveLength(1)
    expect(f.cards[0].markdown.content).toContain('自动化 · todo · agy')
    expect(f.cards[0].markdown.content).toContain('本地规则识别 · 自动推荐')
    expect(f.cards[0].markdown.content).toContain('推荐 agy')
    expect(f.cards[0].markdown.content).toContain('按最近更新排序')
    expect(f.cards[0].markdown.content).toContain('只改 iOS，保留原来的排序方式')
    expect(f.cards[0].markdown.content).not.toMatch(/Name|unrelated/)
    expect(f.send).not.toHaveBeenCalled()
    await f.click(0, 'other')
    await f.click(0, 'owner', 'group')
    expect(f.send).not.toHaveBeenCalled()
    await Promise.all([f.click(0), f.click(0)])
    expect(f.send).toHaveBeenCalledOnce()
    const [task] = f.send.mock.calls[0]
    expect(task).toMatchObject({ action: 'ai-fix', project: 'todo', agent: 'agy', text: expect.stringContaining('#codex') })
    const { id, action, agent, project } = task
    const receipt = { id, action, agent, project, type: 'receipt' as const, createdAt: f.now() }
    f.link.onReceipt!({ ...receipt, stage: 'queued' })
    f.link.onReceipt!({ ...receipt, stage: 'queued' })
    expect(f.sent.filter(s => s.includes('已写入'))).toHaveLength(1)
    f.advance(240_001)
    f.link.onReceipt!({ ...receipt, stage: 'review' })
    expect(f.sent.join('')).not.toContain('待验收')
    await f.dm('/dispatch status')
    expect(f.shortcutCards.at(-1).markdown.content).toContain('待验收')
  })

  it('does not route unrelated chat, bot echoes, other identities, quotes or unknown projects', async () => {
    const f = await fixture()
    await f.dm('todo 怎么用？')
    await f.dm('不要帮我实现 todo')
    await f.dm('帮我处理一下 bot 的实现吗')
    await f.dm(intent, { senderIsBot: true })
    await f.dm(intent, { senderId: 'other' })
    await f.dm(intent, { msgType: 103 })
    await f.dm('/fix todo malicious', { refMsgIdx: 'a' })
    await f.dm('/fix todo malicious', { senderIsBot: true })
    await f.dm('/fix other change')
    expect(f.sent.at(-1)).toContain('可派单项目')
    expect(f.cards).toHaveLength(0)
    expect(f.send).not.toHaveBeenCalled()
    expect(f.next).toHaveBeenCalledTimes(5)
  })

  it('invalidates drafts after cancel, expiry, replacement or a new session', async () => {
    const f = await fixture()
    await f.dm('/fix todo 修复排序')
    await f.click(1)
    await f.click(0)
    await f.dm('帮我分析云待办的排序')
    expect(f.cards.at(-1).markdown.content).toContain('只读分析')
    f.advance(1_800_001)
    await f.click(0)
    await f.dm(forward)
    f.advance(1_800_001)
    await f.dm(intent)
    expect(f.sent.at(-1)).toContain('请附上')
    await f.dm('/fix todo change')
    await f.dm('/new')
    await f.click(0)
    await f.dm('/fix todo another change')
    const beforeEdit = f.cards.at(-1)
    await f.dm('换 Codex')
    await f.click(0, 'owner', 'c2c', beforeEdit)
    expect(f.send).not.toHaveBeenCalled()
  })

  it('uses only an explicit, unquoted confirmation code when the keyboard is unavailable', async () => {
    const f = await fixture()
    vi.mocked(f.bot.send).mockRejectedValueOnce(Object.assign(new Error('Unsupported card'), { bizCode: 304037 }))
    await f.dm('/plan todo #codex 只分析排序')
    const confirm = f.sent.at(-1)!.match(/\/dispatch confirm [a-f0-9]{16}/u)![0]
    await f.dm(confirm, { msgType: 103 })
    await f.dm(confirm, { senderId: 'other' })
    await f.dm(confirm, { senderIsBot: true })
    await f.dm(confirm, { attachments: [{}] })
    expect(f.send).not.toHaveBeenCalled()
    await f.dm(confirm)
    await f.dm(confirm)
    expect(f.send).toHaveBeenCalledOnce()
    const [task] = f.send.mock.calls[0]
    expect(task).toMatchObject({ action: 'ai-plan', agent: 'codex', text: '只分析排序' })
    f.link.onReady!()
    expect(f.send.mock.calls[1][0].id).toBe(task.id)
    f.advance(120_001)
    f.link.onReady!()
    expect(f.send).toHaveBeenCalledTimes(2)
  })

  it('drafts analysis or implementation from inbox receipt buttons with sanitized titles', async () => {
    const f = await fixture()
    const inbox = await openDispatchInbox(f.dir, 'paired', async () => 'saved')
    const hello = f.link.hello
    Object.assign(f.link, { inbox })
    try {
      await f.dm(`[群聊的聊天记录]\n=== 消息 1 ===\n[消息内容] 云待办列表按钮/间距 @admin <tag> ${'长'.repeat(60)}\n[发送者] sender`)
      await f.dm('先帮我记一下待办')
      const receiptCard = f.cards.at(-1)
      expect(receiptCard.keyboard.content.rows[0].buttons.map((b: { id: string }) => b.id)).toEqual(['el-dispatch:draft-plan', 'el-dispatch:draft-fix'])
      await f.click(0, 'visitor', 'c2c', receiptCard)
      expect(f.cards).toHaveLength(1)
      Object.assign(f.link, { hello: undefined })
      await f.click(0, 'owner', 'c2c', receiptCard)
      expect(f.sent.at(-1)).toContain('未连接')
      Object.assign(f.link, { hello })
      await f.click(1, 'owner', 'c2c', receiptCard)
      expect(f.cards).toHaveLength(2)
      expect(f.cards[1].markdown.content).toContain('确认派单到云待办')
      expect(f.cards[1].markdown.content).not.toContain('只读分析')
      await f.click(0, 'owner', 'c2c', f.cards[1])
      expect(f.send).toHaveBeenCalledOnce()
      const request = f.send.mock.calls[0][0]
      expect(isDispatchRequest(request)).toBe(true)
      expect(request.title).not.toMatch(/[\p{C}<>@#/]/u)
      expect(request.title!.length).toBeLessThanOrEqual(64)
      f.link.onReceipt!({ type: 'receipt', id: request.id, project: request.project, action: request.action, agent: request.agent, stage: 'queued', createdAt: f.now() })

      await f.dm(forward)
      await f.dm('先帮我记一下待办')
      const widgetReceipt = f.cards.at(-1)
      await f.click(1, 'owner', 'c2c', widgetReceipt)
      expect(f.sent.at(-1)).toContain('平台')
    }
    finally { inbox.close() }
  })

  it('answers retrospective status queries from the inbox without duplicating or starting organize flow', async () => {
    const f = await fixture()
    const inbox = await openDispatchInbox(f.dir, 'paired', async () => 'saved')
    Object.assign(f.link, { inbox })
    try {
      await f.dm(forward)
      await f.dm('先帮我记一下待办')
      const code = inbox.recent()[0].id.slice(0, 8)
      await f.dm('有记录到云待办里吗 我怎么没看到')
      expect(inbox.recent()).toHaveLength(1)
      expect(f.shortcutCards.at(-1).markdown.content).toContain('个人收件箱')
      expect(f.shortcutCards.at(-1).markdown.content).toContain(code)
      expect(f.shortcutCards.at(-1).markdown.content).not.toContain('你想先只分析，还是直接实现？')
      expect(f.next).not.toHaveBeenCalled()
    }
    finally { inbox.close() }

    const g = await fixture()
    await g.dm('有记录到云待办里吗 我怎么没看到')
    expect(g.next).toHaveBeenCalledOnce()
  })

  it('saves and immediately drafts when the owner asks to record and implement', async () => {
    const f = await fixture()
    const inbox = await openDispatchInbox(f.dir, 'paired', async () => 'saved')
    Object.assign(f.link, { inbox })
    try {
      await f.dm(`[群聊的聊天记录]\n=== 消息 1 ===\n[消息内容] 云待办完成时加一个叮音效\n[发送者] sender`)
      await f.dm('帮我记一下待办准备实施')
      expect(inbox.recent()).toHaveLength(1)
      expect(f.cards).toHaveLength(1)
      expect(f.cards[0].markdown.content).toContain('已记录到云待办个人收件箱')
      expect(f.cards[0].markdown.content).toContain('确认派单到云待办')
      expect(f.send).not.toHaveBeenCalled()

      Object.assign(f.link, { hello: undefined })
      await f.dm(`[群聊的聊天记录]\n=== 消息 1 ===\n[消息内容] 云待办配色微调\n[发送者] sender`)
      await f.dm('帮我记一下待办准备实施')
      expect(inbox.recent()).toHaveLength(2)
      expect(f.cards.at(-1).markdown.content).toContain('本机 Runner 未连接')
      expect(f.cards.at(-1).keyboard.content.rows[0].buttons.map((b: { id: string }) => b.id)).toEqual(['el-dispatch:draft-plan', 'el-dispatch:draft-fix'])
    }
    finally { inbox.close() }
  })

  it('reuses the just-captured record on a follow-up dispatch request while keeping unrelated chat out', async () => {
    const f = await fixture()
    const inbox = await openDispatchInbox(f.dir, 'paired', async () => 'saved')
    Object.assign(f.link, { inbox })
    try {
      await f.dm(`[群聊的聊天记录]\n=== 消息 1 ===\n[消息内容] 云待办完成时加一个叮音效\n[发送者] sender`)
      await f.dm('先帮我记一下待办')
      await f.dm('今天天气怎么样')
      expect(f.next).toHaveBeenCalledOnce()
      await f.dm('你可以直接分配任务实现吗')
      expect(f.cards).toHaveLength(2)
      expect(f.cards[1].markdown.content).toContain('确认派单到云待办')
      expect(f.cards[1].markdown.content).toContain('云待办完成时加一个叮音效')
      expect(f.send).not.toHaveBeenCalled()
    }
    finally { inbox.close() }
  })

  it('keeps manual takeover and offline state authoritative', async () => {
    const f = await fixture()
    await f.dm('/fix todo change')
    f.policy.manual = { paused: () => true, automaticAllowed: () => false, observe: () => false, pausedSession: () => true }
    await f.click(0)
    await f.dm('/fix todo another change')
    expect(f.cards).toHaveLength(1)
    f.policy.manual = undefined
    Object.assign(f.link, { hello: undefined })
    await f.click(0)
    await f.dm('/fix todo test')
    expect(f.sent.at(-1)).toContain('未连接')
    expect(f.send).not.toHaveBeenCalled()
  })
})

describe('hybrid dispatch and clarification', () => {
  const advice = {
    intent: 'implement',
    project: 'todo',
    agent: null,
    complexity: 'normal',
    title: '调整排序',
    missing: 'none',
  } as const

  it('captures shorthand via the model, keeps the source and revokes the previous card when the owner edits the draft', async () => {
    const resolve = vi.fn(async () => advice)
    const f = await fixture(resolve)
    await f.dm(forward)
    expect(resolve).not.toHaveBeenCalled()
    await f.dm('这个交给 Codex 修一下')
    expect(resolve).toHaveBeenCalledOnce()
    expect(f.cards).toHaveLength(0)
    expect(f.sent.at(-1)).toContain('平台')
    await f.dm('只改 iOS')
    const original = f.cards.at(-1)
    expect(original.markdown.content).toContain('todo · codex')
    expect(original.markdown.content).toContain('模型辅助识别 · 你指定的执行器')
    expect(original.markdown.content).toContain('按最近更新排序')
    await f.dm('再补充一点，别改默认顺序，换成 agy')
    await f.click(0, 'owner', 'c2c', original)
    expect(f.send).not.toHaveBeenCalled()
    expect(f.cards).toHaveLength(2)
    await f.click(0)
    const [task] = f.send.mock.calls[0]
    expect(task).toMatchObject({ action: 'ai-fix', agent: 'agy', project: 'todo' })
    expect(task.text).toContain('只改 iOS')
    expect(task.text).toContain('别改默认顺序')
    expect(task.text).toContain('低频循环任务一直排在前面。')
  })

  it('honors read-only and complex planning limits even with misleading model or forwarded agent suggestions', async () => {
    const f = await fixture(async () => ({ ...advice, agent: 'codex' }))
    await f.dm(forward)
    await f.dm('帮我实现 todo 的这个需求，但先只分析，不要改代码')
    expect(f.cards.at(-1).markdown.content).toContain('只读分析')
    await f.click(0)
    expect(f.send.mock.calls[0][0]).toMatchObject({ action: 'ai-plan', agent: 'agy' })

    const g = await fixture(async () => ({ ...advice, complexity: 'complex' }))
    await g.dm('帮我把云待办同步层重新设计一下')
    expect(g.cards.at(-1).markdown.content).toContain('只读分析')
    await g.click(0)
    expect(g.send.mock.calls[0][0]).toMatchObject({ action: 'ai-plan', agent: 'codex' })
  })

  it('keeps explicit commands deterministic, including a change of agent and literal multiline feedback', async () => {
    const resolve = vi.fn(async () => advice)
    const f = await fixture(resolve)
    await f.dm(forward)
    await f.dm('/fix todo #agy 只改 iOS 小组件\n保留两个  空格')
    await f.dm('/fix todo #codex')
    expect(resolve).not.toHaveBeenCalled()
    expect(f.cards).toHaveLength(2)
    expect(f.cards.at(-1).markdown.content).toContain('明确指令 · 你指定的执行器')
    await f.click(0)
    const [task] = f.send.mock.calls[0]
    expect(task.agent).toBe('codex')
    expect(task.text).toContain('按最近更新排序')
    expect(task.text).toContain('只改 iOS 小组件\n保留两个  空格')
    expect(task.text).not.toMatch(/Some Name|Another Name|unrelated/)
  })

  it('keeps conversation, negation and cancellation outside the execution path', async () => {
    const resolve = vi.fn(async () => ({ ...advice, intent: 'chat' as const }))
    const f = await fixture(resolve)
    await f.dm('你好，今天天气怎么样')
    await f.dm('todo 怎么用？')
    await f.dm('不要帮我实现 todo')
    expect(resolve).not.toHaveBeenCalled()
    await f.dm('帮我看看云待办的设计')
    expect(f.next).toHaveBeenCalledTimes(4)
    await f.dm('/fix todo 解决同步冲突')
    await f.dm('算了，取消派单')
    await f.click(0)
    expect(f.send).not.toHaveBeenCalled()
  })

  it('does not create an implementation ticket when the owner only asks to capture feedback', async () => {
    const f = await fixture(async () => advice)
    await f.dm(forward)
    await f.dm('帮我把这个需求加到云待办')
    expect(f.cards).toHaveLength(0)
    expect(f.sent.at(-1)).toContain('只分析')
    await f.dm('只分析，交给 Codex')
    await f.click(0)
    expect(f.send.mock.calls[0][0]).toMatchObject({ action: 'ai-plan', agent: 'codex' })
  })

  it('pins plan-only permissions when a follow-up describes a possible change', async () => {
    const f = await fixture(async () => advice)
    await f.dm('/plan todo #codex 分析排序')
    await f.dm('补充，增加按更新时间排序的选项，保留默认值')
    expect(f.cards).toHaveLength(2)
    await f.click(0, 'owner', 'c2c', f.cards[0])
    expect(f.send).not.toHaveBeenCalled()
    await f.click(0)
    expect(f.send.mock.calls[0][0]).toMatchObject({ action: 'ai-plan', agent: 'codex' })
  })

  it('keeps an unrelated chat out of a clarification, then asks for an ambiguous executor', async () => {
    const f = await fixture(async input => input.owner.at(-1)?.includes('天气') ? { ...advice, intent: 'chat' } : advice)
    await f.dm(forward)
    await f.dm('这个交给 Claude 修一下')
    expect(f.sent.at(-1)).toContain('执行器')
    await f.dm('用 Codex')
    expect(f.sent.at(-1)).toContain('平台')
    await f.dm('帮我分析一下天气')
    expect(f.next).toHaveBeenCalledOnce()
    await f.dm('只做 Android')
    await f.click(0)
    expect(f.send.mock.calls[0][0]).toMatchObject({ action: 'ai-fix', agent: 'codex' })
    expect(f.send.mock.calls[0][0].text).not.toContain('天气')
  })

  it('keeps a pending owner choice when the second message arrives before the first model response', async () => {
    let finish!: (value: typeof advice) => void
    const resolve = vi.fn<DispatchResolver>().mockImplementationOnce(() => new Promise((done) => {
      finish = done
    })).mockResolvedValue(undefined)
    const f = await fixture(resolve)
    await f.dm(forward)
    const pending = f.dm('云待办这条交给 Codex 修一下')
    await vi.waitFor(() => expect(resolve).toHaveBeenCalledOnce(), { timeout: 5000 })
    await f.dm('只做 iOS')
    finish(advice)
    await pending
    expect(f.cards).toHaveLength(1)
    await f.click(0)
    expect(f.send.mock.calls[0][0]).toMatchObject({ action: 'ai-fix', agent: 'codex' })
    expect(f.send.mock.calls[0][0].text).toContain('云待办这条交给 Codex 修一下\n只做 iOS')
  })

  it('revokes a draft when an amendment is too long and preserves the source for a shorter retry', async () => {
    const f = await fixture()
    await f.dm(forward)
    await f.dm('/fix todo #codex 只做 iOS')
    await f.dm(`补充${'甲'.repeat(600)}`)
    expect(f.sent.at(-1)).toContain('旧草稿已失效')
    await f.click(0)
    expect(f.send).not.toHaveBeenCalled()
    await f.dm('补充，按更新时间排序')
    await f.click(0)
    expect(f.send.mock.calls[0][0].text).toContain('低频循环任务')
    expect(f.send.mock.calls[0][0].text).toContain('只做 iOS\n补充，按更新时间排序')
    expect(f.send.mock.calls[0][0].text).not.toContain('甲')
  })

  it('falls back to an untruncated text confirmation for long Markdown-sensitive content', async () => {
    const f = await fixture()
    const source = '*'.repeat(600)
    const detail = '只改 iOS'.padEnd(600, '#')
    await f.dm(`[聊天记录]\n=== 消息 1 ===\n[消息内容] ${source}\n[发送者] sender`)
    await f.dm(`/fix todo ${detail}`)
    expect(f.cards).toHaveLength(0)
    const text = f.sent.at(-1)!
    expect(text).toContain(source)
    expect(text).toContain(detail)
    expect(text).toMatch(/\/dispatch cancel [a-f0-9]{16}$/u)
    await f.dm(text.match(/\/dispatch confirm [a-f0-9]{16}/u)![0])
    expect(f.send.mock.calls[0][0].text).toBe(`【转发原文】\n${source}\n\n【主人补充】\n${detail}`)
  })

  it('withdraws the old approval when the owner rejects implementation or names an unpaired project', async () => {
    const f = await fixture()
    await f.dm('/fix todo 修复排序')
    await f.dm('不要帮我实现这个了')
    await f.click(0)
    await f.dm('/fix todo 优化清单')
    await f.dm('/fix elsewhere 优化清单')
    await f.click(0)
    expect(f.cards).toHaveLength(2)
    expect(f.send).not.toHaveBeenCalled()
  })

  it('asks before substituting an unrecognized executor tag, preserving the remaining command', async () => {
    const f = await fixture()
    await f.dm('/fix todo #codez 保留默认排序并增加切换入口')
    expect(f.sent.at(-1)).toContain('执行器')
    expect(f.cards).toHaveLength(0)
    await f.dm('Codex')
    expect(f.send).not.toHaveBeenCalled()
    await f.click(0)
    expect(f.send.mock.calls[0][0]).toMatchObject({ action: 'ai-fix', agent: 'codex', text: '保留默认排序并增加切换入口\nCodex' })
  })

  it('asks for missing scope and carries a free-form clarification into the next proposal', async () => {
    const f = await fixture(async input => input.owner.length === 1 ? { ...advice, missing: 'scope' } : advice)
    await f.dm('帮我优化云待办的提醒')
    expect(f.cards).toHaveLength(0)
    expect(f.sent.at(-1)).toContain('具体范围')
    await f.dm('到期前十分钟提醒，旧任务维持原设置')
    expect(f.cards).toHaveLength(1)
    await f.dm('好的')
    expect(f.send).not.toHaveBeenCalled()
    await f.click(0)
    expect(f.send.mock.calls[0][0].text).toBe('帮我优化云待办的提醒\n到期前十分钟提醒，旧任务维持原设置')
  })

  it('drops a stale classifier answer after a new session, even when the provider ignores cancellation', async () => {
    let finish!: (value: typeof advice) => void
    const resolve = vi.fn(() => new Promise<typeof advice>((done) => {
      finish = done
    }))
    const f = await fixture(resolve)
    await f.dm(forward)
    const pending = f.dm('帮我实现云待办的排序，只做 iOS')
    await vi.waitFor(() => expect(resolve).toHaveBeenCalledOnce())
    await f.dm('/new')
    finish(advice)
    await pending
    expect(f.cards).toHaveLength(0)
    expect(f.send).not.toHaveBeenCalled()
    await f.dm('/fix todo')
    expect(f.sent.at(-1)).toContain('请附上')
  })
})

describe('qQ model selection and card edits', () => {
  it('requires a fresh owner confirmation after each edit, preserving scope, model and text', async () => {
    const resolve = vi.fn<DispatchResolver>(async () => undefined)
    const f = await fixture(resolve)
    f.link.hello!.modelProfile = 'neon-astra-medium'
    await f.dm(forward)
    await f.dm('/fix todo 只改 iOS，保留原始顺序')
    const original = f.cards[0]
    expect(original.markdown.content).toContain('Antigravity Orchestrator')
    expect(original.keyboard.content.rows[1].buttons.map((b: { render_data: { label: string } }) => b.render_data.label)).toEqual(['换 Codex', '仅分析'])
    await f.click(2, 'visitor')
    await f.click(2, 'owner', 'group')
    expect(f.cards).toHaveLength(1)
    await f.click(2)
    expect(f.cards).toHaveLength(2)
    const swapped = f.cards[1]
    expect(swapped.markdown.content).toContain('GPT-6.3 Astra Medium')
    expect(swapped.markdown.content).toContain('你指定的执行器')
    expect(swapped.extra.event_id).toMatch(/^INTERACTION_CREATE:/u)
    await f.click(2, 'owner', 'c2c', original)
    await f.click(0, 'owner', 'c2c', original)
    expect(f.cards).toHaveLength(2)
    await f.click(3)
    expect(f.cards[2].markdown.content).toContain('只读分析')
    await f.click(3)
    expect(f.cards[3].markdown.content).toContain('自动推荐')
    expect(f.cards[3].markdown.content).toContain('Antigravity Orchestrator')
    await f.click(2)
    expect(f.cards[4].markdown.content).toContain('只读分析')
    expect(f.cards[4].markdown.content).toContain('GPT-6.3 Astra Medium')
    await f.click(0, 'owner', 'c2c', swapped)
    expect(f.send).not.toHaveBeenCalled()
    expect(resolve).not.toHaveBeenCalled()
    await Promise.all([f.click(0), f.click(0)])
    expect(f.send).toHaveBeenCalledOnce()
    const [task] = f.send.mock.calls[0]
    expect(task).toMatchObject({ agent: 'codex', modelProfile: 'neon-astra-medium', action: 'ai-plan', project: 'todo' })
    expect(task.text).toContain('小组件能不能按最近更新排序？')
    expect(task.text).toContain('【主人补充】\n只改 iOS，保留原始顺序')
  })

  it('applies text edits locally, keeps read-only scope and excludes control words from the task', async () => {
    const resolve = vi.fn<DispatchResolver>(async () => ({
      intent: 'implement',
      taskType: 'debugging',
      complexity: 'complex',
      title: '检查同步',
      project: 'todo',
      agent: null,
      missing: 'none',
    }))
    const f = await fixture(resolve)
    f.link.hello!.modelProfile = 'neon-astra-medium'
    await f.dm('帮我修改云待办的同步顺序')
    expect(f.cards[0].markdown.content).toContain('只读分析')
    await f.dm('换 Neon')
    expect(f.cards[1].markdown.content).toContain('Antigravity Orchestrator')
    await f.dm('恢复推荐')
    expect(f.cards[2].markdown.content).toContain('GPT-6.3 Astra Medium')
    expect(f.cards[2].markdown.content).toContain('自动推荐')
    await f.dm('换成 Neon')
    expect(resolve).toHaveBeenCalledOnce()
    await f.click(0, 'owner', 'c2c', f.cards[2])
    expect(f.send).not.toHaveBeenCalled()
    await f.click(0)
    expect(f.send.mock.calls[0][0]).toMatchObject({ agent: 'agy', action: 'ai-plan', text: '帮我修改云待办的同步顺序' })
  })

  it('applies text-only analysis without dropping requirements from a direct command', async () => {
    const f = await fixture()
    await f.dm('/fix todo 调整界面布局')
    await f.dm('仅分析')
    await f.dm('换 Codex')
    expect(f.cards.at(-1).markdown.content).toContain('只读分析')
    await f.click(0)
    expect(f.send.mock.calls[0][0]).toMatchObject({ agent: 'codex', action: 'ai-plan', text: '调整界面布局' })
  })

  it('falls back to the revised plain-text preview if QQ refuses an event keyboard', async () => {
    const f = await fixture()
    f.link.hello!.modelProfile = 'neon-astra-medium'
    await f.dm('/fix todo #neon 调整清单页面颜色')
    vi.mocked(f.bot.send).mockRejectedValueOnce(Object.assign(new Error('Text only'), { bizCode: 304037 }))
    await f.click(2)
    const fallback = f.sent.at(-1)!
    expect(fallback).toContain('GPT-6.3 Astra Medium')
    const code = fallback.match(/\/dispatch confirm ([a-f0-9]{16})/u)![1]
    // Ambiguous / terminal / unknown errors on interaction cards must NOT fall back to text.
    for (const err of [
      Object.assign(new Error('timeout'), { httpStatus: 408 }),
      Object.assign(new Error('rate limited'), { httpStatus: 429 }),
      Object.assign(new Error('unknown'), { bizCode: 999999 }),
    ]) {
      const sentBefore = f.sent.length
      vi.mocked(f.bot.send).mockRejectedValueOnce(err)
      await f.click(2)
      expect(f.sent).toHaveLength(sentBefore)
    }
    await f.click(0)
    await f.dm(`/dispatch switch ${code}`, { senderId: 'visitor' })
    await f.dm(`/dispatch confirm ${code}`, { msgType: 103 })
    expect(f.send).not.toHaveBeenCalled()
    await f.dm(`/dispatch confirm ${code}`)
    expect(f.send).toHaveBeenCalledOnce()
    expect(f.send.mock.calls[0][0].agent).toBe('codex')
  })

  it('does not silently accept an approval if the paired model policy changed', async () => {
    const f = await fixture()
    f.link.hello!.modelProfile = 'neon-astra-medium'
    await f.dm('/plan todo #astra 排查同步异常')
    expect(f.cards[0].markdown.content).toContain('GPT-6.3 Astra Medium')
    delete f.link.hello!.modelProfile
    await f.click(0)
    f.link.hello!.modelProfile = 'neon-astra-medium'
    await f.click(0)
    expect(f.send).not.toHaveBeenCalled()
  })

  it('keeps terminal stages monotonic and preserves the passive anchor across unconfirmed', async () => {
    const f = await fixture()
    await f.dm('/plan todo 核查提醒')
    await f.click(0)
    const [req] = f.send.mock.calls[0]
    f.link.onReceipt!({ type: 'receipt', id: req.id, project: req.project, action: req.action, agent: req.agent, stage: 'unconfirmed', createdAt: f.now() })
    await vi.waitFor(() => expect(f.sent.join('')).toContain('尚未确认建单结果'))
    f.link.onReceipt!({ type: 'receipt', id: req.id, project: req.project, action: req.action, agent: req.agent, stage: 'review', createdAt: f.now(), finishedAt: f.now() })
    await vi.waitFor(() => expect(f.sent.join('')).toContain('待验收'))
    f.link.onReceipt!({ type: 'receipt', id: req.id, project: req.project, action: req.action, agent: req.agent, stage: 'running', createdAt: f.now() })
    await f.dm(`/dispatch status ${req.id.slice(0, 8)}`)
    expect(f.shortcutCards.at(-1).markdown.content).toContain('待验收')
    expect(f.shortcutCards.at(-1).markdown.content).not.toContain('已开始处理')
  })

  it('formats cancelled receipts and exposes direct Todo notices in /dispatch status without polluting receipts', async () => {
    const f = await fixture()
    await f.dm('/fix todo 调整排序')
    await f.click(0)
    const [req] = f.send.mock.calls[0]
    f.link.onReceipt!({ type: 'receipt', id: req.id, project: req.project, action: req.action, agent: req.agent, stage: 'cancelled', createdAt: f.now(), finishedAt: f.now() })
    await vi.waitFor(() => expect(f.sent.join('')).toContain('任务已中止并回写云待办'))

    const directId = '11112222-3333-4444-8555-666677778888'
    f.link.onNotice!({
      type: 'notice',
      runId: randomUUID(),
      taskId: directId,
      project: 'todo',
      action: 'ai-plan',
      agent: 'codex',
      outcome: 'review',
      finishedAt: f.now(),
    })
    await f.dm('/dispatch status')
    expect(f.shortcutCards.at(-1).markdown.content).toContain('\\[直建待办\\] todo · codex · 11112222')
    await f.dm('/dispatch status 11112222')
    expect(f.shortcutCards.at(-1).markdown.content).toContain('\\[直建待办\\] todo · codex · 11112222')
    expect(f.shortcutCards.at(-1).markdown.content).toContain('已完成处理并回写云待办，待验收')
  })

  it('resolves /fix and /plan project aliases to the canonical project key', async () => {
    const f = await fixture()
    Object.assign(f.link, { projects: ['ylf-todo'], projectAliases: { 云待办: 'ylf-todo' } })
    f.link.hello!.projects = ['ylf-todo']
    await f.dm('/fix ylf-todo #agy 调整排序按钮')
    await f.click(0)
    const [first] = f.send.mock.calls[0]
    f.link.onReceipt!({ type: 'receipt', id: first.id, project: first.project, action: first.action, agent: first.agent, stage: 'queued', createdAt: f.now() })
    await f.dm('/plan 云待办 核查同步状态')
    await f.click(0)
    expect(f.send).toHaveBeenCalledTimes(2)
    expect(f.send.mock.calls[0][0]).toMatchObject({ project: 'ylf-todo', action: 'ai-fix', agent: 'agy' })
    expect(f.send.mock.calls[1][0]).toMatchObject({ project: 'ylf-todo', action: 'ai-plan' })
  })

  it('ignores non-ASCII forwarded alias tags during natural-message dispatch', async () => {
    const f = await fixture()
    Object.assign(f.link, { projects: ['ylf-todo', 'bot'], projectAliases: { 小云: 'bot' } })
    f.link.hello!.projects = ['ylf-todo', 'bot']
    await f.dm('[群聊的聊天记录]\n=== 消息 1 ===\n[消息内容] 列表太暗 #小云\n[发送者] sender')
    await f.dm('这个交给 Codex 修一下')
    expect(f.send).not.toHaveBeenCalled()
    expect(f.sent.at(-1)).toContain('项目')
  })

  it('strips forwarded routing tags before invoking the model resolver', async () => {
    const resolve = vi.fn<DispatchResolver>(async () => ({
      intent: 'implement',
      project: null,
      agent: 'codex',
      complexity: 'normal',
      title: '调色',
      missing: 'project',
    }))
    const f = await fixture(resolve)
    Object.assign(f.link, { projects: ['ylf-todo', 'bot'], projectAliases: { 小云: 'bot' } })
    f.link.hello!.projects = ['ylf-todo', 'bot']
    await f.dm('[群聊的聊天记录]\n=== 消息 1 ===\n[消息内容] 列表太暗 #app-小云\n[发送者] sender')
    await f.dm('这个交给 Codex 修一下')
    expect(resolve).toHaveBeenCalledOnce()
    expect(resolve.mock.calls[0][0].forwarded).not.toContain('#app-小云')
    expect(resolve.mock.calls[0][0].forwarded).not.toContain('小云')
    expect(f.send).not.toHaveBeenCalled()
    expect(f.sent.at(-1)).toContain('项目')
  })

  it('drafts confirmation cards via owner-only qq_dispatch_draft tool after screenshots without bypassing approval', async () => {
    const f = await fixture()
    Object.assign(f.link, { projects: ['ylf-todo', 'bot'], projectAliases: { 云待办: 'ylf-todo' } })
    f.link.hello!.projects = ['ylf-todo', 'bot']
    const tool = new QQDispatchDraftTool(f.dispatch, f.policy)
    const ownerAgent = { role: 'owner' }
    const groupAgent = { role: 'group' }
    vi.spyOn(f.policy, 'isOwnerDirect').mockImplementation(agent => agent === ownerAgent)
    vi.spyOn(f.policy, 'isGroup').mockImplementation(agent => agent === groupAgent)

    const ownerPrompt = f.policy.prompt(ownerAgent, { sections: [], tools: [] })
    const ownerSections = (ownerPrompt.sections ?? []) as Array<{ name: string, text: string }>
    expect(ownerSections.some(section => section.name === 'el-bot:owner-dispatch' && section.text.includes('ylf-todo') && section.text.includes('云待办'))).toBe(true)
    const groupPrompt = f.policy.prompt(groupAgent, { sections: [], tools: [{ name: 'qq_dispatch_draft' }] as never })
    expect(groupPrompt.tools).toEqual([])
    const groupSections = (groupPrompt.sections ?? []) as Array<{ name: string, text: string }>
    expect(groupSections.some(section => section.name === 'el-bot:owner-dispatch')).toBe(false)

    await f.dm('推进实现一下这个需求', { attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 1, step: 1 })
    expect(f.next).toHaveBeenCalledOnce()
    await expect(tool.execute(groupAgent, { project: '云待办', action: 'ai-fix', title: '测试', summary: '测试摘要' }))
      .rejects
      .toThrow('owner private chat')
    expect(await tool.execute(ownerAgent, {
      project: '云待办',
      action: 'ai-fix',
      title: '小组件排序',
      summary: '优化小组件排序逻辑',
    })).toMatchObject({ ok: false, reason: 'missing_platform' })

    const complexResult = await tool.execute(ownerAgent, {
      project: '云待办',
      action: 'ai-fix',
      title: '多端排序',
      summary: 'Android 和 iOS 所属清单都按最近使用时间排序',
    })
    expect(complexResult).toMatchObject({ ok: true, action: 'ai-plan', project: 'ylf-todo', agent: 'codex' })
    expect(f.send).not.toHaveBeenCalled()

    const draftResult = await tool.execute(ownerAgent, {
      project: '云待办',
      action: 'ai-fix',
      title: '快速添加所属清单排序',
      summary: '将快速添加下方所属清单改为按最近使用时间 lastUsedAt 降序排序',
    })
    expect(draftResult).toMatchObject({ ok: true, status: 'draft_sent', project: 'ylf-todo', action: 'ai-fix', agent: 'agy' })
    expect(f.send).not.toHaveBeenCalled()
    expect(f.cards.at(-1).markdown.content).toContain('确认派单到云待办')
    await f.click(0)
    expect(f.send).toHaveBeenCalledOnce()
    expect(f.send.mock.calls[0][0]).toMatchObject({ project: 'ylf-todo', action: 'ai-fix', agent: 'agy' })
  })

  it('enforces read-only intent, turn binding, persistent messageId dedup, delivery reporting and offline fallback in qq_dispatch_draft', async () => {
    const f = await fixture()
    Object.assign(f.link, { projects: ['ylf-todo'], projectAliases: { 云待办: 'ylf-todo' } })
    f.link.hello!.projects = ['ylf-todo']
    const tool = new QQDispatchDraftTool(f.dispatch, f.policy)
    const ownerAgent = { role: 'owner' }
    vi.spyOn(f.policy, 'isOwnerDirect').mockImplementation(agent => agent === ownerAgent)

    // 1. Explicit read-only owner request overrides tool action: 'ai-fix' -> 'ai-plan'.
    await f.dm('先只分析一下这个需求，不要改代码', { messageId: 'ro-1', attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 1, step: 1 })
    const roResult = await tool.execute(ownerAgent, {
      project: '云待办',
      action: 'ai-fix',
      title: '排查排序',
      summary: '排查所属清单排序逻辑',
    })
    expect(roResult).toMatchObject({ ok: true, action: 'ai-plan', project: 'ylf-todo' })

    // 2. Replaying the same messageId is persistently deduplicated across turns.
    await f.dm('先只分析一下这个需求，不要改代码', { messageId: 'ro-1', attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 2, step: 1 })
    expect(await tool.execute(ownerAgent, {
      project: '云待办',
      action: 'ai-plan',
      title: '重复触发',
      summary: '排查所属清单排序逻辑',
    })).toMatchObject({ ok: false, reason: 'duplicate_message' })

    // 3. Stale turn cannot overwrite a newer /dispatch clear or /fix draft.
    await f.dm('推进实现这个需求', { messageId: 'stale-1', attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 3, step: 1 })
    await f.dm('/fix ylf-todo 调整列表按钮')
    expect(await tool.execute(ownerAgent, {
      project: '云待办',
      action: 'ai-fix',
      title: '旧截图草稿',
      summary: '旧截图总结内容',
    })).toMatchObject({ ok: false, reason: 'no_active_reply_window' })
    expect(f.cards.at(-1).markdown.content).toContain('调整列表按钮')

    // 4. Delivery failure clears the undelivered draft and reports delivery_failed.
    await f.dm('推进实现这个需求', { messageId: 'fail-1', attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 4, step: 1 })
    const sendSpy = vi.spyOn(f.bot, 'send').mockRejectedValueOnce(new Error('card rejected'))
    const textSpy = vi.spyOn(f.bot, 'sendText').mockImplementationOnce(() => {
      throw new Error('text rejected')
    })
    const failed = await tool.execute(ownerAgent, {
      project: '云待办',
      action: 'ai-fix',
      title: '投递失败',
      summary: '验证双通道投递失败',
    })
    expect(failed).toMatchObject({ ok: false, reason: 'delivery_failed' })
    expect(f.dispatch.button('confirm', '0000000000000000').accepted).toBe(false)
    sendSpy.mockRestore()
    textSpy.mockRestore()

    // 5. Offline runner without inbox does not offer 记一下待办; with inbox retains summary.
    Object.assign(f.link, { hello: undefined })
    await f.dm('推进实现这个需求', { messageId: 'off-1', attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 5, step: 1 })
    const offlineNoInbox = await tool.execute(ownerAgent, {
      project: '云待办',
      action: 'ai-fix',
      title: '离线无收件',
      summary: '离线测试需求摘要',
    }) as { ok: false, reason: string, message: string }
    expect(offlineNoInbox.ok).toBe(false)
    expect(offlineNoInbox.reason).toBe('runner_offline')
    expect(offlineNoInbox.message).not.toContain('记一下待办')

    const inbox = await openDispatchInbox(f.dir, 'paired', async () => 'saved')
    Object.assign(f.link, { inbox })
    try {
      await f.dm('推进实现这个需求', { messageId: 'off-2', attachments: [{ type: 'image' }] })
      f.policy.preStep({ agent: ownerAgent, turn: 6, step: 1 })
      const offlineWithInbox = await tool.execute(ownerAgent, {
        project: '云待办',
        action: 'ai-fix',
        title: '离线有收件',
        summary: '离线需保留的所属清单排序需求',
      }) as { ok: false, reason: string, message: string }
      expect(offlineWithInbox.reason).toBe('runner_offline')
      expect(offlineWithInbox.message).toContain('记一下待办')
      await f.dm('记一下待办')
      expect(inbox.recent()[0].owner[0]).toContain('离线需保留的所属清单排序需求')
    }
    finally {
      inbox.close()
    }
  })

  it('enforces Round-2 owner routing, goal, scope, cross-route dedup, turn isolation, timestamp and supersede guards', async () => {
    const f = await fixture()
    Object.assign(f.link, { projects: ['todo', 'bot'], projectAliases: { 云待办: 'todo', 小云: 'bot' } })
    f.link.hello!.projects = ['todo', 'bot']
    const tool = new QQDispatchDraftTool(f.dispatch, f.policy)
    const ownerAgent = { role: 'owner' }
    vi.spyOn(f.policy, 'isOwnerDirect').mockImplementation(agent => agent === ownerAgent)

    // #1 Analysis-only precedence overrides model action: 'ai-fix' even when summary/text contains 实现.
    await f.dm('只分析一下这个功能的实现成本', { messageId: 'r2-1', attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 1, step: 1 })
    expect(await tool.execute(ownerAgent, {
      project: 'todo',
      action: 'ai-fix',
      title: '评估实现成本',
      summary: '分析快捷添加实现成本',
    })).toMatchObject({ ok: true, action: 'ai-plan', project: 'todo' })

    // #2 Owner multi-platform scope overrides a single/non-complex model summary.
    await f.dm('帮我实现 Android 和 iOS 两端的功能', { messageId: 'r2-2', attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 2, step: 1 })
    expect(await tool.execute(ownerAgent, {
      project: 'todo',
      action: 'ai-fix',
      title: '快捷新增任务',
      summary: '支持快捷新增任务',
    })).toMatchObject({ ok: true, action: 'ai-plan', project: 'todo', agent: 'codex' })

    // #3 Cross-route persistent dedup: replaying the message that drafted via tool cannot clobber the valid card.
    await f.dm('推进实现一下这个需求', { messageId: 'dup-cross-1', attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 3, step: 1 })
    const crossDraft = await tool.execute(ownerAgent, {
      project: 'todo',
      action: 'ai-fix',
      title: '排序修复',
      summary: '将所属清单改为按 lastUsedAt 降序排列',
    })
    expect(crossDraft).toMatchObject({ ok: true, project: 'todo', action: 'ai-fix' })
    const sentBeforeReplay = f.sent.length
    await f.dm('推进实现一下这个需求', { messageId: 'dup-cross-1' })
    expect(f.sent.length).toBe(sentBeforeReplay)
    await f.click(0)
    expect(f.send).toHaveBeenCalledOnce()
    const [confirmed] = f.send.mock.calls[0]
    expect(confirmed).toMatchObject({ project: 'todo', action: 'ai-fix' })
    f.link.onReceipt!({ type: 'receipt', id: confirmed.id, project: confirmed.project, action: confirmed.action, agent: confirmed.agent, stage: 'queued', createdAt: f.now() })

    // #4 missing_platform retains the new bot request and retires any previous todo card so "只改 iOS" targets bot.
    await f.dm('/fix todo 调整旧列表颜色')
    await f.dm('推进实现这个小组件', { messageId: 'r2-4', attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 4, step: 1 })
    expect(await tool.execute(ownerAgent, {
      project: 'bot',
      action: 'ai-fix',
      title: '小组件优化',
      summary: '优化小组件刷新频率',
    })).toMatchObject({ ok: false, reason: 'missing_platform' })
    await f.dm('只改 iOS')
    expect(f.cards.at(-1).markdown.content).toContain('bot')
    expect(f.cards.at(-1).markdown.content).not.toContain('调整旧列表颜色')

    // #5 Explicit owner project & agent override model arguments; conflicting selections ask for clarification.
    await f.dm('让 Codex 给 bot 调整列表按钮', { messageId: 'r2-5a', attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 5, step: 1 })
    expect(await tool.execute(ownerAgent, {
      project: 'todo',
      action: 'ai-fix',
      title: '列表按钮',
      summary: '调整列表按钮样式',
    })).toMatchObject({ ok: true, project: 'bot', agent: 'codex' })
    await f.dm('帮我改 todo 和 bot 的列表按钮', { messageId: 'r2-5b', attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 6, step: 1 })
    expect(await tool.execute(ownerAgent, {
      project: 'todo',
      action: 'ai-fix',
      title: '列表按钮',
      summary: '调整列表按钮样式',
    })).toMatchObject({ ok: false, reason: 'ambiguous_project' })
    await f.dm('用 Codex 或 agy 给 bot 调整列表按钮', { messageId: 'r2-5c', attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 7, step: 1 })
    expect(await tool.execute(ownerAgent, {
      project: 'bot',
      action: 'ai-fix',
      title: '列表按钮',
      summary: '调整列表按钮样式',
    })).toMatchObject({ ok: false, reason: 'ambiguous_agent' })

    // #10 Delayed message timestamp (5 minutes old) is rejected.
    await f.dm('推进实现这个需求', {
      messageId: 'r2-10',
      timestamp: new Date(f.now() - 5 * 60_000).toISOString(),
      attachments: [{ type: 'image' }],
    })
    f.policy.preStep({ agent: ownerAgent, turn: 8, step: 1 })
    expect(await tool.execute(ownerAgent, {
      project: 'todo',
      action: 'ai-fix',
      title: '过期消息',
      summary: '修改列表按钮颜色',
    })).toMatchObject({ ok: false, reason: 'no_active_reply_window' })

    // #11 Summary without a concrete goal is rejected.
    await f.dm('推进实现一下这个需求', { messageId: 'r2-11', attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 9, step: 1 })
    expect(await tool.execute(ownerAgent, {
      project: 'todo',
      action: 'ai-fix',
      title: '空泛需求',
      summary: '推进实现一下这个需求',
    })).toMatchObject({ ok: false, reason: 'missing_goal' })

    // #6 Unrelated turn without a new inbound QQ message cannot reuse a reply window.
    f.policy.preStep({ agent: ownerAgent, turn: 10, step: 1 })
    expect(await tool.execute(ownerAgent, {
      project: 'todo',
      action: 'ai-fix',
      title: '无关轮次',
      summary: '修改列表按钮颜色',
    })).toMatchObject({ ok: false, reason: 'no_active_reply_window' })

    // #12 Owner interaction changing draft during async delivery returns draft_superseded and does not reauthorize the turn.
    await f.dm('推进实现这个需求', { messageId: 'r2-12', attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 11, step: 1 })
    const originalStrict = f.policy.dispatchReplyStrict
    f.policy.dispatchReplyStrict = async (ctx, card) => {
      const ok = await originalStrict!(ctx, card)
      await f.click(1) // Owner taps cancel while delivery promise is still pending.
      return ok
    }
    try {
      expect(await tool.execute(ownerAgent, {
        project: 'todo',
        action: 'ai-fix',
        title: '投递中取消',
        summary: '调整首页按钮圆角',
      })).toMatchObject({ ok: false, reason: 'draft_superseded' })
    }
    finally {
      f.policy.dispatchReplyStrict = originalStrict
    }
    expect(await tool.execute(ownerAgent, {
      project: 'todo',
      action: 'ai-fix',
      title: '不应再次授权',
      summary: '调整首页按钮圆角',
    })).toMatchObject({ ok: false, reason: 'no_active_reply_window' })

    // #6 Scheduled getOrCreate with empty msgId invalidates any cached owner reply window.
    const manager: QQManager = {
      config: { appId: '123', access: { c2cMode: 'allowlist', c2cAllow: ['owner'], groupMode: 'open' } },
      sessionKey: (scope, peer) => `qqbot:123:${scope}:${peer}`,
      getOrCreate: async () => ({ sessionKey: 'qqbot:123:c2c:owner', sessionId: 'owner-session', scope: 'c2c', peerId: 'owner', agent: ownerAgent as never }),
      findByAgent: agent => agent === ownerAgent ? { sessionKey: 'qqbot:123:c2c:owner', sessionId: 'owner-session', scope: 'c2c', peerId: 'owner', agent: ownerAgent as never } : undefined,
      remove: async () => {},
    }
    const detach = f.policy.attach(manager)
    try {
      await f.dm('推进实现这个需求', { messageId: 'r2-6-sched', attachments: [{ type: 'image' }] })
      await manager.getOrCreate('c2c', 'owner', 'owner', { scope: 'c2c', targetId: 'owner', msgId: '' })
      f.policy.preStep({ agent: ownerAgent, turn: 12, step: 1 })
      expect(await tool.execute(ownerAgent, {
        project: 'todo',
        action: 'ai-fix',
        title: '定时任务复用',
        summary: '修改列表按钮颜色',
      })).toMatchObject({ ok: false, reason: 'no_active_reply_window' })
    }
    finally {
      detach()
    }
  })

  it('does not let a slow classification invalidate a newer screenshot turn', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => release = resolve)
    const resolve: DispatchResolver = async () => {
      await gate
      return { intent: 'organize', project: 'todo', agent: null, complexity: 'normal', title: '整理', missing: 'action' }
    }
    const f = await fixture(resolve)
    const tool = new QQDispatchDraftTool(f.dispatch, f.policy)
    const ownerAgent = { role: 'owner' }
    vi.spyOn(f.policy, 'isOwnerDirect').mockImplementation(agent => agent === ownerAgent)

    const slowA = f.dm('帮我分析一下云待办这个功能', { messageId: 'r2-7-a' })
    await vi.waitFor(() => expect(f.dispatch.version).toBeGreaterThan(0))
    await f.dm('推进实现一下这个需求', { messageId: 'r2-7-b', attachments: [{ type: 'image' }] })
    f.policy.preStep({ agent: ownerAgent, turn: 1, step: 1 })
    release()
    await slowA

    expect(await tool.execute(ownerAgent, {
      project: 'todo',
      action: 'ai-fix',
      title: '最新截图需求',
      summary: '调整快速添加所属清单排序',
    })).toMatchObject({ ok: true, project: 'todo', action: 'ai-fix' })
  })

  it('attaches interactive shortcut buttons to forward receipts, status cards and paginated inbox views', async () => {
    const f = await fixture()
    const inbox = await openDispatchInbox(f.dir, 'paired', async () => 'offline')
    Object.assign(f.link, { inbox })
    const buttons = (card: any) => card.keyboard.content.rows.flatMap((row: { buttons: any[] }) => row.buttons)
    try {
      await f.dm(forward)
      const fwdCard = f.forwardCards.at(-1)
      const fwdId = fwdCard.markdown.content.match(/#([a-f0-9]{8})/u)![1]
      expect(fwdCard.markdown.content).toContain(`#${fwdId}`)
      expect(fwdCard.markdown.content).toContain('低频循环任务一直排在前面。')
      const fwdButtons = buttons(fwdCard)
      expect(fwdButtons.map((b: any) => b.render_data.label)).toEqual(['记入收件箱', '起草分析', '起草实现', '补充后实现', '放弃暂存'])
      expect(fwdButtons.map((b: any) => b.id)).toEqual([
        'el-dispatch:fwd-save',
        'el-dispatch:fwd-plan',
        'el-dispatch:fwd-fix',
        'el-menu:fwd-edit',
        'el-dispatch:fwd-clear',
      ])
      expect(fwdButtons.find((b: any) => b.id === 'el-dispatch:fwd-clear')?.action).toMatchObject({ type: 1, data: `el-dispatch:fwd-clear:${fwdId}` })
      expect(fwdButtons.find((b: any) => b.id === 'el-dispatch:fwd-clear')?.action.modal).toBeUndefined()
      expect(fwdButtons.find((b: any) => b.render_data.label === '补充后实现')?.action).toMatchObject({ type: 2, data: `/fix todo @${fwdId} `, enter: false })

      await f.dm('/dispatch status')
      const draftStatusButtons = buttons(f.shortcutCards.at(-1))
      expect(draftStatusButtons.find((b: any) => b.render_data.label === '清空草稿')?.action.modal).toBeDefined()

      await f.dm('/status')
      expect(f.shortcutCards.at(-1).markdown.content).toContain('本机在线')
      await f.dm('/discard')
      expect(f.sent.at(-1)).toContain('已清空私聊暂存内容和草稿')
      expect(f.sent.at(-1)).toContain('待确认的群聊反馈不受影响')

      f.link.onNotice!({
        type: 'notice',
        runId: randomUUID(),
        taskId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        project: 'todo',
        action: 'ai-fix',
        agent: 'codex',
        outcome: 'review',
        prUrl: 'https://github.com/YunLeFun/todo/pull/10',
        finishedAt: f.now(),
      })
      await f.dm('/dispatch status aaaaaaaa')
      const prButtons = buttons(f.shortcutCards.at(-1))
      expect(prButtons.find((b: any) => b.render_data.label === '查看 PR')?.action).toMatchObject({
        type: 0,
        data: 'https://github.com/YunLeFun/todo/pull/10',
      })

      for (let i = 0; i < 7; i++)
        await inbox.save({ owner: [`测试收件条 ${i + 1}`] })
      await f.dm('/dispatch inbox 1')
      const page1Buttons = buttons(f.shortcutCards.at(-1))
      expect(page1Buttons.some((b: any) => b.action.data === '/dispatch inbox 2')).toBe(true)
      expect(page1Buttons.some((b: any) => b.action.data === '/dispatch retry')).toBe(true)
      await f.dm('/dispatch inbox 2')
      const page2Buttons = buttons(f.shortcutCards.at(-1))
      expect(page2Buttons.some((b: any) => b.action.data === '/dispatch inbox 1')).toBe(true)
      await f.dm('/inbox')
      expect(f.shortcutCards.at(-1).markdown.content).toContain('第 1/2 页')
      await f.dm('/retry')
      expect(f.shortcutCards.at(-1).markdown.content).toContain('待同步')
    }
    finally {
      inbox.close()
    }
  })

  it('validates todoWebOrigin strictly and gates deep-links on task existence, collisions, and 1600-char budgeting', async () => {
    expect(parseTodoWebOrigin(undefined)).toBeUndefined()
    expect(parseTodoWebOrigin('https://todo.yunle.fun')).toBe('https://todo.yunle.fun')
    expect(parseTodoWebOrigin('https://todo.yunle.fun/')).toBe('https://todo.yunle.fun')
    for (const bad of [
      'http://todo.yunle.fun',
      'https://user:pass@todo.yunle.fun',
      'https://todo.yunle.fun/app',
      'https://todo.yunle.fun/a/..',
      'https://todo.yunle.fun?',
      'https://todo.yunle.fun#',
      'https:todo.example',
      'https://todo.yunle.fun?a=1',
      'https://todo.yunle.fun#x',
      ' https://todo.yunle.fun',
      'not-a-url',
    ]) {
      expect(() => parseTodoWebOrigin(bad)).toThrow()
    }
    expect(buildPersonalTodoUrl('https://todo.yunle.fun', 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE'))
      .toBe('https://todo.yunle.fun/?scope=personal&taskId=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')

    const f = await fixture()
    Object.assign(f.link, { todoWebOrigin: 'https://todo.yunle.fun' })
    const buttons = (card: any) => card.keyboard?.content.rows.flatMap((row: { buttons: any[] }) => row.buttons) ?? []

    // Offline status still uses todoWebOrigin.
    const confirmedId = '11111111-aaaa-4bbb-8ccc-000000000001'
    const creatingId = '22222222-aaaa-4bbb-8ccc-000000000002'
    const unconfirmedPrId = '33333333-aaaa-4bbb-8ccc-000000000003'
    const unconfirmedClaimId = '44444444-aaaa-4bbb-8ccc-000000000004'
    const confirmedClaimId = '55555555-aaaa-4bbb-8ccc-000000000005'
    f.link.onReceipt!({ type: 'receipt', id: confirmedId, project: 'todo', action: 'ai-fix', agent: 'codex', stage: 'queued', createdAt: f.now() })
    f.link.onReceipt!({ type: 'receipt', id: creatingId, project: 'todo', action: 'ai-fix', agent: 'agy', stage: 'creating', createdAt: f.now() - 130_000 })
    f.link.onReceipt!({ type: 'receipt', id: unconfirmedPrId, project: 'todo', action: 'ai-fix', agent: 'codex', stage: 'unconfirmed', createdAt: f.now(), prUrl: 'https://github.com/YunLeFun/todo/pull/33' })
    f.link.onReceipt!({ type: 'receipt', id: unconfirmedClaimId, project: 'todo', action: 'ai-fix', agent: 'codex', stage: 'claim_failed', createdAt: f.now(), prUrl: 'https://github.com/YunLeFun/todo/pull/44' })
    f.link.onReceipt!({ type: 'receipt', id: confirmedClaimId, project: 'todo', action: 'ai-fix', agent: 'codex', stage: 'queued', createdAt: f.now() })
    f.link.onReceipt!({ type: 'receipt', id: confirmedClaimId, project: 'todo', action: 'ai-fix', agent: 'codex', stage: 'claim_failed', createdAt: f.now() + 10, prUrl: 'https://github.com/YunLeFun/todo/pull/55' })
    delete (f.link as { hello?: unknown }).hello

    await f.dm(`/dispatch status ${confirmedId.slice(0, 8)}`)
    const confirmedCard = f.shortcutCards.at(-1)
    expect(confirmedCard.markdown.content).toContain('本机离线')
    expect(buttons(confirmedCard).find((b: any) => b.render_data.label === '查看待办')?.action.data)
      .toBe(`https://todo.yunle.fun/?scope=personal&taskId=${confirmedId}`)

    await f.dm(`/dispatch status ${creatingId.slice(0, 8)}`)
    const staleCard = f.shortcutCards.at(-1)
    expect(staleCard.markdown.content).toContain('尚未确认建单结果')
    expect(buttons(staleCard).some((b: any) => b.action.type === 0)).toBe(false)

    // Unconfirmed and unconfirmed claim_failed receipts hide BOTH todoUrl and prUrl in text and buttons.
    for (const hiddenId of [unconfirmedPrId, unconfirmedClaimId]) {
      await f.dm(`/dispatch status ${hiddenId.slice(0, 8)}`)
      const hiddenCard = f.shortcutCards.at(-1)
      expect(hiddenCard.markdown.content).not.toContain('github.com')
      expect(hiddenCard.markdown.content).not.toContain('todo.yunle.fun')
      expect(buttons(hiddenCard).some((b: any) => b.action.type === 0)).toBe(false)
    }

    // Confirmed claim_failed (after queued) preserves both todoUrl and prUrl.
    await f.dm(`/dispatch status ${confirmedClaimId.slice(0, 8)}`)
    const confirmedClaimCard = f.shortcutCards.at(-1)
    expect(buttons(confirmedClaimCard).find((b: any) => b.render_data.label === '查看待办')?.action.data)
      .toBe(`https://todo.yunle.fun/?scope=personal&taskId=${confirmedClaimId}`)
    expect(buttons(confirmedClaimCard).find((b: any) => b.render_data.label === '查看 PR')?.action.data)
      .toBe('https://github.com/YunLeFun/todo/pull/55')

    // Cross-table 8-char prefix collision suppresses generic single-task link buttons.
    const sharedPrefix = 'deadbeef'
    const receiptId = `${sharedPrefix}-1111-4111-8111-111111111111`
    const noticeId = `${sharedPrefix}-2222-4222-8222-222222222222`
    f.link.onReceipt!({ type: 'receipt', id: receiptId, project: 'todo', action: 'ai-fix', agent: 'codex', stage: 'review', createdAt: f.now(), finishedAt: f.now() + 100, prUrl: 'https://github.com/YunLeFun/todo/pull/1' })
    f.link.onNotice!({ type: 'notice', runId: randomUUID(), taskId: noticeId, project: 'todo', action: 'ai-plan', agent: 'agy', outcome: 'review', finishedAt: f.now() + 200 })
    await f.dm(`/dispatch status ${sharedPrefix}`)
    const collisionCard = f.shortcutCards.at(-1)
    expect(collisionCard.markdown.content).toContain('匹配到多条记录')
    expect(collisionCard.markdown.content).toContain('短码：')
    expect(buttons(collisionCard).some((b: any) => b.action.type === 0)).toBe(false)

    // Repeated runs of the same direct Todo task are disambiguated by runId.
    const repeatedTaskId = '77777777-aaaa-4bbb-8ccc-000000000007'
    const runA = 'aaaa0001-aaaa-4bbb-8ccc-000000000001'
    const runB = 'bbbb0002-aaaa-4bbb-8ccc-000000000002'
    f.link.onNotice!({ type: 'notice', runId: runA, taskId: repeatedTaskId, project: 'todo', action: 'ai-plan', agent: 'agy', outcome: 'review', finishedAt: f.now() + 210 })
    f.link.onNotice!({ type: 'notice', runId: runB, taskId: repeatedTaskId, project: 'todo', action: 'ai-fix', agent: 'codex', outcome: 'failed', finishedAt: f.now() + 220 })
    await f.dm(`/dispatch status ${repeatedTaskId.slice(0, 8)}`)
    const repeatedCard = f.shortcutCards.at(-1)
    expect(repeatedCard.markdown.content).toContain('执行短码')
    expect(repeatedCard.markdown.content).toContain(runA.slice(0, 12))
    expect(repeatedCard.markdown.content).toContain(runB.slice(0, 12))
    await f.dm(`/dispatch status ${runB.slice(0, 8)}`)
    expect(f.shortcutCards.at(-1).markdown.content).toContain('执行失败')
    expect(buttons(f.shortcutCards.at(-1)).find((b: any) => b.render_data.label === '查看待办')?.action.data)
      .toBe(`https://todo.yunle.fun/?scope=personal&taskId=${repeatedTaskId}`)

    // Lookup by runId constructs URL with the full taskId, never runId.
    const runId = '99999999-aaaa-4bbb-8ccc-000000000009'
    const noticeTaskId = '88888888-aaaa-4bbb-8ccc-000000000008'
    f.link.onNotice!({ type: 'notice', runId, taskId: noticeTaskId, project: 'todo', action: 'ai-fix', agent: 'codex', outcome: 'write_failed', finishedAt: f.now() + 300, prUrl: 'https://github.com/YunLeFun/todo/pull/9' })
    await f.dm(`/dispatch status ${runId.slice(0, 8)}`)
    const runMatchCard = f.shortcutCards.at(-1)
    expect(runMatchCard.markdown.content).toContain('最新结果可能尚未写入')
    expect(buttons(runMatchCard).find((b: any) => b.render_data.label === '查看待办')?.action.data)
      .toBe(`https://todo.yunle.fun/?scope=personal&taskId=${noticeTaskId}`)
    expect(buttons(runMatchCard).find((b: any) => b.render_data.label === '查看 PR')?.action.data)
      .toBe('https://github.com/YunLeFun/todo/pull/9')

    // Inbox saved gets link (with 4-char prefix lookup); offline inbox does not.
    const offlineDir = await mkdtemp(join(tmpdir(), 'dispatch-off-'))
    dirs.push(offlineDir)
    const inbox = await openDispatchInbox(f.dir, 'paired', async () => 'saved')
    const offlineInbox = await openDispatchInbox(offlineDir, 'paired', async () => 'offline')
    try {
      const savedItem = await inbox.save({ owner: ['已同步收件'] })
      Object.assign(f.link, { inbox })
      await f.dm(`/dispatch status ${savedItem.id.slice(0, 12).replaceAll('-', '')}`)
      expect(buttons(f.shortcutCards.at(-1)).find((b: any) => b.render_data.label === '查看待办')?.action.data)
        .toBe(`https://todo.yunle.fun/?scope=personal&taskId=${savedItem.id}`)

      const offlineItem = await offlineInbox.save({ owner: ['待同步收件'] })
      Object.assign(f.link, { inbox: offlineInbox })
      await f.dm(`/dispatch status ${offlineItem.id.slice(0, 8)}`)
      expect(buttons(f.shortcutCards.at(-1)).some((b: any) => b.action.type === 0)).toBe(false)
    }
    finally {
      inbox.close()
      offlineInbox.close()
    }

    // Overview binds both buttons to the same newest linked record with short-ID labels and stays <= 1600 chars.
    Object.assign(f.link, { inbox: undefined })
    await f.dm('/dispatch status')
    const overview = f.shortcutCards.at(-1)
    expect(overview.markdown.content.length).toBeLessThanOrEqual(1600)
    const linkButtons = buttons(overview).filter((b: any) => b.action.type === 0)
    expect(linkButtons).toHaveLength(2)
    expect(linkButtons[0].render_data.label).toBe('待办 888888')
    expect(linkButtons[0].action.data).toContain(noticeTaskId)
    expect(linkButtons[1].render_data.label).toBe('PR 888888')
    expect(linkButtons[1].action.data).toBe('https://github.com/YunLeFun/todo/pull/9')

    // Forced >1600-char Markdown budgeting keeps exact lookup entry visible by compacting the header.
    const manyProjects = Array.from({ length: 80 }, (_, idx) => `proj_escape_${idx}_x`)
    Object.assign(f.link, {
      projects: manyProjects,
      hello: { type: 'hello', version: 1, channelId: 'c', list: 'AI 自动化', listBinding: 'b', agent: 'agy', projects: manyProjects },
    })
    await f.dm(`/dispatch status ${runId.slice(0, 8)}`)
    const compacted = f.shortcutCards.at(-1)
    expect(compacted.markdown.content.length).toBeLessThanOrEqual(1600)
    expect(compacted.markdown.content).toContain('最新结果可能尚未写入')
    expect(buttons(compacted).some((b: any) => b.render_data.label === '查看待办')).toBe(true)
  })

  it('sends URL-free queued receipts and wires real DispatchNotifier card/URL fallback end-to-end', async () => {
    const f = await fixture()
    Object.assign(f.link, { todoWebOrigin: 'https://todo.yunle.fun' })
    const sentProactive: string[] = []
    const sentCards: unknown[] = []
    const notifier = new DispatchNotifier({
      file: join(f.dir, 'e2e-notify.json'),
      appId: '123',
      owner: 'owner',
      config: { proactiveOwner: true, directTodo: true, monthlyLimit: 10 },
      now: f.now,
      bridge: {
        online: () => true,
        isDeploymentPaused: () => false,
        isTakeoverPaused: () => false,
        reserveQuota: async () => true,
        sendProactive: async (text) => {
          sentProactive.push(text)
          return { id: `p-${sentProactive.length}` }
        },
        sendProactiveCard: async (card) => {
          sentCards.push(card)
          throw Object.assign(new Error('card rejected'), { bizCode: 304037 })
        },
      },
    })
    await notifier.load()
    const e2eDispatch = new QQDispatch(f.link, f.now, undefined, notifier)
    const noticeId = 'abababab-1111-4111-8111-111111111111'
    f.link.onNotice!({
      type: 'notice',
      runId: randomUUID(),
      taskId: noticeId,
      project: 'todo',
      action: 'ai-fix',
      agent: 'codex',
      outcome: 'review',
      finishedAt: f.now() + 1000,
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(sentCards).toHaveLength(1)
    expect(sentProactive).toHaveLength(1)
    expect(sentProactive[0]).toContain(`https://todo.yunle.fun/?scope=personal&taskId=${noticeId}`)

    // Confirm queued passive receipt is URL-free.
    const e2eReplies: string[] = []
    const e2eCards: unknown[] = []
    const draft = e2eDispatch.natural({ kind: 'c2c', senderId: 'owner', messageId: 'm-q', content: '修一下 todo 登录按钮错位问题' })
    const cardReply = await draft!(
      async (text) => {
        e2eReplies.push(text)
        return true
      },
      async (card) => {
        e2eCards.push(card)
        return true
      },
    )
    const confirmCode = (cardReply as any).keyboard.content.rows[0].buttons[0].action.data.split(':').at(-1)
    const queuedTaskId = e2eDispatch.button('confirm', confirmCode).text.match(/已确认 ([0-9a-f]{8})/)?.[1]
    expect(queuedTaskId).toBeTruthy()
    const fullId = f.send.mock.calls.at(-1)![0].id
    f.link.onReceipt!({ type: 'receipt', id: fullId, project: 'todo', action: 'ai-fix', agent: 'agy', stage: 'queued', createdAt: f.now() })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(e2eReplies[0]).toContain('已写入云待办')
    expect(e2eReplies[0]).not.toContain('todo.yunle.fun')
    expect(e2eReplies[0]).not.toContain('http')
    e2eDispatch.clear()
    notifier.close()

    // Collision card with Markdown-heavy project names compacts header so execution short IDs stay visible, and strips URLs from urlFreeText.
    const heavyProjects = Array.from({ length: 16 }, (_, idx) => `proj_escape_${idx}_x`)
    const heavyLink: DispatchLink = {
      projects: heavyProjects,
      todoWebOrigin: 'https://todo.yunle.fun',
      hello: { type: 'hello', version: 1, channelId: 'c', list: 'QA https://example.org', listBinding: 'b', agent: 'agy', projects: heavyProjects },
      send: () => true,
    }
    const heavyDispatch = new QQDispatch(heavyLink, f.now)
    const collideTask = randomUUID()
    for (let i = 1; i <= 2; i++) {
      heavyLink.onNotice!({
        type: 'notice',
        runId: randomUUID(),
        taskId: collideTask,
        project: heavyProjects[0],
        action: 'ai-fix',
        agent: 'codex',
        outcome: 'review',
        finishedAt: f.now() + i,
        prUrl: `https://github.com/org/${'r'.repeat(70)}/pull/${i}`,
      })
    }
    const statusCard = (heavyDispatch as unknown as { status: (code?: string) => any }).status(collideTask.slice(0, 8))
    expect(statusCard.markdown).toContain('执行短码：')
    expect(statusCard.urlFreeText).not.toContain('https://')
    heavyDispatch.clear()

    // Aged /plan timestamp (220s old) expires on original 4-minute deadline, not +240s from send time.
    const agedReplies: string[] = []
    const agedCards: unknown[] = []
    const agedDispatch = new QQDispatch(f.link, f.now)
    const agedMsg = agedDispatch.natural({
      kind: 'c2c',
      senderId: 'owner',
      messageId: 'm-aged',
      timestamp: new Date(f.now() - 220_000).toISOString(),
      content: '修一下 todo 登录按钮错位问题',
    })
    const agedCard = await agedMsg!(
      async (text) => {
        agedReplies.push(text)
        return true
      },
      async (card) => {
        agedCards.push(card)
        return true
      },
    )
    const agedConfirmCode = (agedCard as any).keyboard.content.rows[0].buttons[0].action.data.split(':').at(-1)
    agedDispatch.button('confirm', agedConfirmCode)
    const agedId = f.send.mock.calls.at(-1)![0].id
    f.advance(25_000)
    f.link.onReceipt!({ type: 'receipt', id: agedId, project: 'todo', action: 'ai-fix', agent: 'agy', stage: 'queued', createdAt: f.now() })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(agedReplies).toHaveLength(0)
    agedDispatch.clear()
  })

  it('uses a 30-minute draft TTL with specific invalidation hints and keeps group handoff isolated from active DM drafts', async () => {
    const f = await fixture()
    const inbox = await openDispatchInbox(f.dir, 'paired', async () => 'saved')
    Object.assign(f.link, { inbox })
    try {
      // Active DM draft survives 25 min, expires at 30 min with explicit reason.
      await f.dm('/fix todo 调整排序按钮圆角')
      const expiredCode = f.cards.at(-1).keyboard.content.rows[0].buttons[0].action.data.split(':')[2]
      f.advance(25 * 60_000)
      const saveResult = await f.dispatch.saveFeedback({ forwarded: 'bot 登录报错', owner: ['来自群反馈'] }, 'group')
      expect(typeof saveResult).toBe('object')
      // Saving group feedback does not disturb active DM draft.
      const switched = f.dispatch.button('switch', expiredCode)
      expect(switched.accepted).toBe(true)
      const replacedHint = f.dispatch.button('confirm', expiredCode)
      expect(replacedHint).toMatchObject({ accepted: false, text: expect.stringContaining('新操作替换') })

      // New card expires after 30 min.
      const nextCode = switched.card!.keyboard!.content.rows[0].buttons[0].action.data.split(':')[2]
      f.advance(30 * 60_000)
      expect(f.dispatch.button('confirm', nextCode)).toMatchObject({ accepted: false, text: expect.stringContaining('超过 30 分钟过期') })

      // Unknown code after restart reports uncertain status instead of claiming nothing was created.
      expect(f.dispatch.button('confirm', 'deadbeefdeadbeef')).toMatchObject({ accepted: false, text: expect.stringContaining('/dispatch status') })

      // Group-originated inbox record does not auto-select project from quoted text when multiple projects exist.
      Object.assign(f.link, { projects: ['todo', 'bot'] })
      f.link.hello!.projects = ['todo', 'bot']
      const savedItem = inbox.recent()[0]!
      const draftFromGroup = f.dispatch.button('draft-fix', savedItem.id.replaceAll('-', ''))
      expect(draftFromGroup.accepted).toBe(true)
      expect(draftFromGroup.text).toContain('属于哪个项目')

      // Re-saving an active group-originated context preserves untrusted provenance.
      await f.dm('/dispatch save')
      const resaved = inbox.recent()[0]!
      expect(resaved.source).toBe('group')
      const redraft = f.dispatch.button('draft-fix', resaved.id.replaceAll('-', ''))
      expect(redraft.accepted).toBe(true)
      expect(redraft.text).toContain('属于哪个项目')

      // Follow-up after a fresh group save uses the group record instead of an older private capture.
      await f.dm('/dispatch clear')
      await f.dm('/dispatch save 私有 todo 旧记录')
      await f.dispatch.saveFeedback({ forwarded: 'bot 新群反馈', owner: [] }, 'group')
      await f.dm('把刚才那条直接实现')
      expect(f.sent.at(-1)).toContain('属于哪个项目')
    }
    finally {
      inbox.close()
    }
  })

  it('keeps newer group saveFeedback over earlier private capture and overlapping chat classification', async () => {
    let releaseGroup!: () => void
    const groupGate = new Promise<void>(resolve => releaseGroup = resolve)
    let releaseClassify!: () => void
    let classifyGate: Promise<void> | undefined
    const resolve = vi.fn<DispatchResolver>(async (input) => {
      if (classifyGate)
        await classifyGate
      if (input.owner.some(line => line.includes('天气')))
        return { intent: 'chat', project: null, agent: null, complexity: 'normal', title: '', missing: 'none' }
      return undefined
    })
    const f = await fixture(resolve)
    Object.assign(f.link, { projects: ['todo', 'bot'] })
    f.link.hello!.projects = ['todo', 'bot']
    const inbox = await openDispatchInbox(f.dir, 'paired', async () => 'saved')
    Object.assign(f.link, { inbox })
    const origSave = inbox.save.bind(inbox)
    const saveSpy = vi.spyOn(inbox, 'save').mockImplementation(async (feedback, title, analysis, source) => {
      if (source === 'group')
        await groupGate
      return origSave(feedback, title, analysis, source)
    })
    try {
      // Race A: concurrent private capture() finishes before newer group saveFeedback().
      const groupSave = f.dispatch.saveFeedback({ forwarded: 'bot 新群反馈', owner: [] }, 'group')
      await vi.waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1))
      await f.dm('/dispatch save 私有 todo 旧记录')
      releaseGroup()
      await groupSave
      await f.dm('把刚才那条直接实现')
      expect(f.sent.at(-1)).toContain('属于哪个项目')

      // Race B: overlapping classifier returning chat after saveFeedback() must not restore stale previousCaptured.
      await f.dm('/dispatch clear')
      await f.dm('/dispatch save 私有 todo 旧记录')
      const resolveCallsBefore = resolve.mock.calls.length
      classifyGate = new Promise<void>(r => releaseClassify = r)
      const classifying = f.dm('帮我分析一下 todo 的天气')
      await vi.waitFor(() => expect(resolve).toHaveBeenCalledTimes(resolveCallsBefore + 1))
      await f.dispatch.saveFeedback({ forwarded: 'bot 新群反馈', owner: [] }, 'group')
      releaseClassify()
      await classifying
      classifyGate = undefined
      const cardsBefore = f.cards.length
      const sentBefore = f.sent.length
      const nextBefore = f.next.mock.calls.length
      await f.dm('把刚才那条直接实现')
      expect(f.cards).toHaveLength(cardsBefore)
      expect(f.sent).toHaveLength(sentBefore)
      expect(f.next).toHaveBeenCalledTimes(nextBefore + 1)
    }
    finally {
      saveSpy.mockRestore()
      inbox.close()
    }
  })

  it('reports expired reason when a draft restored after chat classification expires by timer or during classification', async () => {
    vi.useFakeTimers()
    try {
      let release!: () => void
      let gate: Promise<void> | undefined
      const resolve = vi.fn<DispatchResolver>(async () => {
        if (gate)
          await gate
        return {
          intent: 'chat',
          project: null,
          agent: null,
          complexity: 'normal',
          title: '',
          missing: 'none',
        }
      })
      const f = await fixture(resolve)
      // Case 1: draft restored after chat classification later hits its expiry timer.
      await f.dm('/fix todo 调整排序按钮圆角')
      const code1 = f.cards.at(-1).keyboard.content.rows[0].buttons[0].action.data.split(':')[2]
      await f.dm('帮我分析一下天气')
      expect(resolve).toHaveBeenCalledTimes(1)
      f.advance(30 * 60_000)
      await vi.advanceTimersByTimeAsync(30 * 60_000)
      expect(f.dispatch.button('confirm', code1)).toMatchObject({ accepted: false, text: expect.stringContaining('超过 30 分钟过期') })

      // Case 2: draft expires while classification is still in flight.
      gate = new Promise<void>(r => release = r)
      await f.dm('/fix todo 调整列表间距')
      const code2 = f.cards.at(-1).keyboard.content.rows[0].buttons[0].action.data.split(':')[2]
      f.advance(25 * 60_000)
      await vi.advanceTimersByTimeAsync(25 * 60_000)
      const classifying = f.dm('帮我分析一下 todo 的天气')
      await vi.waitFor(() => expect(resolve).toHaveBeenCalledTimes(2))
      f.advance(6 * 60_000)
      await vi.advanceTimersByTimeAsync(6 * 60_000)
      release()
      await classifying
      expect(f.dispatch.button('confirm', code2)).toMatchObject({ accepted: false, text: expect.stringContaining('超过 30 分钟过期') })
    }
    finally {
      vi.useRealTimers()
    }
  })
})

describe('multi-slot staged forwards and coexisting confirmation drafts', () => {
  const makeForward = (body: string) => `[群聊的聊天记录]\n=== 消息 1 ===\n[消息内容] ${body}\n[发送者] user`
  const forwardIdOf = (card: any) => card.markdown.content.match(/#([a-f0-9]{8})/u)![1] as string
  const buttonIndex = (card: any, id: string) =>
    card.keyboard.content.rows.flatMap((row: { buttons: { id: string }[] }) => row.buttons).findIndex((b: { id: string }) => b.id === id)

  it('isolates multiple forwarded messages so saving, drafting or clearing an earlier card affects only that forward', async () => {
    const f = await fixture()
    const inbox = await openDispatchInbox(f.dir, 'paired', async () => 'saved', f.now)
    Object.assign(f.link, { inbox })
    try {
      await f.dm(makeForward('第一条转发：修复首页按钮间距'))
      await f.dm(makeForward('第二条转发：调整设置页文案'))
      await f.dm(makeForward('第三条转发：优化列表滚动'))
      expect(f.forwardCards).toHaveLength(3)
      const [cardA, cardB, cardC] = f.forwardCards
      const [idA, idB, idC] = [forwardIdOf(cardA), forwardIdOf(cardB), forwardIdOf(cardC)]
      expect(new Set([idA, idB, idC]).size).toBe(3)
      expect(cardA.markdown.content).toContain('第一条转发')
      expect(cardB.markdown.content).toContain('第二条转发')
      expect(cardC.markdown.content).toContain('第三条转发')

      // Save A directly from card A while C is the newest forward.
      await f.click(buttonIndex(cardA, 'el-dispatch:fwd-save'), 'owner', 'c2c', cardA)
      expect(inbox.recent()).toHaveLength(1)
      expect(inbox.recent()[0].forwarded).toContain('第一条转发')
      expect(f.cards.at(-1).keyboard.content.rows[0].buttons.map((b: { id: string }) => b.id)).toEqual(['el-dispatch:draft-plan', 'el-dispatch:draft-fix'])

      // Re-clicking save on A is rejected without duplicating the inbox item.
      await f.click(buttonIndex(cardA, 'el-dispatch:fwd-save'), 'owner', 'c2c', cardA)
      expect(inbox.recent()).toHaveLength(1)
      expect(f.sent.at(-1)).toContain('已记入收件箱')

      // Clicking fwd-fix on already-saved card A seamlessly drafts from its saved inbox item.
      await f.click(buttonIndex(cardA, 'el-dispatch:fwd-fix'), 'owner', 'c2c', cardA)
      expect(f.cards.at(-1).markdown.content).toContain('确认派单到云待办')
      expect(f.cards.at(-1).markdown.content).toContain('第一条转发')

      // Clearing B removes only B and leaves C and existing drafts untouched.
      await f.click(buttonIndex(cardB, 'el-dispatch:fwd-clear'), 'owner', 'c2c', cardB)
      expect(f.sent.at(-1)).toContain(`#${idB}`)
      await f.click(buttonIndex(cardB, 'el-dispatch:fwd-fix'), 'owner', 'c2c', cardB)
      expect(f.sent.at(-1)).toContain('已放弃暂存')

      // C is still available to draft.
      await f.click(buttonIndex(cardC, 'el-dispatch:fwd-plan'), 'owner', 'c2c', cardC)
      expect(f.cards.at(-1).markdown.content).toContain('第三条转发')
      expect(f.cards.at(-1).markdown.content).toContain('只读分析')
    }
    finally {
      inbox.close()
    }
  })

  it('keeps multiple confirmation cards alive, isolates edits to one card, and sends both tasks back-to-back', async () => {
    const f = await fixture()
    await f.dm(makeForward('需求 A：优化搜索栏圆角'))
    await f.dm(makeForward('需求 B：分析同步重试耗时'))
    const [cardA, cardB] = f.forwardCards

    await f.click(buttonIndex(cardA, 'el-dispatch:fwd-fix'), 'owner', 'c2c', cardA)
    const draftA = f.cards.at(-1)
    await f.click(buttonIndex(cardB, 'el-dispatch:fwd-plan'), 'owner', 'c2c', cardB)
    const draftB = f.cards.at(-1)

    expect(draftA.markdown.content).toContain('需求 A')
    expect(draftB.markdown.content).toContain('需求 B')
    expect(f.dispatch.menuSummary()).toMatchObject({ hasDraft: true, draftCount: 2, stagedCount: 2 })

    // Editing draft A retires ONLY draft A's old code; draft B remains valid.
    await f.click(buttonIndex(draftA, 'el-dispatch:switch'), 'owner', 'c2c', draftA)
    const draftA2 = f.cards.at(-1)
    expect(draftA2.markdown.content).toContain('todo · codex')
    expect(draftA2.markdown.content).toContain('需求 A')

    await f.click(buttonIndex(draftA, 'el-dispatch:confirm'), 'owner', 'c2c', draftA)
    expect(f.send).not.toHaveBeenCalled()
    expect(f.sent.at(-1)).toContain('新操作替换')

    // Confirm both draftA2 and draftB back-to-back before any queued receipt arrives.
    await f.click(buttonIndex(draftA2, 'el-dispatch:confirm'), 'owner', 'c2c', draftA2)
    await f.click(buttonIndex(draftB, 'el-dispatch:confirm'), 'owner', 'c2c', draftB)
    expect(f.send).toHaveBeenCalledTimes(2)
    expect(f.send.mock.calls[0][0]).toMatchObject({ action: 'ai-fix', agent: 'codex', text: expect.stringContaining('需求 A') })
    expect(f.send.mock.calls[1][0]).toMatchObject({ action: 'ai-plan', text: expect.stringContaining('需求 B') })

    // Reconnect replays both unconfirmed pending sends to the same destination.
    f.link.onReady!()
    expect(f.send).toHaveBeenCalledTimes(4)
  })

  it('auto-selects mentioned project on multi-project fwd-fix and asks for unlabelled forwards without losing other drafts', async () => {
    const f = await fixture()
    Object.assign(f.link, { projects: ['todo', 'bot'] })
    f.link.hello!.projects = ['todo', 'bot']

    await f.dm(makeForward('bot 的私聊指令响应异常'))
    await f.dm(makeForward('没有提到项目名的反馈'))
    const [cardBot, cardUnlabelled] = f.forwardCards

    await f.click(buttonIndex(cardBot, 'el-dispatch:fwd-fix'), 'owner', 'c2c', cardBot)
    const botDraft = f.cards.at(-1)
    expect(botDraft.markdown.content).toContain('bot')

    await f.click(buttonIndex(cardUnlabelled, 'el-dispatch:fwd-fix'), 'owner', 'c2c', cardUnlabelled)
    expect(f.sent.at(-1)).toContain('属于哪个项目')
    await f.dm('todo')
    const todoDraft = f.cards.at(-1)
    expect(todoDraft.markdown.content).toContain('todo')
    expect(todoDraft.markdown.content).toContain('没有提到项目名的反馈')

    // Previous bot draft is still confirmable.
    await f.click(buttonIndex(botDraft, 'el-dispatch:confirm'), 'owner', 'c2c', botDraft)
    expect(f.send).toHaveBeenCalledOnce()
    expect(f.send.mock.calls[0][0]).toMatchObject({ project: 'bot', text: expect.stringContaining('私聊指令') })
  })

  it('supports @shortId text commands for save, fix, plan and clear while rejecting invalid/expired refs', async () => {
    const f = await fixture()
    const inbox = await openDispatchInbox(f.dir, 'paired', async () => 'saved', f.now)
    Object.assign(f.link, { inbox })
    try {
      await f.dm(makeForward('转发一：按钮对比度不足'))
      await f.dm(makeForward('转发二：导出文件名乱码'))
      await f.dm(makeForward('转发三：搜索无结果提示'))
      const [id1, id2, id3] = f.forwardCards.map(forwardIdOf)

      await f.dm(`/dispatch save @${id1} 请优先看暗色模式`)
      expect(inbox.recent()).toHaveLength(1)
      expect(inbox.recent()[0]).toMatchObject({
        forwarded: expect.stringContaining('转发一'),
        owner: ['请优先看暗色模式'],
      })

      await f.dm(`/fix todo @${id2} 只改 iOS`)
      expect(f.cards.at(-1).markdown.content).toContain('转发二')
      expect(f.cards.at(-1).markdown.content).toContain('只改 iOS')

      await f.dm(`/plan todo @${id3} 评估方案`)
      expect(f.cards.at(-1).markdown.content).toContain('转发三')
      expect(f.cards.at(-1).markdown.content).toContain('只读分析')

      await f.dm(`/dispatch clear @${id2}`)
      expect(f.sent.at(-1)).toContain(`#${id2}`)
      await f.dm(`/fix todo @${id2}`)
      expect(f.sent.at(-1)).toContain('已放弃暂存')

      await f.dm('/dispatch save @bad')
      expect(f.sent.at(-1)).toContain('八位短码')
      await f.dm('/fix todo @00000000')
      expect(f.sent.at(-1)).toContain('不存在')

      // Status reports counts without leaking forwarded raw text.
      await f.dm('/dispatch status')
      const statusMd = f.shortcutCards.at(-1).markdown.content
      expect(statusMd).toContain('待确认派单草稿 2 张')
      expect(statusMd).not.toContain('转发二')
      expect(statusMd).not.toContain('转发三')
    }
    finally {
      inbox.close()
    }
  })

  it('enforces button validation, owner checks, LRU eviction (>16) and full reset on /dispatch clear and /new', async () => {
    const f = await fixture()
    await f.dm(makeForward('安全校验转发'))
    const card = f.forwardCards[0]
    const id = forwardIdOf(card)

    // Mismatched button_id/button_data returns invalid.
    expect(dispatchButton({ id: 'i1', data: { resolved: { button_id: 'el-dispatch:fwd-plan', button_data: `el-dispatch:fwd-fix:${id}` } } })).toBe('invalid')
    expect(dispatchButton({ id: 'i2', data: { resolved: { button_id: 'el-dispatch:fwd-fix', button_data: 'el-dispatch:fwd-fix:bad' } } })).toBe('invalid')

    // Non-owner and group clicks are rejected.
    await f.click(buttonIndex(card, 'el-dispatch:fwd-fix'), 'visitor', 'c2c', card)
    await f.click(buttonIndex(card, 'el-dispatch:fwd-fix'), 'owner', 'group', card)
    expect(f.cards).toHaveLength(0)

    // Evicts oldest forward when > 16 are staged.
    for (let i = 1; i <= 16; i++)
      await f.dm(makeForward(`批量转发 ${i}`))
    const oldestId = forwardIdOf(f.forwardCards[0])
    await f.dm(`/fix todo @${oldestId}`)
    expect(f.sent.at(-1)).toContain('顶出')

    // Evicts oldest draft when > 16 drafts are created.
    for (let i = 1; i <= 17; i++)
      await f.dm(`/fix todo 批量草稿 ${i}`)
    const oldestDraftCode = f.cards[0].keyboard.content.rows[0].buttons[0].action.data.split(':')[2]
    expect(f.dispatch.button('confirm', oldestDraftCode)).toMatchObject({ accepted: false, text: expect.stringContaining('新操作替换') })
    expect(f.dispatch.menuSummary().draftCount).toBe(16)

    // /new clears all staged forwards and all drafts.
    await f.dm('/new')
    expect(f.dispatch.menuSummary()).toMatchObject({ hasDraft: false, draftCount: 0, stagedCount: 0 })
  })
})
