import type { DispatchContext, DispatchSuggestion } from './dispatch-intent'
import { describe, expect, it } from 'vitest'
import { analyzeDraftScope, dispatchCandidate, feedbackProject, followUpFromCapture, routeDispatch } from './dispatch-routing'

const feedback = '云待办的桌面小组件排序需要调整'
const defaultAliases = { 云待办: 'todo' }
const suggestion: DispatchSuggestion = { intent: 'implement', title: '优化排序', project: 'todo', agent: null, missing: 'none', complexity: 'normal' }
function decide(text: string, context: Partial<DispatchContext> = {}, hint?: Partial<DispatchSuggestion>) {
  return routeDispatch({ ...context, owner: [...(context.owner ?? []), text] }, text, ['todo', 'bot'], 'agy', hint && { ...suggestion, ...hint }, undefined, defaultAliases)
}

describe('owner intent constraints', () => {
  it.each([
    '帮我实现云待办的排序，但先不要开发',
    '帮我处理一下云待办排序，暂不写代码',
    '帮我优化云待办排序，先给个方案',
    '帮我看一看云待办的排序，不要动文件',
    '只分析一下云待办的实现成本',
  ])('keeps an explicit read-only restriction on %s even if the model requests implementation', (text) => {
    expect(dispatchCandidate(text, undefined, ['todo'], defaultAliases)).toBe(true)
    expect(decide(text, {}, { agent: 'codex' })).toMatchObject({ kind: 'draft', action: 'ai-plan', agent: 'agy' })
  })

  it.each([
    '云待办这个能做吗',
    '这个能实现吗？',
    '这个能不能实现？',
    '给我讲讲 todo 是怎么实现的',
    '云待办支持按更新时间排序吗？',
    '你觉得云待办应该怎么设计？',
    '好的',
    '今天天气怎么样',
  ])('leaves %s in chat, even with a pending draft', (text) => {
    expect(dispatchCandidate(text, { owner: [], forwarded: feedback, waiting: 'platform' }, ['todo'])).toBe(false)
  })

  it.each([
    ['帮我优化云待办历史记录列表', 'ai-fix', 'agy'],
    ['云待办增加排序选项', 'ai-fix', 'agy'],
    ['给云待办加个按更新时间排序', 'ai-fix', 'agy'],
    ['帮我给云待办登录页做个方案', 'ai-plan', 'agy'],
    ['帮我看一下云待办的排序', 'ai-plan', 'agy'],
    ['帮我分析一下云待办的排序规则', 'ai-plan', 'agy'],
    ['这个交给 Codex 修一下，只改 iOS', 'ai-fix', 'codex'],
    ['这个交给 ChatGPT 修一下，只改 iOS', 'ai-fix', 'codex'],
    ['用 Chat GPT 分析一下云待办排序', 'ai-plan', 'codex'],
    ['帮我优化云待办里的 ChatGPT 摘要接口', 'ai-fix', 'agy'],
    ['帮我实现云待办排序，Android 和 iOS 都要', 'ai-plan', 'codex'],
    ['帮我实现云待办排序，只改 iOS，Android 不动', 'ai-fix', 'agy'],
    ['让 agy 实现云待办的多端同步', 'ai-plan', 'agy'],
  ])('preserves the intended route for %s without relying on a provider', (text, action, agent) => {
    const context = { owner: [], forwarded: text.startsWith('这个') ? feedback : undefined }
    expect(dispatchCandidate(text, context, ['todo'], defaultAliases)).toBe(true)
    expect(decide(text, context)).toMatchObject({ kind: 'draft', project: 'todo', action, agent })
  })

  it.each([
    ['帮我实现云待办的这个需求，只改 iOS', 'goal'],
    ['请给 todo 加一个桌面小组件', 'platform'],
    ['云待办小组件支持按更新时间排序', 'platform'],
    ['请帮我修复云待办问题', 'goal'],
    ['帮我修复这个 bug', 'goal'],
    ['帮我优化云待办小组件排序，iOS 还是 Android', 'platform'],
    ['把云待办排序交给 Claude 修一下', 'agent'],
    ['能不能让 Claude 处理一下云待办排序', 'agent'],
    ['帮我实现云待办排序，用 agy 或 Codex', 'agent'],
    ['帮我实现 todo 和 bot 的排序', 'project'],
    ['帮我处理云待办排序，分析还是实现？', 'action'],
    ['帮我在云待办加个明天买菜的任务', 'action'],
  ])('asks about %s before offering a card', (text, missing) => {
    expect(dispatchCandidate(text, undefined, ['todo', 'bot'], defaultAliases)).toBe(true)
    expect(decide(text, {}, {})).toMatchObject({ kind: 'ask', missing })
  })

  it('does not use a forwarded hashtag or a guessed route to resolve a project question', () => {
    expect(decide('这个交给 Codex 修一下', { forwarded: '调整字体 #todo' })).toMatchObject({ kind: 'ask', missing: 'project' })
    expect(decide('只改 iOS', { waiting: 'project', forwarded: feedback, action: 'ai-fix' }, {})).toMatchObject({ kind: 'ask', missing: 'project' })
    expect(decide('这个是 el-bot 的需求，帮我实现一下', { forwarded: feedback }, {})).toMatchObject({ kind: 'ask', missing: 'project' })
  })

  it('keeps an explicit owner implementation request in the approval workflow on a false chat label', () => {
    const text = '你能帮我处理一下 todo 的实现吗'
    expect(decide(text, { forwarded: feedback }, { intent: 'chat' })).toMatchObject({ kind: 'ask', missing: 'platform' })
  })

  it('retains model-detected complexity when an agent switch coincides with a provider failure', () => {
    expect(decide('换成 agy', { project: 'todo', action: 'ai-fix', complex: true, forwarded: feedback }))
      .toMatchObject({ kind: 'draft', action: 'ai-plan', agent: 'agy' })
  })

  it('preserves the approved scope of a complex draft when the next suggestion is normal', () => {
    const context: DispatchContext = { owner: ['帮我修改云待办的同步顺序'] }
    expect(routeDispatch(context, context.owner[0], ['todo'], 'agy', { ...suggestion, complexity: 'complex' }, undefined, defaultAliases))
      .toMatchObject({ action: 'ai-plan' })
    expect(decide('另外，保留原有数据', context, { complexity: 'normal', intent: 'implement' }))
      .toMatchObject({ action: 'ai-plan', recommended: 'codex', reason: expect.stringContaining('复杂') })
  })

  it.each(['帮我优化云待办 Android Widget 的实现', '帮我审查云待办 PR 的代码', '帮我处理云待办 API 的实现', '帮我修复 todo 里 login 的代码', '帮我调整 todo 的 Agent Session'])('distinguishes technical terms from a project in %s', (text) => {
    expect(dispatchCandidate(text, undefined, ['todo'], defaultAliases)).toBe(true)
    expect(decide(text, {}, {})).toMatchObject({ kind: 'draft', project: 'todo' })
  })

  it('still asks when a second, unknown repository is explicitly named', () => {
    expect(decide('帮我分析云待办和 unknown 仓库的差异', {}, {})).toMatchObject({ kind: 'ask', missing: 'project' })
  })

  it.each([
    '有记录到云待办里吗 我怎么没看到',
    '帮我记录到云待办里了吗？',
    '有没有记到云待办里？',
    '刚才那条记到哪个清单了？',
    '云待办里我怎么没看到',
  ])('keeps status query %s out of organize and dispatch routing', (text) => {
    expect(dispatchCandidate(text, undefined, ['todo'])).toBe(false)
    expect(dispatchCandidate(text, { owner: [], forwarded: feedback, waiting: 'platform' }, ['todo'])).toBe(false)
  })

  it('still accepts explicit bug reports about missing todo lists', () => {
    expect(dispatchCandidate('帮我修复云待办看不到列表的 bug', undefined, ['todo'], defaultAliases)).toBe(true)
  })

  it('accepts chatgpt as an explicit switch equivalent to codex', () => {
    expect(decide('换成 chatgpt', { project: 'todo', action: 'ai-fix', forwarded: '云待办历史列表排序需要调整' }))
      .toMatchObject({ kind: 'draft', project: 'todo', action: 'ai-fix', agent: 'codex' })
  })

  it('routes capture-and-implement phrases to draft instead of organize ask', () => {
    const context: DispatchContext = { owner: ['帮我记一下待办准备实施'], forwarded: feedback }
    expect(routeDispatch(context, '帮我记一下待办准备实施', ['todo'], 'agy', undefined, undefined, defaultAliases)).toMatchObject({ kind: 'ask', missing: 'platform' })
    expect(routeDispatch({ owner: ['帮我记一下待办准备实施'], forwarded: '云待办列表颜色太淡' }, '帮我记一下待办准备实施', ['todo'], 'agy', undefined, undefined, defaultAliases))
      .toMatchObject({ kind: 'draft', project: 'todo', action: 'ai-fix' })
  })

  it('distinguishes follow-up dispatch requests after capture from ordinary chat', () => {
    expect(followUpFromCapture('你可以直接分配任务实现吗')).toBe(true)
    expect(followUpFromCapture('把刚才那条直接实现')).toBe(true)
    expect(followUpFromCapture('帮我修复 bot 登录错误', ['todo', 'bot'])).toBe(false)
    expect(followUpFromCapture('帮我修复 bot 的这个登录错误', ['todo', 'bot'])).toBe(false)
    expect(followUpFromCapture('今天天气怎么样')).toBe(false)
    expect(followUpFromCapture('这个能做吗')).toBe(false)
    expect(followUpFromCapture('有记录到云待办里吗 我怎么没看到')).toBe(false)
  })

  it('does not infer todo project from inbox destination wording or accept empty combined goal', () => {
    expect(routeDispatch({ owner: ['先帮我记一下待办'], forwarded: '列表太亮', action: 'ai-fix' }, '', ['todo', 'bot'], 'agy'))
      .toMatchObject({ kind: 'ask', missing: 'project' })
    expect(routeDispatch({ owner: ['记到云待办并直接实现'], forwarded: 'bot 登录报错' }, '记到云待办并直接实现', ['todo', 'bot'], 'agy'))
      .toMatchObject({ kind: 'draft', project: 'bot', action: 'ai-fix' })
    expect(routeDispatch({ owner: ['帮我记一下待办准备实施'] }, '帮我记一下待办准备实施', ['todo'], 'agy'))
      .toMatchObject({ kind: 'ask', missing: 'project' })
    expect(routeDispatch({ owner: ['帮我记一下待办准备实施'], project: 'todo' }, '帮我记一下待办准备实施', ['todo'], 'agy'))
      .toMatchObject({ kind: 'ask', missing: 'goal' })
  })

  it('accepts a narrowly scoped implementation suggestion for colloquial wording and asks if the model is unavailable', () => {
    const text = '帮我把云待办的排序安排一下'
    expect(dispatchCandidate(text, undefined, ['todo'], defaultAliases)).toBe(true)
    expect(decide(text, {}, {})).toMatchObject({ kind: 'draft', action: 'ai-fix' })
    expect(decide(text)).toMatchObject({ kind: 'ask', missing: 'action' })
  })
})

describe('task-based recommendations', () => {
  it.each([
    ['帮我调整云待办列表的按钮样式', 'agy', 'ai-fix', '界面'],
    ['帮我批量修改云待办的英文文案', 'agy', 'ai-fix', '批量'],
    ['帮我定位云待办小组件偶发崩溃的根因', 'codex', 'ai-plan', '故障'],
    ['帮我修复云待办同步冲突导致的数据丢失', 'codex', 'ai-fix', '故障'],
    ['审查云待办最近的同步代码', 'codex', 'ai-plan', '回归'],
    ['帮我评估云待办的架构拆分方案', 'codex', 'ai-plan', '模块'],
    ['帮我实现云待办的数据库迁移', 'codex', 'ai-plan', '复杂'],
  ])('explains the recommendation for %s', (text, recommended, action, reason) => {
    expect(dispatchCandidate(text, undefined, ['todo'], defaultAliases)).toBe(true)
    expect(decide(text)).toMatchObject({ kind: 'draft', recommended, agent: recommended, action, reason: expect.stringContaining(reason) })
  })

  it.each([
    ['帮我排查云待办使用 Neon 数据库的同步冲突', 'codex', 'codex'],
    ['帮我用 Neon 排查云待办崩溃', 'agy', 'codex'],
    ['让 Antigravity 定位云待办的同步冲突', 'agy', 'codex'],
    ['云待办这次交给 Orchestrator (Neon) 审查代码', 'agy', 'codex'],
    ['帮我用 Astra 修改云待办按钮颜色', 'codex', 'agy'],
    ['用 Codex 6.3 Astra Medium 帮我修改云待办列表布局', 'codex', 'agy'],
  ])('lets the owner override the suggested choice for %s', (text, agent, recommended) => {
    expect(dispatchCandidate(text, undefined, ['todo'], defaultAliases)).toBe(true)
    expect(decide(text)).toMatchObject({ kind: 'draft', recommended, agent })
  })

  it('uses model classification, never the suggested agent alone, and can restore automatic selection', () => {
    const result = decide('帮我处理云待办的通知顺序', {}, { taskType: 'debugging', agent: 'agy' })
    expect(result).toMatchObject({ kind: 'draft', agent: 'codex', recommended: 'codex', action: 'ai-fix' })
    const context: DispatchContext = { project: 'todo', taskType: 'debugging', owner: ['处理通知顺序'], agent: 'agy', action: 'ai-plan' }
    expect(decide('恢复自动推荐', context)).toMatchObject({ kind: 'draft', agent: 'codex', action: 'ai-plan' })
  })
})

describe('configurable project aliases', () => {
  it('resolves parallel aliases to the canonical project key and strips them from goal checks', () => {
    const aliases = { '云待办': 'todo', 'ylf-todo': 'todo' }
    expect(dispatchCandidate('帮我优化 ylf-todo 历史记录列表', undefined, ['todo', 'bot'], aliases)).toBe(true)
    expect(routeDispatch({ owner: ['帮我优化 ylf-todo 历史记录列表'] }, '帮我优化 ylf-todo 历史记录列表', ['todo', 'bot'], 'agy', undefined, undefined, aliases))
      .toMatchObject({ kind: 'draft', project: 'todo', action: 'ai-fix', agent: 'agy' })
    expect(routeDispatch({ owner: ['帮我修复 ylf-todo 问题'] }, '帮我修复 ylf-todo 问题', ['todo', 'bot'], 'agy', undefined, undefined, aliases))
      .toMatchObject({ kind: 'ask', missing: 'goal' })
    expect(routeDispatch({ owner: ['帮我实现 ylf-todo 和 todo 的排序'] }, '帮我实现 ylf-todo 和 todo 的排序', ['todo', 'bot'], 'agy', undefined, undefined, aliases))
      .toMatchObject({ kind: 'draft', project: 'todo', action: 'ai-fix' })
  })

  it('supports canonical ylf-todo with explicit projectAliases and no implicit fallback', () => {
    const projects = ['ylf-todo', 'bot']
    const aliases = { 云待办: 'ylf-todo' }
    for (const text of ['帮我优化云待办列表颜色', '帮我优化 ylf-todo 列表颜色']) {
      expect(dispatchCandidate(text, undefined, projects, aliases)).toBe(true)
      expect(routeDispatch({ owner: [text] }, text, projects, 'agy', undefined, undefined, aliases))
        .toMatchObject({ kind: 'draft', project: 'ylf-todo', action: 'ai-fix' })
    }
    expect(routeDispatch({ owner: ['帮我修复 ylf-todo 小组件'] }, '帮我修复 ylf-todo 小组件', projects, 'agy', undefined, undefined, aliases))
      .toMatchObject({ kind: 'ask', missing: 'platform' })
  })

  it('has no implicit 云待办 / 待办 mapping when projectAliases is omitted or empty', () => {
    expect(dispatchCandidate('帮我优化云待办列表颜色', undefined, ['todo'])).toBe(false)
    expect(routeDispatch({ owner: ['帮我修复待办列表'] }, '帮我修复待办列表', ['todo'], 'agy'))
      .toMatchObject({ kind: 'ask', missing: 'project' })
    expect(dispatchCandidate('帮我优化云待办列表颜色', undefined, ['todo'], {})).toBe(false)
    expect(routeDispatch({ owner: ['帮我修复待办列表'] }, '帮我修复待办列表', ['todo'], 'agy', undefined, undefined, {}))
      .toMatchObject({ kind: 'ask', missing: 'project' })
  })

  it('strips non-ASCII forwarded tags, full ASCII aliases before goal checks, and matches longest overlapping alias', () => {
    expect(feedbackProject('列表太暗 #小云', ['todo', 'bot'], { 小云: 'bot' })).toBeUndefined()
    expect(feedbackProject('列表太暗 /小云', ['todo', 'bot'], { 小云: 'bot' })).toBeUndefined()
    expect(feedbackProject('列表太暗 #app-小云', ['todo', 'bot'], { 小云: 'bot' })).toBeUndefined()
    expect(feedbackProject('列表太暗 /app-小云', ['todo', 'bot'], { 小云: 'bot' })).toBeUndefined()
    expect(routeDispatch({ owner: ['帮我修复 todo-ios 问题'] }, '帮我修复 todo-ios 问题', ['todo'], 'agy', undefined, undefined, { 'todo-ios': 'todo' }))
      .toMatchObject({ kind: 'ask', missing: 'goal' })
    expect(routeDispatch({ owner: ['帮我优化云待办助手的按钮'] }, '帮我优化云待办助手的按钮', ['todo', 'bot'], 'agy', undefined, undefined, { 云待办: 'todo', 云待办助手: 'bot' }))
      .toMatchObject({ kind: 'draft', project: 'bot', action: 'ai-fix' })
    expect(routeDispatch(
      { forwarded: '列表太暗 #小云', owner: ['这个交给 Codex 修一下'] },
      '这个交给 Codex 修一下',
      ['todo', 'bot'],
      'agy',
      { intent: 'implement', project: 'bot', agent: 'codex', complexity: 'normal', title: '调色', missing: 'none' },
      undefined,
      { 小云: 'bot' },
    )).toMatchObject({ kind: 'ask', missing: 'project' })
    const execAliases = { 'neon-web': 'bot', 'codex-app': 'bot' }
    expect(dispatchCandidate('帮我优化 neon-web 登录页面', undefined, ['bot'], execAliases)).toBe(true)
    expect(routeDispatch({ owner: ['帮我优化 neon-web 登录页面'] }, '帮我优化 neon-web 登录页面', ['bot'], 'agy', undefined, undefined, execAliases))
      .toMatchObject({ kind: 'draft', project: 'bot', action: 'ai-fix', agent: 'agy' })
    expect(routeDispatch({ owner: ['帮我优化 codex-app 登录页面'] }, '帮我优化 codex-app 登录页面', ['bot'], 'agy', undefined, undefined, execAliases))
      .toMatchObject({ kind: 'draft', project: 'bot', action: 'ai-fix', agent: 'agy' })
    expect(routeDispatch({ owner: ['帮我分析小云App项目的同步冲突'] }, '帮我分析小云App项目的同步冲突', ['todo', 'bot'], 'agy', undefined, undefined, { 小云App: 'bot' }))
      .toMatchObject({ kind: 'draft', project: 'bot', action: 'ai-plan' })
    expect(routeDispatch({ owner: ['帮我分析 todo.app 项目的同步冲突'] }, '帮我分析 todo.app 项目的同步冲突', ['todo', 'bot'], 'agy', undefined, undefined, { 'todo.app': 'todo' }))
      .toMatchObject({ kind: 'draft', project: 'todo', action: 'ai-plan' })
    expect(routeDispatch({ owner: ['帮我修复 widget-app 的登录问题'] }, '帮我修复 widget-app 的登录问题', ['todo', 'bot'], 'agy', undefined, undefined, { 'widget-app': 'bot' }))
      .toMatchObject({ kind: 'draft', project: 'bot', action: 'ai-fix' })
    expect(routeDispatch({ owner: ['帮我修复 todo-ios 的 Android 按钮问题'] }, '帮我修复 todo-ios 的 Android 按钮问题', ['todo', 'bot'], 'agy', undefined, undefined, { 'todo-ios': 'todo' }))
      .toMatchObject({ kind: 'draft', project: 'todo', action: 'ai-fix' })
    expect(routeDispatch({ owner: ['帮我优化 ylf-todo 列表颜色'] }, '帮我优化 ylf-todo 列表颜色', ['ylf-todo', 'bot'], 'agy', undefined, undefined, { '-todo': 'bot' }))
      .toMatchObject({ kind: 'draft', project: 'ylf-todo', action: 'ai-fix' })
    expect(dispatchCandidate('推进实现云待办的排序', undefined, ['ylf-todo'], { 云待办: 'ylf-todo' })).toBe(true)
    expect(dispatchCandidate('推进实现一下这个需求', undefined, ['ylf-todo'], { 云待办: 'ylf-todo' })).toBe(false)
    expect(routeDispatch({ forwarded: '处理 #123（需要数据库迁移）', owner: ['帮我实现云待办的这个需求'] }, '帮我实现云待办的这个需求', ['todo'], 'agy', undefined, undefined, { 云待办: 'todo' }))
      .toMatchObject({ kind: 'draft', project: 'todo', action: 'ai-plan' })
    expect(feedbackProject('登录异常「/bot」', ['todo', 'bot'])).toBeUndefined()
    expect(feedbackProject('列表太暗「/小云」', ['todo', 'bot'], { 小云: 'bot' })).toBeUndefined()
    expect(routeDispatch({ forwarded: '优化 Android/iOS 的列表按钮', owner: ['帮我实现云待办的这个需求'] }, '帮我实现云待办的这个需求', ['todo'], 'agy', undefined, undefined, { 云待办: 'todo' }))
      .toMatchObject({ kind: 'draft', project: 'todo', action: 'ai-plan' })
    expect(routeDispatch({ owner: ['修复 iOS 小组件刷新问题'] }, '修复 iOS 小组件刷新问题', ['ios', 'todo'], 'agy', undefined, { project: 'ios', action: 'ai-fix' }))
      .toMatchObject({ kind: 'draft', project: 'ios', action: 'ai-fix' })
    expect(routeDispatch({ owner: ['调整 iOS 和 Android 的登录按钮'] }, '调整 iOS 和 Android 的登录按钮', ['ios', 'todo'], 'agy', undefined, { project: 'todo', action: 'ai-fix' }))
      .toMatchObject({ kind: 'draft', project: 'todo', action: 'ai-plan' })
    expect(routeDispatch({ owner: ['推进实现 todo'] }, '推进实现 todo', ['todo'], 'agy'))
      .toMatchObject({ kind: 'ask', missing: 'goal' })
    expect(analyzeDraftScope('修复并发引起的数据丢失', ['todo'], undefined, false, 'general'))
      .toMatchObject({ taskType: 'debugging' })
    expect(analyzeDraftScope('分析实现成本', ['todo'], undefined, false, undefined, '只分析一下这个功能的实现成本'))
      .toMatchObject({ forcePlan: true })
    expect(analyzeDraftScope('支持快捷新增任务', ['todo'], undefined, false, undefined, '帮我实现 Android 和 iOS 两端的功能'))
      .toMatchObject({ complex: true, platform: 'multiple' })
    expect(analyzeDraftScope('支持快捷新增任务', ['todo'], undefined, false, undefined, '推进一下数据库迁移'))
      .toMatchObject({ complex: true })
    expect(feedbackProject('列表太暗/小云', ['todo', 'bot'], { 小云: 'bot' })).toBeUndefined()
    expect(feedbackProject('列表太暗/bot', ['todo', 'bot'])).toBeUndefined()
    expect(routeDispatch({ forwarded: '优化 安卓/iOS 的列表按钮', owner: ['帮我实现云待办的这个需求'] }, '帮我实现云待办的这个需求', ['todo'], 'agy', undefined, undefined, { 云待办: 'todo' }))
      .toMatchObject({ kind: 'draft', project: 'todo', action: 'ai-plan' })
    expect(dispatchCandidate('帮我修复项目 todo API 超时', undefined, ['todo'])).toBe(true)
    expect(routeDispatch({ owner: ['帮我修复项目 todo API 超时'] }, '帮我修复项目 todo API 超时', ['todo'], 'agy'))
      .toMatchObject({ kind: 'draft', project: 'todo', action: 'ai-fix' })
    expect(dispatchCandidate('帮我修复项目 todo 和项目 foo', undefined, ['todo'])).toBe(false)
  })

  it('never infers project from untrusted group-quoted forwarded text when multiple projects exist', () => {
    expect(routeDispatch(
      { forwarded: 'bot 登录异常 #bot', owner: [], untrustedForwarded: true, action: 'ai-fix' },
      '',
      ['todo', 'bot'],
      'agy',
      { intent: 'implement', project: 'bot', agent: 'codex', complexity: 'normal', title: '登录', missing: 'none' },
    )).toMatchObject({ kind: 'ask', missing: 'project' })

    // Explicit owner selection still works, and a single-project workspace resolves unambiguously.
    expect(routeDispatch(
      { forwarded: 'bot 登录异常', owner: ['只改 todo'], untrustedForwarded: true, action: 'ai-fix' },
      '只改 todo',
      ['todo', 'bot'],
      'agy',
    )).toMatchObject({ kind: 'draft', project: 'todo', action: 'ai-fix' })
    expect(routeDispatch(
      { forwarded: '登录异常', owner: [], untrustedForwarded: true, action: 'ai-fix' },
      '',
      ['todo'],
      'agy',
    )).toMatchObject({ kind: 'draft', project: 'todo', action: 'ai-fix' })
  })
})
