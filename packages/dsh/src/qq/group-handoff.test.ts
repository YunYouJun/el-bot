import type { QQCommandReply } from '../qq-commands/registry'
import type { Inbound } from './contracts'
import type { Feedback } from './dispatch-inbox'
import type { GroupHandoffCard } from './group-handoff'
import { describe, expect, it, vi } from 'vitest'
import {
  eligibleTextQuoteKey,
  GROUP_HANDOFF_TTL_MS,
  groupHandoffButton,
  QQGroupHandoff,
  textQuoteKey,
} from './group-handoff'

function groupMsg(overrides: Partial<Inbound> = {}): Inbound {
  return {
    kind: 'group',
    rawEventType: 'GROUP_AT_MESSAGE_CREATE',
    groupOpenid: 'group-a',
    senderId: 'owner',
    messageId: 'm-1',
    content: '<@123> 记待办',
    timestamp: '2026-12-30T08:00:00.000Z',
    ...overrides,
  }
}

function setup(overrides: {
  enabled?: boolean
  quoted?: { text: string, senderId?: string, senderName?: string, createdAt: string, messageId?: string }
  saveFeedback?: (feedback: Feedback, source: 'group') => Promise<QQCommandReply>
} = {}) {
  let time = Date.parse('2026-12-30T08:00:00.000Z')
  const lookupQuotedText = vi.fn(async () => overrides.quoted)
  const saveFeedback = vi.fn(overrides.saveFeedback ?? (async () => ({
    markdown: '**已记录**',
    text: '已记录到云待办个人收件箱。',
    keyboard: { content: { rows: [{ buttons: [] }] } },
  })))
  const onWarn = vi.fn()
  const handoff = new QQGroupHandoff({
    appId: '123',
    owner: 'owner',
    enabled: () => overrides.enabled ?? true,
    lookupQuotedText,
    saveFeedback,
    resolveGroupName: id => id === 'group-a' ? '云待办交流群' : undefined,
    onWarn,
    now: () => time,
  })
  return {
    handoff,
    lookupQuotedText,
    saveFeedback,
    onWarn,
    now: () => time,
    advance: (ms: number) => { time += ms },
  }
}

describe('text quote eligibility and button parsing', () => {
  it('computes group-scoped keys only for eligible original text messages', () => {
    const base = groupMsg({ rawEventType: 'GROUP_MESSAGE_CREATE', senderId: 'member', content: '小组件返回闪烁', msgIdx: 'IDX_1' })
    const k1 = eligibleTextQuoteKey('123', base)
    expect(k1).toBe(textQuoteKey('123', 'group-a', 'IDX_1'))
    expect(k1).not.toBe(textQuoteKey('123', 'group-b', 'IDX_1'))

    // Fallback to messageId when msgIdx is missing.
    expect(eligibleTextQuoteKey('123', { ...base, msgIdx: undefined })).toBe(textQuoteKey('123', 'group-a', 'm-1'))

    // Excludes bots, quotes, commands, merged forwards (including mention-prefixed), cards, structured payloads, attachments, >4000 chars, and empty content.
    expect(eligibleTextQuoteKey('123', { ...base, senderIsBot: true })).toBeUndefined()
    expect(eligibleTextQuoteKey('123', { ...base, refMsgIdx: 'IDX_0' })).toBeUndefined()
    expect(eligibleTextQuoteKey('123', { ...base, msgType: 103 })).toBeUndefined()
    expect(eligibleTextQuoteKey('123', { ...base, msgType: 3 })).toBeUndefined()
    expect(eligibleTextQuoteKey('123', { ...base, raw: { message_type: 3 } })).toBeUndefined()
    expect(eligibleTextQuoteKey('123', { ...base, raw: { message_reference: { message_id: 'x' } } })).toBeUndefined()
    expect(eligibleTextQuoteKey('123', { ...base, raw: { ref_msg_idx: 'REF_X' } })).toBeUndefined()
    expect(eligibleTextQuoteKey('123', { ...base, msgElements: [{ text: 'card' }] })).toBeUndefined()
    expect(eligibleTextQuoteKey('123', { ...base, raw: { ark: {} } })).toBeUndefined()
    expect(eligibleTextQuoteKey('123', { ...base, content: '/help' })).toBeUndefined()
    expect(eligibleTextQuoteKey('123', { ...base, content: '[群聊的聊天记录]\n=== 消息 1 ===\n[消息内容] hi' })).toBeUndefined()
    expect(eligibleTextQuoteKey('123', { ...base, content: '<@123> [群聊的聊天记录]\n=== 消息 1 ===\n[消息内容] hi' })).toBeUndefined()
    expect(eligibleTextQuoteKey('123', { ...base, attachments: [{ url: 'https://gchat.qpic.cn/a.jpg' }] })).toBeUndefined()
    expect(eligibleTextQuoteKey('123', { ...base, content: `首行${' '.repeat(3998)}尾部` })).toBeUndefined()
    expect(eligibleTextQuoteKey('123', { ...base, content: '   ' })).toBeUndefined()
  })

  it('validates group handoff button id and data strictly', () => {
    const code = '0123456789abcdef'
    expect(groupHandoffButton({ id: 'i1', data: { resolved: { button_id: 'el-handoff:save', button_data: `el-handoff:save:${code}` } } }))
      .toEqual({ subject: 'handoff', action: 'save', code })
    expect(groupHandoffButton({ id: 'i2', data: { resolved: { button_id: 'el-handoff:cancel', button_data: `el-handoff:cancel:${code}` } } }))
      .toEqual({ subject: 'handoff', action: 'cancel', code })
    expect(groupHandoffButton({ id: 'i3', data: { resolved: { button_id: 'el-handoff:cancel', button_data: `el-handoff:save:${code}` } } }))
      .toBe('invalid')
    expect(groupHandoffButton({ id: 'i4', data: { resolved: { button_id: 'el-handoff:save', button_data: 'el-handoff:save:bad' } } }))
      .toBe('invalid')
    expect(groupHandoffButton({ id: 'i5', data: { resolved: { button_id: 'other:save', button_data: 'other:save:123' } } }))
      .toBeUndefined()
  })
})

describe('group handoff', () => {
  it('enforces owner-only anchored trigger grammar and rejects non-owner, questions, negations, and meta-talk', () => {
    const f = setup()
    expect(f.handoff.groupIntent(groupMsg({ senderId: 'member' }))).toBeUndefined()
    expect(f.handoff.groupIntent(groupMsg({ senderIsBot: true }))).toBeUndefined()
    expect(f.handoff.groupIntent(groupMsg({ content: '<@123> 记待办' }))).toEqual({ quoted: false })
    expect(f.handoff.groupIntent(groupMsg({ content: '<@123> 记待办：iOS 列表排序丢失' }))).toEqual({ quoted: false, note: 'iOS 列表排序丢失' })
    expect(f.handoff.groupIntent(groupMsg({ content: '<@123> 转派单 补充说明', refMsgIdx: 'IDX_1' }))).toEqual({ quoted: true, note: '补充说明' })
    expect(f.handoff.groupIntent(groupMsg({ content: '<@123> 记待办', raw: { message_reference: { message_id: 'x' } } }))).toEqual({ quoted: true })
    expect(f.handoff.groupIntent(groupMsg({ content: '<@123> 记待办', raw: { ref_msg_idx: 'REF_X' } }))).toEqual({ quoted: true })

    for (const ignored of [
      '<@123> 记一下',
      '<@123> 记待办怎么用？',
      '<@123> 记待办 怎么用？',
      '<@123> 不要记待办',
      '<@123> 他说“记待办”',
      '<@123> 如果我说记待办会怎样',
      '<@123> /fix todo 列表颜色',
    ]) {
      expect(f.handoff.groupIntent(groupMsg({ content: ignored }))).toBeUndefined()
    }
  })

  it('stages quoted feedback, fails closed on missing quotes or oversized parts, and keeps a single-use lifecycle', async () => {
    const f = setup({
      quoted: { text: '列表排序重启后丢失 <@all> <qqbot-at-everyone />', senderId: 'member', senderName: '小明', createdAt: '2026-12-30T07:55:00.000Z', messageId: 'orig-1' },
    })

    // Bare unquoted request asks for content without staging.
    expect(await f.handoff.stage(groupMsg(), { quoted: false }, undefined)).toContain('请引用反馈原文')

    // Missing/unresolved quote fails closed even when owner adds a note.
    expect(await f.handoff.stage(groupMsg({ msgType: 103 }), { quoted: true, note: '补充' }, undefined)).toContain('未获取到被引用消息')

    // Oversized quoted feedback is rejected without silent truncation.
    f.lookupQuotedText.mockResolvedValueOnce({ text: '字'.repeat(601), createdAt: '2026-12-30T07:55:00.000Z', messageId: 'long-1' })
    expect(await f.handoff.stage(groupMsg({ refMsgIdx: 'IDX_LONG' }), { quoted: true }, 'IDX_LONG')).toContain('超过 600 字')

    // Oversized inline note is rejected without silent truncation.
    expect(await f.handoff.stage(groupMsg(), { quoted: false, note: 'a'.repeat(601) }, undefined)).toContain('超过 600 字')

    // Valid quoted handoff pushes card with escaped content and 30-min remaining TTL.
    let pushedCard: GroupHandoffCard | undefined
    const receipt = await f.handoff.stage(groupMsg({ refMsgIdx: 'IDX_1' }), { quoted: true, note: '先记下来' }, 'IDX_1', {
      notify: async (card) => { pushedCard = card },
    })
    expect(receipt).toBe('已暂存反馈，请在私聊确认。')
    expect(pushedCard?.markdown).toContain('云待办交流群')
    expect(pushedCard?.markdown).toContain('列表排序重启后丢失')
    expect(pushedCard?.markdown).not.toContain('<qqbot-at-everyone')
    expect(pushedCard?.markdown).toContain('30 分钟')
    expect(pushedCard?.keyboard.content.rows[0]?.buttons[0]?.render_data.visited_label).toBe('已提交')

    // Second handoff is rejected without revealing the active group's details.
    const second = await f.handoff.stage(groupMsg({ groupOpenid: 'group-b' }), { quoted: false, note: '另一条' }, undefined)
    expect(second).toContain('/dispatch pending')
    expect(second).not.toContain('云待办交流群')

    // Reopening /dispatch pending does not extend TTL.
    f.advance(10 * 60_000)
    const reopened = await f.handoff.pendingReply()
    expect(typeof reopened).toBe('object')
    if (typeof reopened === 'object')
      expect(reopened.markdown).toContain('20 分钟')

    // Synchronous claim rejects concurrent double-click and text fallback races.
    const saveData = pushedCard!.keyboard.content.rows[0]!.buttons[0]!.action.data
    const parsed = groupHandoffButton({ id: 'i-save', data: { resolved: { button_id: 'el-handoff:save', button_data: saveData } } })
    expect(parsed).toMatchObject({ subject: 'handoff', action: 'save' })
    if (!parsed || parsed === 'invalid')
      return

    let release!: () => void
    const gate = new Promise<void>(resolve => release = resolve)
    f.saveFeedback.mockImplementationOnce(async () => {
      await gate
      return {
        markdown: '**已记录**',
        text: '已记录到云待办个人收件箱。',
        keyboard: { content: { rows: [{ buttons: [] }] } },
      }
    })
    const claimed = f.handoff.claim('save', parsed.code)
    expect(claimed.kind).toBe('claimed')
    expect(f.handoff.busy).toBe(true)
    expect(f.handoff.claim('save', parsed.code).kind).toBe('rejected')
    expect((await f.handoff.consume('cancel', parsed.code)).accepted).toBe(false)

    const saving = claimed.kind === 'claimed' ? f.handoff.finishSave(claimed.pending, claimed.claimToken) : undefined
    // Repeating finishSave with the same claim token must not write a second time.
    const duplicate = claimed.kind === 'claimed' ? await f.handoff.finishSave(claimed.pending, claimed.claimToken) : undefined
    expect(duplicate?.accepted).toBe(false)
    release()
    const outcome = await saving
    expect(outcome?.accepted).toBe(true)
    expect(f.saveFeedback).toHaveBeenCalledTimes(1)
    expect(f.saveFeedback).toHaveBeenCalledWith({ forwarded: '列表排序重启后丢失', owner: ['先记下来'] }, 'group')
    expect(f.handoff.busy).toBe(false)
    expect(await f.handoff.pendingReply()).toBe('当前没有待确认的群聊反馈。')

    // Expiration clears unconfirmed handoff cleanly.
    await f.handoff.stage(groupMsg(), { quoted: false, note: '会过期' }, undefined)
    f.advance(GROUP_HANDOFF_TTL_MS)
    expect(await f.handoff.pendingReply()).toBe('当前没有待确认的群聊反馈。')
  })

  it('reverts processing state on transient save failure so the owner can retry before expiry', async () => {
    const f = setup({
      saveFeedback: async () => {
        throw new Error('full')
      },
    })
    await f.handoff.stage(groupMsg(), { quoted: false, note: '暂存失败测试' }, undefined)
    const reopened = await f.handoff.pendingReply()
    const code = typeof reopened === 'object' ? reopened.keyboard?.content.rows[0]?.buttons[0]?.action.data.split(':')[2] : undefined
    expect(code).toMatch(/^[a-f0-9]{16}$/u)

    const first = await f.handoff.consume('save', code!)
    expect(first.accepted).toBe(false)
    expect(first.text).toContain('写入失败或已满')

    f.saveFeedback.mockResolvedValueOnce('已记录')
    const second = await f.handoff.consume('save', code!)
    expect(second.accepted).toBe(true)
  })

  it('prevents clear() resurrection during quote lookup and skips proactive send when escaped markdown is empty', async () => {
    let resolveQuote!: (value: { text: string, createdAt: string, messageId: string }) => void
    const quotePromise = new Promise<{ text: string, createdAt: string, messageId: string }>(resolve => resolveQuote = resolve)
    const f = setup()
    f.lookupQuotedText.mockReturnValueOnce(quotePromise)
    const staging = f.handoff.stage(groupMsg({ refMsgIdx: 'IDX_RACE' }), { quoted: true }, 'IDX_RACE')
    f.handoff.clear()
    resolveQuote({ text: '迟到的引用', createdAt: '2026-12-30T07:59:00.000Z', messageId: 'late-1' })
    expect(await staging).toBeUndefined()
    expect(await f.handoff.pendingReply()).toBe('当前没有待确认的群聊反馈。')

    // Two valid 600-char segments heavy in Markdown punctuation exceed the 1600-char Markdown limit.
    const notify = vi.fn(async () => {})
    f.lookupQuotedText.mockResolvedValueOnce({ text: '*'.repeat(600), createdAt: '2026-12-30T07:59:00.000Z', messageId: 'md-heavy' })
    const receipt = await f.handoff.stage(groupMsg({ refMsgIdx: 'IDX_MD' }), { quoted: true, note: '_'.repeat(600) }, 'IDX_MD', { notify })
    expect(notify).not.toHaveBeenCalled()
    expect(receipt).toBe('已暂存反馈，请主人私聊发送 /dispatch pending 查看。')
  })

  it('returns empty notice when clear() runs during pendingReply group name lookup', async () => {
    let resolveName!: (name?: string) => void
    const namePromise = new Promise<string | undefined>(resolve => resolveName = resolve)
    const time = Date.parse('2026-12-30T08:00:00.000Z')
    const handoff = new QQGroupHandoff({
      appId: '123',
      owner: 'owner',
      enabled: () => true,
      lookupQuotedText: vi.fn(async () => undefined),
      saveFeedback: vi.fn(async () => '已记录'),
      lookupGroupName: vi.fn(() => namePromise),
      now: () => time,
    })
    await handoff.stage(groupMsg(), { quoted: false, note: '异步群名测试' }, undefined)
    const pendingPromise = handoff.pendingReply()
    handoff.clear()
    resolveName('测试群')
    expect(await pendingPromise).toBe('当前没有待确认的群聊反馈。')
  })
})
