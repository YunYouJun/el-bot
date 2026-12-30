import type { DispatchContext } from './dispatch-intent'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { join } from 'node:path'

export type Feedback = Pick<DispatchContext, 'forwarded' | 'owner'>
export type Delivery = 'saved' | 'offline' | 'auth' | 'blocked'
export interface InboxItem extends Feedback {
  id: string
  title: string
  analysis?: string
  source?: 'group'
  createdAt: number
  state: Delivery
}

export interface DispatchInbox {
  save: (feedback: Feedback, title?: string, analysis?: string, source?: 'group') => Promise<InboxItem>
  recent: () => InboxItem[]
  retry: () => Promise<void>
  close: () => void
}

type Deliver = (item: InboxItem) => Promise<Delivery>
const PENDING = 100
const HISTORY = 50
const RETENTION = 30 * 86_400_000
const validId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u

export function description(context: Feedback) {
  const notes = context.owner.join('\n')
  if (!context.forwarded)
    return notes
  return `【转发原文】\n${context.forwarded}\n\n【主人补充】\n${notes || '（无）'}`
}

export function inboxText(item: InboxItem) {
  return description(item) + (item.analysis ? `\n\n【小云初步分析，未经代码验证】\n${item.analysis}` : '')
}

// A separate instruction against dispatch or analysis does not negate a request to save.
function withoutDeferredAction(text: string) {
  return text.replace(/^[请先]?(?:暂时?)?(?:别|不要|不用|不需要|无需|不)(?:急着|急于)?(?:派单|分配(?:任务)?|分析|评估|执行|实现|改代码)[，,。\s]+/u, '')
}

// Distinguish retrospective save/sync status queries from new capture or organize requests.
export function isRecordStatusQuery(text: string) {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > 240)
    return false
  // Ignore task payload text after a colon (e.g. "帮我记一条待办：确认文件保存到哪里").
  const head = trimmed.split(/[:：]/u, 1)[0].trim()
  if (!head)
    return false
  if (/(?:^|[，,。？！?!\s])(?:有没有|有|是不是已经?|是否已经?|已经?|刚才|刚刚|到底有没有?).{0,6}(?:记录?|保存|收录|写入|添加|录入|建单|派单|[记存写放加](?:[到进入在]|下来|一下)).{0,16}(?:[里中]?了?吗|了没有?|[里中][？?]|没看到|看不到|找不到)/u.test(head))
    return true
  if (/(?:记录|保存|收录|添加|录入|建单|派单|[记存写放加][到进入在]).{0,14}(?:[里中]?了吗|[里中]吗|了没有?)/u.test(head))
    return true
  if (!/^(?:请|帮我|帮忙|麻烦)?(?:分析|排查|修复|实现|优化|评估|定位|确认|检查|看看)/u.test(head)
    && /(?:(?:记录|保存|收录|添加|录入|建单|派单)[到进入在]?|[记存写放加][到进入在]).{0,10}(?:哪[里儿个]|哪个?清单)了?[？?]?$/u.test(head)) {
    return true
  }
  if (!/^(?:请|帮我|帮忙|麻烦)?(?:修复|实现|优化|排查|定位|分析|解决|处理)/u.test(head)
    && !/bug|故障|异常/iu.test(head)
    && /(?:云[待代]办|待办|收件箱|清单).{0,10}[里中]?(?:我?(?:怎么|为啥|为什么)(?:没看到|看不到|找不到|没有(?:记录|看到|显示))|我没有?看到)/u.test(head)) {
    return true
  }
  return false
}

// Only match an explicit capture clause immediately followed by an implementation/dispatch connector.
export function captureAndImplement(text: string) {
  if (!text)
    return false
  if (/之后再|以后再|回头再|稍后再|先不|先别|暂不|不用|不要|无需|别(?:急着|急于)?(?:派单|分配|实现|实施|改代码|执行)|只[记存]|只分析|仅分析/u.test(text))
    return false
  if (/还是|或者|或是|二选一/u.test(text))
    return false
  if (/(?:怎么|如何|什么意思|啥意思|会怎样|怎么样|为啥|为什么|吗|呢)\s*[?？]?$/u.test(text.trim()))
    return false
  const postTarget = /(?:记录?(?:下来|一条|个)?|[存写放加]|保存|收集|收录|添加|录入)(?:一?下)?(?:这(?:个|条)?(?:需求|建议|反馈|事情|问题)?)?[入进到为成在上]?(?:我的)?(?:一?[个条份项])?(?:云[待代]办|待办(?:清单|队列|事项)?|todo)[，,\s]*(?:(?:并且?|然后)(?:准备|直接|马上|立即)?|再直接?|顺便|准备|直接|马上|立即|同时)(?:实施|实现|修复|开发|落地|派单|分配(?:任务)?)/iu.test(text)
    || /(?:记下来?|记一下|记录(?:一下|下来)?|存下来|收下)[，,\s]*(?:(?:并且?|然后)(?:准备|直接|马上|立即)?|再直接?|顺便|准备|直接|马上|立即|同时)(?:实施|实现|修复|开发|落地|派单|分配(?:任务)?)/u.test(text)
  return postTarget
}

// Only the owner's own message can authorize a plain inbox write. Classifier output never grants it.
export function captureIntent(text: string, hasContext: boolean) {
  if (!text || text.length > 1800 || /[「『“"《`]|如果|假如|比如|例如|他说|她说|我说|转发里|测试话术|示例/u.test(text))
    return false
  if (isRecordStatusQuery(text))
    return false
  text = withoutDeferredAction(text).replace(/能不能|可不可以|要不要/gu, '能否')
  const question = /(?:怎么|如何|是否|为什么|支持|能否)[^，,。！？?!\n]{0,12}(?:记|保存|收录|写入|添加|待办)|还是|或者|或是/u
  const denied = /(?:不|别|禁止|取消|无需|避免).{0,10}(?:[记存收写]|添加|加到|待办|建单)/u
  if (question.test(text) || denied.test(text))
    return false
  const target = /(?:记录?(?:下来|一条|个)?|[存写放加]|保存|收集|收录|添加|录入)(?:一?下)?(?:这(?:个|条)?(?:需求|建议|反馈|事情|问题)?)?[入进到为成在上]?(?:我的)?(?:一?[个条份项])?(?:云[待代]办|待办(?:清单|队列|事项)?|todo\b)/iu.exec(text)
  if (target) {
    const before = text.slice(0, target.index).trimEnd()
    const after = text.slice(target.index + target[0].length).trimStart()
    if (/^(?:后|之后|以后)?[，,\s]*(?:会|是否|能不能|要?怎么|是?(?:什么|啥)意思|如何|有(?:什么|啥)用)/u.test(after))
      return false
    if (/^(?:的|时|功能|操作|按钮|排序|列表|记录|模块|小组件|接口|机制|失败|怎么|为什么|能否|支持|可以|需要)/u.test(after))
      return false
    // Require an imperative in the same clause. A feature request about the inbox is not a write.
    return !before || /(?:帮我|给我|[请先并也只就再，,。！!]|麻烦|顺便|直接|小云)(?:先|把这(?:条|个)(?:需求|反馈|建议)?)?$/u.test(before)
      || /^把?这(?:个|条)(?:需求|反馈|建议)?$/u.test(before)
  }
  if (captureAndImplement(text))
    return hasContext && /^(?:[请先只就，,\s]|帮我|给我|麻烦|这个|这条|把这个|把这条|需求|反馈|建议)*(?:记下来?|记一下|记录(?:一下|下来)?|存下来|收下)[，,\s]*(?:(?:并且?|然后)(?:准备|直接|马上|立即)?|再直接?|顺便|准备|直接|马上|立即|同时)(?:实施|实现|修复|开发|落地|派单|分配(?:任务)?)[吧哦哈。！!]*$/u.test(text)
  return hasContext && /^(?:[请先只就，,\s]|帮我|给我|麻烦|这个|这条|把这个|把这条|需求|反馈|建议)*(?:记下来?|记一下|记录(?:一下|下来)?|存下来|收下)[吧哦哈]?[。！？?!]*$/u.test(text)
}

export function captureSubject(text: string) {
  text = withoutDeferredAction(text)
  const subject = text.replace(/你?看一?看|可以|优化|实现|实施|修复|开发|落地|处理|做一下|帮我|给我|麻烦|请你?|小云|这(?:个|条)?(?:需求|建议|反馈|事情|问题)?|上述|上面|刚才|我的|云[待代]办|待办(?:清单|队列|事项)?|todo\b|记录?|保存|收录|收集|写入|放进|添加|加到|分析|评估|准备|直接|马上|立即|同时|顺便|派单|分配|任务|然后|并且?|一下|下来|一?[个条份项]|[吧啊哦吗要能先再也只就它下存到进为成在把入加\s\p{P}\p{S}]/giu, '')
  return subject
}

function valid(item: InboxItem): boolean {
  return !!item && validId.test(item.id) && Number.isSafeInteger(item.createdAt)
    && typeof item.title === 'string' && item.title.length > 0 && item.title.length <= 150
    && ['saved', 'offline', 'auth', 'blocked'].includes(item.state)
    && (item.source === undefined || item.source === 'group')
    && (item.analysis === undefined || (typeof item.analysis === 'string' && item.analysis.length <= 300))
    && (item.forwarded === undefined || (typeof item.forwarded === 'string' && item.forwarded.length <= 600))
    && Array.isArray(item.owner) && item.owner.every(s => typeof s === 'string') && item.owner.join('\n').length <= 600
    && !!description(item).trim()
}

/** This socket accepts only new personal inbox records. The OAuth session belongs to a separate service. */
function writeToBridge(socketPath: string, binding: string, item: InboxItem) {
  return new Promise<Delivery>((resolve) => {
    const req = request({
      socketPath,
      method: 'POST',
      path: '/record',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(12_000),
    }, (res) => {
      res.resume()
      if (res.statusCode === 201 && res.headers['x-inbox-id'] === item.id)
        resolve('saved')
      else if (res.statusCode === 401 || res.statusCode === 403)
        resolve('auth')
      else if ([400, 402, 409, 413, 422].includes(res.statusCode ?? 0))
        resolve('blocked')
      else
        resolve('offline')
    })
    req.on('error', () => resolve('offline'))
    req.end(JSON.stringify({ binding, id: item.id, title: item.title, text: inboxText(item) }))
  })
}

export function inboxBinding(appId: string, owner: string, channelId: string) {
  return createHash('sha256').update(JSON.stringify([appId, owner, channelId])).digest('hex')
}

/** One private, atomic journal per QQ binding. Persist before delivery, never evict unsynced items. */
export async function openDispatchInbox(directory: string, binding: string, deliver: Deliver = item => writeToBridge(join(directory, 'inbox-bridge', 'write.sock'), binding, item), now = Date.now): Promise<DispatchInbox> {
  const path = join(directory, 'inbox.json')
  let items: InboxItem[] = []
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending = Promise.resolve()
  let backoff = 30_000

  const trimmed = (records: InboxItem[]) => {
    let count = 0
    return records.filter(row => row.state !== 'saved' || (row.createdAt + RETENTION > now() && ++count <= HISTORY))
  }
  async function commit(records: InboxItem[]) {
    const tmp = `${path}.${randomUUID()}.tmp`
    const next = trimmed(records)
    try {
      await writeFile(tmp, JSON.stringify({ version: 1, binding, items: next }), { mode: 0o600, flag: 'wx', flush: true })
      await rename(tmp, path)
      items = next
    }
    finally { await unlink(tmp).catch(() => {}) }
  }
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > 2_000_000 || (info.mode & 0o077))
      throw new Error('Unsafe inbox journal')
    const data = JSON.parse(await readFile(path, 'utf8'))
    if (data?.binding !== binding || data.version !== 1 || !Array.isArray(data.items) || data.items.length > HISTORY + PENDING
      || !data.items.every(valid) || new Set(data.items.map((item: InboxItem) => item.id)).size !== data.items.length) {
      throw new Error('Invalid inbox binding or data')
    }
    items = data.items
    if (trimmed(items).length !== items.length)
      await commit(items)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
  }

  function serial<T>(operation: () => Promise<T>) {
    const result = pending.then(operation)
    pending = result.then(() => {}, () => {})
    return result
  }
  function schedule(ms: number) {
    clearTimeout(timer)
    if (!closed && items.some(i => i.state !== 'saved' && i.state !== 'blocked'))
      timer = setTimeout(() => void retry().catch(() => schedule(300_000)), ms).unref()
  }
  async function deliverOne(item: InboxItem) {
    const state = await deliver(item).catch((): Delivery => 'offline')
    const updated = { ...item, state }
    if (state !== item.state)
      await commit(items.map(row => row.id === item.id ? updated : row))
    backoff = state === 'saved' ? 30_000 : Math.min(300_000, backoff * 2)
    return updated
  }
  function retry(manual = false) {
    return serial(async () => {
      for (const row of [...items].reverse()) {
        if (closed || row.state === 'saved' || (!manual && row.state === 'blocked'))
          continue
        const updated = await deliverOne(row)
        if (updated.state === 'offline' || updated.state === 'auth')
          break
      }
      schedule(backoff)
    })
  }
  schedule(1_000)
  return {
    recent: () => trimmed(items),
    retry: () => retry(true),
    close() {
      closed = true
      clearTimeout(timer)
    },
    save(feedback, title, analysis, source) {
      return serial(async () => {
        if (closed || items.filter(row => row.state !== 'saved').length >= PENDING)
          throw new Error('Inbox unavailable or full')
        const first = (feedback.forwarded || feedback.owner.join('\n')).split('\n', 1)[0]
        const safeTitle = Array.from((title || first).replaceAll('#', '＃').replace(/[\s\p{C}]+/gu, ' ').trim()).slice(0, 72).join('')
        const item: InboxItem = {
          id: randomUUID(),
          createdAt: now(),
          title: safeTitle || 'QQ 反馈',
          state: 'offline',
          forwarded: feedback.forwarded,
          owner: [...feedback.owner],
          analysis,
          ...(source === 'group' ? { source: 'group' as const } : {}),
        }
        if (!valid(item))
          throw new Error('Invalid feedback')
        await commit([item, ...items])
        try {
          return await deliverOne(item)
        }
        catch {
          // The response may have been lost after a successful write. Retry the original ID only.
          return item
        }
        finally { schedule(backoff) }
      })
    },
  }
}
