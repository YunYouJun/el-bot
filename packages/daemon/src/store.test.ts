import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { TaskStore, writeLocalTodoMarkdown } from './store'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse())
    await fn()
})

async function createTempStore() {
  const dir = await mkdtemp(join(tmpdir(), 'el-bot-daemon-store-'))
  const dbPath = join(dir, 'daemon.db')
  const store = new TaskStore(dbPath)
  cleanups.push(() => store.close())
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return { dir, dbPath, store }
}

describe('taskStore', () => {
  it('persists tasks with deduplication and enforces state transitions', async () => {
    const { dir, dbPath, store } = await createTempStore()
    if (process.platform !== 'win32') {
      const stat = await lstat(dbPath)
      expect(stat.mode & 0o077).toBe(0)
    }

    const first = store.createTaskIfNew({
      channel: 'wecom',
      externalMessageId: 'msg-100',
      senderId: 'alice',
      chatType: 'dm',
      chatId: 'alice',
      rawText: '#app fix crash',
    })
    expect(first.duplicate).toBe(false)

    const dup = store.createTaskIfNew({
      channel: 'wecom',
      externalMessageId: 'msg-100',
      senderId: 'alice',
      chatType: 'dm',
      chatId: 'alice',
      rawText: '#app fix crash',
    })
    expect(dup.duplicate).toBe(true)
    expect(dup.task.id).toBe(first.task.id)

    expect(() => store.transitionTask(first.task.id, 'completed')).toThrow(/Illegal task transition/)

    const triaging = store.transitionTask(first.task.id, 'triaging', { targetProject: 'app' }, 'triage started')
    const pending = store.transitionTask(triaging.id, 'pending_approval', { riskLevel: 'medium' })
    const queued = store.transitionTask(pending.id, 'queued')
    const dispatched = store.transitionTask(queued.id, 'dispatched', { paseoAgentId: 'agt_1', paseoWorkspaceId: 'wks_1' })
    expect(dispatched.status).toBe('dispatched')
    expect(store.findTaskByShortId(first.task.shortId)?.id).toBe(first.task.id)

    const completed = store.transitionTask(dispatched.id, 'completed', { resultSummary: 'done' })
    expect(completed.status).toBe('completed')
    const reopened = store.transitionTask(completed.id, 'running', { completedAt: null })
    expect(reopened.status).toBe('running')

    const todoPath = await writeLocalTodoMarkdown(join(dir, 'todos'), dispatched)
    const markdown = await readFile(todoPath, 'utf8')
    expect(markdown).toContain('#app fix crash')
    expect(markdown).toContain(first.task.shortId)
  })

  it('recovers in-flight tasks on restart', async () => {
    const { store } = await createTempStore()
    const t1 = store.createTaskIfNew({
      channel: 'wecom',
      externalMessageId: 'm1',
      senderId: 'u',
      chatType: 'dm',
      chatId: 'u',
      rawText: 'triaging task',
    }).task
    store.transitionTask(t1.id, 'triaging')

    const t2 = store.createTaskIfNew({
      channel: 'wecom',
      externalMessageId: 'm2',
      senderId: 'u',
      chatType: 'dm',
      chatId: 'u',
      rawText: 'running task',
    }).task
    store.transitionTask(t2.id, 'triaging')
    store.transitionTask(t2.id, 'queued')
    store.transitionTask(t2.id, 'dispatched', { paseoAgentId: 'agt_live' })

    const t3 = store.createTaskIfNew({
      channel: 'wecom',
      externalMessageId: 'm3',
      senderId: 'u',
      chatType: 'dm',
      chatId: 'u',
      rawText: 'missing agent task',
    }).task
    store.transitionTask(t3.id, 'triaging')
    store.transitionTask(t3.id, 'queued')
    store.transitionTask(t3.id, 'dispatched')

    const recovered = store.recoverInFlightTasks()
    expect(recovered.reattach.map(t => t.id)).toEqual([t2.id])
    expect(store.getTask(t1.id)?.status).toBe('pending_approval')
    expect(store.getTask(t3.id)?.status).toBe('failed')
  })

  it('persists global pause flag', async () => {
    const { store } = await createTempStore()
    expect(store.getPaused()).toBe(false)
    store.setPaused(true)
    expect(store.getPaused()).toBe(true)
    store.setPaused(false)
    expect(store.getPaused()).toBe(false)
  })
})
