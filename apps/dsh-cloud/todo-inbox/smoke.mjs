// Run against a built Todo checkout. All requests stay in process or on a temporary Unix socket.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { inboxBinding, openDispatchInbox } from '../../../packages/dsh/src/qq/dispatch-inbox.ts'
import { createBridge } from './bridge.mjs'

async function main() {
  const root = process.argv[2]
  if (!root)
    throw new Error('Expected a built YunLeFun/todo checkout')
  const external = path => import(pathToFileURL(resolve(root, path)).href)
  const { createServerApp } = await external('apps/server/dist/app.js')
  const { resolveServerConfig } = await external('apps/server/dist/config.js')
  const { createNodeSqliteStore, initNodeSqliteSchema } = await external('apps/server/dist/storage/node-sqlite-store.js')
  const { YunleTodoClient } = await external('packages/cli/dist/index.js')
  const sql = await Promise.all(['0001_init', '0011_todo_mutations_retention', '0012_todo_record_created_at']
    .map(name => readFile(resolve(root, `apps/server/migrations/${name}.sql`), 'utf8')))
  const db = new DatabaseSync(':memory:')
  initNodeSqliteSchema(db, sql.join('\n'))
  const uid = 'test-inbox'
  const apiOrigin = 'https://todo-api.example.com'
  const clientId = 'todo-cli'
  const app = createServerApp({
    config: resolveServerConfig({ AUTH_MODE: 'external', PUBLIC_ORIGIN: apiOrigin }),
    store: createNodeSqliteStore(db),
    authVerifier: {
      async verifyAccessToken() {
        return { uid, clientId, scopes: ['todos:read', 'todos:write'] }
      },
    },
  })
  let authorized = false
  let loseResponse = true
  const ids = []
  const client = new YunleTodoClient({
    apiOrigin,
    expectedUid: uid,
    getSession: async () => {
      if (!authorized)
        throw Object.assign(new Error('Login requested'), { status: 401 })
      return { apiOrigin, uid, clientId, accessToken: 'fixture.todo-cli.test' }
    },
    async fetchImpl(url, init) {
      assert.equal(new URL(url).origin, apiOrigin)
      const response = await app.request(url, init)
      if (init.method === 'POST') {
        ids.push(JSON.parse(init.body).id)
        assert.equal(response.status, 200)
        if (loseResponse) {
          loseResponse = false
          throw new Error('Simulated lost receipt')
        }
      }
      return response
    },
  })
  const binding = inboxBinding('app', 'owner', 'channel')
  const folder = await mkdtemp(join(tmpdir(), 'qi-'))
  const dir = join(folder, 'inbox-bridge')
  const server = createBridge(binding, client)
  let inbox
  try {
    await mkdir(dir)
    await new Promise((resolve, reject) => server.once('error', reject).listen(join(dir, 'write.sock'), resolve))
    inbox = await openDispatchInbox(folder, binding)
    const saved = await inbox.save({ forwarded: '排序建议 #ai-fix #codex', owner: ['只记录，保留现有默认值'] })
    assert.equal(saved.state, 'auth')
    inbox.close()
    authorized = true
    inbox = await openDispatchInbox(folder, binding)
    await inbox.retry()
    assert.equal(inbox.recent()[0].state, 'offline')
    await inbox.retry()
    assert.equal(inbox.recent()[0].state, 'saved')
    await inbox.retry()
    assert.deepEqual(ids, [saved.id, saved.id])
    const { snapshot } = await client.getPersonalSnapshot()
    assert.equal(snapshot.tasks.length, 1)
    const [task] = snapshot.tasks
    assert.equal(task.id, saved.id)
    assert.equal(task.version, 1)
    assert.equal(task.value.status, 'notStarted')
    assert.ok(!task.value.listId && !task.value.tags?.length)
    assert.ok(!task.value.title.includes('#'))
    assert.equal(task.value.body.content, '【转发原文】\n排序建议 #ai-fix #codex\n\n【主人补充】\n只记录，保留现有默认值')
    process.stdout.write('Verified reauthorization, restart, lost receipt, idempotent write and one untagged inbox task.\n')
  }
  finally {
    inbox?.close()
    server.close()
    db.close()
    await rm(folder, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
