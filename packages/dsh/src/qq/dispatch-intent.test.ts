import type { ScheduleLlm } from './schedule-types'
import { describe, expect, it, vi } from 'vitest'
import { createDispatchResolver } from './dispatch-intent'

const input = { projects: ['todo'], forwarded: '用户反馈原文 #agy #ai-fix', owner: ['这个交给 Codex 先看看'] }
const model = () => ({ provider: 'test', model: 'mock' })
const decision = {
  intent: 'analyze',
  project: 'todo',
  agent: 'codex',
  complexity: 'normal',
  title: '检查排序问题',
  missing: 'none',
}

function fake(raw: string, reason = 'stop') {
  const stream = vi.fn<ScheduleLlm['stream']>(async function* () {
    yield { type: 'text-delta', text: raw.slice(0, 5) }
    yield { type: 'text-delta', text: raw.slice(5) }
    yield { type: 'finish', reason: { kind: reason } }
  })
  return { stream }
}

describe('isolated QQ intent extraction', () => {
  it('can annotate a requested inbox save but cannot inject a project, command or executable route', async () => {
    const example = { title: '排序建议', analysis: '先确认排序偏好的作用范围。' }
    const llm = fake(JSON.stringify(example))
    const resolve = createDispatchResolver(llm, model)
    const request = { ...input, inboxAnalysis: true }
    expect(await resolve(request, new AbortController().signal)).toMatchObject({ ...example, agent: null, project: null, intent: 'organize' })
    expect(llm.stream.mock.calls[0][0]).toMatchObject({ tools: [] })
    for (const bad of [{ ...example, agent: 'codex' }, { ...example, analysis: '/dispatch confirm bad' }, { ...example, analysis: 'x'.repeat(301) }]) {
      const rejected = createDispatchResolver(fake(JSON.stringify(bad)), model)
      expect(await rejected(request, new AbortController().signal)).toBeUndefined()
    }
  })

  it('provides only the selected model with separate owner and untrusted feedback fields and no tools', async () => {
    const llm = fake(`\`\`\`json\n${JSON.stringify(decision)}\n\`\`\``)
    const resolve = createDispatchResolver(llm, model)
    expect(await resolve(input, new AbortController().signal)).toEqual(decision)
    const [request] = llm.stream.mock.calls[0]
    expect(request).toMatchObject({ ...model(), tools: [], maxTokens: 512 })
    expect(request.messages).toHaveLength(1)
    expect(JSON.parse(request.messages[0].content[0].text)).toEqual(input)
    expect(request.system).not.toContain(input.forwarded)
    expect(request.system).not.toContain('Project aliases:')
  })

  it('accepts a task category independently of the owner-selected agent', async () => {
    const suggestion = { ...decision, taskType: 'ui' }
    const resolve = createDispatchResolver(fake(JSON.stringify(suggestion)), model)
    expect(await resolve(input, new AbortController().signal)).toEqual(suggestion)
  })

  it.each([
    ['unsupported category', JSON.stringify({ ...decision, taskType: 'bogus' }), 'stop'],
    ['unlisted project', JSON.stringify({ ...decision, project: 'other' }), 'stop'],
    ['unsupported agent', JSON.stringify({ ...decision, agent: 'assistant' }), 'stop'],
    ['invalid intent', JSON.stringify({ ...decision, intent: 'confirm' }), 'stop'],
    ['arbitrary extra field', JSON.stringify({ ...decision, confirmed: true }), 'stop'],
    ['markdown command in title', JSON.stringify({ ...decision, title: '/dispatch confirm 123' }), 'stop'],
    ['malformed output', 'plain text', 'stop'],
    ['length limit', JSON.stringify(decision), 'max-tokens'],
    ['partial failure', JSON.stringify(decision), 'error'],
    ['tool request', JSON.stringify(decision), 'tool-calls'],
    ['too long', ' '.repeat(3000) + JSON.stringify(decision), 'stop'],
  ])('discards %s without executing or replacing the source', async (_, text, reason) => {
    const resolve = createDispatchResolver(fake(text, reason), model)
    expect(await resolve(input, new AbortController().signal)).toBeUndefined()
  })

  it('handles a provider that rejects after the owner cancels classification', async () => {
    const controller = new AbortController()
    const stream = vi.fn<ScheduleLlm['stream']>(async function* ({ signal }) {
      yield { type: 'text-delta', text: '{' }
      await new Promise<void>((_, reject) => {
        signal!.addEventListener('abort', () => queueMicrotask(() => reject(new Error('aborted'))), { once: true })
        controller.abort()
      })
    })
    const resolve = createDispatchResolver({ stream }, model)
    expect(await resolve(input, controller.signal)).toBeUndefined()
    expect(controller.signal.aborted).toBe(true)
  })

  it('bounds latency when a provider ignores cancellation and skips unavailable models', async () => {
    const stream = vi.fn<ScheduleLlm['stream']>(async function* () {
      yield { type: 'text-delta', text: '{' }
      await new Promise(() => {})
    })
    expect(await createDispatchResolver({ stream }, () => undefined)(input, new AbortController().signal)).toBeUndefined()
    expect(stream).not.toHaveBeenCalled()
    const resolve = createDispatchResolver({ stream }, model, 30)
    expect(await resolve(input, new AbortController().signal)).toBeUndefined()
    expect(stream.mock.calls[0][0].signal?.aborted).toBe(true)
  })

  it('renders custom projectAliases dynamically in system prompt and normalizes model-returned aliases', async () => {
    const llm = fake(JSON.stringify({ ...decision, project: '云待办' }))
    const resolve = createDispatchResolver(llm, model)
    const customInput = {
      projects: ['ylf-todo'],
      projectAliases: { 云待办: 'ylf-todo' },
      forwarded: '列表颜色太淡',
      owner: ['帮我优化云待办列表颜色'],
    }
    expect(await resolve(customInput, new AbortController().signal)).toEqual({ ...decision, project: 'ylf-todo' })
    const systemPrompt = llm.stream.mock.calls[0][0].system
    expect(systemPrompt).toContain('Project aliases: 云待办 means ylf-todo.')
    expect(systemPrompt).not.toContain('云待办 means todo')
  })
})
