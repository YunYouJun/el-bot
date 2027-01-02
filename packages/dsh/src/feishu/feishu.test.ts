import type { DispatchReceipt, DispatchRequest } from '@el-bot/commands'
import type { DispatchLink } from '../qq/dispatch-link'
import type { FeishuBotClient, FeishuLlmService, FeishuReceiveEvent } from './types'
import { Buffer } from 'node:buffer'
import { createVerify, generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { DISPATCH_MODEL_PROFILE, isDispatchRequest } from '@el-bot/commands'
import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error untyped JavaScript bridge module in apps/dsh-cloud
import { createBridge } from '../../../../apps/dsh-cloud/todo-inbox/bridge.mjs'
import { getDispatchLink, registerDispatchLink, unregisterDispatchLink } from '../dispatch-registry'
import { openDispatchLink } from '../qq/dispatch-link'
import { buildPreviewCard, buildResultCard } from './cards'
import { collectFeishuContext, detectIntentMode, extractMessageTextAndImages, isBotMentioned, stripMentions } from './context'
import { createFeishuHandlers } from './index'
import { createGitHubAppJwt, createGitHubIssue, writeFeishuTodo } from './sinks'
import { createFeishuDraftStore, loadFeishuSecrets } from './store'
import { summarizeFeishuContext } from './summarize'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function fakeLlm(jsonText: string): FeishuLlmService {
  return {
    stream: vi.fn(async function* () {
      yield { type: 'text-delta', text: jsonText }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }),
  }
}

describe('feishu context parsing', () => {
  it('extracts text and image keys from text, post, and image messages', () => {
    expect(extractMessageTextAndImages('text', JSON.stringify({ text: '  修复刀线  ' }))).toEqual({
      text: '修复刀线',
      imageKeys: [],
    })
    expect(extractMessageTextAndImages('image', JSON.stringify({ image_key: 'img_v3_123' }))).toEqual({
      text: '[图片]',
      imageKeys: ['img_v3_123'],
    })
    const post = {
      zh_cn: {
        title: '打样问题',
        content: [
          [
            { tag: 'at', user_name: '云待办助手' },
            { tag: 'text', text: ' 看看这张图 ' },
            { tag: 'a', text: '预览', href: 'https://saier.yunle.fun/merch/' },
          ],
          [{ tag: 'img', image_key: 'img_post_1' }],
        ],
      },
    }
    expect(extractMessageTextAndImages('post', JSON.stringify(post))).toEqual({
      text: '打样问题\n@云待办助手 看看这张图 预览 (https://saier.yunle.fun/merch/)\n[图片]',
      imageKeys: ['img_post_1'],
    })
  })

  it('strips mentions, detects intent modes, and checks bot mention', () => {
    expect(stripMentions('@_user_1 @_user_2 总结待办', [{ key: '@_user_1' }])).toBe('总结待办')
    expect(detectIntentMode('总结一下')).toBe('preview')
    expect(detectIntentMode('直接记待办')).toBe('todo')
    expect(detectIntentMode('直接提 issue')).toBe('issue')

    const groupNoMention: FeishuReceiveEvent = { message: { chat_type: 'group', mentions: [] } }
    const groupMention: FeishuReceiveEvent = { message: { chat_type: 'group', mentions: [{ id: { open_id: 'ou_bot' } }] } }
    const p2p: FeishuReceiveEvent = { message: { chat_type: 'p2p' } }
    expect(isBotMentioned(groupNoMention)).toBe(false)
    expect(isBotMentioned(groupMention, 'ou_bot')).toBe(true)
    expect(isBotMentioned(groupMention, 'ou_other')).toBe(false)
    expect(isBotMentioned(p2p)).toBe(true)
  })

  it('collects thread/chat context, strips listed mentions, warns on history failure, and downloads up to maxImages', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    const client: FeishuBotClient = {
      im: {
        message: {
          list: vi.fn(async () => ({
            data: {
              items: [
                { message_id: 'm2', msg_type: 'image', body: { content: JSON.stringify({ image_key: 'img_2' }) }, sender: { sender_type: 'user', id: 'u1' } },
                { message_id: 'm1', msg_type: 'text', body: { content: JSON.stringify({ text: '@_user_1 出血线偏窄' }) }, mentions: [{ key: '@_user_1' }], sender: { sender_type: 'user', id: 'u1' } },
              ],
            },
          })),
          reply: vi.fn(async () => ({ data: { message_id: 'r1' } })),
        },
        messageResource: {
          get: vi.fn(async () => pngBytes),
        },
      },
    }
    const ctx = await collectFeishuContext(client, {
      message: {
        message_id: 'm3',
        chat_id: 'oc_1',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 总结' }),
        mentions: [{ key: '@_user_1' }],
      },
    }, { contextLimit: 10, maxImages: 2 })
    expect(ctx.triggerText).toBe('总结')
    expect(ctx.messages.map(m => m.messageId)).toEqual(['m1', 'm2', 'm3'])
    expect(ctx.messages[0]?.text).toBe('出血线偏窄')
    expect(ctx.images).toHaveLength(1)
    expect(ctx.images[0]?.mimeType).toBe('image/png')

    const warn = vi.fn()
    const failingClient: FeishuBotClient = {
      im: {
        message: {
          list: vi.fn(async () => {
            throw Object.assign(new Error('access denied'), { code: 99991672 })
          }),
          reply: vi.fn(async () => ({ data: { message_id: 'r1' } })),
        },
        messageResource: {
          get: vi.fn(async () => pngBytes),
        },
      },
    }
    const fallbackCtx = await collectFeishuContext(failingClient, {
      message: {
        message_id: 'm4',
        chat_id: 'oc_1',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 仅触发消息' }),
        mentions: [{ key: '@_user_1' }],
      },
    }, { logger: { warn } })
    expect(fallbackCtx.messages.map(m => m.messageId)).toEqual(['m4'])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('99991672'))
  })
})

describe('feishu summarization', () => {
  const sampleMessages = [{ messageId: 'm1', msgType: 'text', text: '立牌底座插槽太紧', imageKeys: [] }]
  const sampleImages = [{ messageId: 'm1', imageKey: 'img_1', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }]

  it('uses multimodal vision when images and attachment service are available', async () => {
    const llm = fakeLlm(JSON.stringify({
      title: '调整立牌底座插槽公差',
      summary: '群友反馈亚克力插槽偏紧，需放宽 0.1mm。',
      steps: ['1. 修改模板参数', '- 重新打样验证'],
      imageNotes: ['• 图中显示插脚边缘发白'],
      suggestedTarget: 'issue',
      suggestedTags: ['yunmerch'],
    }))
    const saveImage = vi.fn(async () => ({ id: 'att_1' }))
    const summary = await summarizeFeishuContext(
      { messages: sampleMessages, images: sampleImages, triggerText: '总结' },
      { llm, attachments: { saveImage }, model: { provider: 'deepseek', model: 'chat', visionProvider: 'openai', visionModel: 'gpt-4o' } },
    )
    expect(saveImage).toHaveBeenCalledTimes(1)
    expect(summary.suggestedTarget).toBe('issue')
    expect(summary.steps).toEqual(['修改模板参数', '重新打样验证'])
    expect(summary.imageNotes).toEqual(['图中显示插脚边缘发白'])
    expect((llm.stream as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toMatchObject({ provider: 'openai', model: 'gpt-4o' })
  })

  it('falls back from vision to text and then deterministic summary on failure', async () => {
    const failingVision: FeishuLlmService = {
      stream: vi.fn()
        .mockImplementationOnce(async function* () {
          throw new Error('vision unsupported')
        })
        .mockImplementationOnce(async function* () {
          yield { type: 'text-delta', text: JSON.stringify({ title: '文本降级标题', summary: '降级成功', steps: [], imageNotes: [], suggestedTarget: 'todo', suggestedTags: [] }) }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }),
    }
    const textFallback = await summarizeFeishuContext(
      { messages: sampleMessages, images: sampleImages, triggerText: '总结' },
      { llm: failingVision, attachments: { saveImage: async () => ({ id: 'a' }) }, model: { provider: 'p', model: 'm' } },
    )
    expect(textFallback.title).toBe('文本降级标题')

    const deterministic = await summarizeFeishuContext(
      { messages: sampleMessages, images: sampleImages, triggerText: '报错：导出闪退' },
      { llm: fakeLlm('not json'), model: { provider: 'p', model: 'm' } },
    )
    expect(deterministic.title).toBe('报错：导出闪退')
    expect(deterministic.suggestedTarget).toBe('issue')
    expect(deterministic.imageNotes[0]).toContain('1 张参考图片')
  })
})

describe('feishu store, cards, sinks, and end-to-end handlers', () => {
  it('persists drafts and deduplicates events', async () => {
    const dir = await makeTempDir('feishu-store-')
    const store = createFeishuDraftStore(dir)
    expect(await store.markSeen('evt:1')).toBe(true)
    expect(await store.markSeen('evt:1')).toBe(false)

    const id = randomUUID()
    await store.put({
      id,
      chatId: 'oc_1',
      chatType: 'group',
      messageId: 'm1',
      triggerText: '总结',
      summary: { title: '测试标题', summary: '摘要', steps: ['第一步', '第二步'], imageNotes: [], suggestedTarget: 'todo', suggestedTags: ['验收'] },
      imageCount: 2,
      imageAssets: [],
      status: 'pending',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
    const reloaded = createFeishuDraftStore(dir)
    await reloaded.load()
    expect(reloaded.get(id)?.summary.title).toBe('测试标题')
    const card = buildPreviewCard(reloaded.get(id)!, {
      todoEnabled: true,
      todoTargetLabel: '一起做项目！',
      defaultTags: ['云打样'],
      githubEnabled: true,
      githubRepo: 'YunYouJun/saier',
    })
    const previewJson = JSON.stringify(card)
    expect(previewJson).toContain('确认写入云待办')
    expect(previewJson).toContain('创建 GitHub Issue')
    expect(previewJson).toContain('1. 第一步')
    expect(previewJson).toContain('云打样 · 验收')
    expect(previewJson).not.toContain('`')
    expect(previewJson).not.toContain('> ')

    const savedCardJson = JSON.stringify(buildResultCard(reloaded.get(id)!, 'todo_saved', {
      message: '摘要',
      targetLabel: '一起做项目！',
      referenceId: 'abcd1234',
      tags: ['云打样', '验收'],
      stepCount: 2,
      url: 'https://todo.yunle.fun/?scope=shared',
      urlLabel: '在云待办中打开',
    }))
    expect(savedCardJson).toContain('abcd1234')
    expect(savedCardJson).toContain('云打样 · 验收')
    expect(savedCardJson).toContain('共 2 项')
    expect(savedCardJson).not.toContain('`')
    expect(savedCardJson).not.toContain('> ')

    const cancelledCardJson = JSON.stringify(buildResultCard(reloaded.get(id)!, 'cancelled', { message: '已取消' }))
    expect(cancelledCardJson).toContain('已取消')
    expect(cancelledCardJson).not.toContain('`')
  })

  it('writes to todo-inbox bridge socket, creates GitHub issues, and handles card actions safely', async () => {
    const dir = await makeTempDir('feishu-e2e-')
    const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\feishu-${randomUUID()}` : join(dir, 'write.sock')
    const feishuBinding = 'f'.repeat(64)
    const listId = randomUUID()
    const createdTodoId = randomUUID()
    let capturedTags: unknown
    const server = createBridge('a'.repeat(64), {
      async createSharedTask(_listId: string, value: Record<string, unknown>) {
        capturedTags = value.tags
        return { task: { id: createdTodoId, value }, listRevision: '3' }
      },
      async createPersonalTask(value: Record<string, unknown>, options: { taskId: string }) {
        return { record: { id: options.taskId, kind: 'task', value } }
      },
    }, { binding: feishuBinding, sharedLists: [listId] })
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(socketPath, resolve))

    try {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ number: 42, html_url: 'https://github.com/YunYouJun/saier/issues/42' }), { status: 201 }))
      const directIssue = await createGitHubIssue(
        { repo: 'YunYouJun/saier', defaultLabels: ['from-feishu'] },
        'ghp_test',
        {
          id: randomUUID(),
          chatId: 'oc_1',
          chatType: 'group',
          messageId: 'm1',
          triggerText: '',
          summary: { title: 'Bug 标题', summary: '详情', steps: ['复现'], imageNotes: ['报错截图'], suggestedTarget: 'issue', suggestedTags: ['bug'] },
          imageCount: 1,
          status: 'pending',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
        [{ url: 'https://cdn.example.com/a.png', title: '图 1' }],
        fetchMock as unknown as typeof fetch,
      )
      expect(directIssue).toEqual({ number: 42, url: 'https://github.com/YunYouJun/saier/issues/42' })

      const replied: Array<Record<string, unknown>> = []
      const client: FeishuBotClient = {
        im: {
          message: {
            list: vi.fn(async () => ({ data: { items: [{ message_id: 'm1', msg_type: 'text', body: { content: JSON.stringify({ text: '增加云打样导出提示' }) }, sender: { sender_type: 'user' } }] } })),
            reply: vi.fn(async ({ data }) => {
              replied.push(JSON.parse(data.content) as Record<string, unknown>)
              return { data: { message_id: 'reply_1' } }
            }),
          },
          messageResource: { get: vi.fn(async () => new Uint8Array()) },
        },
      }
      const store = createFeishuDraftStore(dir)
      const handlers = createFeishuHandlers({
        client,
        store,
        settings: {
          appId: 'cli_test',
          profileDirectory: dir,
          allowedUsers: ['ou_owner'],
          model: { provider: 'p', model: 'm' },
          todo: { socketPath, defaultScope: 'shared', sharedListId: listId, sharedListTitle: '一起做项目！', defaultTags: ['云打样'], webOrigin: 'https://todo.yunle.fun' },
          github: { repo: 'YunYouJun/saier' },
        },
        secrets: { todoBinding: feishuBinding, githubToken: 'ghp_test' },
        llm: fakeLlm(JSON.stringify({ title: '增加导出提示', summary: '导出前提醒检查出血线', steps: ['加弹窗文案'], imageNotes: [], suggestedTarget: 'todo', suggestedTags: ['yunmerch'] })),
        fetchFn: fetchMock as unknown as typeof fetch,
      })

      await handlers.onMessage({
        event_id: 'evt_100',
        sender: { sender_id: { open_id: 'ou_owner' }, sender_type: 'user' },
        message: {
          message_id: 'm_trigger',
          chat_id: 'oc_1',
          chat_type: 'group',
          message_type: 'text',
          content: JSON.stringify({ text: '@_user_1 总结待办' }),
          mentions: [{ key: '@_user_1' }],
        },
      })
      expect(replied).toHaveLength(1)
      const previewStr = JSON.stringify(replied[0])
      const match = previewStr.match(/"draftId":"([a-f0-9-]+)"/)
      expect(match).toBeTruthy()
      const draftId = match![1]!

      // Unauthorized user cannot confirm.
      const denied = await handlers.onCardAction({ operator: { open_id: 'ou_stranger' }, action: { value: { action: 'create_todo', draftId } } })
      expect(denied.toast?.type).toBe('warning')

      // Authorized confirmation writes to shared list via Unix socket bridge and returns Callback 2.0 raw card wrapper.
      const ok = await handlers.onCardAction({ operator: { open_id: 'ou_owner' }, action: { value: { action: 'create_todo', draftId } } })
      expect(ok.toast?.type).toBe('success')
      expect(capturedTags).toEqual(['云打样', 'yunmerch'])
      expect(ok.card?.type).toBe('raw')
      expect((ok.card?.data.config as { update_multi?: boolean })?.update_multi).toBe(true)
      expect(JSON.stringify(ok.card?.data)).toContain(createdTodoId.slice(0, 8))
      expect(JSON.stringify(ok.card?.data)).toContain('云打样 · yunmerch')
      expect(JSON.stringify(ok.card?.data)).not.toContain('`')

      // Duplicate click is ignored.
      const dup = await handlers.onCardAction({ operator: { open_id: 'ou_owner' }, action: { value: { action: 'create_issue', draftId } } })
      expect(dup.toast?.content).toBe('该草稿已处理')

      // Direct sink call also works for inbox scope.
      const inboxRes = await writeFeishuTodo(dir, { socketPath, defaultScope: 'inbox' }, feishuBinding, store.get(draftId)!, [])
      expect(inboxRes.id).toBe(draftId)
    }
    finally {
      await new Promise(resolve => server.close(resolve))
    }
  })

  it('ignores group messages mentioning only other teammates when botOpenId is set', async () => {
    const dir = await makeTempDir('feishu-mention-')
    const reply = vi.fn(async () => ({ data: { message_id: 'r1' } }))
    const llm = fakeLlm(JSON.stringify({ title: '不应触发', summary: 'x', steps: [], imageNotes: [], suggestedTarget: 'todo', suggestedTags: [] }))
    const handlers = createFeishuHandlers({
      client: {
        im: {
          message: { list: vi.fn(async () => ({ data: { items: [] } })), reply },
          messageResource: { get: vi.fn(async () => new Uint8Array()) },
        },
      },
      store: createFeishuDraftStore(dir),
      settings: { appId: 'cli_test', profileDirectory: dir, model: { provider: 'p', model: 'm' } },
      secrets: {},
      llm,
      botOpenId: 'ou_bot',
    })
    await handlers.onMessage({
      event_id: 'evt_other',
      sender: { sender_id: { open_id: 'ou_user' }, sender_type: 'user' },
      message: {
        message_id: 'm_other',
        chat_id: 'oc_1',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 看看这个' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_teammate' } }],
      },
    })
    expect(reply).not.toHaveBeenCalled()
    expect(llm.stream).not.toHaveBeenCalled()
  })

  it('returns immediate toast and patches the card asynchronously when write exceeds timeout', async () => {
    const dir = await makeTempDir('feishu-slow-')
    const patch = vi.fn(async () => ({ code: 0 }))
    const store = createFeishuDraftStore(dir)
    const draftId = randomUUID()
    await store.put({
      id: draftId,
      chatId: 'oc_1',
      chatType: 'group',
      messageId: 'm1',
      triggerText: '总结',
      summary: { title: '慢写入测试', summary: '摘要', steps: [], imageNotes: [], suggestedTarget: 'issue', suggestedTags: [] },
      imageCount: 0,
      imageAssets: [],
      status: 'pending',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
    const slowFetch = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 120))
      return new Response(JSON.stringify({ number: 7, html_url: 'https://github.com/YunYouJun/saier/issues/7' }), { status: 201 })
    })
    const handlers = createFeishuHandlers({
      client: {
        im: {
          message: { list: vi.fn(async () => ({ data: { items: [] } })), reply: vi.fn(async () => ({})), patch },
          messageResource: { get: vi.fn(async () => new Uint8Array()) },
        },
      },
      store,
      settings: { appId: 'cli_test', profileDirectory: dir, github: { repo: 'YunYouJun/saier' } },
      secrets: { githubToken: 'ghp_test' },
      cardActionTimeoutMs: 20,
      fetchFn: slowFetch as unknown as typeof fetch,
    })
    const res = await handlers.onCardAction({
      operator: { open_id: 'ou_owner' },
      action: { value: { action: 'create_issue', draftId } },
      context: { open_message_id: 'om_card_1' },
    })
    expect(res.toast).toEqual({ type: 'info', content: '正在写入，请稍候…' })
    expect(res.card).toBeUndefined()
    await new Promise(resolve => setTimeout(resolve, 180))
    expect(patch).toHaveBeenCalledTimes(1)
    expect(patch).toHaveBeenCalledWith({
      path: { message_id: 'om_card_1' },
      data: { content: expect.stringContaining('#7') },
    })
  })

  it('supports owner-only AI agent dispatch via DispatchLink and patches card with PR link on review receipt', async () => {
    const dir = await makeTempDir('feishu-dispatch-')
    const store = createFeishuDraftStore(dir)
    const draftId = randomUUID()
    await store.put({
      id: draftId,
      chatId: 'oc_1',
      chatType: 'group',
      messageId: 'm1',
      triggerText: '总结',
      summary: {
        title: '调整云打样默认出血#标签',
        summary: '默认出血线外扩由 1.5mm 改为 2mm。\r\n并补充预览提示。',
        steps: ['更新默认参数', '补充测试'],
        imageNotes: ['截图显示边缘裁剪偏紧'],
        suggestedTarget: 'todo',
        suggestedTags: ['云打样'],
      },
      imageCount: 1,
      imageAssets: [],
      status: 'pending',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })

    const preview = buildPreviewCard(store.get(draftId)!, {
      todoEnabled: true,
      todoTargetLabel: '一起做项目！',
      defaultTags: ['云打样'],
      githubEnabled: false,
      dispatchEnabled: true,
      dispatchProject: 'saier',
    })
    const previewJson = JSON.stringify(preview)
    expect(previewJson).toContain('派给 AI 分析')
    expect(previewJson).toContain('派给 AI 实现')
    expect(previewJson).toContain('saier')
    expect(previewJson).not.toContain('`')

    const patch = vi.fn(async () => ({ code: 0 }))
    let activeLink: DispatchLink | undefined
    const sentRequests: DispatchRequest[] = []
    let capturedReceiptCb: ((receipt: DispatchReceipt) => void) | undefined

    const handlers = createFeishuHandlers({
      client: {
        im: {
          message: { list: vi.fn(async () => ({ data: { items: [] } })), reply: vi.fn(async () => ({})), patch },
          messageResource: { get: vi.fn(async () => new Uint8Array()) },
        },
      },
      store,
      settings: {
        appId: 'cli_test',
        profileDirectory: dir,
        dispatch: { project: 'saier', allowedUsers: ['ou_owner'] },
      },
      secrets: {},
      getDispatchLink: () => activeLink,
    })

    // Non-owner cannot trigger AI dispatch.
    const denied = await handlers.onCardAction({
      operator: { open_id: 'ou_member' },
      action: { value: { action: 'dispatch_fix', draftId } },
      context: { open_message_id: 'om_card_2' },
    })
    expect(denied.toast?.type).toBe('warning')
    expect(store.get(draftId)?.status).toBe('pending')

    // Offline runner keeps draft pending.
    const offline = await handlers.onCardAction({
      operator: { open_id: 'ou_owner' },
      action: { value: { action: 'dispatch_fix', draftId } },
      context: { open_message_id: 'om_card_2' },
    })
    expect(offline.toast?.content).toContain('el-bot runner')
    expect(store.get(draftId)?.status).toBe('pending')

    // Connected runner accepts valid DispatchRequest matching hello.modelProfile.
    activeLink = {
      projects: ['ylf-todo', 'saier'],
      hello: {
        type: 'hello',
        version: 1,
        channelId: randomUUID(),
        projects: ['ylf-todo', 'saier'],
        list: 'AI 自动化',
        agent: 'agy',
        modelProfile: DISPATCH_MODEL_PROFILE,
      },
      send: () => false,
      sendExternal(req, onReceipt) {
        sentRequests.push(req)
        capturedReceiptCb = onReceipt
        return true
      },
    }

    const ok = await handlers.onCardAction({
      operator: { open_id: 'ou_owner' },
      action: { value: { action: 'dispatch_fix', draftId } },
      context: { open_message_id: 'om_card_2' },
    })
    expect(ok.toast?.type).toBe('success')
    expect(sentRequests).toHaveLength(1)
    expect(isDispatchRequest(sentRequests[0])).toBe(true)
    expect(sentRequests[0]).toMatchObject({
      project: 'saier',
      action: 'ai-fix',
      agent: 'agy',
      modelProfile: DISPATCH_MODEL_PROFILE,
    })
    expect(JSON.stringify(ok.card?.data)).not.toContain('`')
    expect(store.get(draftId)?.status).toBe('dispatched')

    // Matching review receipt patches the Feishu card with a PR button.
    const prUrl = 'https://github.com/YunYouJun/saier/pull/99'
    capturedReceiptCb?.({
      type: 'receipt',
      id: sentRequests[0]!.id,
      project: 'saier',
      action: 'ai-fix',
      agent: 'agy',
      modelProfile: DISPATCH_MODEL_PROFILE,
      stage: 'review',
      createdAt: Date.now(),
      prUrl,
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(patch).toHaveBeenCalledTimes(1)
    expect(patch).toHaveBeenCalledWith({
      path: { message_id: 'om_card_2' },
      data: { content: expect.stringContaining(prUrl) },
    })
  })

  it('registers DispatchLink across profiles and isolates external receipts from link.onReceipt', async () => {
    const dir = await makeTempDir('feishu-dispatch-link-')
    const channelId = randomUUID()
    const appId = '102275406'
    const owner = 'owner_open_id'
    await writeFile(join(dir, 'dispatch.json'), JSON.stringify({
      appId,
      owner,
      channelId,
      projects: ['ylf-todo', 'saier'],
    }))

    const opened = await openDispatchLink(dir, appId, owner)
    expect(opened).toBeTruthy()
    const link = opened!.link
    registerDispatchLink(`${dir}/`, link)
    expect(getDispatchLink(dir)).toBe(link)

    const qqReceipts: DispatchReceipt[] = []
    const extReceipts: DispatchReceipt[] = []
    link.onReceipt = receipt => qqReceipts.push(receipt)

    const client = createConnection(join(dir, 'dispatch.sock'))
    try {
      const receivedFrames: Array<Record<string, unknown>> = []
      await new Promise<void>((resolve, reject) => {
        client.once('error', reject)
        let buf = ''
        client.on('data', (chunk) => {
          buf += chunk.toString('utf8')
          const lines = buf.split('\n')
          buf = lines.pop()!
          for (const line of lines) {
            const parsed = JSON.parse(line) as Record<string, unknown>
            receivedFrames.push(parsed)
            if (parsed.type === 'ready')
              resolve()
          }
        })
        client.write(`${JSON.stringify({
          type: 'hello',
          version: 1,
          channelId,
          projects: ['ylf-todo', 'saier'],
          list: 'AI 自动化',
          agent: 'agy',
          modelProfile: DISPATCH_MODEL_PROFILE,
        })}\n`)
      })

      const extId = randomUUID()
      const qqId = randomUUID()
      const sent = link.sendExternal!({
        type: 'create',
        id: extId,
        project: 'saier',
        action: 'ai-plan',
        agent: 'agy',
        modelProfile: DISPATCH_MODEL_PROFILE,
        text: '分析刀线默认外扩',
        expiresAt: Date.now() + 60_000,
      }, r => extReceipts.push(r))
      expect(sent).toBe(true)

      client.write(`${JSON.stringify({
        type: 'receipt',
        id: extId,
        project: 'saier',
        action: 'ai-plan',
        agent: 'agy',
        modelProfile: DISPATCH_MODEL_PROFILE,
        stage: 'queued',
        createdAt: Date.now(),
      })}\n`)
      client.write(`${JSON.stringify({
        type: 'receipt',
        id: qqId,
        project: 'ylf-todo',
        action: 'ai-fix',
        agent: 'agy',
        modelProfile: DISPATCH_MODEL_PROFILE,
        stage: 'queued',
        createdAt: Date.now(),
      })}\n`)
      await new Promise(resolve => setTimeout(resolve, 40))

      expect(receivedFrames.some(f => f.type === 'create' && f.id === extId)).toBe(true)
      expect(extReceipts.map(r => r.id)).toEqual([extId])
      expect(qqReceipts.map(r => r.id)).toEqual([qqId])
    }
    finally {
      client.destroy()
      unregisterDispatchLink(dir, link)
      expect(getDispatchLink(dir)).toBeUndefined()
      opened!.close()
    }
  })

  it('signs GitHub App JWTs, mints scoped installation tokens, and loads github-app.pem', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const nowSec = 1_800_000_000
    const jwt = createGitHubAppJwt('123456', privatePem, nowSec)
    const parts = jwt.split('.')
    expect(parts).toHaveLength(3)
    const verifier = createVerify('RSA-SHA256')
    verifier.update(`${parts[0]}.${parts[1]}`)
    verifier.end()
    expect(verifier.verify(publicKey, Buffer.from(parts[2]!, 'base64url'))).toBe(true)
    expect(JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'))).toEqual({
      iat: nowSec - 60,
      exp: nowSec + 540,
      iss: '123456',
    })

    const draft = {
      id: randomUUID(),
      chatId: 'oc_1',
      chatType: 'group',
      messageId: 'm1',
      triggerText: '',
      summary: { title: 'App 建单测试', summary: '详情', steps: [], imageNotes: [], suggestedTarget: 'issue' as const, suggestedTags: ['bug'] },
      imageCount: 0,
      status: 'pending' as const,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    // Explicit installationId path.
    const calls1: Array<{ url: string, init?: RequestInit }> = []
    const fetch1 = vi.fn(async (url: string, init?: RequestInit) => {
      calls1.push({ url, init })
      if (url.endsWith('/app/installations/98765/access_tokens'))
        return new Response(JSON.stringify({ token: 'ghs_short_lived_1' }), { status: 201 })
      if (url.endsWith('/repos/YunYouJun/saier/issues'))
        return new Response(JSON.stringify({ number: 101, html_url: 'https://github.com/YunYouJun/saier/issues/101' }), { status: 201 })
      throw new Error(`Unexpected URL: ${url}`)
    })
    const issue1 = await createGitHubIssue(
      { repo: 'YunYouJun/saier', defaultLabels: ['feishu'] },
      { appId: '123456', installationId: '98765', privateKeyPem: privatePem },
      draft,
      [],
      fetch1 as unknown as typeof fetch,
    )
    expect(issue1).toEqual({ number: 101, url: 'https://github.com/YunYouJun/saier/issues/101' })
    expect(JSON.parse(String(calls1[0]?.init?.body))).toEqual({
      repositories: ['saier'],
      permissions: { issues: 'write' },
    })
    expect((calls1[1]?.init?.headers as Record<string, string>)?.Authorization).toBe('Bearer ghs_short_lived_1')

    // Auto-discovery path (no installationId).
    const calls2: Array<{ url: string }> = []
    const fetch2 = vi.fn(async (url: string) => {
      calls2.push({ url })
      if (url.endsWith('/repos/YunYouJun/saier/installation'))
        return new Response(JSON.stringify({ id: 55555 }), { status: 200 })
      if (url.endsWith('/app/installations/55555/access_tokens'))
        return new Response(JSON.stringify({ token: 'ghs_short_lived_2' }), { status: 201 })
      if (url.endsWith('/repos/YunYouJun/saier/issues'))
        return new Response(JSON.stringify({ number: 102, html_url: 'https://github.com/YunYouJun/saier/issues/102' }), { status: 201 })
      throw new Error(`Unexpected URL: ${url}`)
    })
    const issue2 = await createGitHubIssue(
      { repo: 'YunYouJun/saier' },
      { appId: '123456', privateKeyPem: privatePem },
      draft,
      [],
      fetch2 as unknown as typeof fetch,
    )
    expect(issue2.number).toBe(102)
    expect(calls2.map(c => new URL(c.url).pathname)).toEqual([
      '/repos/YunYouJun/saier/installation',
      '/app/installations/55555/access_tokens',
      '/repos/YunYouJun/saier/issues',
    ])

    // loadFeishuSecrets reads github-app.pem automatically.
    const dir = await makeTempDir('feishu-app-pem-')
    const stateDir = join(dir, 'el-bot-feishu')
    await mkdir(stateDir, { recursive: true })
    await writeFile(join(stateDir, 'secrets.json'), JSON.stringify({ githubAppId: 123456, githubAppInstallationId: 98765 }))
    await writeFile(join(stateDir, 'github-app.pem'), `${privatePem}\n`)
    const loaded = await loadFeishuSecrets(dir)
    expect(loaded.githubAppId).toBe('123456')
    expect(loaded.githubAppInstallationId).toBe('98765')
    expect(loaded.githubAppPrivateKey).toBe(privatePem.trim())
  })
})
