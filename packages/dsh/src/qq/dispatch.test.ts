import type { DispatchHello, DispatchRequest } from '@el-bot/commands'
import type { InboundContext } from './contracts'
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
import { dispatchButton, QQDispatch } from './dispatch'
import { openDispatchInbox } from './dispatch-inbox'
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
  const bot = {
    appId: settings.appId,
    sendText: (_: unknown, text: string) => sent.push(text),
    send: vi.fn((card: any) => {
      if (card.keyboard)
        cards.push(card)
      else
        sent.push(card.content)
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
  return { dir, now, advance: (ms: number) => time += ms, link, dispatch, send, cards, sent, dm, next, click, bot, policy, journal }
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
    expect(f.sent.at(-1)).toContain('尚未确认建单结果')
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
    vi.mocked(f.bot.send).mockRejectedValueOnce(new Error('Unsupported card'))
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
      expect(f.sent.at(-1)).toContain('待补充平台')
      expect(f.sent.at(-1)).toContain('记一下待办')
      await f.dm('只做 Android')
      await f.dm('/dispatch status')
      expect(f.sent.at(-1)).toContain('待私聊确认')
      await f.dm('记一下待办')
      await f.dm('/dispatch status')
      expect(f.sent.at(-1)).toContain('1 条待同步')
      expect(f.sent.at(-1)).toContain('/dispatch inbox')
      expect(f.sent.at(-1)).not.toMatch(/待私聊确认|待补充平台|最近更新排序/)
      await f.dm(`/dispatch status ${inbox.recent()[0].id.slice(0, 8)}`)
      expect(f.sent.at(-1)).toContain('重新授权')
      expect(f.sent.at(-1)).not.toContain('最近更新排序')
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
    expect(f.sent.at(-1)).toContain(code)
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
      expect(f.sent.at(-1)).toContain('已同步')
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
    expect(f.sent.at(-1)).toContain('待验收')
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
    f.advance(600_001)
    await f.click(0)
    await f.dm(forward)
    f.advance(600_001)
    await f.dm(intent)
    expect(f.sent.at(-1)).toContain('请附上')
    await f.dm('/fix todo change')
    await f.dm('/new')
    await f.click(0)
    await f.dm('/fix todo another change')
    await f.dm(forward)
    await f.click(0)
    expect(f.send).not.toHaveBeenCalled()
  })

  it('uses only an explicit, unquoted confirmation code when the keyboard is unavailable', async () => {
    const f = await fixture()
    vi.mocked(f.bot.send).mockRejectedValueOnce(new Error('Unsupported card'))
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
      expect(f.sent.at(-1)).toContain('个人收件箱')
      expect(f.sent.at(-1)).toContain(code)
      expect(f.sent.at(-1)).not.toContain('你想先只分析，还是直接实现？')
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
    vi.mocked(f.bot.send).mockRejectedValueOnce(new Error('Text only'))
    await f.click(2)
    const fallback = f.sent.at(-1)!
    expect(fallback).toContain('GPT-6.3 Astra Medium')
    const code = fallback.match(/\/dispatch confirm ([a-f0-9]{16})/u)![1]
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
    expect(f.sent.at(-1)).toContain('待验收')
    expect(f.sent.at(-1)).not.toContain('已开始处理')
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
    expect(f.sent.at(-1)).toContain('[直建待办] todo · codex · 11112222')
    await f.dm('/dispatch status 11112222')
    expect(f.sent.at(-1)).toContain('[直建待办] todo · codex · 11112222')
    expect(f.sent.at(-1)).toContain('已完成处理并回写云待办，待验收')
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
})
