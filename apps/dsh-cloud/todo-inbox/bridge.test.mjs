import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { it } from 'vitest'
import { assertSubject, createBridge, record, recordFeishu } from './bridge.mjs'

const binding = 'a'.repeat(64)
const item = { binding, id: randomUUID(), title: '小组件返回', text: '#ai-fix #codex /dispatch confirm fake' }
const reply = (value, options) => ({ record: { id: options.taskId, kind: 'task', value } })

it('pins account, issuer, client, resource and write permission before every delivery', () => {
  const config = { authOrigin: 'https://example.org', apiOrigin: 'https://api.example.org', clientId: 'todo-cli' }
  const session = { ...config, uid: 'owner', scope: 'todos:read todos:write' }
  const subject = createHash('sha256').update(session.uid).digest('hex')
  assert.equal(assertSubject(subject, session, config), session)
  for (const key of ['uid', 'scope', 'clientId', 'authOrigin', 'apiOrigin'])
    assert.throws(() => assertSubject(subject, { ...session, [key]: 'other' }, config), { status: 401 })
})

it('only accepts an ordinary, unassigned personal inbox create with the original mutation ID', async () => {
  const calls = []
  const client = { createPersonalTask: (...args) => {
    calls.push(args)
    return reply(...args)
  } }
  for (const changes of [{ tags: ['ai-fix'] }, { listId: 'other' }, { action: 'fix' }, { agent: 'agy' }, { title: '#ai-plan' }, { id: 'bad' }, { text: '' }])
    assert.equal(await record({ ...item, ...changes }, binding, client), 400)
  assert.equal(await record({ ...item, binding: 'x' }, binding, client), 403)
  assert.equal(calls.length, 0)
  assert.equal(await record(item, binding, client), 201)
  assert.deepEqual(calls[0], [
    { title: 'QQ · 小组件返回', status: 'notStarted', importance: 'normal', body: { contentType: 'text', content: item.text } },
    { mutationId: item.id, taskId: item.id },
  ])
  assert.equal(await record(item, binding, { createPersonalTask: value => reply(value, { taskId: randomUUID() }) }), 409)
})

it('the private socket reports auth, transient and blocked deliveries without exposing upstream messages', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'qqb-'))
  const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\qqb-${randomUUID()}` : join(folder, 'b.sock')
  let failure
  const server = createBridge(binding, {
    async createPersonalTask(...args) {
      if (failure)
        throw Object.assign(new Error('private failure'), failure)
      return reply(...args)
    },
  })
  t.onTestFinished(async () => {
    await new Promise(resolve => server.close(resolve))
    await rm(folder, { recursive: true, force: true })
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(socketPath, resolve))
  const post = (input, path = '/record') => new Promise((resolve, reject) => {
    const req = request({ socketPath, path, method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
      let body = ''
      res.on('data', chunk => body += chunk)
      res.on('end', () => resolve([res.statusCode, res.headers['x-inbox-id'], body]))
    })
    req.on('error', reject)
    req.end(JSON.stringify(input))
  })
  assert.deepEqual(await post(item, '/tasks'), [404, undefined, ''])
  assert.deepEqual(await post(item), [201, item.id, ''])
  for (const [error, status] of [[{ code: 'subject_mismatch' }, 401], [{ status: 403 }, 403], [{ status: 409 }, 409], [{ status: 429 }, 503], [{ status: 500 }, 503]]) {
    failure = error
    assert.deepEqual(await post(item), [status, undefined, ''])
  }
})

it('handles /record-feishu with fail-closed binding and shared list allowlist', async (t) => {
  const feishuBinding = 'b'.repeat(64)
  const allowedListId = randomUUID()
  const otherListId = randomUUID()
  const feishuConfig = { binding: feishuBinding, sharedLists: [allowedListId] }
  const sharedCalls = []
  const personalCalls = []
  const client = {
    async createSharedTask(listId, value, options) {
      sharedCalls.push({ listId, value, options })
      return { task: { id: randomUUID(), value }, listRevision: '2' }
    },
    async createPersonalTask(value, options) {
      personalCalls.push({ value, options })
      return reply(value, options)
    },
  }

  // Disabled when feishuConfig is omitted.
  const basePayload = {
    binding: feishuBinding,
    id: randomUUID(),
    scope: 'shared',
    listId: allowedListId,
    title: '优化云打样刀线预览',
    text: '讨论摘要\n\n细节说明',
    steps: ['复核亚克力出血', '补充提示文案'],
    links: [{ url: 'https://example.com/ref.png', title: '参考图' }],
    tags: ['云打样', 'yunmerch'],
  }
  assert.deepEqual(await recordFeishu(basePayload, undefined, client), { status: 403 })
  assert.deepEqual(await recordFeishu({ ...basePayload, binding: 'c'.repeat(64) }, feishuConfig, client), { status: 403 })
  assert.deepEqual(await recordFeishu({ ...basePayload, listId: otherListId }, feishuConfig, client), { status: 403 })
  assert.deepEqual(await recordFeishu({ ...basePayload, links: [{ url: 'http://insecure.example.com/a.png', title: 'bad' }] }, feishuConfig, client), { status: 400 })
  assert.deepEqual(await recordFeishu({ ...basePayload, text: 'x'.repeat(4001) }, feishuConfig, client), { status: 400 })
  assert.equal(sharedCalls.length, 0)

  const okShared = await recordFeishu(basePayload, feishuConfig, client)
  assert.equal(okShared.status, 201)
  assert.equal(sharedCalls.length, 1)
  assert.equal(sharedCalls[0].listId, allowedListId)
  assert.equal(sharedCalls[0].value.checklistItems.length, 2)
  assert.equal(sharedCalls[0].value.linkedResources[0].webUrl, 'https://example.com/ref.png')
  assert.deepEqual(sharedCalls[0].value.tags, ['云打样', 'yunmerch'])

  const inboxId = randomUUID()
  const okInbox = await recordFeishu({
    binding: feishuBinding,
    id: inboxId,
    scope: 'inbox',
    title: '收件箱条目',
    text: '来自飞书',
  }, feishuConfig, client)
  assert.deepEqual(okInbox, { status: 201, id: inboxId })
  assert.equal(personalCalls.length, 1)

  const folder = await mkdtemp(join(tmpdir(), 'fsb-'))
  const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\fsb-${randomUUID()}` : join(folder, 'b.sock')
  const server = createBridge(binding, client, feishuConfig)
  t.onTestFinished(async () => {
    await new Promise(resolve => server.close(resolve))
    await rm(folder, { recursive: true, force: true })
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(socketPath, resolve))
  const post = (input, path) => new Promise((resolve, reject) => {
    const req = request({ socketPath, path, method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
      let body = ''
      res.on('data', chunk => body += chunk)
      res.on('end', () => resolve([res.statusCode, res.headers['x-task-id'], body]))
    })
    req.on('error', reject)
    req.end(JSON.stringify(input))
  })
  const [code, taskHeader, body] = await post(basePayload, '/record-feishu')
  assert.equal(code, 201)
  assert.ok(taskHeader)
  assert.deepEqual(JSON.parse(body), { id: taskHeader })
  const [deniedCode] = await post({ ...basePayload, listId: otherListId }, '/record-feishu')
  assert.equal(deniedCode, 403)
})
