import type { GroupMessage } from 'qq-sdk/official'
import { describe, expect, it } from 'vitest'
import { extractGroupMsgIdx, extractGroupQuoteRef, extractRawGroupImages, GroupContextBuffer } from './group-context'

function groupMessage(overrides: Partial<GroupMessage> & { id: string, timestamp?: string, content?: string }): GroupMessage {
  const { id, timestamp = new Date(1_000_000).toISOString(), content = 'hello', raw = {}, author = { member_openid: 'member-123456', username: '小明' }, group_openid = 'group-1', eventType = 'GROUP_MESSAGE_CREATE' } = overrides
  return { id, timestamp, content, raw, author, group_openid, eventType }
}

describe('group context buffer', () => {
  it('records, deduplicates and resolves quoted messages via msg_idx, scene ext and message_reference', () => {
    let now = 1_000_000
    const buffer = new GroupContextBuffer(() => now)
    buffer.record(groupMessage({
      id: 'm1',
      content: '<@bot> 列表点不动',
      author: { member_openid: 'user-abcdef', username: 'Alice' },
      raw: {
        message_scene: { ext: ['msg_idx=idx-1'] },
        attachments: [
          { content_type: 'image/png', url: 'https://gchat.qpic.cn/1' },
          { content_type: 'image/jpeg', url: 'https://gchat.qpic.cn/2' },
          { content_type: 'image/webp', url: 'https://gchat.qpic.cn/3' },
          { content_type: 'image', url: 'https://gchat.qpic.cn/4' },
        ],
      },
    }))
    // Duplicate ID is ignored.
    buffer.record(groupMessage({ id: 'm1', content: 'duplicate' }))
    buffer.record(groupMessage({
      id: 'm2',
      content: 'iOS 1.2 也复现了',
      author: { member_openid: 'user-999999' },
      raw: { msg_idx: 'idx-2' },
    }))
    now += 1000
    buffer.record(groupMessage({
      id: 'trigger',
      content: '/fix todo',
      timestamp: new Date(now).toISOString(),
    }))

    expect(extractGroupMsgIdx({ msg_idx: 'direct' })).toBe('direct')
    expect(extractGroupMsgIdx({ message_scene: { ext: ['foo=bar', 'msg_idx=scene-idx'] } })).toBe('scene-idx')
    expect(extractGroupQuoteRef({ message_scene: { ext: ['ref_msg_idx=idx-1'] }, message_reference: { message_id: 'm1' } }))
      .toEqual({ refMsgIdx: 'idx-1', refMessageId: 'm1' })
    expect(extractRawGroupImages({
      attachments: [
        { content_type: 'text/plain', url: 'https://example.com/t' },
        { content_type: 'image/png', url: 'https://gchat.qpic.cn/a' },
      ],
    })).toEqual([{ url: 'https://gchat.qpic.cn/a' }])

    const collected = buffer.collect('group-1', { excludeId: 'trigger', refMsgIdx: 'idx-1' })
    expect(collected.quoted).toBe('Alice：列表点不动 [附图×3]')
    expect(collected.quotedImages).toEqual([
      { url: 'https://gchat.qpic.cn/1' },
      { url: 'https://gchat.qpic.cn/2' },
      { url: 'https://gchat.qpic.cn/3' },
    ])
    expect(collected.recent).toEqual(['群成员(999999)：iOS 1.2 也复现了'])

    const byRefId = buffer.collect('group-1', { excludeId: 'trigger', refMessageId: 'm2' })
    expect(byRefId.quoted).toBe('群成员(999999)：iOS 1.2 也复现了')
    expect(byRefId.quotedImages).toEqual([])
  })

  it('enforces TTL expiration, per-group limit and max groups bound', () => {
    let now = 10_000_000
    const buffer = new GroupContextBuffer(() => now)
    for (let i = 0; i < 25; i++)
      buffer.record(groupMessage({ id: `m-${i}`, content: `msg-${i}`, timestamp: new Date(now).toISOString() }))
    const recent = buffer.collect('group-1', { maxRecent: 30 }).recent
    expect(recent).toHaveLength(20)
    expect(recent[0]).toContain('msg-5')
    expect(recent.at(-1)).toContain('msg-24')

    // Expire after 10 minutes.
    now += 10 * 60 * 1000 + 1
    expect(buffer.collect('group-1')).toEqual({ recent: [], quotedImages: [] })

    // Bound number of tracked groups to 20.
    for (let g = 0; g < 22; g++)
      buffer.record(groupMessage({ group_openid: `g-${g}`, id: `id-${g}`, content: `text-${g}`, timestamp: new Date(now).toISOString() }))
    expect(buffer.collect('g-0').recent).toEqual([])
    expect(buffer.collect('g-1').recent).toEqual([])
    expect(buffer.collect('g-2').recent).toEqual(['小明：text-2'])
    expect(buffer.collect('g-21').recent).toEqual(['小明：text-21'])
  })
})
