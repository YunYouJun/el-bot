import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { it } from 'vitest'
import { assertSubject, createBridge, record } from './bridge.mjs'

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
