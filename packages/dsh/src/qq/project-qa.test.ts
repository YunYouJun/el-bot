import type { InboundContext, InteractionHandler, QQManager, Target } from './contracts'
import type { BotGroup } from './groups'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { protectGateway } from './gateway'
import { eligibleTextQuoteKey } from './group-handoff'
import { GROUP_QA_MAX_TOKENS, MAX_OUTPUT_TOKENS, QQPolicy } from './policy'
import { projectQAButton, QQProjectQA } from './project-qa'
import { QQStateStore } from './store'
import { QQTranscript } from './transcript'

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, encoding: 'utf8' })
  return stdout.trim()
}

async function createSampleRepo(prefix: string, files: Record<string, string>): Promise<string> {
  const dir = await makeTempDir(prefix)
  await git(dir, ['init', '--quiet', '-b', 'main'])
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(dir, relPath)
    await mkdir(join(full, '..'), { recursive: true })
    await writeFile(full, content)
  }
  await git(dir, ['add', '-A'])
  await git(dir, [
    '-c',
    'user.name=Test User',
    '-c',
    'user.email=test@example.com',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=/dev/null',
    'commit',
    '--quiet',
    '-m',
    'test: seed repo',
  ])
  return dir
}

function createFakeManager(appId = '123', owner = 'owner') {
  const records = new Map<string, any>()
  let seq = 0
  const manager: QQManager = {
    config: { appId, access: { c2cMode: 'allowlist', c2cAllow: [owner] } },
    sessionKey: (scope, peer) => `qqbot:${appId}:${scope}:${peer}`,
    findByAgent: agent => [...records.values()].find(row => row.agent === agent),
    getSessionRecord: (scope, peer) => records.get(`qqbot:${appId}:${scope}:${peer}`),
    getEffectiveModel: (scope, peer) => scope === 'group' && peer === 'group-a' ? { provider: 'mock', model: 'planner' } : undefined,
    remove: async (scope, peer) => {
      records.delete(`qqbot:${appId}:${scope}:${peer}`)
    },
    getOrCreate: async (scope, peerId, _sender, replyTarget) => {
      const sessionKey = `qqbot:${appId}:${scope}:${peerId}`
      let record = records.get(sessionKey)
      if (!record) {
        const sessionId = `sess-${++seq}`
        const agent = {
          status: 'idle',
          session: { header: { id: sessionId, cwd: scope === 'group' ? '/work/groups' : '/work/dm' } },
          ctx: {
            tools: {
              restrict: vi.fn(() => () => {}),
              guard: vi.fn(() => () => {}),
            },
          },
        }
        record = { sessionKey, sessionId, scope, peerId, agent, replyTarget }
        records.set(sessionKey, record)
      }
      record.replyTarget = replyTarget
      return record
    },
  }
  return manager
}

function makeGroupInbound(
  policy: QQPolicy,
  now: () => number,
  overrides: Partial<InboundContext['message']> & { sentTexts?: string[], sentCards?: any[] } = {},
) {
  const sentTexts = overrides.sentTexts ?? []
  const sentCards = overrides.sentCards ?? []
  const messageId = overrides.messageId ?? `msg-${Math.random().toString(16).slice(2)}`
  const groupOpenid = overrides.groupOpenid ?? 'group-a'
  const senderId = overrides.senderId ?? 'member-1'
  const target: Target = { scope: 'group', targetId: groupOpenid, msgId: messageId }
  const ctx: InboundContext = {
    bot: {
      appId: policy.appId,
      use: () => {},
      start: () => {},
      on: () => {},
      off: () => {},
      send: async (options) => {
        sentCards.push(options)
        return { id: `card-${sentCards.length}` }
      },
      sendText: async (_t, text) => {
        sentTexts.push(text)
        return { id: `text-${sentTexts.length}` }
      },
      sendTextWithKeyboard: async () => ({}),
      sendImage: async () => ({}),
      sendVideo: async () => ({}),
      sendVoice: async () => ({}),
      sendFile: async () => ({}),
      acknowledgeInteraction: async () => ({}),
    },
    message: {
      kind: 'group',
      groupOpenid,
      senderId,
      messageId,
      content: overrides.content ?? '@小云 你好',
      timestamp: overrides.timestamp ?? new Date(now()).toISOString(),
      rawEventType: overrides.rawEventType ?? 'GROUP_AT_MESSAGE_CREATE',
      ...(overrides.msgIdx ? { msgIdx: overrides.msgIdx } : {}),
      ...(overrides.refMsgIdx ? { refMsgIdx: overrides.refMsgIdx } : {}),
      ...(overrides.mentions ? { mentions: overrides.mentions } : {}),
    },
    replyTarget: target,
    state: {},
    stop: vi.fn(),
  }
  return { ctx, sentTexts, sentCards }
}

async function createFixture(options: { llmStream?: (req: any) => AsyncIterable<any>, withGroupList?: BotGroup[] } = {}) {
  const dir = await makeTempDir('pqa-fixture-')
  let clock = Date.parse('2026-12-31T10:00:00.000Z')
  const now = () => clock
  const advance = (ms: number) => {
    clock += ms
  }
  const todoRepo = await createSampleRepo('pqa-todo-', {
    'README.md': '# 云待办\n\n云待办支持 Web、iOS、Android、macOS 与 Windows 多端同步。',
    'docs/faq.md': [
      '# 常见问题',
      '',
      '## 共享清单怎么使用',
      '在个人清单菜单选择复制为共享清单，即可生成邀请链接，原个人清单完整保留。',
      '',
      '## 离线使用与登录合并',
      '未登录也能纯本地离线使用；登录后一键合并去重。',
    ].join('\n'),
    'packages/sync/src/conflict.ts': [
      'export interface TodoRecord { id: string, rev: number, title: string }',
      'export function resolveTodoConflict(local: TodoRecord, remote: TodoRecord): TodoRecord {',
      '  // Remote wins when revision is strictly greater.',
      '  return remote.rev > local.rev ? remote : local',
      '}',
    ].join('\n'),
  })
  const iosRepo = await createSampleRepo('pqa-ios-', {
    'README.md': '# 云待办 iOS 小组件\n\n基于 WidgetKit 提供交互式桌面小组件。',
    'src/WidgetEntry.swift': 'struct WidgetRefreshPolicy { static let intervalMinutes = 15 }\n',
  })
  const otherRepo = await createSampleRepo('pqa-other-', {
    'README.md': '# 内部秘籍项目\n\n只有 group-b 才能检索到 SECRET_OTHER_MARKER。',
  })

  const store = new QQStateStore(join(dir, 'state.json'), now)
  const policy = new QQPolicy({ appId: '123', ownerOpenId: 'owner' }, store, '/work/groups', now)
  const transcript = new QQTranscript(join(dir, 'transcript'), peer => policy.allowed('group', peer))
  await transcript.load()
  const manager = createFakeManager('123', 'owner')
  policy.attach(manager)
  policy.captureInbound = (msg, imageKeys, textKey) => transcript.inbound(msg, imageKeys, textKey)

  const qa = new QQProjectQA({
    file: join(dir, 'project-qa.json'),
    reposDir: join(dir, 'project-qa-repos'),
    appId: '123',
    owner: 'owner',
    allowLocalRepos: true,
    now,
    ...(options.llmStream ? { llm: { stream: options.llmStream } } : {}),
    resolveModel: group => manager.getEffectiveModel?.('group', group),
    lookupQuotedText: (...args) => transcript.quotedText(...args),
    reserveCodeQuota: group => policy.reserveProjectQACodeQuota(group),
    listGroups: async () => options.withGroupList ?? [],
    resolveGroupName: group => group === 'group-a' ? '云待办内测群' : undefined,
  })
  await qa.load()
  policy.projectQA = qa
  return { dir, now, advance, store, policy, transcript, manager, qa, todoRepo, iosRepo, otherRepo }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('qqProjectQA owner commands, group bindings, and tiered retrieval', () => {
  it('supports /qa lifecycle commands, multi-project bindings, and strict cross-group isolation', async () => {
    const f = await createFixture({
      withGroupList: [{ id: 'group-a', membership: 'joined', allowed: true, source: { name: '云待办内测群' } as any }],
    })
    expect(await f.qa.commandReply(['add', 'ylf-todo', f.todoRepo, 'main', '云待办'])).toContain('已登记并同步项目')
    expect(await f.qa.commandReply(['alias', 'ylf-todo', 'todo,云待办'])).toContain('已更新')
    expect(await f.qa.commandReply(['desc', 'ylf-todo', '多端待办应用与同步引擎'])).toContain('已更新')
    expect(await f.qa.commandReply(['add', 'ylf-ios', f.iosRepo, 'main', 'iOS小组件'])).toContain('已登记并同步项目')
    expect(await f.qa.commandReply(['add', 'other-proj', f.otherRepo, 'main', '其他项目'])).toContain('已登记并同步项目')
    expect(await f.qa.commandReply(['bind', 'ylf-todo,ylf-ios', 'group-a'])).toContain('已绑定项目答疑并立即生效')
    expect(await f.qa.commandReply(['bind', 'other-proj', 'group-b'])).toContain('已绑定项目答疑并立即生效')
    expect(await f.qa.commandReply(['mode', 'ylf-todo', 'hybrid'])).toContain('hybrid')
    expect(await f.qa.commandReply(['status'])).toContain('已绑定群 2 个')
    expect(await f.qa.commandReply(['groups'])).toContain('云待办内测群')
    expect(await f.qa.commandReply(['sync', 'ylf-todo'])).toContain('同步成功')
    expect(await f.qa.commandReply(['test', 'group-a', '共享清单怎么使用？'])).toContain('Tier 1（仅文档）')
    expect(await f.qa.commandReply(['add', 'blocked', f.todoRepo], { mutatingAllowed: false })).toBe('请直接私聊发送管理指令。')

    // Verify private config permissions.
    expect((await stat(join(f.dir, 'project-qa.json'))).mode & 0o777).toBe(0o600)

    // Group A cannot see Group B's project, and vice versa.
    const ctxA = await f.qa.prepareGroupContext('group-a', {
      kind: 'group',
      groupOpenid: 'group-a',
      senderId: 'member-1',
      messageId: 'q-a',
      content: '@小云 WidgetKit 小组件怎么用，顺便问下 SECRET_OTHER_MARKER',
    }, { skipQuota: true })
    expect(ctxA?.text).toContain('ylf-ios')
    expect(ctxA?.text).not.toContain('SECRET_OTHER_MARKER')
    expect(ctxA?.text).not.toContain('other-proj')

    expect(await f.qa.commandReply(['unbind', 'ylf-ios', 'group-a'])).toContain('已解绑项目答疑')
    expect(f.qa.groupProjects('group-a')).toEqual(['ylf-todo'])
    expect(await f.qa.commandReply(['remove', 'other-proj'])).toContain('已移除项目')
    expect(f.qa.hasGroupBindings('group-b')).toBe(false)
  })

  it('handles owner group bind intent + C2C confirm card via protectGateway and blocks non-owners', async () => {
    const f = await createFixture()
    await f.qa.commandReply(['add', 'ylf-todo', f.todoRepo, 'main', '云待办'])
    await f.qa.commandReply(['alias', 'ylf-todo', '云待办'])

    // Normal question mentioning "绑定项目" must NOT trigger bind intent.
    expect(f.qa.groupIntent({
      kind: 'group',
      groupOpenid: 'group-a',
      senderId: 'owner',
      messageId: 'm-q',
      content: '<@!102275406> 绑定项目有什么用',
      rawEventType: 'GROUP_AT_MESSAGE_CREATE',
    })).toBeUndefined()

    // Non-owner trying to bind is strictly rejected.
    const intruder = makeGroupInbound(f.policy, f.now, { senderId: 'stranger', content: '<@!102275406> 绑定项目 ylf-todo', messageId: 'm-intruder' })
    await f.policy.middleware(intruder.ctx, async () => {})
    expect(intruder.sentTexts[0]).toContain('只有已绑定的主人')
    expect(intruder.sentCards).toHaveLength(0)
    expect(f.qa.hasGroupBindings('group-a')).toBe(false)

    // Owner triggers bind by alias in group -> C2C confirmation card.
    const ownerReq = makeGroupInbound(f.policy, f.now, { senderId: 'owner', content: '<@!102275406> 绑定项目 云待办', messageId: 'm-owner-bind' })
    await f.policy.middleware(ownerReq.ctx, async () => {})
    expect(ownerReq.sentTexts[0]).toContain('已把项目答疑绑定确认卡发到主人私聊')
    expect(ownerReq.sentCards).toHaveLength(1)
    const card = ownerReq.sentCards[0]
    expect(card.target).toEqual({ scope: 'c2c', targetId: 'owner' })
    const confirmData = card.keyboard.content.rows[0].buttons[0].action.data as string
    expect(confirmData).toMatch(/^el-project-qa:confirm:[a-f0-9]{16}$/u)

    // Simulate button interaction via protectGateway.
    const sent: any[] = []
    const acks: number[] = []
    let listener: InteractionHandler | undefined
    const proto: any = {
      appId: '123',
      use: () => {},
      start: () => {},
      on: (_event: string, fn: InteractionHandler) => { listener = fn },
      off: () => {},
      send: async (options: any) => { sent.push(options) },
      sendText: async () => {},
      sendTextWithKeyboard: async () => {},
      sendImage: async () => {},
      sendVideo: async () => {},
      sendVoice: async () => {},
      sendFile: async () => {},
      acknowledgeInteraction: async (_id: string, code: number) => { acks.push(code) },
    }
    const restore = protectGateway(proto, f.policy)
    try {
      proto.on('interaction', () => {})
      // Non-owner interaction click is rejected.
      await listener!({}, {
        id: 'evt-bad',
        scene: 'group',
        group_openid: 'group-a',
        group_member_openid: 'stranger',
        data: { resolved: { button_id: 'el-project-qa:confirm', button_data: confirmData } },
      })
      expect(f.qa.hasGroupBindings('group-a')).toBe(false)
      expect(acks.at(-1)).toBe(3)

      // Valid owner C2C button click persists binding immediately.
      await listener!({}, {
        id: 'evt-ok',
        scene: 'c2c',
        user_openid: 'owner',
        data: { resolved: { button_id: 'el-project-qa:confirm', button_data: confirmData } },
      })
      expect(acks.at(-1)).toBe(0)
      expect(f.qa.groupProjects('group-a')).toEqual(['ylf-todo'])
      expect(sent.at(-1)?.content).toContain('已绑定项目答疑并立即生效')
      const disk = JSON.parse(await readFile(join(f.dir, 'project-qa.json'), 'utf8'))
      expect(disk.groups['group-a']).toEqual(['ylf-todo'])
      expect(projectQAButton({ id: 'x', data: { resolved: { button_id: 'el-project-qa:confirm', button_data: confirmData } } })).toMatchObject({ subject: 'project-qa', action: 'confirm' })
    }
    finally {
      restore()
    }
  })

  it('injects Tier 1 docs into group prompt with tools: [] and clears stale QA context on next turn', async () => {
    const f = await createFixture()
    await f.qa.commandReply(['add', 'ylf-todo', f.todoRepo, 'main', '云待办'])
    await f.qa.commandReply(['bind', 'ylf-todo', 'group-a'])
    const groupRecord = await f.manager.getOrCreate('group', 'group-a', 'member-1', { scope: 'group', targetId: 'group-a', msgId: 'm1' })

    // Turn 1: Tier 1 docs question.
    const q1 = makeGroupInbound(f.policy, f.now, { messageId: 'm1', content: '@小云 共享清单怎么使用？' })
    const next1 = vi.fn(async () => {})
    await f.policy.middleware(q1.ctx, next1)
    expect(next1).toHaveBeenCalledTimes(1)

    const assembly = {
      sections: [{ name: 'AGENTS', text: 'secret-agents' }],
      tools: [{ name: 'bash' }],
      contexts: [{ name: 'workspace', text: 'secret-path' }, { name: 'el-bot:persona', text: '小云' }],
    }
    const prompt1 = f.policy.prompt(groupRecord.agent, assembly)
    expect(prompt1.tools).toEqual([])
    expect(JSON.stringify(prompt1)).not.toContain('secret-agents')
    expect(JSON.stringify(prompt1)).not.toContain('secret-path')
    expect(prompt1.contexts?.map(c => c.name)).toEqual(['el-bot:persona', 'el-bot:project-qa'])
    expect(prompt1.contexts?.[1]?.text).toContain('共享清单')
    expect(prompt1.contexts?.[1]?.text).toContain('<project_reference untrusted_data="true">')
    expect(f.policy.preStep({ agent: groupRecord.agent, turn: 1, step: 1 })).toBeUndefined()
    expect(await f.policy.request({ agent: groupRecord.agent, turn: 1, step: 1 }, { maxTokens: 4096 })).toMatchObject({ maxTokens: GROUP_QA_MAX_TOKENS })

    // Turn 2: casual greeting clears QA context and restores MAX_OUTPUT_TOKENS.
    const q2 = makeGroupInbound(f.policy, f.now, { messageId: 'm2', content: '@小云 你好' })
    await f.policy.middleware(q2.ctx, async () => {})
    const prompt2 = f.policy.prompt(groupRecord.agent, assembly)
    expect(prompt2.contexts?.map(c => c.name)).toEqual(['el-bot:persona'])
    expect(f.policy.preStep({ agent: groupRecord.agent, turn: 2, step: 1 })).toBeUndefined()
    expect(await f.policy.request({ agent: groupRecord.agent, turn: 2, step: 1 }, { maxTokens: 4096 })).toMatchObject({ maxTokens: MAX_OUTPUT_TOKENS })
  })

  it('escalates to Tier 2 source retrieval with planner and falls back deterministically if planner fails', async () => {
    // Case A: planner succeeds.
    const f1 = await createFixture({
      async* llmStream() {
        yield {
          type: 'text-delta',
          text: JSON.stringify({
            needCode: true,
            searchTerms: ['resolveTodoConflict'],
            candidateFiles: ['packages/sync/src/conflict.ts'],
            projects: ['ylf-todo'],
          }),
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    })
    await f1.qa.commandReply(['add', 'ylf-todo', f1.todoRepo, 'main', '云待办'])
    await f1.qa.commandReply(['bind', 'ylf-todo', 'group-a'])
    const ctx1 = await f1.qa.prepareGroupContext('group-a', {
      kind: 'group',
      groupOpenid: 'group-a',
      senderId: 'm1',
      messageId: 'q1',
      content: '@小云 同步冲突的源码是怎么实现的？',
    }, { skipQuota: true })
    expect(ctx1?.tier).toBe('code')
    expect(ctx1?.text).toContain('packages/sync/src/conflict.ts')
    expect(ctx1?.text).toContain('resolveTodoConflict')

    // Case B: planner throws -> deterministic fallback still finds code.
    const f2 = await createFixture({
      async* llmStream() {
        yield { type: 'text-delta', text: '' }
        throw new Error('planner down')
      },
    })
    await f2.qa.commandReply(['add', 'ylf-todo', f2.todoRepo, 'main', '云待办'])
    await f2.qa.commandReply(['bind', 'ylf-todo', 'group-a'])
    const ctx2 = await f2.qa.prepareGroupContext('group-a', {
      kind: 'group',
      groupOpenid: 'group-a',
      senderId: 'm1',
      messageId: 'q2',
      content: '@小云 resolveTodoConflict 的实现逻辑是什么？',
    }, { skipQuota: true })
    expect(ctx2?.tier).toBe('code')
    expect(ctx2?.text).toContain('packages/sync/src/conflict.ts')

    // Case C: mode=docs strictly never runs Tier 2 source retrieval.
    await f1.qa.commandReply(['mode', 'ylf-todo', 'docs'])
    const ctxDocsOnly = await f1.qa.prepareGroupContext('group-a', {
      kind: 'group',
      groupOpenid: 'group-a',
      senderId: 'm1',
      messageId: 'q3',
      content: '@小云 resolveTodoConflict 的源码怎么实现？',
    }, { skipQuota: true })
    expect(ctxDocsOnly?.codeCount ?? 0).toBe(0)
    expect(ctxDocsOnly?.text ?? '').not.toContain('[Code ')
  })

  it('degrades gracefully when Tier 2 code quota is exhausted', async () => {
    const f = await createFixture()
    await f.qa.commandReply(['add', 'ylf-todo', f.todoRepo, 'main', '云待办'])
    await f.qa.commandReply(['bind', 'ylf-todo', 'group-a'])
    for (let i = 0; i < 6; i++)
      expect(await f.policy.reserveProjectQACodeQuota('group-a')).toBe(true)
    expect(await f.policy.reserveProjectQACodeQuota('group-a')).toBe(false)

    const ctx = await f.qa.prepareGroupContext('group-a', {
      kind: 'group',
      groupOpenid: 'group-a',
      senderId: 'member-1',
      messageId: 'q-quota',
      content: '@小云 共享清单的源码怎么实现？',
    })
    expect(ctx?.tier).toBe('docs')
    expect(ctx?.codeCount).toBe(0)
    expect(ctx?.text).toContain('source code lookup quota')
    expect(ctx?.text).toContain('共享清单')
  })

  it('resolves quoted text context via QQTranscript even without groupHandoff', async () => {
    const f = await createFixture()
    await f.qa.commandReply(['add', 'ylf-todo', f.todoRepo, 'main', '云待办'])
    await f.qa.commandReply(['bind', 'ylf-todo', 'group-a'])
    expect(f.policy.groupHandoff).toBeUndefined()

    const origInbound = makeGroupInbound(f.policy, f.now, {
      messageId: 'orig-msg',
      msgIdx: 'idx-orig-1',
      rawEventType: 'GROUP_MESSAGE_CREATE',
      content: '离线使用后登录怎么合并去重？',
    })
    const expectedKey = eligibleTextQuoteKey('123', origInbound.ctx.message)
    expect(expectedKey).toBeTruthy()
    await f.policy.middleware(origInbound.ctx, async () => {})

    const groupRecord = await f.manager.getOrCreate('group', 'group-a', 'member-1', { scope: 'group', targetId: 'group-a', msgId: 'reply-msg' })
    const quoteInbound = makeGroupInbound(f.policy, f.now, {
      messageId: 'reply-msg',
      refMsgIdx: 'idx-orig-1',
      content: '@小云 这个怎么处理？',
    })
    await f.policy.middleware(quoteInbound.ctx, async () => {})
    const prompt = f.policy.prompt(groupRecord.agent, { sections: [], tools: [], contexts: [] })
    expect(prompt.contexts?.find(item => item.name === 'el-bot:project-qa')?.text).toContain('离线使用与登录合并')
  })

  it('fails closed on corrupted project-qa.json without overwriting the file', async () => {
    const dir = await makeTempDir('pqa-corrupt-')
    const configPath = join(dir, 'project-qa.json')
    await writeFile(configPath, '{corrupted json')
    const warnings: string[] = []
    const qa = new QQProjectQA({
      file: configPath,
      reposDir: join(dir, 'repos'),
      appId: '123',
      owner: 'owner',
      onWarn: msg => warnings.push(msg),
    })
    await qa.load()
    expect(qa.isBroken).toBe(true)
    expect(warnings).toHaveLength(1)
    expect(await qa.commandReply(['status'])).toContain('读取失败')
    expect(await readFile(configPath, 'utf8')).toBe('{corrupted json')
  })
})
